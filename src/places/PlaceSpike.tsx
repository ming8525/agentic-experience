import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { basicCatalog, UIAgentSurface, useUIRuntime, type UIAction } from "@agentic-ui-experience/ui-react";

import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { createScopedCatalog } from "../a2ui/scoped-catalog.js";
import { createSurfaceAgent, SurfaceGenerationError, type SurfaceAgent } from "../agent/surface-agent.js";
import type { ConnectionSettings } from "../agent/dialogue-safety.js";
import type { MethodSpec } from "../capability/contract.js";
import type { InvokeResult } from "../capability/host.js";
import { identityPathsOf } from "../scope/identity.js";
import { PLACE_SCOPE } from "../scope/place-scope.js";
import { createPlaceMapHost, type MapState, type PlaceMapHost } from "./place-map.js";
import { PlaceMapView } from "./PlaceMapView.js";
import {
  createPlaceSurface,
  PLACE_SURFACE_ID,
  turnFocused,
  turnPlaces,
  turnRouteSaved,
  turnSelection,
} from "../turns/place-turns.js";

/** Hand-written reference surfaces, keyed by the capability they follow. */
const FALLBACK_TURNS: Readonly<Record<string, readonly SpecA2UIMessage[]>> = {
  findPlaces: turnPlaces,
  focusPlace: turnFocused,
  describeSelection: turnSelection,
  saveRoute: turnRouteSaved,
};

const CATEGORIES = ["cafe", "park", "museum"] as const;

interface LogEntry {
  readonly kind: "host" | "user" | "error" | "agent";
  readonly text: string;
}

export interface PlaceSpikeProps {
  readonly readConnection: () => ConnectionSettings | null;
  readonly connectionReady: boolean;
}

/**
 * The place-finder walkthrough: a stateful client-side provider beside a
 * generated panel.
 *
 * Structurally the same as `FoodSpike` — one Host, one scope, hand-written
 * turns as the reference and generated turns from the same declarations — over
 * a provider that is a thing in the browser rather than a backend. Two
 * additions, and both are the point of the slice: the map renders itself from
 * the provider's state rather than from the surface, and a pin click enters
 * through `selectPlace` and then runs `describeSelection`, because the map owns
 * the selection and the data model only holds what a capability projected.
 */
