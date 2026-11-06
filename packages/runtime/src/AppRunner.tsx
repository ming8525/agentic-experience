/**
 * Running an app, for any scope.
 *
 * The two example spikes were near-identical by design — the same Host, the
 * same scoped catalog, the same two modes — and a third copy for an app the
 * builder produced would be the business-specific branching `AGENTS.md` warns
 * about, in the one file that must not know what app it is running. So the
 * machinery lives here once: the host lifecycle, the narrowed catalog, the
 * runtime, the two modes, and the rule that a click is routed by its action
 * name with no per-action branches.
 *
 * It is a hook plus a view rather than one component with render props,
 * because the entry controls need the runner's handle before they can be
 * rendered, and a render prop would mean reconstructing them on every log line.
 *
 * Nothing a provider does is wired here, the map included: a provider that has
 * something on screen contributes a `ProviderPanel`, and this file draws the
 * ones the scope's providers gave it without knowing what any of them are.
 *
 * What is still not derivable from a scope is how a conversation *starts*,
 * which is the honest reason for the entry bar at the bottom of this file.
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { basicCatalog, UIAgentSurface, useUIRuntime, type UIAction } from "@agentic-ui-experience/ui-react";
import { A2UI_PROTOCOL_VERSION, type SpecA2UIMessage } from "@agentic-ui-experience/ui-core";

import { createScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import { createSurfaceAgent, SurfaceGenerationError, type SurfaceAgent } from "./agent/surface-agent.js";
import type { DialogueMessage } from "./agent/surface-prompt.js";
import { describeWorkspace, readWorkspace, workspacePathsOf } from "./agent/workspace.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { MethodSpec } from "@agentic-workspace/core/capability/contract.js";
import type { ScopedApp } from "@agentic-workspace/web/capability/provider-set.js";
import type { AppScope } from "@agentic-workspace/core/scope/contract.js";
import { identityPathsOf } from "@agentic-workspace/core/scope/identity.js";

export interface LogEntry {
  readonly kind: "host" | "user" | "error" | "agent";
  readonly text: string;
}

export interface AppRunnerOptions {
  readonly scope: AppScope;
  readonly surfaceId: string;
  /** Built fresh on every restart, so no provider state survives one. */
  readonly createApp: () => ScopedApp;
  readonly readConnection: () => ConnectionSettings | null;
  readonly connectionReady: boolean;
}

export interface RunOptions {
  /** Defaults to `user-action`: `run` is the path a click and a pin take. */
  readonly origin?: "agent" | "user-action";
  readonly nonce?: string;
  /** What the user did, for the generating model. Defaults to the description. */
  readonly userIntent?: string;
}

/** The data-model paths a set of Host messages wrote. */
function writtenPathsOf(messages: readonly SpecA2UIMessage[]): readonly string[] {
  return messages.flatMap((message) =>
    ("updateDataModel" in message ? [message.updateDataModel.path ?? "/"] : []));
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
  /**
   * Bumped after every turn, including a refused one.
   *
   * A provider panel draws from the provider's own state, which is not React
   * state and cannot be depended on; this is what tells it to read again.
   */
  readonly tick: number;
  note(entry: LogEntry): void;
  methodNamed(name: string): MethodSpec | undefined;
  /**
   * Says something to the app.
   *
   * The model decides which capabilities answer it, calls them through the
   * Host, and draws the result. This is the front door the entry bar used to
   * stand in for.
   */
  ask(text: string): void;
  /**
   * Runs a capability the user already chose, then plays the turn.
   *
   * A click and a pin take this path: the action name and its context came
   * from something the user touched, so routing them back through the model
   * to be re-decided would be slower and would lose the gating.
   */
  run(name: string, args: Record<string, unknown>, options?: RunOptions): void;
  /**
   * Throws away the app and its surface and opens a fresh one.
   *
   * Synchronous, so a caller's first `run` right after it reaches the new app:
   * which capability starts the conversation is the caller's to decide, and
   * nothing in a scope says.
   */
  restart(): void;
  onAction(action: UIAction): void;
  /** What the scope's providers want drawn beside the surface. */
  readonly panels: readonly ReactNode[];
}

