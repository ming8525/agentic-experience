/**
 * A filter control: the groups of a breakdown as options, one of which the
 * map draws, and an option for all of them. Its state is the map's
 * (`selected`, `unfiltered`): the option the layer's filter is set to, whoever
 * set it, so it never claims a choice the map does not have. Only a panel follows it; in the chat, which never changes,
 * it is given none, and its options claim no state.
 *
 * What a click does is the app's, not the model's: the model names the rows
 * and the column each option shows, and the app gives the control its actions
 * (`choose`, run against the chosen row, and `clear`). Schema here, React half
 * in `FilterView.tsx`.
 */

import { type ComponentContext } from "@a2ui/web_core/v1_0";

import type { CatalogPart, SurfaceCheck } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import { formatsProperty } from "./field-text.js";
import { boundPath } from "./table.js";
import { componentsOf, type ItemReads, type SurfaceComponent } from "./tree.js";

const SET_BY_THE_APP = "Set by the app; leave it out.";

export const filterApi = {
  name: "Filter" as const,
  schema: z.object({
    options: CommonSchemas.DynamicValue.describe("The groups to choose from: a breakdown's rows, bound with $."),
    key: z.string().describe("The column of each option it shows, named exactly."),
    detail: z.string().describe("A column shown after it, such as a count, named exactly.").optional(),
    all: CommonSchemas.DynamicString.describe("The option that draws every group again, worded in the user's language."),
    choose: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
    clear: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
    selected: CommonSchemas.DynamicValue.describe(SET_BY_THE_APP).optional(),
    unfiltered: CommonSchemas.DynamicBoolean.describe(SET_BY_THE_APP).optional(),
    formats: formatsProperty,
  }).strict().describe("Chooses which group of a breakdown the map draws, or all of them."),
};

/** The properties the app gives a filter; a model that writes one is told to leave it out. */
export const FILTER_APP_PROPERTIES = ["choose", "clear", "selected", "unfiltered", "formats"] as const;

/** Options written out are values typed by the model, and what a click does is the app's. */
const boundOptions: SurfaceCheck = (messages) => {
  const filters = componentsOf(messages).filter((component) => component.component === filterApi.name);
  const unbound = filters.filter((component) => boundPath(component, "options") === undefined);
  const written = [...new Set(filters.flatMap((component) => FILTER_APP_PROPERTIES.filter((name) => component[name] !== undefined)))];
  const reasons = [
    ...(unbound.length > 0 ? [`filter ${unbound.map((component) => `"${component.id}"`).join(", ")} has options that are not bound from the data model`] : []),
    ...(written.length > 0 ? [`a filter sets ${written.join(", ")}, which the app sets`] : []),
  ];
  return reasons.length > 0
    ? {
      reason: reasons.join("; "),
      advice: "Write Filter(options=$<rows of a breakdown>, key=\"<column>\", all=\"<words for every group>\"), and optionally detail=\"<column>\"; nothing else.",
    }
    : undefined;
};

/** The columns a filter reads from each option: its key and its detail. */
function filterReads(component: SurfaceComponent): ItemReads[] {
  if (component.component !== filterApi.name) return [];
  const path = boundPath(component, "options");
  if (!path) return [];
  const names = [component["key"], component["detail"]].filter((name): name is string => typeof name === "string");
  return [{ path, bindings: [...new Set(names)].map((name) => ({ componentId: component.id, name })) }];
}

/** Runs a filter's `clear`, as its option for every group does. */
export async function clickAll(context: ComponentContext): Promise<void> {
  const clear = (context.componentModel.properties as Record<string, unknown>)["clear"];
  if (!clear) return;
  const resolved = context.dataContext.resolveAction(clear as never, { userActivation: true });
  if (resolved !== undefined) await context.dispatchAction(resolved as never);
}

/** Filter controls. */
export const FILTER: CatalogPart = {
  components: [filterApi],
  checks: [boundOptions],
  reads: filterReads,
  instructions: "Filter lets the user choose which group of a breakdown the map draws: Filter(options=$<rows of a breakdown>,"
    + " key=\"<group column>\", detail=\"<count column>\", all=\"<words for every group>\"). A click sets the map's filter to that"
    + " group, or clears it, with no action to write; it shows the choice the map has, in a panel beside the map.",
};
