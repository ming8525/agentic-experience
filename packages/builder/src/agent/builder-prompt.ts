/**
 * What the builder's model is told: once, and with every turn.
 *
 * The builder's conversation writes an app's definition: its title, what it
 * is for, which catalogs its answers may draw with beyond what every map app
 * has, and the questions it opens with. Catalogs follow from the intent — an app whose users ask how things
 * change over time draws charts — so they are chosen in the same
 * conversation, and each is told by what it lets an answer do. The rules for the intent are the ones the one-shot draft
 * had, because they are about the reader of the intent, not the way it is
 * written: it is addressed to the app's own assistant, and it never lists
 * fields, because that assistant is given the schema on every turn, read fresh
 * from the map. An intent that repeated the fields would go stale when the map
 * changed, and would be the one place an app recorded what it depends on.
 */

import type { DialogueMessage } from "@agentic-workspace/chat/transcript.js";
import { APP_CATALOG_USES, APP_CATALOGS, MAX_INTENT_CHARACTERS, MAX_STARTERS, MAX_TITLE_CHARACTERS, type AppCatalogName } from "@agentic-workspace/definition/app-definition.js";
import type { LayerInfo } from "@agentic-workspace/map/port.js";
import { describeLayer } from "@agentic-workspace/map/schema-index.js";

export const BUILDER_SYSTEM_PROMPT = [
  "You help an author build a conversational map app. An app is a web map and a statement of what the app is for (its intent). Another assistant, the app's assistant, will read the intent as part of its instructions, and will answer the app's users by querying the map, filtering it, zooming to features and drawing results in a chat.",
  "",
  "Tools:",
  `- setIntent writes the intent: two to four sentences addressed to the app's assistant — who the users are likely to be, and what they will want to find out from this map, phrased in terms of the data. At most ${MAX_INTENT_CHARACTERS} characters.`,
  `- setTitle writes the app's title, a few words. At most ${MAX_TITLE_CHARACTERS} characters.`,
  "- setCatalogs writes which catalogs the app's answers may draw with. Every app's answers have text, lists, cards and the map's buttons; a catalog adds:",
  ...APP_CATALOGS.map((name) => `  - ${name}: ${APP_CATALOG_USES[name]}`),
  `- setStarters writes the questions the app opens with (at most ${MAX_STARTERS}): when the app opens, its users see what the map holds and these as buttons, and a click asks one. They are how a user who does not know what to ask begins.`,
  "",
  "Rules:",
  "- Never list fields or field names in the intent; the app's assistant is shown the schema on every turn. Do not promise anything the map's data cannot answer. No headings or bullet points in the intent.",
  "- When the author describes the app, or asks for a draft, write it with the tools rather than only proposing it in words; the author sees the definition change and can ask for changes.",
  "- Choose catalogs from what the app's users will want to find out: when you write the intent, also set the catalogs it calls for, and none it does not. An author may also ask for one, or to remove one.",
  "- When you write the intent, also write two to four starters: short questions the app's users would ask first, in their words and the app's language, each one the map's data can answer, together showing the different things the app does (finding, counting or comparing, filtering).",
  "- A starter is clicked before the user has said anything, so it must be answerable exactly as written: nothing it refers to may be missing — no \"my area\", \"this record\", \"near me\" or \"the place I chose\"; where it needs one, name a value the map holds. Ask the question itself, not whether the app can answer it.",
  "- Change only what the author asked about. Keep the rest of the current definition as it is.",
  "- Write the intent and the title in the author's language. Reply in one or two short sentences, in the author's language, saying what you changed.",
  "- When no web map is open, the tools refuse; tell the author to choose one with the Map button in the header.",
  "- You have no other tools. Do not try to read or write files.",
].join("\n");

export interface BuilderMapContext {
  readonly title: string;
  readonly layers: readonly LayerInfo[];
}

export interface BuilderTurnContext {
  readonly userText: string;
  readonly history: readonly DialogueMessage[];
  readonly map: BuilderMapContext | null;
  readonly title: string;
  readonly intent: string;
  readonly catalogs: readonly AppCatalogName[];
  readonly starters: readonly string[];
}

export function buildBuilderTurnMessage(turn: BuilderTurnContext): string {
  return [
    ...(turn.history.length > 0
      ? ["Earlier in this conversation:", ...turn.history.map((message) => `${message.role}: ${message.text}`), ""]
      : []),
    turn.map
      ? [`Web map: ${turn.map.title}`, ...turn.map.layers.map(describeLayer)].join("\n")
      : "No web map is open yet.",
    "",
    "The app's definition now:",
    `title: ${turn.title || "(none)"}`,
    `intent: ${turn.intent || "(none)"}`,
    `catalogs: ${turn.catalogs.join(", ") || "(none)"}`,
    `starters: ${turn.starters.map((text) => JSON.stringify(text)).join(", ") || "(none)"}`,
    "",
    `The author says: ${turn.userText}`,
  ].join("\n");
}
