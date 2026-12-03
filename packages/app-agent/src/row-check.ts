/**
 * A row's checkbox (`a2ui/check.ts`) is the map's selection, a row at a time:
 * it stands in a template over a result's feature rows, it is checked while
 * the row's feature is selected, and a click adds that feature to the
 * selection or takes it out (`selectFeatures`), with no model. The model
 * places it; what it shows and does is put in here once the surface is
 * accepted, so no click can run anything else.
 *
 * Only a panel follows the selection: an answer in the chat never changes, so
 * a checkbox there could not show its click, and is refused (`map-agent.ts`).
 * One the chat draws anyway, a panel's answer back once the panel shows
 * another or a saved surface opened there on a narrow page, has no box
 * (`check.ts`).
 */

import type { SurfaceCheck } from "@agentic-workspace/a2ui/catalog.js";
import { checkApi } from "@agentic-workspace/a2ui/check.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { componentsOf, itemArrays } from "@agentic-workspace/a2ui/tree.js";
import { parseResultPath, resultPath, type MapResult, type ResultStore } from "@agentic-workspace/map/results.js";

type ComponentRefMap = Parameters<typeof itemArrays>[1];

/** Whether a surface draws a row's checkbox. */
export function drawsCheck(messages: readonly AgentToRendererMessage[]): boolean {
  return componentsOf(messages).some((component) => component.component === checkApi.name);
}

/** The feature result whose rows a check is drawn for, by the template it is in; undefined when it is in none. */
function rowsOf(path: string | undefined, store: ResultStore): MapResult | undefined {
  const named = path === undefined ? undefined : parseResultPath(path);
  const result = named?.part === "rows" && named.row === undefined ? store.get(named.id) : undefined;
  return result?.kind === "features" ? result : undefined;
}

/** A check stands in a template over a result's feature rows, whose features it selects. */
export function rowCheckChecks(store: ResultStore, refs: ComponentRefMap): SurfaceCheck {
  return (messages) => {
    const components = componentsOf(messages);
    const arrays = itemArrays(components, refs);
    const stray = components.filter((component) => component.component === checkApi.name && !rowsOf(arrays.get(component.id), store));
    return stray.length > 0
      ? {
        reason: `check ${stray.map((component) => `"${component.id}"`).join(", ")} is not in a template over a result's feature rows, whose feature it would select`,
        advice: "Put Check() in the item of a List template over $/results/<id>/rows of a feature query, such as ListItem(leading=Check(), ...).",
      }
      : undefined;
  };
}

/** The surface with each check given its row's selection and what its clicks do. */
export function withRowChecks(messages: readonly AgentToRendererMessage[], store: ResultStore, refs: ComponentRefMap): AgentToRendererMessage[] {
  const copy = structuredClone(messages) as AgentToRendererMessage[];
  const components = componentsOf(copy);
  const arrays = itemArrays(components, refs);
  for (const component of components) {
    const result = component.component === checkApi.name ? rowsOf(arrays.get(component.id), store) : undefined;
    if (!result) continue;
    const click = (how: "add" | "remove") => ({ event: { name: "selectFeatures", context: { how, layer: result.layerId, objectId: { "@path": "objectId" } } } });
    component["selected"] = { "@path": resultPath(result.id, "selected") };
    component["select"] = click("add");
    component["unselect"] = click("remove");
  }
  return copy;
}
