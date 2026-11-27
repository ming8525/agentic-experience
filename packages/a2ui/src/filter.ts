/**
 * A filter control: the groups of a breakdown as options, one of which the
 * map draws, and an option for all of them. Its state is the map's
 * (`selected`, `unfiltered`): the option the layer's filter is set to, whoever
 * set it, so it never claims a choice the map does not have.
 *
 * A choice control is the same to see, and chooses for a widget instead: the
 * group the widget's own queries are asked within, leaving the map alone.
 *
 * What a click does is the app's, not the model's: the model names the rows
 * and the column each option shows, and the app gives the control its actions
 * (`choose`, run against the chosen row, and `clear`). Schema here, React half
 * in `FilterView.tsx`.
 */

import { type ComponentContext } from "@a2ui/web_core/v1_0";

import type { CatalogPart, SurfaceCheck } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import { boundPath } from "./table.js";
import { componentsOf, type ItemReads, type SurfaceComponent } from "./tree.js";

const SET_BY_THE_APP = "Set by the app; leave it out.";

const optionsSchema = (what: string) => z.object({
    options: CommonSchemas.DynamicValue.describe("The groups to choose from: a breakdown's rows, bound with $."),
    key: z.string().describe("The column of each option it shows, named exactly."),
    detail: z.string().describe("A column shown after it, such as a count, named exactly.").optional(),
    all: CommonSchemas.DynamicString.describe("The option that draws every group again, worded in the user's language."),
    choose: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
    clear: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
    selected: CommonSchemas.DynamicValue.describe(SET_BY_THE_APP).optional(),
    unfiltered: CommonSchemas.DynamicBoolean.describe(SET_BY_THE_APP).optional(),
  }).strict().describe(what);

export const filterApi = {
  name: "Filter" as const,
  schema: optionsSchema("Chooses which group of a breakdown the map draws, or all of them."),
};

export const choiceApi = {
  name: "Choice" as const,
  schema: optionsSchema("In a widget: chooses the group of a breakdown its queries are asked within, or all of them."),
};

/** Whether a component is a filter or a choice: options a click chooses from. */
export const isOptionsControl = (component: { readonly component: string }) => component.component === filterApi.name || component.component === choiceApi.name;

/** The properties the app gives a filter or a choice; a model that writes one is told to leave it out. */
export const FILTER_APP_PROPERTIES = ["choose", "clear", "selected", "unfiltered"] as const;

/** Options written out are values typed by the model, and what a click does is the app's. */
const boundOptions: SurfaceCheck = (messages) => {
  const filters = componentsOf(messages).filter(isOptionsControl);
  const unbound = filters.filter((component) => boundPath(component, "options") === undefined);
  const written = [...new Set(filters.flatMap((component) => FILTER_APP_PROPERTIES.filter((name) => component[name] !== undefined)))];
  const reasons = [
    ...(unbound.length > 0 ? [`filter ${unbound.map((component) => `"${component.id}"`).join(", ")} has options that are not bound from the data model`] : []),
    ...(written.length > 0 ? [`a filter sets ${written.join(", ")}, which the app sets`] : []),
  ];
  return reasons.length > 0
    ? {
      reason: reasons.join("; "),
      advice: "Write Filter or Choice(options=$<rows of a breakdown>, key=\"<column>\", all=\"<words for every group>\"), and optionally detail=\"<column>\"; nothing else.",
    }
    : undefined;
};

/** The columns a filter reads from each option: its key and its detail. */
function filterReads(component: SurfaceComponent): ItemReads[] {
  if (!isOptionsControl(component)) return [];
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

/** Filter and choice controls. */
export const FILTER: CatalogPart = {
  components: [filterApi, choiceApi],
  checks: [boundOptions],
  reads: filterReads,
  instructions: "Filter lets the user choose which group of a breakdown the map draws: Filter(options=$<rows of a breakdown>,"
    + " key=\"<group column>\", detail=\"<count column>\", all=\"<words for every group>\"). A click sets the map's filter to that"
    + " group, or clears it, with no action to write; it shows the choice the map has, in a workspace panel. Choice is written"
    + " the same and belongs only in a widget: it chooses the group the widget's queries are asked within, and the map is left alone.",
};
