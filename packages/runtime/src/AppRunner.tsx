/**
 * Running an app, for any scope.
 *
 * The two example spikes were near-identical by design — the same Host, the
 * same scoped catalog, the same two modes — and a third copy for an app the
 * builder produced would be the business-specific branching `AGENTS.md` warns
 * about, in the one file that must not know what app it is running. So the
 * machinery lives here once: the narrowed catalog, the renderer's runtime,
 * and the rule that a click is routed by its action name with no per-action
 * branches. The turns themselves — their order, their failures, the opening —
 * are `agent/turn-runner.ts`, which has no React in it and is tested without
 * a browser.
 *
 * It is a hook plus a view rather than one component with render props,
 * because the entry controls need the runner's handle before they can be
 * rendered, and a render prop would mean reconstructing them on every log line.
 *
 * Nothing a provider does is wired here, the map included: a provider that has
 * something on screen contributes a `ProviderPanel`, and this file draws the
 * ones the scope's providers gave it without knowing what any of them are.
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { basicCatalog, UIAgentSurface, useUIRuntime, type UIAction } from "@agentic-ui-experience/ui-react";

import { createScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { MethodSpec } from "@agentic-workspace/core/capability/contract.js";
import type { AppScope } from "@agentic-workspace/core/scope/contract.js";
import { identityPathsOf } from "@agentic-workspace/core/scope/identity.js";
import type { ScopedApp } from "@agentic-workspace/web/capability/provider-set.js";
import { createSurfaceAgent } from "./agent/surface-agent.js";
import type { DialogueMessage } from "./agent/surface-prompt.js";
import { createTurnRunner, type LogEntry, type RunOptions } from "./agent/turn-runner.js";

export type { LogEntry, RunOptions } from "./agent/turn-runner.js";

export interface AppRunnerOptions {
  readonly scope: AppScope;
  readonly surfaceId: string;
  /** Built fresh on every restart, so no provider state survives one. */
  readonly createApp: () => ScopedApp;
  readonly readConnection: () => ConnectionSettings | null;
  readonly connectionReady: boolean;
}

export interface AppRunner {
  readonly scope: AppScope;
  readonly app: ScopedApp;
  readonly runtime: ReturnType<typeof useUIRuntime>;
  readonly log: readonly LogEntry[];
  /** The conversation so far, oldest first. */
  readonly dialogue: readonly DialogueMessage[];
  readonly busy: boolean;
  /** True once a turn has put components on the surface. */
  readonly drawn: boolean;
  /** Whether generated mode is available at all; false until the user signs in. */
  readonly connectionReady: boolean;
  /** Bumped after every turn, including a refused one. See `TurnRunnerState.tick`. */
  readonly tick: number;
  note(entry: LogEntry): void;
  methodNamed(name: string): MethodSpec | undefined;
  /** Says something to the app. See `TurnRunner.ask`. */
  ask(text: string): void;
  /** Runs a capability the user already chose, then plays the turn. See `TurnRunner.run`. */
  run(name: string, args: Record<string, unknown>, options?: RunOptions): void;
  /** Throws away the app and its surface and opens a fresh one. See `TurnRunner.restart`. */
  restart(): void;
  onAction(action: UIAction): void;
  /** What the scope's providers want drawn beside the surface. */
  readonly panels: readonly ReactNode[];
}

/**
 * The React half of running an app.
 *
 * Everything about a turn — its order, its failure, its opening — is
 * `createTurnRunner`'s, which is tested without a browser. What stays here is
 * what only React has: the scoped catalog the renderer validates against, the
 * renderer's runtime, the subscription, and the provider panels.
 */
export function useAppRunner(options: AppRunnerOptions): AppRunner {
  const { scope, surfaceId, createApp, readConnection, connectionReady } = options;
  // Read through refs: the runner is built once, and the caller's callbacks
  // may change identity on every render without meaning anything new.
  const readConnectionRef = useRef(readConnection);
  readConnectionRef.current = readConnection;
  const createAppRef = useRef(createApp);
  createAppRef.current = createApp;

  // The subset is both what the renderer validates against and what the prompt
  // describes, so a model cannot be told one thing and judged by another.
  const scoped = useMemo(() => createScopedCatalog({
    source: basicCatalog,
    id: scope.catalogId,
    componentNames: scope.componentNames,
    functionNames: scope.functionNames,
  }), [scope]);

  // The renderer reports into the runner's log, which does not exist yet when
  // the runtime is created; the ref closes that loop.
  const noteRef = useRef<(entry: LogEntry) => void>(() => {});
  const runtime = useUIRuntime({
    catalog: scoped.catalog,
    normalizeMode: "strict",
    onError: (error) => noteRef.current({ kind: "error", text: `Render error: ${error.message}` }),
  });

  const runner = useMemo(() => createTurnRunner({
    scope,
    surfaceId,
    surface: runtime,
    createApp: () => createAppRef.current(),
    readConnection: () => readConnectionRef.current(),
    createAgent: (connection, hooks) => createSurfaceAgent({
      scope,
      scoped,
      connection,
      identityPaths: identityPathsOf(scope),
      ...hooks,
    }),
  }), [runtime, scope, scoped, surfaceId]);
  noteRef.current = runner.note;

  const state = useSyncExternalStore(runner.subscribe, runner.getState);

  useEffect(() => {
    if (connectionReady) void runner.open();
  }, [connectionReady, runner, state.generation]);

  const run = useCallback((name: string, args: Record<string, unknown>, runOptions?: RunOptions) => {
    void runner.run(name, args, runOptions);
  }, [runner]);

  /**
   * The one verb a panel gets.
   *
   * It is `run`, so a pin click enters the Host exactly where a button click
   * does — same revalidation, same gate. `origin` defaults to `user-action`
   * because a panel only ever draws something the user is touching.
   */
  const panels = runner.app.panels.map((panel) => panel.render({
    tick: state.tick,
    busy: state.busy,
    run: (name, args, panelOptions = {}) => run(name, args, {
      origin: panelOptions.origin ?? "user-action",
      ...(panelOptions.userIntent ? { userIntent: panelOptions.userIntent } : {}),
    }),
    note: (text, kind = "user") => runner.note({ kind, text }),
  }));

  return {
    scope,
    app: runner.app,
    panels,
    runtime,
    log: state.log,
    dialogue: state.dialogue,
    busy: state.busy,
    drawn: state.drawn,
    connectionReady,
    tick: state.tick,
    note: runner.note,
    methodNamed: runner.methodNamed,
    ask: useCallback((text: string) => void runner.ask(text), [runner]),
    run,
    restart: runner.restart,
    /**
     * Routes a click by action name, with no per-action branches.
     *
     * An action's name is the capability the app runs next. The first live
     * generation failed here: the model picked its own sensible name, a
     * hard-coded branch never matched, and the click silently did nothing.
     * Looking the capability up by name removes the class of failure.
     */
    onAction: useCallback((action: UIAction) => {
      runner.note({ kind: "user", text: `${action.name} ← ${JSON.stringify(action.context)}` });
      // A click is a user action, and its timestamp is the submission nonce.
      // Only writes are gated on either, but both are true of every click.
      run(action.name, action.context, { origin: "user-action", nonce: action.timestamp });
    }, [run, runner]),
  };
}