export function useAppRunner(options: AppRunnerOptions): AppRunner {
  const { scope, surfaceId, createApp, readConnection, connectionReady } = options;
  const appRef = useRef<ScopedApp>(undefined);
  appRef.current ??= createApp();
  const [log, setLog] = useState<LogEntry[]>([]);
  /**
   * The conversation, as sentences.
   *
   * Tool results are deliberately absent: they are large, they go stale the
   * moment the user edits a draft, and resending them would grow a context
   * without bound. What the model gets instead is this plus a snapshot of the
   * data model — see `agent/workspace.ts`.
   */
  const [dialogue, setDialogue] = useState<readonly DialogueMessage[]>([]);
  // Read inside a turn that is already running, where the state value is stale.
  const dialogueRef = useRef(dialogue);
  dialogueRef.current = dialogue;
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  /**
   * Whether any components have been drawn into the surface yet.
   *
   * `UIAgentSurface`'s own `renderEmpty` answers a different question — it
   * fires only when there is no *surface*, and the surface is created the
   * moment the app opens. A surface with no root is the renderer's problem to
   * describe, and it describes it as `[Loading root...]`, which is both
   * untrue (nothing is loading) and addressed to whoever is debugging A2UI.
   * So the empty app says what is actually the case, in its own words.
   */
  const [drawn, setDrawn] = useState(false);

  // The subset is both what the renderer validates against and what the prompt
  // describes, so a model cannot be told one thing and judged by another.
  const scoped = useMemo(() => createScopedCatalog({
    source: basicCatalog,
    id: scope.catalogId,
    componentNames: scope.componentNames,
    functionNames: scope.functionNames,
  }), [scope]);

  const note = useCallback((entry: LogEntry) => setLog((entries) => [...entries, entry]), []);

  const runtime = useUIRuntime({
    catalog: scoped.catalog,
    normalizeMode: "strict",
    onError: (error) => note({ kind: "error", text: `Render error: ${error.message}` }),
  });

  const methodNamed = useCallback((name: string): MethodSpec | undefined =>
    appRef.current!.host.methods.find((method) => method.name === name), []);

  /** Reads this surface's data model, for the between-turns snapshot. */
  const readDataModel = useCallback((path: string): unknown => {
    const surface = runtime.getState().surfaces.find((entry) => entry.id === surfaceId);
    try {
      return surface?.dataModel.get(path);
    } catch {
      // An unpopulated path is not an error here; it is the common case.
      return undefined;
    }
  }, [runtime, surfaceId]);

  /**
   * The Host writes this turn produced, awaiting ingestion.
   *
   * A capability the model calls runs *during* the agent loop, so its writes
   * arrive before the components that will bind to them. They are held rather
   * than ingested on arrival for the ordering rule: the Host's data first,
   * then the components, in one transaction, because a node binds its dynamic
   * props when it is created and structure that arrives ahead of its data
   * renders blank and stays blank.
   */
  const pendingWrites = useRef<SpecA2UIMessage[]>([]);

  const agentRef = useRef<SurfaceAgent>(undefined);
  const agentFor = useCallback((connection: ConnectionSettings): SurfaceAgent => {
    agentRef.current ??= createSurfaceAgent({
      scope,
      scoped,
      connection,
      identityPaths: identityPathsOf(scope),
      /**
       * The model's own calls go through the same Host, at the same door, as
       * a click. `origin: "agent"` is the truth about where this one came
       * from, and the gate is what decides what that permits.
       */
      invoke: (name, args) => appRef.current!.host.invoke(surfaceId, { method: name, args, origin: "agent" }),
      onCalled: (method, messages) => {
        pendingWrites.current.push(...messages);
        note({ kind: "host", text: `${method.name} ran (the model asked for it)` });
        setTick((value) => value + 1);
      },
    });
    return agentRef.current;
  }, [note, scope, scoped, surfaceId]);

  /**
   * One turn, whether it started as a sentence or as a click.
   *
   * `ran` is the click case: the button already names the method and the
   * arguments and it is a user action, so the app runs it directly instead of
   * asking the model to re-decide something the user already decided.
   */
  const playTurn = useCallback(async (
    userIntent: string,
    options: {
      readonly ran?: { readonly method: MethodSpec; readonly messages: readonly SpecA2UIMessage[] };
      /** The app opening. Nothing is recorded as said, because nobody said it. */
      readonly opening?: boolean;
    } = {},
  ) => {
    const { ran, opening } = options;
    const connection = readConnection();
    if (!connection) {
      note({ kind: "error", text: "There is no model connection, and this app has no interface except the one a model writes." });
      return;
    }
    const snapshot = readWorkspace(
      { get: readDataModel },
      workspacePathsOf(appRef.current!.host.methods),
    );
    pendingWrites.current = [...(ran?.messages ?? [])];
    if (!opening) setDialogue((entries) => [...entries, { role: "user", text: userIntent }]);
    setBusy(true);
    try {
      const turn = await agentFor(connection).generate({
        userIntent,
        history: dialogueRef.current,
        workspace: describeWorkspace(snapshot),
        ...(ran ? { ran: { method: ran.method, written: writtenPathsOf(ran.messages) } } : {}),
        ...(opening ? { opening: true } : {}),
        surfaceId,
      });
      const components = turn.messages.filter((message) => !("createSurface" in message));
      // One transaction: every Host write this turn made, then the surface.
      runtime.ingest([...pendingWrites.current, ...components]);
      if (components.length > 0) setDrawn(true);
      if (turn.text) setDialogue((entries) => [...entries, { role: "assistant", text: turn.text }]);
      // Three outcomes, and they are the first thing to look at when a turn
      // does not do what was expected, so each is said in its own words
      // rather than one of them standing in for the others.
      note({
        kind: "agent",
        text: turn.called.length > 0
          ? `Ran ${turn.called.join(" → ")}, then drew ${components.length} message(s).`
          : components.length > 0
            ? `Drew ${components.length} message(s) without running anything.`
            : "Answered in words; nothing ran and nothing was redrawn.",
      });
    } catch (error) {
      const detail = error instanceof SurfaceGenerationError && error.detail ? ` (${error.detail})` : "";
      // There is nothing to fall back to and there should not be. Every app
      // here came out of a builder conversation a minute ago, so a hidden
      // hand-written turn would be the one thing that could make a broken
      // generation look like a working app. The Host's writes are still
      // ingested: they happened, and a screen that denies them is worse.
      runtime.ingest(pendingWrites.current);
      note({ kind: "error", text: `The turn failed: ${(error as Error).message}${detail}` });
    } finally {
      pendingWrites.current = [];
      setTick((value) => value + 1);
      setBusy(false);
    }
  }, [agentFor, note, readConnection, readDataModel, runtime, surfaceId]);

  const ask = useCallback((text: string) => {
    void playTurn(text);
  }, [playTurn]);

  const run = useCallback((name: string, args: Record<string, unknown>, runOptions: RunOptions = {}) => {
    const method = methodNamed(name);
    if (!method) {
      note({ kind: "error", text: `${name} was triggered, but this app has no such capability.` });
      return;
    }
    const result = appRef.current!.host.invoke(surfaceId, {
      method: name,
      args,
      origin: runOptions.origin ?? "user-action",
      ...(runOptions.nonce ? { nonce: runOptions.nonce } : {}),
    });
    if (!result.ok) {
      setTick((value) => value + 1);
      note({ kind: "error", text: `The Host refused ${method.name}: ${result.code} — ${result.message}` });
      return;
    }
    void playTurn(runOptions.userIntent ?? method.description,
      { ran: { method, messages: result.messages } });
  }, [methodNamed, note, playTurn, surfaceId]);

  const restart = useCallback(() => {
    appRef.current = createApp();
    setLog([]);
    setDialogue([]);
    setDrawn(false);
    setTick((value) => value + 1);
    pendingWrites.current = [];
    openedRef.current = false;
    runtime.reset();
    runtime.ingest([{
      version: A2UI_PROTOCOL_VERSION,
      createSurface: { surfaceId, catalogId: scope.catalogId },
    }]);
  }, [createApp, runtime, scope.catalogId, surfaceId]);

  /**
   * The opening turn: the app introducing itself, generated from its scope.
   *
   * It waits for a connection rather than firing on mount, because a preview
   * frame's authorization arrives by `postMessage` a tick after the page
   * does, and a standalone app has none until the user signs in. The ref is
   * what keeps it to one turn — including under StrictMode, which mounts,
   * unmounts and remounts while refs survive.
   *
   * Without it a freshly opened app was a blank page with a text box, and
   * nothing obliged the first turn to draw: the rule is that only a turn
   * which moved the data model owes a redraw, which is right in the middle of
   * a conversation and wrong at the start of one, where there is no screen to
   * leave as it is. That is exactly how it failed — the first thing typed was
   * answered in words and the app still looked broken.
   */
  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current || !connectionReady || !readConnection()) return;
    openedRef.current = true;
    void playTurn("the app opening", { opening: true });
  }, [connectionReady, playTurn, readConnection]);

  /**
   * The one verb a panel gets.
   *
   * It is `run`, so a pin click enters the Host exactly where a button click
   * does — same revalidation, same gate. `origin` defaults to `user-action`
   * because a panel only ever draws something the user is touching.
   */
  const panels = appRef.current!.panels.map((panel) => panel.render({
    tick,
    busy,
    run: (name, args, panelOptions = {}) => run(name, args, {
      origin: panelOptions.origin ?? "user-action",
      ...(panelOptions.userIntent ? { userIntent: panelOptions.userIntent } : {}),
    }),
    note: (text, kind = "user") => note({ kind, text }),
  }));

  return {
    scope,
    app: appRef.current!,
    panels,
    runtime,
    log,
    dialogue,
    busy,
    drawn,
    connectionReady,
    tick,
    note,
    methodNamed,
    ask,
    run,
    restart,
    /**
     * Routes a click by action name, with no per-action branches.
     *
     * An action's name is the capability the app runs next. The first live
     * generation failed here: the model picked its own sensible name, a
     * hard-coded branch never matched, and the click silently did nothing.
     * Looking the capability up by name removes the class of failure.
     */
    onAction: useCallback((action: UIAction) => {
      note({ kind: "user", text: `${action.name} ← ${JSON.stringify(action.context)}` });
      // A click is a user action, and its timestamp is the submission nonce.
      // Only writes are gated on either, but both are true of every click.
      run(action.name, action.context, {
        origin: "user-action",
        nonce: action.timestamp,
      });
    }, [note, run]),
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
