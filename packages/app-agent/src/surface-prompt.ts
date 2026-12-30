/**
 * What the surface agent (`surface-agent.ts`) is told: once per
 * saved surface, the same for every one of an app so it is cached, and once per
 * run, a brief the Host builds: the builder's instructions, and of the builder's
 * conversation only the author's own words that turn, the plan's entry and the
 * values read, never its transcript. The rules it shares with the app agent are
 * `prompt-rules.ts`'s; these are its own.
 */

import type { CatalogExample } from "@agentic-workspace/a2ui/catalog.js";
import type { SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import type { ValuesRead } from "@agentic-workspace/map/session.js";
import { dataId } from "@agentic-workspace/map/handles.js";
import type { AnsweredReading } from "@agentic-workspace/map/results.js";
import { describeSurfaces, RESULT, RULES, surfaceRules, systemPromptOf } from "./prompt-rules.js";
import { changeWords, type ChangePlan } from "./surface-change.js";
import { PROSE_WORDS, type SurfaceStart } from "./surface-kernel.js";

/** How a saved surface draws, its examples binding its own data. */
const SAVED_SURFACE_RULES = surfaceRules(dataId);

/** How a saved surface's ui binds the results of the data it comes with. */
const BINDS = `A surface's ui binds its data's results, d1, d2… in the order of data, at ${RESULT}/rows, ${RESULT}/total`
  + ` and ${RESULT}/description. A row has, as columns: for a feature query, objectId, its outFields (all fields without`
  + " them) and each calculated column's as; for outStatistics, ref, the groupByFieldsForStatistics fields, each"
  + " statistic's outStatisticFieldName and each arcade column's as. Dates come as text.";

/**
 * What a saved surface is held to. What must hold is `send_ui`'s and the
 * surface kernel's refusals (`surface-kernel.ts`); this says why.
 */
const SAVED_RULES = (sendTool: string): readonly string[] => [
  "A saved surface is made again from its data every time the app opens, for every user, on whatever day that is: what it"
  + " shows must hold then. Bind every value from a query of this run; write no number you saw in a result.",
  "Ask about the whole layer, or a condition in a where clause. Never near a place found: let its user"
  + " draw a point or pick a feature with an input. Never compare a date with a fixed day, nor start an input at one: compare"
  + " it relative to the current date, or let a Filter control choose. Never name features by object id: ask on the selection.",
  `Give ${sendTool} key, title and purpose: key, a short lowercase slug for what it shows; title, its tab; purpose,`
  + " one sentence saying what it answers, which is how the app's assistant and its users choose it. Write the title, the"
  + " purpose and the surface's words in the language of the instructions.",
  "A surface about what the map draws — a breakdown or rows of a layer the user may filter — watches the layer's filter:"
  + ' watch ["layerFilter"]; the app shows on it the filter it is under, so do not type the filter. One about what is'
  + ' in view, queried with spatial view, watches ["view"]. One of details of what the user picks, queried with selection'
  + ' (or spatial selection), watches ["selection"]; until something is selected, the app says what to select where its rows would be. Where only some of its results are asked on either, give it a Run instead, or make them separate surfaces. A surface with a Filter control or a button that sets a filter'
  + " does not watch the filter: the app marks the group the filter is set to.",
  `Its words that bind no data, each Text and note longer than a label, come to ${PROSE_WORDS} words at most between them:`
  + " one short sentence, or none; its title and labels say what it shows.",
  "What this app is for and the author's guidance tell the app's assistant how to answer in the chat: a saved surface does"
  + " not repeat their caveats, which an answer says where it turns on one, and a date or number they give is refused in its"
  + " words as one seen in a result is.",
  "Nothing is selected while you make a surface: a query on the selection holds no rows now, and will once the user selects.",
  "The map, its filters and its view belong to the app's users: do not set a filter or zoom. Nobody answers questions"
  + " here: where the instructions leave something open, choose what fits what the app is for, and say in the sentence what"
  + " you chose. If the map's data cannot make what is asked, say so in words and send nothing.",
];

export interface SurfaceSystemPromptOptions {
  readonly intent: string;
  readonly guidance?: string;
  readonly sendTool: string;
  readonly uiContract: string;
  readonly shapes?: readonly CatalogExample[];
}

export function buildSurfaceSystemPrompt({ intent, guidance, sendTool, uiContract, shapes }: SurfaceSystemPromptOptions): string {
  return systemPromptOf({
    role: "You are a map app's assistant, making a saved surface for the app's author: a surface the app shows beside its map"
      + " without being asked, made again from the map's data each time it opens.",
    intent, guidance, sendTool, uiContract, shapes,
    run: "A run goes: look first only at what you need and have not seen,"
      + ` then call ${sendTool} once with the surface's data (each {query: queryFeatures' arguments}, in order), its ui`
      + " binding their results as d1, d2…, its key, title and purpose and, as its say, one short sentence. The app asks the"
      + ` queries as your own calls would be, and the run ends when the surface is accepted. If ${sendTool} refuses, read what`
      + " it says, fix that, and call it again.",
    rules: [RULES.fromData, RULES.whole, RULES.language, RULES.spatial, RULES.summary],
    surfaces: [SAVED_SURFACE_RULES.when, BINDS, SAVED_SURFACE_RULES.rows, SAVED_SURFACE_RULES.layers, SAVED_SURFACE_RULES.inputs, SAVED_SURFACE_RULES.bound, SAVED_SURFACE_RULES.numbers, SAVED_SURFACE_RULES.buttons, SAVED_SURFACE_RULES.short],
    more: { title: "Saved surfaces", rules: SAVED_RULES(sendTool) },
  });
}

/** What the builder's conversation gives one surface, chosen by the Host: never its transcript. */
export interface SurfaceBrief {
  /** What the author typed this turn, as written; it may ask for more than this surface. */
  readonly authorSaid?: string;
  /** This surface's entry in the plan the author built. */
  readonly planned?: { readonly name: string; readonly shows: string };
  /** What the fields it rests on held when the builder read them, or what that turn read. */
  readonly reads?: readonly ValuesRead[];
  /** An answer the author referenced from Live: its question, and what the surface kernel makes of it (`surfaceStart`). */
  readonly referenced?: { readonly question: string; readonly start: SurfaceStart };
  /** The others asked in the same call, made beside it: each by name, and its plan entry or else the builder's instructions. */
  readonly beside?: readonly { readonly name: string; readonly shows: string }[];
  /**
   * Which values of a field were meant by those compared, as the Host asked and was answered: by the author, for this
   * surface, or by the user of an answer the author referenced. Asked once, none is asked again as it is made.
   */
  readonly readings?: readonly AnsweredReading[];
}

/** One surface asked of the surface agent. */
export interface SurfaceRequest {
  /** The builder's instructions, in words. */
  readonly instructions: string;
  readonly brief?: SurfaceBrief;
  /** The layers and fields the run may use. */
  readonly schema: string;
  readonly mapState: string;
  /** The app's surfaces. */
  readonly have: readonly SavedSurface[];
  /** The one to change, if any; it keeps its key. */
  readonly revise?: SavedSurface;
  /** What its author chose of a panel they save as an app, its queries written by the Host: with `revise`, and in place of instructions. */
  readonly change?: ChangePlan;
  /** The one to change holds fixed days its author kept, which may stay. */
  readonly holdsDays?: boolean;
  /** The A2UI surface it is drawn on while it is made. */
  readonly surfaceId: string;
}

/** The most reads a brief gives, the latest of each field, and the characters of each one's values. */
const BRIEF_READS = 4;
const BRIEF_READ_CHARACTERS = 1_200;
/** The characters of what each surface made beside it shows. */
const BESIDE_CHARACTERS = 300;

/** A read's values as a brief gives them, without their counts, which are true only the day they were read; cut where long, and said. */
function readLine({ layer, field, values, more }: ValuesRead): string {
  const shown: string[] = [];
  let length = 0;
  for (const { value } of values) {
    const text = JSON.stringify(value);
    if (length + text.length > BRIEF_READ_CHARACTERS) break;
    shown.push(text);
    length += text.length + 2;
  }
  const left = values.length - shown.length;
  const tail = left > 0 ? ` (${left} more read, not given)` : more ? " (it may hold more than were read)" : "";
  return `- ${field.name}${field.label && field.label !== field.name ? ` (${field.label})` : ""} on layer "${layer.id}": ${shown.join(", ")}${tail}`;
}

/** An answer the author referenced, as a starting point: its data and ui, or, where they held what only its conversation had, what it asked. */
function referencedLines({ question, start }: NonNullable<SurfaceBrief["referenced"]>): string[] {
  const asked = `The author referenced an answer from the app's Live preview, to ${JSON.stringify(question)}`;
  const watched = start.watch ? { watch: start.watch } : {};
  return "data" in start
    ? [`${asked}. Its data and ui, as a saved surface would hold them (its data is d1, d2… in this order, not this run's results),`
      + " a starting point where it is what this surface should show:", JSON.stringify({ data: start.data, ui: start.ui, ...watched }), ""]
    : [`${asked}. Its queries are not given: they held what only that conversation had (${start.problems.join(" ")}). What it asked:`
      + ` ${start.asked.map((each) => JSON.stringify(each)).join("; ")}.${start.watch ? ` It was asked again on what it watches: watch ${JSON.stringify(start.watch)}.` : ""}`, ""];
}

function briefOf({ authorSaid, planned, reads, referenced, beside, readings }: SurfaceBrief): string[] {
  const latest = [...new Map((reads ?? []).map((read) => [`${read.layer.id}/${read.field.name}`, read])).values()].slice(-BRIEF_READS);
  return [
    ...(latest.length > 0 ? [
      "Values the app's builder read on the map (what the fields held then; ask your own queries for what the surface shows):",
      ...latest.map(readLine),
      "",
    ] : []),
    ...(planned ? [`The plan the author built names this surface ${JSON.stringify(planned.name)}: it shows ${planned.shows}`, ""] : []),
    ...(beside && beside.length > 0 ? [
      "Made beside it in this turn, each its own surface (show what they do not show):",
      ...beside.map(({ name, shows }) => `- ${JSON.stringify(name)}: ${shows.length > BESIDE_CHARACTERS ? `${shows.slice(0, BESIDE_CHARACTERS - 1)}…` : shows}`),
      "",
    ] : []),
    ...(referenced ? referencedLines(referenced) : []),
    ...(readings && readings.length > 0 ? [
      "Asked which values were meant, and answered (compare the values the answer names):",
      ...readings.map(({ question, reply }) => `- ${question.field.name} on layer "${question.layer.id}", by ${question.compared.map((value) => JSON.stringify(value)).join(" or ")}`
        + ` (it also holds ${question.readings.map((value) => JSON.stringify(value)).join(", ")}): ${JSON.stringify(reply)}`),
      "",
    ] : []),
    ...(authorSaid ? ["The author wrote this turn (quoted as written; it may ask for more than this surface):", JSON.stringify(authorSaid), ""] : []),
  ];
}

export function buildSurfaceTurnMessage({ instructions, brief, schema, mapState, have, revise, change, holdsDays }: SurfaceRequest): string {
  return [
    schema,
    "",
    mapState,
    "",
    describeSurfaces(have),
    "",
    ...(revise ? [
      `The surface to change, "${revise.key}", as it is made now (its data is d1, d2… in this order, not this run's results; ask its`
      + " queries again as you need). Keep its key:",
      JSON.stringify({ title: revise.title, purpose: revise.purpose, data: revise.data, ui: revise.ui, watch: revise.watch ?? [] }),
      "",
    ] : []),
    ...(brief ? briefOf(brief) : []),
    ...(holdsDays ? ["It holds a fixed day its author kept: that day may stay, compared as it is; add no other.", ""] : []),
    ...(change ? [`The author is saving the panel "${revise?.key}" with an app, and asks to change this of it and nothing more:`, changeWords(change), "", "Change the surface."] : instructed({ instructions, brief, revise })),
  ].join("\n");
}

/** The builder's instructions, and what stands beside them. */
function instructed({ instructions, brief, revise }: Pick<SurfaceRequest, "instructions" | "brief" | "revise">): string[] {
  return [
    "The app's builder asks (its instructions for this surface, not the app's data):",
    instructions,
    "",
    ...(brief?.planned || brief?.authorSaid || brief?.referenced || brief?.readings?.length
      ? ["The builder's instructions say which surface this is; where the plan or the author's own words ask more of it, do that too.", ""]
      : []),
    revise ? "Change the surface." : "Make the surface.",
  ];
}