export function PlaceSpike({ readConnection, connectionReady }: PlaceSpikeProps) {
  const hostRef = useRef<PlaceMapHost>(undefined);
  hostRef.current ??= createPlaceMapHost();
  const [log, setLog] = useState<LogEntry[]>([]);
  const [generate, setGenerate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mapState, setMapState] = useState<MapState>(() => hostRef.current!.state());

  const scoped = useMemo(() => createScopedCatalog({
    source: basicCatalog,
    id: PLACE_SCOPE.catalogId,
    componentNames: PLACE_SCOPE.componentNames,
    functionNames: PLACE_SCOPE.functionNames,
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
      scope: PLACE_SCOPE,
      scoped,
      connection,
      identityPaths: identityPathsOf(PLACE_SCOPE),
    });
    return agentRef.current;
  }, [scoped]);

  const playTurn = useCallback(async (
    method: MethodSpec,
    result: InvokeResult,
    userIntent: string,
  ) => {
    // The map redraws from the provider either way: a refusal still happened.
    setMapState(hostRef.current!.state());
    if (!result.ok) {
      note({ kind: "error", text: `The map refused ${method.name}: ${result.code} — ${result.message}` });
      return;
    }
    note({ kind: "host", text: `${method.name} → all the model received: ${JSON.stringify(result.agentSummary)}` });

    let components = FALLBACK_TURNS[method.name] ?? [];
    const connection = generate ? readConnection() : null;
    if (connection) {
      setBusy(true);
      try {
        const generated = await agentFor(connection).generate({
          userIntent,
          calledMethod: method,
          agentSummary: result.agentSummary,
          surfaceId: PLACE_SURFACE_ID,
        });
        components = generated.messages.filter((message) => !("createSurface" in message));
        note({ kind: "agent", text: `The model generated ${components.length} message(s)${generated.text ? `: ${generated.text}` : ""}` });
      } catch (error) {
        const detail = error instanceof SurfaceGenerationError && error.detail ? ` (${error.detail})` : "";
        note({ kind: "error", text: `Generation failed; falling back to the hand-written turn: ${(error as Error).message}${detail}` });
        components = FALLBACK_TURNS[method.name] ?? [];
      } finally {
        setBusy(false);
      }
    }
    runtime.ingest([...result.messages, ...components]);
  }, [agentFor, generate, note, readConnection, runtime]);

  const methodNamed = useCallback((name: string): MethodSpec | undefined =>
    hostRef.current!.methods.find((method) => method.name === name), []);

  const search = useCallback((category: string) => {
    const method = methodNamed("findPlaces")!;
    void playTurn(
      method,
      hostRef.current!.invoke(PLACE_SURFACE_ID, { method: method.name, args: { category }, origin: "agent" }),
      `Show me the ${category}s nearby`,
    );
  }, [methodNamed, playTurn]);

  const restart = useCallback(() => {
    hostRef.current = createPlaceMapHost();
    setLog([]);
    setMapState(hostRef.current.state());
    runtime.reset();
    runtime.ingest([createPlaceSurface]);
    search("cafe");
  }, [runtime, search]);

  useEffect(() => {
    restart();
    // Only on mount; `restart` is also the button handler and changes with mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * A pin click. Not an A2UI action, and not something the agent can do.
   *
   * The map takes the selection, then the app asks the capability that
   * projects it — which is the only way the surface or the model ever learns
   * what the user picked.
   */
  const onSelectPin = useCallback((placeId: string) => {
    const host = hostRef.current!;
    if (!host.selectPlace(placeId)) {
      note({ kind: "error", text: `The map has no pin ${placeId}.` });
      return;
    }
    note({ kind: "user", text: `selected ${placeId} on the map (not an A2UI action)` });
    const method = methodNamed("describeSelection");
    if (!method) {
      note({ kind: "error", text: "This app's scope does not include describeSelection." });
      return;
    }
    void playTurn(
      method,
      host.invoke(PLACE_SURFACE_ID, { method: method.name, args: {}, origin: "user-action" }),
      "Tell me about the place I just picked on the map",
    );
  }, [methodNamed, note, playTurn]);

  /** Routes a click by action name, with no per-action branches. */
  const onAction = useCallback((action: UIAction) => {
    const host = hostRef.current!;
    const method = methodNamed(action.name);
    if (!method) {
      note({ kind: "error", text: `The surface triggered ${action.name}, but this app has no such method.` });
      return;
    }
    note({ kind: "user", text: `${action.name} ← ${JSON.stringify(action.context)}` });
    void playTurn(
      method,
      host.invoke(PLACE_SURFACE_ID, {
        method: method.name,
        args: action.context,
        origin: "user-action",
        nonce: action.timestamp,
      }),
      method.description,
    );
  }, [methodNamed, note, playTurn]);

  return (
    <section className="spike">
      <header className="spike-head">
        <h2>Place-finder walkthrough</h2>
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
          {CATEGORIES.map((category) => (
            <button key={category} type="button" onClick={() => search(category)} disabled={busy}>
              {category}s
            </button>
          ))}
          <button type="button" onClick={restart} disabled={busy}>
            {busy ? "Generating…" : "Start over"}
          </button>
        </div>
      </header>
      <div className="spike-body spike-body-map">
        <PlaceMapView state={mapState} onSelect={onSelectPin} busy={busy} />
        <div className="spike-surface" data-testid="place-surface">
          <UIAgentSurface runtime={runtime} onAction={onAction} renderEmpty={() => <p>No surface yet.</p>} />
        </div>
        <ol className="spike-log" data-testid="place-log">
          {log.map((entry, index) => (
            <li key={index} className={`log-${entry.kind}`}>{entry.text}</li>
          ))}
        </ol>
      </div>
    </section>
  );
}
