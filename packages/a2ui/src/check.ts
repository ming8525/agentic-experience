/**
 * A checkbox for the item of a list it is drawn in: checked while the app has
 * that item on, and a click turns it on or off; what "on" is, the app says. It is not A2UI's CheckBox,
 * whose click writes its value into the data model, which is the Host's.
 *
 * Its state and its clicks are the app's, as a table's `selected` and a
 * filter's clicks are: the model places it in a List template, and the app
 * gives it `selected` (the items selected, by position) and the actions a
 * click runs against its item (`select`, `unselect`). Where the app has not said
 * which items are selected, it does not follow them there, so the check draws
 * nothing rather than a box that cannot show its click. Schema here, React half
 * in `CheckView.tsx`.
 */

import { type ComponentContext } from "@a2ui/web_core/v1_0";

import type { CatalogPart, SurfaceCheck } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import { selectedRows } from "./table.js";
import { componentsOf } from "./tree.js";

const SET_BY_THE_APP = "Set by the app; leave it out.";

export const checkApi = {
  name: "Check" as const,
  schema: z.object({
    label: CommonSchemas.DynamicString.describe("Words beside the box; most often left out, the item saying what it is.").optional(),
    selected: CommonSchemas.DynamicValue.describe(SET_BY_THE_APP).optional(),
    select: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
    unselect: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
  }).strict().describe("A checkbox for the item of a List template it is in: checked while the app has the item on; a click turns it on or off."),
};

/** The properties the app gives a check; a model that writes one is told to leave it out. */
export const CHECK_APP_PROPERTIES = ["selected", "select", "unselect"] as const;

/** Whether a check is checked, and what a click does, are the app's. */
const appState: SurfaceCheck = (messages) => {
  const written = [...new Set(componentsOf(messages)
    .filter((component) => component.component === checkApi.name)
    .flatMap((component) => CHECK_APP_PROPERTIES.filter((name) => component[name] !== undefined)))];
  return written.length > 0
    ? { reason: `a check sets ${written.join(", ")}, which the app sets`, advice: "Write Check() in a List template's item, or Check(label=...); nothing else." }
    : undefined;
};

/** The position of the item a component is drawn for: the last step of its data context's path. */
function itemIndex(context: ComponentContext): number | undefined {
  const step = context.dataContext.path.split("/").at(-1);
  return step !== undefined && /^\d+$/.test(step) ? Number(step) : undefined;
}

/** Whether the app has said which items are selected, as it does only where it follows them: otherwise a check draws nothing. */
export function followsSelection(selected: unknown): boolean {
  return Array.isArray(selected);
}

/** Whether a check's item is among those selected. */
export function isChecked(context: ComponentContext, selected: unknown): boolean {
  const index = itemIndex(context);
  return index !== undefined && selectedRows(selected).has(index);
}

/** Runs a check's click against its item: `unselect` when it is checked, `select` when not. */
export async function clickCheck(context: ComponentContext, checked: boolean): Promise<void> {
  const action = (context.componentModel.properties as Record<string, unknown>)[checked ? "unselect" : "select"];
  if (!action) return;
  const resolved = context.dataContext.resolveAction(action as never, { userActivation: true });
  if (resolved !== undefined) await context.dispatchAction(resolved as never);
}

/** Checks, as a part any app's catalog may add (`composeCatalog`). */
export const CHECK: CatalogPart = {
  components: [checkApi],
  checks: [appState],
  instructions: "Check() is a checkbox for the item of a List template it is in, most often its ListItem's leading: checked while"
    + " the app has the item on, and a click turns it on or off, with no action to write; what on is depends on the rows the"
    + " template is over, as the app says. It is shown only in a panel beside the map.",
};
