/**
 * A surface's inputs: what the user chooses before its queries are asked, and
 * the button that asks them. A Choice offers the groups of a breakdown, one of
 * which the user picks; Run asks the surface's queries again with what was
 * picked. Nothing is asked until Run, so a pick alone changes nothing drawn.
 *
 * What either does is the app's, not the model's: the model names the rows and
 * the column each option shows, and the app gives a Choice where its pick is
 * kept (`value`, the surface's data model at `/inputs/<id>`, which only the
 * user's pick writes) and Run what a press sends (`run`). Where the app gives
 * neither, as in an answer drawn once in the chat, each draws nothing. Schema
 * here, React half in `InputViews.tsx`.
 */

import { type ComponentContext } from "@a2ui/web_core/v1_0";

import type { CatalogPart, SurfaceCheck } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import { boundPath } from "./table.js";
import { componentsOf, type ItemReads, type SurfaceComponent } from "./tree.js";

const SET_BY_THE_APP = "Set by the app; leave it out.";

export const choiceApi = {
  name: "Choice" as const,
  schema: z.object({
    label: CommonSchemas.DynamicString.describe("What is chosen, in the user's language, shown above the options.").optional(),
    options: CommonSchemas.DynamicValue.describe("The groups to choose from: a breakdown's rows, bound with $."),
    key: z.string().describe("The column of each option it shows, named exactly."),
    detail: z.string().describe("A column shown after it, such as a count, named exactly.").optional(),
    none: CommonSchemas.DynamicString.describe("The option choosing none, worded in the user's language: the queries are asked without it."),
    value: CommonSchemas.DynamicString.describe(SET_BY_THE_APP).optional(),
  }).strict().describe("Lets the user choose one group of a breakdown, which the surface's queries are asked within when Run is pressed."),
};

export const runApi = {
  name: "Run" as const,
  schema: z.object({
    label: CommonSchemas.DynamicString.describe("What a press does, in the user's language, such as the search it runs."),
    run: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
  }).strict().describe("Asks the surface's queries again with what the user chose."),
};

/** The properties the app gives each input; a model that writes one is told to leave it out. */
const APP_PROPERTIES: Readonly<Record<string, readonly string[]>> = { [choiceApi.name]: ["value"], [runApi.name]: ["run"] };

/** A choice's options are rows the app gave, and what is chosen and what a press sends are the app's. */
const appState: SurfaceCheck = (messages) => {
  const components = componentsOf(messages);
  const unbound = components.filter((component) => component.component === choiceApi.name && boundPath(component, "options") === undefined);
  const written = [...new Set(components.flatMap((component) =>
    (APP_PROPERTIES[component.component] ?? []).filter((name) => component[name] !== undefined).map((name) => `${component.component}'s ${name}`)))];
  const reasons = [
    ...(unbound.length > 0 ? [`choice ${unbound.map((component) => `"${component.id}"`).join(", ")} has options that are not bound from the data model`] : []),
    ...(written.length > 0 ? [`the surface sets ${written.join(", ")}, which the app sets`] : []),
  ];
  return reasons.length > 0
    ? {
      reason: reasons.join("; "),
      advice: "Write Choice(options=$<rows of a breakdown>, key=\"<column>\", none=\"<words for none>\"), optionally label and detail,"
        + " and Run(label=\"<what it does>\"); nothing else.",
    }
    : undefined;
};

/** The columns a choice reads from each option: its key and its detail. */
function choiceReads(component: SurfaceComponent): ItemReads[] {
  if (component.component !== choiceApi.name) return [];
  const path = boundPath(component, "options");
  if (!path) return [];
  const names = [component["key"], component["detail"]].filter((name): name is string => typeof name === "string");
  return [{ path, bindings: [...new Set(names)].map((name) => ({ componentId: component.id, name })) }];
}

/** Runs what a Run press sends, its inputs read from the data model as they are now. */
export async function pressRun(context: ComponentContext): Promise<void> {
  const run = (context.componentModel.properties as Record<string, unknown>)["run"];
  if (!run) return;
  const resolved = context.dataContext.resolveAction(run as never, { userActivation: true });
  if (resolved !== undefined) await context.dispatchAction(resolved as never);
}

/** A surface's inputs, as a part any app's catalog may add (`composeCatalog`). */
export const INPUTS: CatalogPart = {
  components: [choiceApi, runApi],
  checks: [appState],
  reads: choiceReads,
  instructions: "Choice(options=$<rows of a breakdown>, key=\"<group column>\", none=\"<words for none>\") lets the user choose one"
    + " group, and Run(label=\"<what it does>\") asks the surface's queries again with it; nothing is asked until Run is pressed."
    + " Both have no action to write, and stand only in a workspace panel.",
};
