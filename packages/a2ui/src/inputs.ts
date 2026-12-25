/**
 * A surface's inputs: what the user chooses before its queries are asked, and
 * the button that asks them. A Choice offers the groups of a breakdown, one of
 * which the user picks; a Draw lets the user draw a shape on the map; a TextBox
 * takes a text the user types to look for; Run asks the surface's queries again
 * with what was picked, drawn and typed, and with the view and the selection as
 * they are then. Nothing is asked until Run, so a pick, a shape or a text alone
 * changes nothing drawn.
 *
 * What each does is the app's, not the model's: the model names the rows and
 * the column each option shows, or the tools a shape is drawn with, and the app
 * gives a Choice where its pick is kept (`value`, the surface's data model at
 * `/inputs/<id>`, which only the user's pick writes), a TextBox where the text
 * is kept and what Enter sends (`value`, `run`), and the values the app
 * suggests for it and what asks for them as the user types (`suggestions`,
 * `suggest`), a Draw what drawing sends (`draw`), where the app words the shape
 * drawn (`drawn`) and, where its queries name a distance from it, where the
 * user's distance is kept and its units (`distance`, `units`), and Run what a
 * press sends (`run`); the icons Run may be drawn as are the app's too (`runApi`). Where the app gives none, as in an answer drawn once in
 * the chat, each draws nothing. Schema here, React half in `InputViews.tsx`.
 */

import { type ComponentContext } from "@a2ui/web_core/v1_0";

import type { CatalogPart, SurfaceCheck } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import type { IconSet } from "./icon-button.js";
import { formatsProperty } from "./field-text.js";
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
    formats: formatsProperty,
  }).strict().describe("Lets the user choose one group of a breakdown, which the surface's queries are asked within when Run is pressed."),
};

/** How a user draws a shape: the map's tools, by name. */
export const DRAW_TOOLS = ["rectangle", "polygon", "circle", "point"] as const;

export const drawApi = {
  name: "Draw" as const,
  schema: z.object({
    label: CommonSchemas.DynamicString.describe("What is drawn, in the user's language, shown above the tools.").optional(),
    tools: z.array(z.enum(DRAW_TOOLS)).min(1).describe("The tools the user draws with; rectangle and polygon when left out.").optional(),
    none: CommonSchemas.DynamicString.describe("Shown while nothing is drawn, worded in the user's language: the queries are asked without a shape."),
    drawn: CommonSchemas.DynamicString.describe(SET_BY_THE_APP).optional(),
    draw: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
    distance: CommonSchemas.DynamicString.describe(SET_BY_THE_APP).optional(),
    units: z.string().describe(SET_BY_THE_APP).optional(),
  }).strict().describe("Lets the user draw a shape on the map, which the surface's queries are asked within when Run is pressed;"
    + " where they name a distance from it, the user may set another."),
};

export const textBoxApi = {
  name: "TextBox" as const,
  schema: z.object({
    label: CommonSchemas.DynamicString.describe("What is typed, in the user's language, shown above the box.").optional(),
    none: CommonSchemas.DynamicString.describe("Shown in the box while it is empty, worded in the user's language: the queries are asked without a text."),
    value: CommonSchemas.DynamicString.describe(SET_BY_THE_APP).optional(),
    run: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
    suggestions: CommonSchemas.DynamicValue.describe(SET_BY_THE_APP).optional(),
    suggest: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
  }).strict().describe("Lets the user type a text to look for, which the surface's queries match when Run is pressed, or Enter;"
    + " the app suggests the field's values as they type."),
};

/** Run's name, by which a check finds it. */
export const RUN = "Run" as const;

/**
 * Run, with the icons it may be drawn as: the app's, each with what a press does, the compiler refusing any other. With
 * one it is an icon, its label the tooltip and accessible name; without, its label.
 */
export function runApi(icons: IconSet) {
  const names = Object.keys(icons);
  if (names.length === 0) throw new Error("Run needs at least one icon to offer");
  return {
    name: RUN,
    schema: z.object({
      label: CommonSchemas.DynamicString.describe("What a press does, in the user's language, such as the search it runs."),
      icon: z.enum(names as [string, ...string[]]).describe("Drawn as this icon instead of its label, which is then its tooltip: "
        + names.map((name) => `${name}: ${icons[name]!.meaning}`).join(". ") + ".").optional(),
      run: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
    }).strict().describe("Asks the surface's queries again with what the user chose, drew or typed, and with the map's view and selection as they are then."),
  };
}

/** The properties the app gives each input; a model that writes one is told to leave it out. */
const APP_PROPERTIES: Readonly<Record<string, readonly string[]>> = {
  [choiceApi.name]: ["value", "formats"], [drawApi.name]: ["drawn", "draw", "distance", "units"], [textBoxApi.name]: ["value", "run", "suggestions", "suggest"], [RUN]: ["run"],
};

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
        + " Draw(none=\"<words while nothing is drawn>\"), optionally label and tools, TextBox(none=\"<words while it is empty>\"), optionally"
        + " label, and Run(label=\"<what it does>\"), optionally icon; nothing else.",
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

/**
 * Sends the action the app gave an input as `property`, what it reads from the data model read as it is now; `more` is
 * added to its event's context, such as the tool a Draw press draws with.
 */
export async function pressInput(context: ComponentContext, property: "run" | "draw" | "suggest", more: Readonly<Record<string, unknown>> = {}): Promise<void> {
  const action = (context.componentModel.properties as Record<string, unknown>)[property] as { event?: { context?: Record<string, unknown> } } | undefined;
  if (!action?.event) return;
  const sent = { ...action, event: { ...action.event, context: { ...action.event.context, ...more } } };
  const resolved = context.dataContext.resolveAction(sent as never, { userActivation: true });
  if (resolved !== undefined) await context.dispatchAction(resolved as never);
}

/** A surface's inputs, as a part any app's catalog may add (`composeCatalog`), Run with the app's icons. */
export const inputs = (runIcons: IconSet): CatalogPart => ({
  components: [choiceApi, drawApi, textBoxApi, runApi(runIcons)],
  checks: [appState],
  reads: choiceReads,
  instructions: "Choice(options=$<rows of a breakdown>, key=\"<group column>\", none=\"<words for none>\") lets the user choose one"
    + " group, Draw(none=\"<words while nothing is drawn>\") lets the user draw a shape on the map, TextBox(none=\"<words while it is"
    + " empty>\") lets the user type a text to look for, and Run(label=\"<what it does>\", optionally icon) asks the surface's queries again with them,"
    + " and those within the view or on the selection as they are then, alone too; nothing is asked until Run is pressed. None has an action to write, and"
    + " each stands only in a workspace panel.",
});
