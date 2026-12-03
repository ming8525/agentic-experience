/**
 * What a surface is held to before anything draws it, whoever sent it: a
 * turn's `send_ui`, or a surface made again as it opens
 * (`surface-kernel.ts`). Kept apart from the agent, so an app opens its
 * panels without loading the model's code.
 */

import type { ComponentApi } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage, type SendUi } from "@agentic-workspace/a2ui/express.js";
import { checkApi } from "@agentic-workspace/a2ui/check.js";
import { filterApi } from "@agentic-workspace/a2ui/filter.js";
import { componentsOf, eventNames } from "@agentic-workspace/a2ui/tree.js";
import type { ResultStore } from "@agentic-workspace/map/results.js";
import type { Watch } from "@agentic-workspace/definition/app-definition.js";
import { knownActions } from "./actions.js";
import type { AnswerCatalog } from "./answer-catalog.js";
import { arcadeCheck, compileArcade } from "./arcade-check.js";
import { filterOptionChecks, withFilterActions } from "./filter-control.js";
import { rowCheckChecks, withRowChecks } from "./row-check.js";
import { boundResults, resultBindingChecks } from "./result-bindings.js";

/** The send tool's compiler, with every check a map app's surface is held to. */
export function answerSendUi(catalog: AnswerCatalog<ComponentApi>, store: ResultStore): SendUi {
  return createSendUi(catalog.catalog, {
    macros: catalog.macros,
    checks: [
      ...resultBindingChecks(store, catalog), ...catalog.checks, filterOptionChecks(store), rowCheckChecks(store, catalog.catalog.componentRefMap), knownActions,
      arcadeCheck(store, catalog, catalog.arcade),
    ],
    prepare: (messages) => compileArcade(messages, catalog.arcade),
    // What a filter's and a row's checkbox's clicks do, and what the checkbox shows, are the app's.
    complete: (messages) => withRowChecks(withFilterActions(messages, store), store, catalog.catalog.componentRefMap),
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
    return `${field}: ${fixed.map((result) => result!.id).join(", ")} ran within a base or ignoring the layer's filter, so a new filter cannot`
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
  // Its own click would ask it again, and it would show only what was chosen.
  if (watch?.includes("selection")
    && (eventNames(components).includes("selectFeatures") || components.some((component) => component.component === checkApi.name))) {
    return `${field}: the surface changes the map's selection (a Check or selectFeatures), so a panel asked again on the selection`
      + " would be asked again on its own click. "
      + (kept ? `Leave out what selects. ${kept}` : 'Leave "selection" out, or set what selects in another surface that does not watch it.');
  }
  return undefined;
}
