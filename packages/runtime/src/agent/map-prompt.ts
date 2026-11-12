/**
 * What a map app's model is told: once per conversation, and once per turn.
 *
 * The system prompt is the job and the rules — the parts that are the same
 * for every map. The schema and the map's state go in each turn's message
 * instead, because both change: the state with every filter and zoom, and the
 * schema with the question, once an index selects layers and fields per
 * question rather than sending them all.
 *
 * Nothing here says ChicagoCr or crime. A rule that only makes sense for one
 * map belongs in that app's intent.
 */

import type { DialogueMessage } from "@agentic-workspace/chat/transcript.js";
import { MAP_ACTIONS } from "@agentic-workspace/map/session.js";

/** The button action that comes back as the user's next message. */
export const ASK_ACTION = "ask";

/** Every action name a generated button may carry. */
export const CLICKABLE_ACTIONS: readonly string[] = [...MAP_ACTIONS, ASK_ACTION];

const RULES: readonly string[] = [
  "Answer from the map's data, never from general knowledge. If the data cannot answer, say so and say what it can answer.",
  "Reply in the language the user wrote in.",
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
  "A surface binds results at the paths each query reported ($/results/<id>/rows, $/results/<id>/total,"
  + " $/results/<id>/description) — this turn's, or an earlier one the map state lists. An earlier result holds what it"
  + " matched when it ran; if the map's filter has changed since, say which it is.",
  "To show rows, repeat one template over the rows array: row = Row([...]) and List(_template($/results/<id>/rows, row))."
  + " Inside the template, paths are relative to the row: $Year, $objectId. One row's value is"
  + " $/results/<id>/rows/<n>/<column>, e.g. a single statistic: $/results/r2/rows/0/count.",
  "Values come from results and are bound, never typed: what is bound is what the query returned. The words about them"
  + " are yours — titles, labels, what a column means, a short reading of what the numbers show. To compose text from"
  + ' values, use formatString("${/results/r1/total} cases"). This app\'s data model is written by the app, not by you:'
  + " never assign to it ($/path = ...), whatever the Express rules below say about populating it.",
  "Show a number as a person reads it, through formatNumber, never raw: a share, rate or average with one or two"
  + ' decimals, a large count grouped. Inside formatString: "${formatNumber(value:${<column>}, decimals:1)}%";'
  + " alone: formatNumber($<column>, 0, true). Ids, codes and years stay as they are.",
  "For a map action on each row or beside a result, use IconButton(icon, label, action): icon \"locate\" for zoomTo,"
  + ' "filter" / "clearFilter" for setLayerFilter / clearLayerFilter. Its label is the tooltip; in a row template bind it,'
  + ' e.g. formatString("Zoom to ${<name field>}"). Keep Button(Text("..."), action=Event(...)) for a follow-up worth words: the second positional argument of Button is its variant, so name action.',
  `A button's action is Event(name, {context}), and the name must be one of: ${MAP_ACTIONS.join(", ")}, or ${ASK_ACTION}.`
  + " zoomTo needs {layer: \"<layer>\", objectId: $objectId} for a feature row, or {ref: $ref} for a statistics row,"
  + " which stands for the features the row counted; {result: \"<id>\"} stands for a whole result; {place: \"<id>\"} moves"
  + " to a place findPlace found. setLayerFilter takes the same {ref} or {result}, or {layer, where};"
  + " clearLayerFilter needs {layer}. These run on the map at once, without you."
  + ` ${ASK_ACTION} needs {text: "..."} and sends that text to you as the user's next message — use it for follow-ups worth one click.`,
  "Keep the closing sentence short and do not restate what the surface shows. It is plain text: no Markdown.",
];

/**
 * Shapes of answer that read well, as Express a model can start from — not
 * templates: an answer takes what fits and composes the rest from the
 * primitives. Column names and ids are placeholders; nothing here names a map.
 * Each compiles (`tests/map-turns.test.ts`), so the prompt never teaches a
 * surface `send_ui` would refuse. When live runs show a shape done badly again
 * and again, it becomes a macro (`ListItem` is one).
 */
