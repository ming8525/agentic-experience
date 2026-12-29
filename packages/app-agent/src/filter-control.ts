/**
 * What a Filter control does is the app's (`a2ui/filter.ts`): its options are
 * the rows of a breakdown, each naming its group by ref, and a click sets the
 * layer's filter to that group or clears it. The model names the rows; the
 * actions are put in here once the surface is accepted, so no click can run
 * anything but those two.
 */

import type { SurfaceCheck } from "@agentic-workspace/a2ui/catalog.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { filterApi } from "@agentic-workspace/a2ui/filter.js";
import { boundPath } from "@agentic-workspace/a2ui/table.js";
import { componentsOf } from "@agentic-workspace/a2ui/tree.js";
import { parseResultPath } from "@agentic-workspace/map/data-model.js";
import type { ResultStore } from "@agentic-workspace/map/results.js";

/** The breakdown a filter's options bind, when they bind a whole result's rows. */
function breakdownOf(options: string | undefined, store: ResultStore) {
  const named = options === undefined ? undefined : parseResultPath(options);
  return named?.part === "rows" && named.row === undefined ? store.get(named.id) : undefined;
}

/** A filter's options are the rows of a statistics result, whose refs name their groups. */
export function filterOptionChecks(store: ResultStore): SurfaceCheck {
  return (messages) => {
    const wrong = componentsOf(messages).filter((component) => {
      if (component.component !== filterApi.name) return false;
      const path = boundPath(component, "options");
      return path !== undefined && breakdownOf(path, store)?.kind !== "statistics";
    });
    return wrong.length > 0
      ? {
        reason: `filter ${wrong.map((component) => `"${component.id}"`).join(", ")} binds options that are not the rows of a breakdown`,
        advice: "A Filter's options are $/results/<id>/rows of a queryFeatures with groupByFieldsForStatistics and outStatistics; each row's ref is the group it filters to."
          + " To choose one feature, use a Table whose rows zoom to it.",
      }
      : undefined;
  };
}

/** The surface with each filter given what its clicks do. */
export function withFilterActions(messages: readonly AgentToRendererMessage[], store: ResultStore): AgentToRendererMessage[] {
  const copy = structuredClone(messages) as AgentToRendererMessage[];
  for (const component of componentsOf(copy)) {
    const breakdown = component.component === filterApi.name ? breakdownOf(boundPath(component, "options"), store) : undefined;
    if (!breakdown) continue;
    component["choose"] = { event: { name: "setLayerFilter", context: { ref: { "@path": "ref" } } } };
    component["clear"] = { event: { name: "clearLayerFilter", context: { layer: breakdown.layerId } } };
  }
  return copy;
}
