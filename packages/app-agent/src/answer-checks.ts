/**
 * What a surface is held to before anything draws it, whoever sent it: a
 * turn's `send_ui`, or a surface made again as it opens
 * (`surface-kernel.ts`). Kept apart from the agent, so an app opens its
 * panels without loading the model's code.
 */

import type { ComponentApi } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage, type SendUi } from "@agentic-workspace/a2ui/express.js";
import { filterApi } from "@agentic-workspace/a2ui/filter.js";
import { componentsOf, eventNames } from "@agentic-workspace/a2ui/tree.js";
import type { ResultStore } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import type { Watch } from "@agentic-workspace/definition/app-definition.js";
import { knownActions, popupActions } from "./actions.js";
import type { AnswerCatalog } from "./answer-catalog.js";
import { arcadeCheck, compileArcade } from "./arcade-check.js";
import { filterOptionChecks, withFilterActions } from "./filter-control.js";
import { withFieldFormats } from "./field-formats.js";
import { withNoRows } from "./no-rows.js";
import { rowCheckChecks, withRowChecks } from "./row-check.js";
import { inputChecks } from "./surface-inputs.js";
import { boundResults, resultBindingChecks } from "./result-bindings.js";
import { addressChecks, withPictures } from "./addresses.js";

/** The send tool's compiler, with every check a map app's surface is held to. */
export function answerSendUi(catalog: AnswerCatalog<ComponentApi>, session: Pick<MapSession, "results" | "port">): SendUi {
  const store = session.results;
  return createSendUi(catalog.catalog, {
    macros: catalog.macros,
    writes: catalog.writes,
    checks: [
      ...resultBindingChecks(store, catalog, session.port.layers), ...catalog.checks, ...addressChecks(store, catalog.catalog.componentRefMap, session.port.layers), filterOptionChecks(store), rowCheckChecks(store, catalog.catalog.componentRefMap), inputChecks(store), knownActions, popupActions(session.port.layers),
      arcadeCheck(store, catalog, catalog.arcade),
    ],
    prepare: (messages) => compileArcade(messages, catalog.arcade),
    // What a filter's and a row's checkbox's clicks do, what the checkbox shows, what stands for no rows, and how a value
    // is drawn, and whose a row's picture is, are the app's.
    complete: (messages) => withPictures(withFieldFormats(
      withNoRows(withRowChecks(withFilterActions(messages, store), store, catalog.catalog.componentRefMap), catalog.catalog.componentRefMap), store, catalog.catalog.componentRefMap,
    ), store, catalog.catalog.componentRefMap),
  });
}

/**
 * Why a surface cannot be asked again on what it watches, or undefined when it can: it would show nothing the change changes.
 * `field` is what the model wrote it as. `kept`: said instead of leaving `field` out, where the model cannot.
 */
export function watchProblem(
  watch: readonly Watch[] | undefined, messages: readonly AgentToRendererMessage[], store: ResultStore, field = "place.watch",
  kept?: string,
): string | undefined {
  const bound = boundResults(messages).map((id) => store.get(id));
  const fixed = watch?.includes("layerFilter") ? bound.filter((result) => result && result.layerFilter === undefined) : [];
  if (fixed.length > 0) {
    return `${field}: ${fixed.map((result) => result!.id).join(", ")} ran ignoring the layer's filter, so a new filter cannot`
      + ` ask it again. Bind results queried inside the layer's filter${kept ? `. ${kept}` : `, or leave ${field} out.`}`;
  }
  // Its own click would ask it again, and it would show only what was chosen.
  const components = componentsOf(messages);
  if (watch?.includes("layerFilter")
    && (eventNames(components).includes("setLayerFilter") || components.some((component) => component.component === filterApi.name))) {
    return `${field}: the surface sets a layer's filter`
      + ", so a panel asked again on the filter would be asked again"
      + " on its own click and show only what was chosen. "
      + (kept ? `Leave out what sets the filter. ${kept}` : 'Leave "layerFilter" out: the panel marks what the filter is set to.');
  }
  const still = watch?.includes("view") ? bound.filter((result) => result && !result.view) : [];
  if (still.length > 0) {
    return `${field}: ${still.map((result) => result!.id).join(", ")} did not run inside the view (spatial view), so moving the view`
      + ` cannot change it. Query with spatial {"view": true} for a panel that watches the view${kept ? `. ${kept}` : ', or leave "view" out.'}`;
  }
  const unselected = watch?.includes("selection") ? bound.filter((result) => result && !result.selection) : [];
  if (unselected.length > 0) {
    return `${field}: ${unselected.map((result) => result!.id).join(", ")} did not run on the map's selection, so selecting cannot change it.`
      + ` Query with selection: true, or spatial {"selection": "<layer>"}, for a panel that watches the selection${kept ? `. ${kept}` : ', or leave "selection" out.'}`;
  }
  return undefined;
}