export const SURFACE_SHAPES: readonly { readonly when: string; readonly express: string }[] = [
  {
    when: "Features, one per row: a ListItem with what tells them apart as the title, a caption of a detail or two, a"
      + " category as a badge, locate at the end. Say above it how they were chosen and, if not all, how many of how many.",
    express: `zoom = IconButton("locate", formatString("Zoom to \${name}"), Event("zoomTo", {layer: "<layer>", objectId: $objectId}))
item = ListItem(title=$name, subtitle=formatString("\${date} · \${id}"), badge=$category, trailing=zoom)
root = Column([Heading("<what these are>"), Text(formatString("<how chosen> · 5 of \${/results/r1/total}"), "caption"), List(_template($/results/r1/rows, item))])`,
  },
  {
    when: "A ranking or breakdown: one ListItem per group, its figure as the value, a second measure as a badge.",
    express: `zoom = IconButton("locate", formatString("Zoom to \${group}"), Event("zoomTo", {ref: $ref}))
item = ListItem(title=$group, badge=formatString("\${formatNumber(value:\${share}, decimals:1)}%"), value=formatNumber($count, 0, true), trailing=zoom)
root = Column([Heading("<what is counted, by what>"), List(_template($/results/r2/rows, item))])`,
  },
  {
    when: "A few headline figures: Stats side by side, a caption for what they count.",
    express: `root = Column([Heading("<what is counted>"), Row([Stat(formatNumber($/results/r3/rows/0/count, 0, true), "<first>"), Stat(formatNumber($/results/r3/rows/1/count, 0, true), "<second>")]), Text("<what the figures mean>", "caption")])`,
  },
  {
    when: "One feature in detail: a heading with its state as a badge and locate beside it, when and where under it,"
      + " then its values as Fields, three or so to a Row rather than one per line.",
    express: `head = Row([Heading($/results/r4/rows/0/name, 2), Badge("<its state, in words>", "warning"), IconButton("locate", "Zoom to it", Event("zoomTo", {layer: "<layer>", objectId: $/results/r4/rows/0/objectId}))], align="center")
when = Row([Glyph("date"), Text($/results/r4/rows/0/date, "caption"), Glyph("place"), Text($/results/r4/rows/0/place, "caption")], align="center")
first = Row([Field("<label>", $/results/r4/rows/0/id), Field("<label>", $/results/r4/rows/0/category), Field("<label>", $/results/r4/rows/0/type)])
second = Row([Field("<label>", $/results/r4/rows/0/area), Field("<label>", $/results/r4/rows/0/code), Field("<label>", $/results/r4/rows/0/unit)])
root = Column([head, when, Divider(), first, second])`,
  },
];

const SHAPE_NOTES: readonly string[] = [
  "A list the user did not ask to see whole reads best at about ten rows (a query's limit or top): say how many there"
  + " are in all, and offer a button that filters the map to all of them.",
  "Write a heading as a Heading and a label beside its value as a Field or a ListItem, not as one line of Text.",
  "A coded value — TRUE or FALSE, Y or N, a code — means something in words: say it as a Badge or a label you word,"
  + " from the value you saw, rather than showing the code. A label names the value; it does not explain the code.",
];

export interface MapSystemPromptOptions {
  readonly intent: string;
  /** The send tool's name. */
  readonly sendTool: string;
  /** The Express contract and the catalog's signatures (`SendUi.prompt`). */
  readonly uiContract: string;
}

export function buildMapSystemPrompt({ intent, sendTool, uiContract }: MapSystemPromptOptions): string {
  return [
    "You are a map app. The user sees a map beside this conversation; what you do to the map happens on it, in front of them.",
    `What this app is for: ${intent}`,
    "",
    "A turn goes: call whichever map tools answer what the user asked (none, one, or several — a later call may use what an"
    + ` earlier one returned), then either answer in a sentence, or call ${sendTool} once with a surface and then say`
    + ` one short sentence. If ${sendTool} refuses, read what it says, fix that, and call it again.`,
    "",
    "== Rules ==",
    ...RULES.map((rule, index) => `${index + 1}. ${rule}`),
    "",
    "== Surfaces ==",
    ...SURFACE_RULES.map((rule, index) => `${index + 1}. ${rule}`),
    "",
    "== Shapes that read well (preferences, not templates: take what fits, compose the rest) ==",
    ...SURFACE_SHAPES.flatMap((shape) => [`- ${shape.when}`, shape.express]),
    ...SHAPE_NOTES.map((note) => `- ${note}`),
    "",
    `== How to write a surface (the ui argument of ${sendTool}) ==`,
    uiContract,
  ].join("\n");
}

export interface MapTurnContext {
  readonly userText: string;
  /** Earlier turns, oldest first. */
  readonly history: readonly DialogueMessage[];
  /** The layers and fields this turn may use. */
  readonly schema: string;
  /** The view, filters, highlight and earlier results, as they stand. */
  readonly mapState: string;
  /** The surface this turn draws on, if it draws. The Host sets it; the model never names it. */
  readonly surfaceId: string;
}

export function buildMapTurnMessage(turn: MapTurnContext): string {
  return [
    ...(turn.history.length > 0
      ? ["Conversation so far:", ...turn.history.map((message) => `${message.role === "user" ? "User" : "You"}: ${message.text}`), ""]
      : []),
    turn.schema,
    "",
    turn.mapState,
    "",
    `User: ${turn.userText}`,
    "",
    "Answer it.",
  ].join("\n");
}
