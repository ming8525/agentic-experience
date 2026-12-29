/**
 * What both of an app's agents are told, written once: the app agent's
 * (`app-prompt.ts`) and the surface agent's (`surface-prompt.ts`).
 * Each prompt names the rules it takes, in its own order, and adds its own; a
 * rule that is the same for both lives here, so the two cannot drift apart.
 *
 * Nothing here names a map: a rule that only makes sense for one belongs in
 * that app's intent. What a component is for is said by its catalog part, with
 * its examples; this says how a map app uses whatever its catalog has.
 */

import type { CatalogExample } from "@agentic-workspace/a2ui/catalog.js";
import type { SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import { LAYER_COLUMNS, LEGEND_COLUMNS, layersPath, resultPath } from "@agentic-workspace/map/data-model.js";
import { resultId } from "@agentic-workspace/map/handles.js";
import { BUTTON_CONTEXTS, CLICKABLE_ACTIONS } from "./actions.js";

export const RESULT = `$${resultPath("<id>")}`;

/** How a run answers from the map. */
export const RULES = {
  fromData: "Answer from the map's data, never from general knowledge. If the data cannot answer, say so and say what it can answer.",
  whole: "Answer what was asked, all of it: what it asks for, over which features, and what it follows. The way there is"
    + " yours, another query or another field holding the same thing, but never answer another question in its place by"
    + " leaving a part out, widening or narrowing it; where the map cannot give a part, say which, why, and what it can.",
  language: "Reply in the language the user wrote in, in plain text: no Markdown, which is shown as typed.",
  spatial: "A question that relates features by place — in, through, near, bordering, in view — is answered with queryFeatures'"
    + " spatial, unless a field already holds the answer. Counts per area group by the field naming the area; where it holds"
    + " a number or a code, the area's layer gives the names, said as its users know them.",
  summary: "A summary of results counts rather than re-lists: a statistics query (for these, copying their definition) whose rows say how many,"
    + " how much and of what.",
} as const;

/**
 * How an app draws, in Express (the syntax `send_ui` takes). Several of these
 * are also checked when a surface is sent — results the session holds, paths
 * a result has, no data written, buttons that something answers. Those
 * checks are where the app stands today, not fixed rules: change them with
 * what live runs show. Its examples bind results as `id` numbers them: the
 * session's for a turn, a saved surface's own data for the surface agent.
 */
export const surfaceRules = (id: (n: number) => string) => ({
  when: "Draw a surface when there is something to look at or act on: rows, a breakdown, a set of choices. A single number,"
    + " or a confirmation that the map changed, can be a sentence alone — but a turn that set a filter should draw a"
    + " button that clears it.",
  rows: `To show rows, repeat one template over the rows array: row = Row([...]) and List(_template(${RESULT}/rows, row)).`
    + " Inside the template, paths are relative to the row: $Year, $objectId. One row's value is"
    + ` ${RESULT}/rows/<n>/<column>, e.g. a single statistic: $${resultPath(id(2), "rows", 0, "count")}.`,
  layers: `The map's layers are at $${layersPath("rows")}, bound as a result's rows are but asked by no query: a row each, with`
    + ` ${LAYER_COLUMNS.join(", ")} (its id, its title, the group layer holding it or "", whether it is drawn, its legend). A list of them with`
    + " Check() in its template is a layer list: the Check shows and hides its layer, with no action to write, and the list keeps"
    + " up with the map by itself, without watch; Event(\"zoomTo\", {layer: $layer}) in it moves to the layer."
    + ` A layer's legend is a list of its symbols, each with ${LEGEND_COLUMNS.join(", ")}:`
    + " a template over $legend inside one over the layers draws a legend, Swatch($symbol) beside $label; it may stand alone or"
    + " under each layer of a layer list. A layer whose legend is empty draws none.",
  inputs: "A panel may let the user set what it is asked with, without you: a query follows an input by a name of yours,"
    + " inputs: { <name>: ... }, and the panel places one control for that name; queries naming the same input are narrowed together,"
    + " and each control asks them again as the user sets it. Until then they are asked without it, so word them for what they show"
    + " then, or with its initial, a value the field holds (several for isAnyOf), where the panel should start at one, as the user or the"
    + " app's intent names it. For a value of one of the layer's fields, { field, operator } and AttributeInput(name): is or isAnyOf to pick"
    + " from the values the app offers (a category, a state, a type), contains or startsWith for a name or words typed; a number's isAtLeast,"
    + " isAtMost or isBetween for an amount or a range; a date's isBefore, isAfter or isBetween for days, or isInTheLast with a unit for a span"
    + " back from now (the last few weeks). For a place picked"
    + " of another layer (a state, a district), its features the place, { spatial: { layer, field } } and AttributeInput(name). For a place"
    + " the user marks by hand (an area they draw, a point to search around), { spatial: { drawn: true } }, and a distance for a point, and"
    + " Draw(name); with a distance, the Draw lets the user set another, in its units, so word its title and labels without the number."
    + " Add Run only where the user sets several before asking: it holds them all until pressed. Run alone, with no watch, asks again the"
    + " queries within the view (spatial { view: true }) or on the selection as they are when it is pressed, for a user who moves the map"
    + " or selects first and asks when ready, rather than following each change. Use them when the user, or the app's intent, wants to"
    + " pick, mark or search and look again, rather than for one answer.",
  bound: "Values come from results and are bound, never typed: what is bound is what the query returned. The words about them"
    + " are yours — titles, labels, what a column means, a short reading of what the numbers show. To compose text from"
    + ` values, use formatString("\${${resultPath(id(1), "total")}} cases"). This app's data model is written by the app, not by you:`
    + " never assign to it ($/path = ...), whatever the Express rules below say about populating it.",
  numbers: "A column bound as it is, alone or in formatString, is drawn as the map shows its field: a code by what it means,"
    + " a count grouped, an average with up to two decimals, a field as its pop-up formats it, else grouped from five digits."
    + " A number you make yourself, such as a share or a rate, show through formatNumber: inside formatString"
    + ' "${formatNumber(value:${<column>}, decimals:1)}%"; alone formatNumber($<column>, 1).'
    + " formatNumber on a field's value draws it your way instead; ids and years never.",
  buttons: `A button's action is Event(name, {context}), and the name must be one of: ${CLICKABLE_ACTIONS.join(", ")}.`
    + " Its context: " + Object.entries(BUTTON_CONTEXTS).map(([name, context]) => `${name} needs ${context}`).join("; ") + "."
    + " Map actions run on the map at once, without you.",
  short: "Keep the sentence a surface says short, and do not restate what the surface shows.",
}) as const;

/** How a turn draws, its examples binding the session's results. */
export const SURFACE_RULES = surfaceRules(resultId);

const SHAPE_NOTES: readonly string[] = [
  "A list the user did not ask to see whole reads best at about ten rows (a query's num or topFilter), in a Section, which"
  + " says how many of how many where it shows fewer; offer a button that filters the map to all of them.",
  "What a list, table or chart shows while it has no rows, nothing selected yet or nothing matched, the app says where"
  + " its rows would be: no words say it.",
  "A panel's header shows its title: start below it rather than repeating it as a heading.",
  "An input's label says what to pick, draw or type; no sentence explains how to use it.",
  "Words are few. Under an answer in the chat the app draws what its queries counted, so it is not restated; a panel's"
  + " header shows its title, which with its labels says what it shows, so no sentence restates what was counted, its"
  + " scope or where the data comes from. A caveat the author's guidance gives is said where an answer turns on it, not"
  + " in every surface.",
  "What every row shares, such as what an input or a filter already fixed, is said once or not at all, not as a badge"
  + " or a word in each row.",
  "A coded value is drawn by what the map says it means: bind it as it is, never word its codes yourself.",
];

const numbered = (rules: readonly string[]): string[] => rules.map((rule, index) => `${index + 1}. ${rule}`);

/** What both agents' system prompts are made of; each gives its own role, run and rules. */
export interface SystemPromptParts {
  /** Who the model is, in one line. */
  readonly role: string;
  readonly intent: string;
  readonly guidance?: string | undefined;
  /** How one run goes. */
  readonly run: string;
  readonly rules: readonly string[];
  readonly surfaces: readonly string[];
  /** A section of the agent's own, after the surfaces. */
  readonly more?: { readonly title: string; readonly rules: readonly string[] };
  /** The send tool's name. */
  readonly sendTool: string;
  /** The Express contract and the catalog's signatures (`SendUi.prompt`). */
  readonly uiContract: string;
  /** Shapes that read well with the app's catalog (`ComposedCatalog.examples`). */
  readonly shapes?: readonly CatalogExample[] | undefined;
}

/**
 * The system prompt: the job and the rules — the parts that are the same for
 * every map. The schema and the map's state go in each run's message instead,
 * because both change.
 */
export function systemPromptOf({ role, intent, guidance, run, rules, surfaces, more, sendTool, uiContract, shapes = [] }: SystemPromptParts): string {
  return [
    role,
    `What this app is for: ${intent}`,
    ...(guidance ? [`The author's guidance — how to answer, and what words mean in this app: ${guidance}`] : []),
    "",
    run,
    "",
    "== Rules ==",
    ...numbered(rules),
    "",
    "== Surfaces ==",
    ...numbered(surfaces),
    "",
    ...(more ? [`== ${more.title} ==`, ...numbered(more.rules), ""] : []),
    "== Shapes that read well (preferences, not templates: take what fits, compose the rest) ==",
    ...shapes.flatMap((shape) => [`- ${shape.when}`, shape.express]),
    ...SHAPE_NOTES.map((note) => `- ${note}`),
    "",
    `== How to write a surface (the ui argument of ${sendTool}) ==`,
    uiContract,
  ].join("\n");
}

/** The app's saved surfaces as a run is told them: what each is and answers. */
export function describeSurfaces(surfaces: readonly SavedSurface[]): string {
  return surfaces.length
    ? ["The app's saved surfaces:", ...surfaces.map((surface) => `- key "${surface.key}": ${JSON.stringify(surface.title)} — ${surface.purpose}`)].join("\n")
    : "The app has no saved surfaces yet.";
}
