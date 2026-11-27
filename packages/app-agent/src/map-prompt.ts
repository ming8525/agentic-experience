/**
 * What a map app's model is told: once per conversation, and once per turn.
 *
 * The system prompt is the job and the rules — the parts that are the same
 * for every map. The schema and the map's state go in each turn's message
 * instead, because both change: the state with every filter and zoom, and the
 * schema with the question, once an index selects layers and fields per
 * question rather than sending them all.
 *
 * Nothing here names a map: a rule that only makes sense for one belongs in
 * that app's intent. What a component is for is said by its catalog part, with
 * its examples; this says how a map app uses whatever its catalog has.
 */

import type { CatalogExample } from "@agentic-workspace/a2ui/catalog.js";
import { SEND_UI_TOOL } from "@agentic-workspace/a2ui/express.js";
import type { AnswerQuote, DialogueMessage } from "@agentic-workspace/chat/transcript.js";
import type { Widget } from "@agentic-workspace/definition/app-definition.js";
import { resultPath } from "@agentic-workspace/map/results.js";
import { BUTTON_CONTEXTS, CLICKABLE_ACTIONS } from "./actions.js";

const RESULT = `$${resultPath("<id>")}`;

/** Rules for every run; those marked `answer` only for a conversation, whose tools and turns they are about. */
const RULES: readonly (string | { readonly answer: string })[] = [
  "Answer from the map's data, never from general knowledge. If the data cannot answer, say so and say what it can answer.",
  "Reply in the language the user wrote in, in plain text: no Markdown, which is shown as typed.",
  "Before a where clause compares a string field with a value you have not seen in a result, call getFieldValues: values"
  + " are case-sensitive and often codes: a stored 'Y' or 'FALSE' is not yes or false.",
  { answer: "Feature queries already highlight and zoom to what they find; do not call zoomTo afterwards for the same features." },
  { answer: "A filter changes what the map draws until it is cleared, and later queries run inside it. Set one only when the user"
  + " asks to see a subset on the map, not to answer a question. To answer about features a filter hides, query with"
  + " ignoreFilter rather than clearing a filter the user set." },
  "A question that relates features by place — in, through, near, bordering, in view — is answered with queryFeatures'"
  + " spatial (or groupByArea for counts per area of another layer), unless a field already holds the answer.",
  { answer: "A place the user names that no layer holds — an address, a landmark — is found with findPlace, when it is offered,"
  + " never placed from memory. It is a point: near it takes a distance; in an area needs a layer whose features are that area." },
  { answer: "A follow-up about \"these\", \"of them\", \"among them\" queries with base: the focus the map state names, or the"
  + " earlier result or row the user means. One about all features, or the whole layer, omits base. Never retype an"
  + " earlier result's where clause to narrow it." },
  { answer: "A question that does not refer to an earlier one keeps none of its conditions — a time, a place, a value: it is about"
  + " what the question says. If it is unclear whether the user means them, ask. Whatever an answer keeps from an earlier"
  + " question is shown to the user under it." },
  "A summary of results counts rather than re-lists: a statistics query (with base, for these) whose rows say how many,"
  + " how much and of what.",
];

/**
 * How this app draws, in Express (the syntax `send_ui` takes). Several of these
 * are also checked when a surface is sent — results the session holds, paths
 * a result has, no data written, buttons that something answers. Those
 * checks are where the app stands today, not fixed rules: change them with
 * what live runs show.
 */
