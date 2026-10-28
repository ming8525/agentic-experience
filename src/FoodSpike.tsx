import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { basicCatalog, UIAgentSurface, useUIRuntime, type UIAction } from "@agentic-ui-experience/ui-react";

import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { createScopedCatalog } from "./a2ui/scoped-catalog.js";
import { createSurfaceAgent, SurfaceGenerationError, type SurfaceAgent } from "./agent/surface-agent.js";
import type { ConnectionSettings } from "./agent/dialogue-safety.js";
import { FOOD_SCOPE, identityPathsOf } from "./scope/food-scope.js";
import type { MethodSpec } from "./capability/contract.js";
import { createFoodHost, type FoodHost, type InvokeResult } from "./service/food-service.js";
import {
  createFoodSurface,
  FOOD_SURFACE_ID,
  turnMenu,
  turnOrderConfirmed,
  turnRestaurantList,
} from "./turns/food-turns.js";

/** Hand-written reference surfaces, keyed by the method they follow. */
const FALLBACK_TURNS: Readonly<Record<string, readonly SpecA2UIMessage[]>> = {
  searchRestaurants: turnRestaurantList,
  getMenu: turnMenu,
  createOrder: turnOrderConfirmed,
};

interface LogEntry {
  readonly kind: "host" | "user" | "error" | "agent";
  readonly text: string;
}

export interface FoodSpikeProps {
  /** Null until the user has logged in; the hand-written turns run regardless. */
  readonly readConnection: () => ConnectionSettings | null;
  readonly connectionReady: boolean;
}

/**
 * The food-ordering walkthrough.
 *
 * Two modes over one Host and one scope. The hand-written turns are the
 * reference: they define what a correct surface looks like for each step. The
 * generated mode asks a model for the same surface from the same scope, and
 * everything downstream — catalog validation, the app's own rules, the Host —
 * is identical, so a difference in outcome is a difference in the prompt.
 */
export function FoodSpike({ readConnection, connectionReady }: FoodSpikeProps) {
  const hostRef = useRef<FoodHost>(undefined);
  hostRef.current ??= createFoodHost();
  const [log, setLog] = useState<LogEntry[]>([]);
  const [generate, setGenerate] = useState(false);
  const [busy, setBusy] = useState(false);

  // The subset is both what the renderer validates against and what the prompt
  // describes, so a model cannot be told one thing and judged by another.
  const scoped = useMemo(() => createScopedCatalog({
    source: basicCatalog,
    id: FOOD_SCOPE.catalogId,
    componentNames: FOOD_SCOPE.componentNames,
    functionNames: FOOD_SCOPE.functionNames,
  }), []);

  const runtime = useUIRuntime({
    catalog: scoped.catalog,
    normalizeMode: "strict",
    onError: (error) => note({ kind: "error", text: `Render error: ${error.message}` }),
  });

  const note = useCallback((entry: LogEntry) => setLog((entries) => [...entries, entry]), []);

  const agentRef = useRef<SurfaceAgent>(undefined);
  const agentFor = useCallback((connection: ConnectionSettings): SurfaceAgent => {
    agentRef.current ??= createSurfaceAgent({
      scope: FOOD_SCOPE,
      scoped,
      connection,
      identityPaths: identityPathsOf(FOOD_SCOPE),
    });
    return agentRef.current;
  }, [scoped]);

  /**
   * Plays one turn: the Host's writes first, then the components.
   *
   * A node binds its dynamic props when it is created, so structure that
   * arrives ahead of its data renders blank and stays blank.
   */
  const playTurn = useCallback(async (
    method: MethodSpec,
    result: InvokeResult,
    fallback: readonly SpecA2UIMessage[],
    userIntent: string,
  ) => {
    if (!result.ok) {
      note({ kind: "error", text: `The Host refused ${method.name}: ${result.code} — ${result.message}` });
      return;
    }
    note({ kind: "host", text: `${method.name} → all the model received: ${JSON.stringify(result.agentSummary)}` });

    let components = fallback;
    const connection = generate ? readConnection() : null;
    if (connection) {
      setBusy(true);
      try {
        const generated = await agentFor(connection).generate({
          userIntent,
          calledMethod: method,
          agentSummary: result.agentSummary,
          surfaceId: FOOD_SURFACE_ID,
        });
        components = generated.messages.filter((message) => !("createSurface" in message));
        note({ kind: "agent", text: `The model generated ${components.length} message(s)${generated.text ? `: ${generated.text}` : ""}` });
      } catch (error) {
        const detail = error instanceof SurfaceGenerationError && error.detail ? ` (${error.detail})` : "";
        note({ kind: "error", text: `Generation failed; falling back to the hand-written turn: ${(error as Error).message}${detail}` });
      } finally {
        setBusy(false);
      }
    }
    runtime.ingest([...result.messages, ...components]);
  }, [agentFor, generate, note, readConnection, runtime]);

  const restart = useCallback(() => {
    const host = createFoodHost();
    hostRef.current = host;
    setLog([]);
    runtime.reset();
    runtime.ingest([createFoodSurface]);
    const entry = host.methods.find((method) => method.name === "searchRestaurants")!;
    void playTurn(
      entry,
      host.invoke(FOOD_SURFACE_ID, { method: entry.name, args: { query: "Sichuan" }, origin: "agent" }),
      FALLBACK_TURNS[entry.name]!,
      "Find Sichuan places nearby",
    );
  }, [playTurn, runtime]);

  useEffect(() => {
    restart();
    // Only on mount; `restart` is also the button handler and changes with mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Routes a click by action name, with no per-action branches.
   *
   * An action's name is the method the app runs next. The first live
   * generation failed here: the model picked its own sensible name, the
   * hard-coded `viewMenu` branch never matched, and the click silently did
   * nothing. Looking the method up by name removes the class of failure and
   * leaves nothing business-specific in this handler.
   */
  const onAction = useCallback((action: UIAction) => {
    const host = hostRef.current!;
    const method = host.methods.find((entry) => entry.name === action.name);
    if (!method) {
      note({ kind: "error", text: `The surface triggered ${action.name}, but this app has no such method.` });
      return;
    }
    note({ kind: "user", text: `${action.name} ← ${JSON.stringify(action.context)}` });
    void playTurn(
      method,
      // A click is a user action, and its timestamp is the submission nonce.
      // Only writes are gated on either, but both are true of every click.
      host.invoke(FOOD_SURFACE_ID, {
        method: method.name,
        args: action.context,
        origin: "user-action",
        nonce: action.timestamp,
      }),
      FALLBACK_TURNS[method.name] ?? [],
      method.description,
    );
  }, [note, playTurn]);

  return (
    <section className="spike">
      <header className="spike-head">
        <h2>Food-ordering walkthrough</h2>
        <div className="spike-controls">
          <label>
            <input
              type="checkbox"
              checked={generate}
              disabled={!connectionReady}
              onChange={(event) => setGenerate(event.target.checked)}
            />
            {connectionReady ? "Generate the interface with the model" : "Generate the interface with the model (sign in first)"}
          </label>
          <button type="button" onClick={restart} disabled={busy}>
            {busy ? "Generating…" : "Start over"}
          </button>
        </div>
      </header>
      <div className="spike-body">
        <div className="spike-surface" data-testid="surface">
          <UIAgentSurface runtime={runtime} onAction={onAction} renderEmpty={() => <p>No surface yet.</p>} />
        </div>
        <ol className="spike-log" data-testid="log">
          {log.map((entry, index) => (
            <li key={index} className={`log-${entry.kind}`}>{entry.text}</li>
          ))}
        </ol>
      </div>
    </section>
  );
}
