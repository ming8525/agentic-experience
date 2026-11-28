/**
 * What the widget-authoring agent (`widget-agent.ts`) is told: once per
 * widget, the same for every widget of an app so it is cached, and once per
 * run, the instructions. The rules it shares with the answer agent are
 * `prompt-rules.ts`'s; these are its own.
 */

import type { CatalogExample } from "@agentic-workspace/a2ui/catalog.js";
import type { Widget } from "@agentic-workspace/definition/app-definition.js";
import { describeWidgets, RESULT, RULES, SURFACE_RULES, systemPromptOf } from "./prompt-rules.js";

/** How a widget's surface binds the results of the queries it comes with. */
const BINDS = `A widget's surface binds its queries' results, r1, r2… in the order of queries, at ${RESULT}/rows, ${RESULT}/total`
  + ` and ${RESULT}/description. A row has, as columns: for a feature query, objectId, its outFields (all fields without`
  + " them) and each calculated column's as; for statistics, ref, the groupByArea label field, the groupBy fields and each"
  + " statistic's as. Dates come as text.";

/**
 * What a widget is held to. What must hold is `send_ui`'s and the source
 * kernel's refusals (`source.ts`); this says why.
 */
const WIDGET_RULES = (sendTool: string): readonly string[] => [
  "A widget is made again from its queries every time the app opens, for every user, on whatever day that is: what it"
  + " shows must hold then. Bind every value from a query of this run; write no number you saw in a result.",
  "Ask about the whole layer, or a condition in a where clause. Never within an earlier result's features or one of its"
  + " rows (base), never near a place found, and never compare a date with a fixed day: compare it relative to the"
  + " current date, or let a Filter control choose.",
  `Give ${sendTool} widget {key, title, purpose}: key, a short lowercase slug for what it shows; title, its tab; purpose,`
  + " one sentence saying what it answers, which is how the app's assistant and its users choose it. Write the title, the"
  + " purpose and the widget's words in the language of the author's instructions.",
  "A widget about what the map draws — a breakdown or rows of a layer the user may filter — follows the filter:"
  + ' widget.follows ["filter"]; the app shows on it the filter it is under, so do not type the filter. One about what is'
  + ' in view, queried with spatial view, follows ["view"]. A widget with a Filter control or a button that sets a filter'
  + " does not follow the filter: the app marks the group the filter is set to.",
  "The map, its filters and its view belong to the app's users: do not set a filter or zoom. Nobody answers questions"
  + " here: where the instructions leave something open, choose what fits what the app is for, and say in the sentence what"
  + " you chose. If the map's data cannot make what is asked, say so in words and send nothing.",
];

export interface WidgetSystemPromptOptions {
  readonly intent: string;
  readonly guidance?: string;
  readonly sendTool: string;
  readonly uiContract: string;
  readonly shapes?: readonly CatalogExample[];
}

export function buildWidgetSystemPrompt({ intent, guidance, sendTool, uiContract, shapes }: WidgetSystemPromptOptions): string {
  return systemPromptOf({
    role: "You are a map app's assistant, making a widget for the app's author: a surface the app shows beside its map without"
      + " being asked, made again from the map's data each time it opens.",
    intent, guidance, sendTool, uiContract, shapes,
    run: "A run goes: look first only at what you need and have not seen — getFieldValues for a string value a where clause"
      + ` compares — then call ${sendTool} once with the widget's queries (queryFeatures' arguments, in order), its surface`
      + " binding their results as r1, r2…, widget {key, title, purpose} and, as its say, one short sentence. The app asks the"
      + ` queries as your own calls would be, and the run ends when the widget is accepted. If ${sendTool} refuses, read what`
      + " it says, fix that, and call it again.",
    rules: [RULES.fromData, RULES.language, RULES.fieldValues, RULES.spatial, RULES.summary],
    surfaces: [SURFACE_RULES.when, BINDS, SURFACE_RULES.rows, SURFACE_RULES.bound, SURFACE_RULES.numbers, SURFACE_RULES.buttons, SURFACE_RULES.short],
    more: { title: "Widgets", rules: WIDGET_RULES(sendTool) },
  });
}

/** One widget asked of the authoring agent. */
export interface WidgetRequest {
  /** The author's instructions, in words. */
  readonly instructions: string;
  /** The layers and fields the run may use. */
  readonly schema: string;
  readonly mapState: string;
  /** The app's widgets. */
  readonly have: readonly Widget[];
  /** The one to change, if any; it keeps its key. */
  readonly revise?: Widget;
  /** The surface the widget is drawn on while it is made. */
  readonly surfaceId: string;
}

export function buildWidgetTurnMessage({ instructions, schema, mapState, have, revise }: WidgetRequest): string {
  return [
    schema,
    "",
    mapState,
    "",
    describeWidgets(have),
    "",
    ...(revise ? [
      `The widget to change, "${revise.key}", as it is made now (its queries' results are numbered r1, r2… in this order; ask them again`
      + " as you need, under this run's ids). Keep its key:",
      JSON.stringify({ title: revise.title, purpose: revise.purpose, queries: revise.queries.map((query) => query.args), ui: revise.ui, follows: revise.follows ?? [] }),
      "",
    ] : []),
    "The app's author asks (their instructions, not the app's data):",
    instructions,
    "",
    revise ? "Change the widget." : "Make the widget.",
  ].join("\n");
}