/**
 * The composer: how anyone says anything to an app.
 *
 * This replaces the entry bar — one form per read capability, with a text
 * input per parameter — which was always a console rather than an app. It was
 * the honest shape while nothing turned a sentence into a call, and naming
 * `searchRestaurants` and typing `query` into a box is not what the thesis
 * claims an app is. Now the scope's read capabilities are the model's tools,
 * so the front door is a sentence and which capability answers it is the
 * model's problem, as it is in every other conversation.
 */
export function Composer({ runner }: { readonly runner: AppRunner }) {
  const [draft, setDraft] = useState("");
  return (
    <form
      className="app-composer"
      onSubmit={(event) => {
        event.preventDefault();
        const text = draft.trim();
        if (!text) return;
        setDraft("");
        runner.ask(text);
      }}
    >
      <input
        type="text"
        aria-label="Say something to this app"
        // Not the scope's intent: that is a paragraph written for a model and
        // it overflows the field. What the app is for belongs in the empty
        // state above, which has room for it.
        placeholder="Say what you want…"
        value={draft}
        disabled={runner.busy || !runner.connectionReady}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button type="submit" disabled={runner.busy || !runner.connectionReady || !draft.trim()}>
        {runner.busy ? "Working…" : "Send"}
      </button>
    </form>
  );
}

export interface AppRunnerViewProps {
  readonly runner: AppRunner;
  readonly title: string;
  /** Extra controls in the header. */
  readonly controls?: ReactNode;
  readonly onRestart: () => void;
  readonly surfaceTestId?: string;
  readonly logTestId?: string;
}

/**
 * One live surface with a composer beneath it — not a chat log of surfaces.
 *
 * A2UI's own model is per-turn full surface replacement, so keeping each
 * turn's interface in a scrollback would mean N surfaces, N resolvers and N
 * data models, with buttons on the old ones still clickable and pointing at
 * paths a later turn has overwritten. The transcript keeps what survives
 * replacement — the sentences — and the screen is always the current one.
 *
 * The generation toggle that used to sit in the header is gone with the entry
 * bar. It offered a mode in which the Host ran and nothing was drawn, which
 * was useful while hand-written turns existed to fall back on. There are
 * none, and an app with the model switched off is not a degraded app, it is a
 * blank page.
 */
export function AppRunnerView(props: AppRunnerViewProps) {
  const { runner, title, controls, onRestart } = props;
  const panels = runner.panels;
  return (
    <section className="spike">
      <header className="spike-head">
        <h2>{title}</h2>
        <div className="spike-controls">
          {controls}
          <button type="button" onClick={onRestart} disabled={runner.busy}>Start over</button>
        </div>
      </header>
      <div className={panels.length > 0 ? "spike-body spike-body-map" : "spike-body"}>
        {panels.map((panel, index) => <Fragment key={index}>{panel}</Fragment>)}
        <div className="spike-surface" data-testid={props.surfaceTestId ?? "surface"}>
          {runner.drawn
            ? <UIAgentSurface runtime={runner.runtime} onAction={runner.onAction} />
            : (
              // Reached in two cases now that the app draws its own opening:
              // before the connection arrives, and after an opening turn that
              // failed — in which case the log says what went wrong and this
              // should not also try to explain it.
              <p className="surface-empty">
                {runner.busy
                  ? "Opening…"
                  : runner.connectionReady
                    ? `Nothing drawn. ${runner.scope.intent}`
                    : "Sign in first: this app has no interface except the one a model writes each turn."}
              </p>
            )}
          <ol className="app-transcript" data-testid="app-transcript">
            {runner.dialogue.map((entry, index) => (
              <li key={index} className={`app-${entry.role}`}>{entry.text}</li>
            ))}
            {runner.busy && <li className="app-assistant app-pending">…</li>}
          </ol>
          <Composer runner={runner} />
        </div>
        <ol className="spike-log" data-testid={props.logTestId ?? "log"}>
          {runner.log.length === 0
            ? <li className="log-empty">Every call the Host serves is logged here, with exactly what the model was told.</li>
            : runner.log.map((entry, index) => (
              <li key={index} className={`log-${entry.kind}`}>{entry.text}</li>
            ))}
        </ol>
      </div>
    </section>
  );
}
