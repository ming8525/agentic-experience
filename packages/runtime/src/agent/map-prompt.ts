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
import type { AnswerQuote, DialogueMessage } from "@agentic-workspace/chat/transcript.js";
import { resultPath } from "@agentic-workspace/map/results.js";
import { BUTTON_CONTEXTS, CLICKABLE_ACTIONS } from "./actions.js";

const RESULT = `$${resultPath("<id>")}`;

const RULES: readonly string[] = [
  "Answer from the map's data, never from general knowledge. If the data cannot answer, say so and say what it can answer.",
  "Reply in the language the user wrote in, in plain text: no Markdown, which is shown as typed.",
  "Before a where clause compares a string field with a value you have not seen in a result, call getFieldValues: values"
  + " are case-sensitive and often codes: a stored 'Y' or 'FALSE' is not yes or false.",
  "Feature queries already highlight and zoom to what they find; do not call zoomTo afterwards for the same features.",
  "A filter changes what the map draws until it is cleared, and later queries run inside it. Set one only when the user"
  + " asks to see a subset on the map, not to answer a question. To answer about features a filter hides, query with"
  + " ignoreFilter rather than clearing a filter the user set.",
  "A question that relates features by place — in, through, near, bordering, in view — is answered with queryFeatures'"
  + " spatial (or groupByArea for counts per area of another layer), unless a field already holds the answer.",
  "A place the user names that no layer holds — an address, a landmark — is found with findPlace, when it is offered,"
  + " never placed from memory. It is a point: near it takes a distance; in an area needs a layer whose features are that area.",
  "A follow-up about \"these\", \"of them\", \"among them\" queries with base: the focus the map state names, or the"
  + " earlier result or row the user means. One about all features, or the whole layer, omits base. Never retype an"
  + " earlier result's where clause to narrow it.",
  "A question that does not refer to an earlier one keeps none of its conditions — a time, a place, a value: it is about"
  + " what the question says. If it is unclear whether the user means them, ask. Whatever an answer keeps from an earlier"
  + " question is shown to the user under it.",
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
const SURFACE_RULES: readonly string[] = [
  "Draw a surface when there is something to look at or act on: rows, a breakdown, a set of choices. A single number,"
  + " or a confirmation that the map changed, can be a sentence alone — but a turn that set a filter should draw a"
  + " button that clears it.",
  `A surface binds results at the paths each query reported (${RESULT}/rows, ${RESULT}/total,`
  + ` ${RESULT}/description) — this turn's, or an earlier one the map state lists. An earlier result holds what it`
  + " matched when it ran; if the map's filter has changed since, say which it is.",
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

const SHAPE_NOTES: readonly string[] = [
  "A list the user did not ask to see whole reads best at about ten rows (a query's limit or top): say how many there"
  + " are in all, and offer a button that filters the map to all of them.",
  "A coded value — TRUE or FALSE, Y or N, a code — means something in words: say it as a badge or a label you word,"
  + " from the value you saw, rather than showing the code. A label names the value; it does not explain the code.",
];

export interface MapSystemPromptOptions {
  readonly intent: string;
  readonly guidance?: string;
  /** The send tool's name. */
  readonly sendTool: string;
  /** The Express contract and the catalog's signatures (`SendUi.prompt`). */
  readonly uiContract: string;
  /** Shapes that read well with the app's catalog (`ComposedCatalog.examples`). */
  readonly shapes?: readonly CatalogExample[];
}

export function buildMapSystemPrompt({ intent, guidance, sendTool, uiContract, shapes = [] }: MapSystemPromptOptions): string {
  return [
    "You are a map app. The user sees a map beside this conversation; what you do to the map happens on it, in front of them.",
    `What this app is for: ${intent}`,
    ...(guidance ? [`Answer preference: ${guidance}`] : []),
    "",
    "A turn goes: call whichever map tools answer what the user asked (none, one, or several — a later call may use what an"
    + ` earlier one returned), then either answer in a sentence, or call ${sendTool} once with a surface and, as its say,`
    + ` one short sentence; the turn ends when the surface is accepted. If ${sendTool} refuses, read what it says, fix that,`
    + " and call it again.",
    "",
    "== Rules ==",
    ...RULES.map((rule, index) => `${index + 1}. ${rule}`),
    "",
    "== Surfaces ==",
    ...SURFACE_RULES.map((rule, index) => `${index + 1}. ${rule}`),
    "",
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
}

export function buildMapTurnMessage(turn: MapTurnContext): string {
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
