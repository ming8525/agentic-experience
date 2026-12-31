/**
 * A surface's inputs: the controls for the names its queries follow (`query.inputs`), and the button that asks them. An
 * AttributeInput sets a value of a field, picked from the values the app offers or typed; a Draw lets the user draw a
 * shape on the map. Without a Run, each asks the surface's queries again as it is set; with one, nothing is asked until
 * Run, which asks with all of them, and with the view and the selection as they are then.
 *
 * What each does is the app's, not the model's: the model names the input and words it, or the tools a shape is drawn
 * with, and the app gives an AttributeInput how it is set (`kind`: one value picked, several, or a text typed), where
 * what is set is kept (`value`, the surface's data model at `/inputs/<name>/value`, which only the user's hand writes),
 * the values to pick (`options`) or those it suggests for a text and what asks for them (`suggestions`, `suggest`), the
 * unit a count is of (`unit`), and
 * what asking sends (`run`: Enter, and with no Run, `atOnce`, a value picked or a text left); a Draw what drawing sends (`draw`), where
 * the app words the shape drawn (`drawn`) and, where its queries name a distance from it, where the user's distance is
 * kept and its units (`distance`, `units`), and with no Run what a distance set sends (`run`); Run what a
 * press sends (`run`); the icons Run may be drawn as are the app's too (`runApi`). Where the app gives none, as in an
 * answer drawn once in the chat, each draws nothing. Schema here, React half in `InputViews.tsx`.
 */

import { type ComponentContext } from "@a2ui/web_core/v1_0";

import type { CatalogPart, SurfaceCheck } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import type { IconSet } from "./icon-button.js";
import { componentsOf } from "./tree.js";

const SET_BY_THE_APP = "Set by the app; leave it out.";

const NAME = z.string().describe("The input it sets: a name the queries it narrows give in their inputs.");

/**
 * How an AttributeInput is set, as its queries compare its field: one value picked, several, a text typed, a number or two
 * (from and to), a day or two, or how many of a unit back from now.
 */
export const ATTRIBUTE_KINDS = ["pick", "picks", "text", "number", "numbers", "date", "dates", "count"] as const;

export const attributeInputApi = {
  name: "AttributeInput" as const,
  schema: z.object({
    name: NAME,
    label: CommonSchemas.DynamicString.describe("What is set, in the user's language, shown above it.").optional(),
    none: CommonSchemas.DynamicString.describe("Shown while nothing is set, worded in the user's language: the queries are asked without it."),
    kind: z.enum(ATTRIBUTE_KINDS).describe(SET_BY_THE_APP).optional(),
    value: CommonSchemas.DynamicValue.describe(SET_BY_THE_APP).optional(),
    options: CommonSchemas.DynamicValue.describe(SET_BY_THE_APP).optional(),
    suggestions: CommonSchemas.DynamicValue.describe(SET_BY_THE_APP).optional(),
    suggest: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
    run: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
    atOnce: z.boolean().describe(SET_BY_THE_APP).optional(),
    unit: z.string().describe(SET_BY_THE_APP).optional(),
  }).strict().describe("Lets the user pick or type a value of the field its queries compare, which they are asked with at once, or when Run is pressed where the surface has one."),
};

/** How a user draws a shape: the map's tools, by name. */
export const DRAW_TOOLS = ["rectangle", "polygon", "circle", "point"] as const;

export const drawApi = {
  name: "Draw" as const,
  schema: z.object({
    name: NAME,
    label: CommonSchemas.DynamicString.describe("What is drawn, in the user's language, shown above the tools.").optional(),
    tools: z.array(z.enum(DRAW_TOOLS)).min(1).describe("The tools the user draws with; rectangle and polygon when left out.").optional(),
    none: CommonSchemas.DynamicString.describe("Shown while nothing is drawn, worded in the user's language: the queries are asked without a shape."),
    drawn: CommonSchemas.DynamicString.describe(SET_BY_THE_APP).optional(),
    draw: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
    distance: CommonSchemas.DynamicString.describe(SET_BY_THE_APP).optional(),
    units: z.string().describe(SET_BY_THE_APP).optional(),
    run: CommonSchemas.Action.describe(SET_BY_THE_APP).optional(),
  }).strict().describe("Lets the user draw a shape on the map, which the surface's queries are asked within once it is drawn, or when Run is pressed where the surface has one;"
    + " where they name a distance from it, the user may set another."),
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
    }).strict().describe("Asks the surface's queries again with what the user set and drew, and with the map's view and selection as they are then."),
  };
}

/** The properties the app gives each input; a model that writes one is told to leave it out. */
const APP_PROPERTIES: Readonly<Record<string, readonly string[]>> = {
  [attributeInputApi.name]: ["kind", "value", "options", "suggestions", "suggest", "run", "atOnce", "unit"], [drawApi.name]: ["drawn", "draw", "distance", "units", "run"], [RUN]: ["run"],
};

/** What is set, what is offered and what a press sends are the app's. */
const appState: SurfaceCheck = (messages) => {
  const written = [...new Set(componentsOf(messages).flatMap((component) =>
    (APP_PROPERTIES[component.component] ?? []).filter((name) => component[name] !== undefined).map((name) => `${component.component}'s ${name}`)))];
  return written.length > 0
    ? {
      reason: `the surface sets ${written.join(", ")}, which the app sets`,
      advice: "Write AttributeInput(name=\"<input>\", none=\"<words while nothing is set>\"), optionally label; Draw(name=\"<input>\","
        + " none=\"<words while nothing is drawn>\"), optionally label and tools; and, where several are set before asking, Run(label=\"<what it does>\"), optionally icon; nothing else.",
    }
    : undefined;
};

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
  components: [attributeInputApi, drawApi, runApi(runIcons)],
  checks: [appState],
  instructions: "An input is a name the queries it narrows give (inputs: {<name>: ...}), and one control for it:"
    + " AttributeInput(name=\"<name>\", none=\"<words while nothing is set>\") lets the user pick or type a value of a field, as its"
    + " queries compare it; Draw(name=\"<name>\", none=\"<words while nothing is drawn>\") lets them draw a shape on the map. Each asks its"
    + " queries again as it is set. Run(label=\"<what it does>\", optionally icon) holds them all until it is pressed, for inputs set together"
    + " before asking, and asks again those within the view or on the selection as they are then, alone too. None has an action to write,"
    + " and each stands only in a panel beside the map.",
});
