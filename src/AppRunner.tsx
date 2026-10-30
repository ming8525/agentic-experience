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
 * because the two things a caller adds — a provider's own panel and its entry
 * controls — both need the runner's handle before they can be rendered, and a
 * render prop would mean reconstructing them on every log line.
 *
 * What stays with the caller: which capability starts the conversation, and
 * anything a provider does that is not a capability (the map's pin click).
 * Neither is derivable from a scope, which is the honest reason the generated
 * app needs the entry bar at the bottom of this file.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { basicCatalog, UIAgentSurface, useUIRuntime, type UIAction } from "@agentic-ui-experience/ui-react";
import { A2UI_PROTOCOL_VERSION, type SpecA2UIMessage } from "@agentic-ui-experience/ui-core";

import { createScopedCatalog } from "./a2ui/scoped-catalog.js";
import { createSurfaceAgent, SurfaceGenerationError, type SurfaceAgent } from "./agent/surface-agent.js";
import type { ConnectionSettings } from "./agent/dialogue-safety.js";
import type { MethodSpec } from "./capability/contract.js";
import type { InvokeResult } from "./capability/host.js";
import type { ScopedApp } from "./providers.js";
import type { AppScope } from "./scope/contract.js";
import { identityPathsOf } from "./scope/identity.js";

export interface LogEntry {
  readonly kind: "host" | "user" | "error" | "agent";
  readonly text: string;
}

/** Hand-written reference surfaces, keyed by the capability they follow. */
export type FallbackTurns = Readonly<Record<string, readonly SpecA2UIMessage[]>>;

export interface AppRunnerOptions {
  readonly scope: AppScope;
  readonly surfaceId: string;
  /** Built fresh on every restart, so no provider state survives one. */
  readonly createApp: () => ScopedApp;
  /**
   * The reference turns, where there are any. An app the builder just produced
   * has none, and a generation failure is then shown as an error rather than
   * silently replaced by something hand-written.
   */
  readonly fallbackTurns?: FallbackTurns;
  readonly readConnection: () => ConnectionSettings | null;
  readonly connectionReady: boolean;
}

export interface RunOptions {
  /** Defaults to `agent`; a click is a `user-action` and carries a nonce. */
  readonly origin?: "agent" | "user-action";
  readonly nonce?: string;
  /** What the user did, for the generating model. Defaults to the description. */
  readonly userIntent?: string;
}

export interface AppRunner {
  readonly scope: AppScope;
  readonly app: ScopedApp;
  readonly runtime: ReturnType<typeof useUIRuntime>;
  readonly log: readonly LogEntry[];
  readonly generate: boolean;
  setGenerate(on: boolean): void;
  readonly busy: boolean;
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
  /** Invokes a capability and plays the turn it produces. */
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
}

export function useAppRunner(options: AppRunnerOptions): AppRunner {
  const { scope, surfaceId, createApp, fallbackTurns, readConnection, connectionReady } = options;
  const appRef = useRef<ScopedApp>(undefined);
  appRef.current ??= createApp();
  const [log, setLog] = useState<LogEntry[]>([]);
  const [generate, setGenerate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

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

  const agentRef = useRef<SurfaceAgent>(undefined);
  const agentFor = useCallback((connection: ConnectionSettings): SurfaceAgent => {
    agentRef.current ??= createSurfaceAgent({
      scope,
      scoped,
      connection,
      identityPaths: identityPathsOf(scope),
    });
    return agentRef.current;
  }, [scope, scoped]);

  /**
   * Plays one turn: the Host's writes first, then the components.
   *
   * A node binds its dynamic props when it is created, so structure that
   * arrives ahead of its data renders blank and stays blank.
   */
  const playTurn = useCallback(async (
    method: MethodSpec,
    result: InvokeResult,
    userIntent: string,
  ) => {
    // A refusal still happened, so a provider panel redraws either way.
    setTick((value) => value + 1);
    if (!result.ok) {
      note({ kind: "error", text: `The Host refused ${method.name}: ${result.code} — ${result.message}` });
      return;
    }
    note({ kind: "host", text: `${method.name} → all the model received: ${JSON.stringify(result.agentSummary)}` });

    const fallback = fallbackTurns?.[method.name] ?? [];
    let components = fallback;
    const connection = generate ? readConnection() : null;
    if (connection) {
      setBusy(true);
      try {
        const generated = await agentFor(connection).generate({
          userIntent,
          calledMethod: method,
          agentSummary: result.agentSummary,
          surfaceId,
        });
        components = generated.messages.filter((message) => !("createSurface" in message));
        note({ kind: "agent", text: `The model generated ${components.length} message(s)${generated.text ? `: ${generated.text}` : ""}` });
      } catch (error) {
        const detail = error instanceof SurfaceGenerationError && error.detail ? ` (${error.detail})` : "";
        const message = `${(error as Error).message}${detail}`;
        // With no reference turn there is nothing to fall back to, and
        // pretending otherwise would hide the only failure this app is for.
        note({
          kind: "error",
          text: fallback.length > 0
            ? `Generation failed; falling back to the hand-written turn: ${message}`
            : `Generation failed, and this app has no hand-written turn to fall back to: ${message}`,
        });
        components = fallback;
      } finally {
        setBusy(false);
      }
    }
    runtime.ingest([...result.messages, ...components]);
  }, [agentFor, fallbackTurns, generate, note, readConnection, runtime, surfaceId]);

  const methodNamed = useCallback((name: string): MethodSpec | undefined =>
    appRef.current!.host.methods.find((method) => method.name === name), []);

  const run = useCallback((name: string, args: Record<string, unknown>, runOptions: RunOptions = {}) => {
    const method = methodNamed(name);
    if (!method) {
      note({ kind: "error", text: `${name} was triggered, but this app has no such capability.` });
      return;
    }
    const origin = runOptions.origin ?? "agent";
    void playTurn(
      method,
      appRef.current!.host.invoke(surfaceId, {
        method: name,
        args,
        origin,
        ...(runOptions.nonce ? { nonce: runOptions.nonce } : {}),
      }),
      runOptions.userIntent ?? method.description,
    );
  }, [methodNamed, note, playTurn, surfaceId]);

  const restart = useCallback(() => {
    appRef.current = createApp();
    setLog([]);
    setTick((value) => value + 1);
    runtime.reset();
    runtime.ingest([{
      version: A2UI_PROTOCOL_VERSION,
      createSurface: { surfaceId, catalogId: scope.catalogId },
    }]);
  }, [createApp, runtime, scope.catalogId, surfaceId]);

  return {
    scope,
    app: appRef.current!,
    runtime,
    log,
    generate,
    setGenerate,
    busy,
    connectionReady,
    tick,
    note,
    methodNamed,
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
 * How a conversation starts, for an app nobody wrote an opening turn for.
 *
 * A scope says what an app can do, not how its conversation begins, and the
 * two example apps answer that in hand-written code — `searchRestaurants`
 * with a query, `findPlaces` with a category. A generated app has no such
 * code, so the prototype offers the only thing derivable from the scope: a
 * button per read capability whose parameters are all strings, with an input
 * for each.
 *
 * Writes are excluded deliberately. A console button is a user action, so it
 * would satisfy the Host's confirmation gate while bypassing WYSIWYS entirely
 * — the user would be confirming something no surface ever showed them.
 * Everything after the entry call is driven by the generated surface's own
 * action names, which is the part that has to work.
 */
export function EntryCalls({ runner }: { readonly runner: AppRunner }) {
  const entries = runner.scope.methods.filter((method) =>
    method.effect === "read" && method.input.every((param) => param.type === "string"));
  const [args, setArgs] = useState<Record<string, Record<string, string>>>({});

  const valueOf = (method: string, param: string) => args[method]?.[param] ?? "";
  const set = (method: string, param: string, value: string) =>
    setArgs((current) => ({ ...current, [method]: { ...current[method], [param]: value } }));

  if (entries.length === 0) {
    return (
      <p className="entry-calls-empty">
        This app has no read capability that can be started from here, so its conversation has to begin
        somewhere else. Nothing in a scope says where.
      </p>
    );
  }

  return (
    <div className="entry-calls">
      {entries.map((method) => (
        <form
          key={method.name}
          onSubmit={(event) => {
            event.preventDefault();
            const given = Object.fromEntries(method.input
              .map((param) => [param.name, valueOf(method.name, param.name).trim()])
              .filter(([, value]) => value !== ""));
            runner.run(method.name, given, { userIntent: `Start with ${method.name}` });
          }}
        >
          {method.input.map((param) => (
            <input
              key={param.name}
              type="text"
              aria-label={`${method.name} ${param.name}`}
              placeholder={param.name}
              value={valueOf(method.name, param.name)}
              onChange={(event) => set(method.name, param.name, event.target.value)}
            />
          ))}
          <button type="submit" disabled={runner.busy}>{method.name}</button>
        </form>
      ))}
    </div>
  );
}

export interface AppRunnerViewProps {
  readonly runner: AppRunner;
  readonly title: string;
  /** Extra controls in the header, e.g. a provider's entry calls. */
  readonly controls?: ReactNode;
  /** A provider's own rendering, beside the generated surface. */
  readonly panel?: ReactNode;
  readonly onRestart: () => void;
  readonly surfaceTestId?: string;
  readonly logTestId?: string;
}

export function AppRunnerView(props: AppRunnerViewProps) {
  const { runner, title, controls, panel, onRestart } = props;
  return (
    <section className="spike">
      <header className="spike-head">
        <h2>{title}</h2>
        <div className="spike-controls">
          <label>
            <input
              type="checkbox"
              checked={runner.generate}
              disabled={!runner.connectionReady}
              onChange={(event) => runner.setGenerate(event.target.checked)}
            />
            {runner.connectionReady
              ? "Generate the interface with the model"
              : "Generate the interface with the model (sign in first)"}
          </label>
          {controls}
          <button type="button" onClick={onRestart} disabled={runner.busy}>
            {runner.busy ? "Generating…" : "Start over"}
          </button>
        </div>
      </header>
      <div className={panel ? "spike-body spike-body-map" : "spike-body"}>
        {panel}
        <div className="spike-surface" data-testid={props.surfaceTestId ?? "surface"}>
          <UIAgentSurface
            runtime={runner.runtime}
            onAction={runner.onAction}
            renderEmpty={() => <p>No surface yet.</p>}
          />
        </div>
        <ol className="spike-log" data-testid={props.logTestId ?? "log"}>
          {runner.log.map((entry, index) => (
            <li key={index} className={`log-${entry.kind}`}>{entry.text}</li>
          ))}
        </ol>
      </div>
    </section>
  );
}