const SURFACE_RULES: readonly (string | { readonly answer: string } | { readonly author: string })[] = [
  "Draw a surface when there is something to look at or act on: rows, a breakdown, a set of choices. A single number,"
  + " or a confirmation that the map changed, can be a sentence alone — but a turn that set a filter should draw a"
  + " button that clears it.",
  { answer: `A surface binds results at the paths each query reported (${RESULT}/rows, ${RESULT}/total,`
    + ` ${RESULT}/description) — this turn's, or an earlier one the map state lists. An earlier result holds what it`
    + " matched when it ran; if the map's filter has changed since, say which it is." },
  { author: `A widget's surface binds its queries' results, r1, r2… in the order of queries, at ${RESULT}/rows, ${RESULT}/total`
    + ` and ${RESULT}/description. A row has, as columns: for a feature query, objectId, its outFields (all fields without`
    + " them) and each calculated column's as; for statistics, ref, the groupByArea label field, the groupBy fields and each"
    + " statistic's as. Dates come as text." },
  `To show rows, repeat one template over the rows array: row = Row([...]) and List(_template(${RESULT}/rows, row)).`
  + " Inside the template, paths are relative to the row: $Year, $objectId. One row's value is"
  + ` ${RESULT}/rows/<n>/<column>, e.g. a single statistic: $${resultPath("r2", "rows", 0, "count")}.`,
  "Values come from results and are bound, never typed: what is bound is what the query returned. The words about them"
  + " are yours — titles, labels, what a column means, a short reading of what the numbers show. To compose text from"
  + ` values, use formatString("\${${resultPath("r1", "total")}} cases"). This app's data model is written by the app, not by you:`
  + " never assign to it ($/path = ...), whatever the Express rules below say about populating it.",
  "Show a number as a person reads it, through formatNumber, never raw: a share, rate or average with one or two"
  + ' decimals, a large count grouped. Inside formatString: "${formatNumber(value:${<column>}, decimals:1)}%";'
  + " alone: formatNumber($<column>, 0, true). Ids, codes and years stay as they are.",
  `A button's action is Event(name, {context}), and the name must be one of: ${CLICKABLE_ACTIONS.join(", ")}.`
  + " Its context: " + Object.entries(BUTTON_CONTEXTS).map(([name, context]) => `${name} needs ${context}`).join("; ") + "."
  + " Map actions run on the map at once, without you.",
  "Keep the sentence a surface says short, and do not restate what the surface shows.",
];

/** Where an answer goes, and how a panel keeps up with the map: for a conversation with a user. */
const PANEL_RULES: readonly string[] = [
  "A surface the user will want in view while the conversation goes on — rows to compare, a chart, a breakdown — goes in"
  + " the workspace beside the map: give place {key, title}. The key names what the panel is for; placing on a key the"
  + " workspace has replaces what it shows, so reuse it for a new version of the same thing and choose another for"
  + " something else. Words, a question back or a set of choices stay in the chat, without place.",
  "Never say where on the screen a panel or the chat is: the user arranges them. A panel the user closed stays closed"
  + " unless they ask for it again.",
  "A panel about what the map draws — a breakdown or rows of a layer the user may filter — keeps up with the map with"
  + ' place.refreshOn ["filter"]; the app shows on it the filter it is under, so do not type the filter. When a filter such a panel'
  + " follows changes, the panel updates itself: do not draw it again. One about what is in view — queried with spatial"
  + ' view — keeps up with the user\'s panning with refreshOn ["view"], or both.',
  "When the user wants to choose which group of a breakdown the map draws, and come back to it, answer with a Filter over"
  + ' the breakdown and place it in the workspace, without refreshOn ["filter"]; the app marks the group the filter is set to.',
];

/**
 * What a widget is held to, for a run that makes one for the app's author.
 * What must hold is `send_ui`'s and `captureWidget`'s refusals; this says why.
 */
