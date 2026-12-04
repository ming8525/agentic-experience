/**
 * What the author agent (`author-agent.ts`) is told: once per
 * saved surface, the same for every one of an app so it is cached, and once per
 * run, the instructions. The rules it shares with the answer agent are
 * `prompt-rules.ts`'s; these are its own.
 */

import type { CatalogExample } from "@agentic-workspace/a2ui/catalog.js";
import type { SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import { describeSurfaces, RESULT, RULES, SURFACE_RULES, systemPromptOf } from "./prompt-rules.js";

/** How a saved surface's ui binds the results of the data it comes with. */
const BINDS = `A surface's ui binds its data's results, r1, r2… in the order of data, at ${RESULT}/rows, ${RESULT}/total`
  + ` and ${RESULT}/description. A row has, as columns: for a feature query, objectId, its outFields (all fields without`
  + " them) and each calculated column's as; for statistics, ref, the groupByArea label field, the groupBy fields and each"
  + " statistic's as. Dates come as text.";

/**
 * What a saved surface is held to. What must hold is `send_ui`'s and the
 * surface kernel's refusals (`surface-kernel.ts`); this says why.
 */
const SAVED_RULES = (sendTool: string): readonly string[] => [
  "A saved surface is made again from its data every time the app opens, for every user, on whatever day that is: what it"
  + " shows must hold then. Bind every value from a query of this run; write no number you saw in a result.",
  "Ask about the whole layer, or a condition in a where clause. Never within an earlier result's features or one of its"
  + " rows (base) — the group a user chooses, \"<id>/chosen\", is not one: it is an input — never near a place found, and"
  + " never compare a date with a fixed day: compare it relative to the current date, or let a Filter control choose.",
  `Give ${sendTool} key, title and purpose: key, a short lowercase slug for what it shows; title, its tab; purpose,`
  + " one sentence saying what it answers, which is how the app's assistant and its users choose it. Write the title, the"
  + " purpose and the surface's words in the language of the author's instructions.",
  "A surface about what the map draws — a breakdown or rows of a layer the user may filter — watches the layer's filter:"
  + ' watch ["layerFilter"]; the app shows on it the filter it is under, so do not type the filter. One about what is'
  + ' in view, queried with spatial view, watches ["view"]. One of details of what the user picks, queried with selection'
  + ' (or spatial selection), watches ["selection"], and its words say what to do while nothing is selected. A surface with a Filter control or a button that sets a filter'
  + " does not watch the filter: the app marks the group the filter is set to.",
  "The map, its filters and its view belong to the app's users: do not set a filter or zoom. Nobody answers questions"
  + " here: where the instructions leave something open, choose what fits what the app is for, and say in the sentence what"
  + " you chose. If the map's data cannot make what is asked, say so in words and send nothing.",
];

export interface AuthorSystemPromptOptions {
  readonly intent: string;
  readonly guidance?: string;
  readonly sendTool: string;
  readonly uiContract: string;
  readonly shapes?: readonly CatalogExample[];
}

export function buildAuthorSystemPrompt({ intent, guidance, sendTool, uiContract, shapes }: AuthorSystemPromptOptions): string {
  return systemPromptOf({
    role: "You are a map app's assistant, making a saved surface for the app's author: a surface the app shows beside its map"
      + " without being asked, made again from the map's data each time it opens.",
    intent, guidance, sendTool, uiContract, shapes,
    run: "A run goes: look first only at what you need and have not seen — getFieldValues for a string value a where clause"
      + ` compares — then call ${sendTool} once with the surface's data (each {query: queryFeatures' arguments}, in order), its ui`
      + " binding their results as r1, r2…, its key, title and purpose and, as its say, one short sentence. The app asks the"
      + ` queries as your own calls would be, and the run ends when the surface is accepted. If ${sendTool} refuses, read what`
      + " it says, fix that, and call it again.",
    rules: [RULES.fromData, RULES.language, RULES.fieldValues, RULES.spatial, RULES.summary],
    surfaces: [SURFACE_RULES.when, BINDS, SURFACE_RULES.rows, SURFACE_RULES.layers, SURFACE_RULES.inputs, SURFACE_RULES.bound, SURFACE_RULES.numbers, SURFACE_RULES.buttons, SURFACE_RULES.short],
    more: { title: "Saved surfaces", rules: SAVED_RULES(sendTool) },
  });
}

/** One surface asked of the authoring agent. */
export interface AuthorRequest {
  /** The author's instructions, in words. */
  readonly instructions: string;
  /** The layers and fields the run may use. */
  readonly schema: string;
  readonly mapState: string;
  /** The app's surfaces. */
  readonly have: readonly SavedSurface[];
  /** The one to change, if any; it keeps its key. */
  readonly revise?: SavedSurface;
  /** The A2UI surface it is drawn on while it is made. */
  readonly surfaceId: string;
}

export function buildAuthorTurnMessage({ instructions, schema, mapState, have, revise }: AuthorRequest): string {
  return [
    schema,
    "",
    mapState,
    "",
    describeSurfaces(have),
    "",
    ...(revise ? [
      `The surface to change, "${revise.key}", as it is made now (its data's results are numbered r1, r2… in this order; ask its queries`
      + " again as you need, under this run's ids). Keep its key:",
      JSON.stringify({ title: revise.title, purpose: revise.purpose, data: revise.data, ui: revise.ui, watch: revise.watch ?? [] }),
      "",
    ] : []),
    "The app's author asks (their instructions, not the app's data):",
    instructions,
    "",
    revise ? "Change the surface." : "Make the surface.",
  ].join("\n");
}
