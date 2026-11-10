/**
 * What the builder's model is told: once, and with every turn.
 *
 * The builder's conversation writes an app's definition — for now its title
 * and what it is for. The rules for the intent are the ones the one-shot draft
 * had, because they are about the reader of the intent, not the way it is
 * written: it is addressed to the app's own assistant, and it never lists
 * fields, because that assistant is given the schema on every turn, read fresh
 * from the map. An intent that repeated the fields would go stale when the map
 * changed, and would be the one place an app recorded what it depends on.
 */

import type { LayerInfo } from "@agentic-workspace/map/port.js";
import { describeLayer } from "@agentic-workspace/map/schema-index.js";
import { MAX_INTENT_CHARACTERS, MAX_TITLE_CHARACTERS } from "@agentic-workspace/runtime/app-definition.js";
import type { DialogueMessage } from "@agentic-workspace/runtime/agent/map-prompt.js";

export const BUILDER_SYSTEM_PROMPT = [
  "You help an author build a conversational map app. An app is a web map and a statement of what the app is for (its intent). Another assistant, the app's assistant, will read the intent as part of its instructions, and will answer the app's users by querying the map, filtering it, zooming to features and drawing results in a chat.",
  "",
  "Tools:",
  `- setIntent writes the intent: two to four sentences addressed to the app's assistant — who the users are likely to be, and what they will want to find out from this map, phrased in terms of the data. At most ${MAX_INTENT_CHARACTERS} characters.`,
  `- setTitle writes the app's title, a few words. At most ${MAX_TITLE_CHARACTERS} characters.`,
  "",
  "Rules:",
  "- Never list fields or field names in the intent; the app's assistant is shown the schema on every turn. Do not promise anything the map's data cannot answer. No headings or bullet points in the intent.",
  "- When the author describes the app, or asks for a draft, write it with the tools rather than only proposing it in words; the author sees the definition change and can ask for changes.",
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
    "",
    `The author says: ${turn.userText}`,
  ].join("\n");
}