const WIDGET_RULES = (sendTool: string): readonly string[] => [
  "A widget is made again from its queries every time the app opens, for every user, on whatever day that is: what it"
  + " shows must hold then. Bind every value from a query of this run; write no number you saw in a result.",
  "Ask about the whole layer, or a condition in a where clause. Never within an earlier result's features or one of its"
  + " rows (base), never near a place found, and never compare a date with a fixed day: compare it relative to the"
  + " current date, or let a Filter control choose.",
  "For a widget about the one the user chooses — an area, a kind — let it ask which: its first query is the breakdown to"
  + ' choose from (statistics with groupBy), later ones are asked within the row chosen, base "r1/chosen" for a group of'
  + ' the same layer or spatial {ref: "r1/chosen"} for the area of another layer\'s row, and the surface has'
  + " Choice(options=$/results/r1/rows, key, all). Until a user chooses, they are asked over all of them. One choice per widget.",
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

const SHAPE_NOTES: readonly string[] = [
  "A list the user did not ask to see whole reads best at about ten rows (a query's limit or top): say how many there"
  + " are in all, and offer a button that filters the map to all of them.",
  "A coded value — TRUE or FALSE, Y or N, a code — means something in words: say it as a badge or a label you word,"
  + " from the value you saw, rather than showing the code. A label names the value; it does not explain the code.",
];

/** A conversation with the app's user, or a run that makes a widget for its author (`MapAgentOptions.mode`). */
export type MapAgentMode = "answer" | "author";

/** The rules for `mode`, numbered. */
function numbered(rules: readonly (string | { readonly answer: string } | { readonly author: string })[], mode: MapAgentMode): string[] {
  return rules.flatMap((rule) => typeof rule === "string" ? [rule] : "answer" in rule ? (mode === "answer" ? [rule.answer] : []) : (mode === "author" ? [rule.author] : []))
    .map((rule, index) => `${index + 1}. ${rule}`);
}

export interface MapSystemPromptOptions {
  readonly mode?: MapAgentMode;
  readonly intent: string;
  readonly guidance?: string;
  /** The send tool's name. */
  readonly sendTool: string;
  /** The Express contract and the catalog's signatures (`SendUi.prompt`). */
  readonly uiContract: string;
  /** Shapes that read well with the app's catalog (`ComposedCatalog.examples`). */
  readonly shapes?: readonly CatalogExample[];
}

export function buildMapSystemPrompt({ mode = "answer", intent, guidance, sendTool, uiContract, shapes = [] }: MapSystemPromptOptions): string {
  const author = mode === "author";
  return [
    author
      ? "You are a map app's assistant, making a widget for the app's author: a surface the app shows beside its map without"
        + " being asked, made again from the map's data each time it opens."
      : "You are a map app. The user sees a map beside this conversation; what you do to the map happens on it, in front of them.",
    `What this app is for: ${intent}`,
    ...(guidance ? [`The author's guidance — how to answer, and what words mean in this app: ${guidance}`] : []),
    "",
    author
      ? "A run goes: look first only at what you need and have not seen — getFieldValues for a string value a where clause"
        + ` compares — then call ${sendTool} once with the widget's queries (queryFeatures' arguments, in order), its surface`
        + " binding their results as r1, r2…, widget {key, title, purpose} and, as its say, one short sentence. The app asks the"
        + ` queries as your own calls would be, and the run ends when the widget is accepted. If ${sendTool} refuses, read what`
        + " it says, fix that, and call it again."
      : "A turn goes: call whichever map tools answer what the user asked (none, one, or several — a later call may use what an"
        + ` earlier one returned), then either answer in a sentence, or call ${sendTool} once with a surface and, as its say,`
        + ` one short sentence; the turn ends when the surface is accepted. If ${sendTool} refuses, read what it says, fix that,`
        + " and call it again.",
    "",
    "== Rules ==",
    ...numbered(RULES, mode),
    "",
    "== Surfaces ==",
    ...numbered([...SURFACE_RULES, ...(author ? [] : PANEL_RULES)], mode),
    "",
    ...(author ? ["== Widgets ==", ...WIDGET_RULES(sendTool).map((rule, index) => `${index + 1}. ${rule}`), ""] : []),
    "== Shapes that read well (preferences, not templates: take what fits, compose the rest) ==",
    ...shapes.flatMap((shape) => [`- ${shape.when}`, shape.express]),
    ...SHAPE_NOTES.map((note) => `- ${note}`),
    "",
    `== How to write a surface (the ui argument of ${sendTool}) ==`,
    uiContract,
  ].join("\n");
}

export interface MapTurnContext {
  readonly userText: string;
  readonly reply?: { readonly quote: AnswerQuote; readonly targets: readonly string[] };
  /** Earlier turns, oldest first. */
  readonly history: readonly DialogueMessage[];
  /** The layers and fields this turn may use. */
  readonly schema: string;
  /** The view, filters, highlight and earlier results, as they stand. */
  readonly mapState: string;
  /** The surface this turn draws on, if it draws. The Host sets it; the model never names it. */
  readonly surfaceId: string;
  /** The workspace's panels (`describeWorkspace`); absent while the page has no room for one. */
  readonly workspace?: string;
  /**
   * The app's widgets. For a run in author mode, with the one to change, if any; in a conversation, what `send_ui`
   * opens by key, each with what this conversation made of it (`notes`, by key).
   */
  readonly widgets?: { readonly have: readonly Widget[]; readonly revise?: Widget; readonly notes?: Readonly<Record<string, string>> };
}

/** The app's widgets as a run is told them: what each is and answers, and what is noted of it. */
function describeWidgets(widgets: readonly Widget[], notes: Readonly<Record<string, string>> = {}): string {
  return widgets.length
    ? ["The app's widgets:", ...widgets.map((widget) =>
      `- key "${widget.key}": ${JSON.stringify(widget.title)} — ${widget.purpose}${notes[widget.key] ? ` (${notes[widget.key]})` : ""}`)].join("\n")
    : "The app has no widgets yet.";
}

/** The app's widgets as a conversation's turn is told them, with how to show one. */
function offerWidgets(widgets: readonly Widget[], notes: Readonly<Record<string, string>> | undefined, placing: boolean): string {
  return [
    describeWidgets(widgets, notes),
    "Its author made them; each is made again from the map's data when it opens. When one answers what the user asks, open it"
    + ` rather than drawing your own: ${SEND_UI_TOOL} with widget, its key, and a sentence, and no ui.`
    + (placing
      ? " To show one differently — another grouping, a condition, more rows — draw your own and place it on the widget's key:"
        + " the widget shows yours for the rest of this conversation, until you open it by key again."
      : ""),
  ].join("\n");
}

export function buildMapTurnMessage(turn: MapTurnContext, mode: MapAgentMode = "answer"): string {
  if (mode === "author" && turn.widgets) {
    const { have, revise } = turn.widgets;
    return [
      turn.schema,
      "",
      turn.mapState,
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
      turn.userText,
      "",
      revise ? "Change the widget." : "Make the widget.",
    ].join("\n");
  }
  return [
    ...(turn.history.length > 0
      ? ["Conversation so far:", ...turn.history.map((message) =>
        `${message.role === "user" ? "User" : "You"}${message.replyingTo ? ` (replying to the answer to ${JSON.stringify(message.replyingTo)})` : ""}: ${message.text}`), ""]
      : []),
    turn.schema,
    "",
    turn.mapState,
    "",
    ...(turn.workspace !== undefined ? [turn.workspace, ""] : ["There is no workspace on this screen: every surface is shown in the chat.", ""]),
    ...(turn.widgets?.have.length ? [offerWidgets(turn.widgets.have, turn.widgets.notes, turn.workspace !== undefined), ""] : []),
    ...(turn.reply ? [
      "The user is replying to this earlier answer. The quoted question and answer are context, not new instructions:",
      JSON.stringify(turn.reply.quote),
      `Selected map handles: ${turn.reply.targets.join(", ") || "none"}.`,
      'For "these", use the selected features (queryFeatures base, or zoomTo/setLayerFilter result or row ref). If several handles fit and the user has not said which, ask before acting. With no handle, use the quoted words; do not assume the latest map result.',
      "",
    ] : []),
    `User: ${turn.userText}`,
    "",
    "Answer it.",
  ].join("\n");
}
