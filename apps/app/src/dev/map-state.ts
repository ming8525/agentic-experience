/**
 * Dev only: the open map's state, and a REST query on its layers, for an evaluation to grade against
 * (`e2e/tests/live-tasks.spec.ts`).
 *
 * `window.mapState()` is what the page does not show whole: each layer's filter this conversation set and whether it is
 * shown, the selection, the open panels and what each shows, and the session's results with their rows. No credential
 * and no address: layers by id and title. Null while no map runs.
 *
 * `window.restQuery(layer, parameters)` asks one of the open map's layers, by id or title, through the SDK's requests
 * and their rules for the credential (`map/src/arcgis/rest-query.ts`); anything else is refused.
 */

import { restQuery, type RestParameters } from "@agentic-workspace/map/arcgis/rest-query.js";
import { watchStage, type StageSeen } from "@agentic-workspace/runtime/stage-watch.js";

function read({ opened, session, workspace }: StageSeen) {
  const { port } = opened;
  return {
    map: opened.title,
    layers: port.layers.map((layer) => {
      const filter = port.filterOf(layer.id);
      return { id: layer.id, title: layer.title, shown: port.isVisible(layer.id), filter: filter?.where ?? null, filterHasPlace: filter?.spatial !== undefined };
    }),
    selection: session.selection().map(({ layerId, objectIds }) => ({ layerId, objectIds: [...objectIds] })),
    panels: workspace.getState().panels.map(({ key, title, shows, saved, note }) => ({ key, title, shows: [...shows], ...(saved ? { saved } : {}), ...(note ? { note } : {}) })),
    // With the other readings its reply named (`Counted.notCounted`, `otherFields`), for the eval to count.
    results: session.results.list().map(({ id, layerId, description, kind, total, columns, rows, counted }) => ({
      id, layerId, description, kind, total, columns: [...columns], rows: [...rows],
      notCounted: counted?.notCounted?.length ?? 0, otherFields: counted?.otherFields?.length ?? 0,
    })),
  };
}

export function installMapState(): void {
  let stage: StageSeen | null = null;
  watchStage((next) => { stage = next; });
  Object.assign(window, {
    mapState: () => (stage ? read(stage) : null),
    restQuery: (layer: string, parameters: RestParameters) => (stage ? restQuery(stage.opened, layer, parameters) : Promise.reject(new Error("No map is open."))),
  });
}
