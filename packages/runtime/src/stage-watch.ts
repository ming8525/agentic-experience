/**
 * The stage a page runs now, for whoever watches in development (`apps/app/src/dev/map-state.ts`): its map, its session
 * and its workspace, so an evaluation can read the map's state, which the page does not show whole (a layer's filter),
 * and ask the map's own services. Reported only while someone listens, as the model's usage is
 * (`core/model/model-usage.ts`): the app listens in development alone, so the production build keeps nothing.
 */

import type { OpenedMap } from "@agentic-workspace/map/arcgis/arcgis-port.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import type { Workspace } from "./ui/workspace.js";

export interface StageSeen {
  readonly opened: OpenedMap;
  readonly session: MapSession;
  readonly workspace: Pick<Workspace<unknown>, "getState">;
}

const listeners = new Set<(stage: StageSeen | null) => void>();
let current: StageSeen | null = null;

/** Calls `listener` with the stage now, then each time another starts or this one ends, until the returned function is called. */
export function watchStage(listener: (stage: StageSeen | null) => void): () => void {
  listeners.add(listener);
  listener(current);
  return () => { listeners.delete(listener); };
}

/** A stage started; the returned function says it ended, unless another has started since. */
export function reportStage(stage: StageSeen): () => void {
  if (listeners.size === 0) return () => undefined;
  const tell = (next: StageSeen | null) => {
    current = next;
    for (const listener of listeners) {
      try { listener(next); } catch { /* A listener never fails a stage. */ }
    }
  };
  tell(stage);
  return () => { if (current === stage) tell(null); };
}
