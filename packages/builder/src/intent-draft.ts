/**
 * A first draft of what an app is for, written by a model from the map.
 *
 * The author edits it; the draft only saves them a blank page. It is one model
 * call with no tools: the map's title and schema in, a few sentences out.
 *
 * The intent says what the app is for, not what is in the map. The app's model
 * is given the schema every turn, read fresh from the map; an intent that
 * repeated the fields would go stale the day the map changed, and would be the
 * one place an app recorded what it depends on — which it deliberately does not.
 */

import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";

import type { LayerInfo } from "@agentic-workspace/map/port.js";
import { describeLayer } from "@agentic-workspace/map/schema-index.js";
import { MAX_INTENT_CHARACTERS } from "@agentic-workspace/runtime/app-definition.js";

export const INTENT_DRAFT_PROMPT = [
  "You write the purpose statement of a conversational map app. Another assistant will read it as part of its instructions, and will answer the app's users by querying the map, filtering it, zooming to features and drawing results in the chat.",
  "Write two to four sentences, addressed to that assistant: who the users are likely to be, and what they will want to find out from this map, phrased in terms of the data.",
  "Do not list fields or field names; the assistant is shown the schema on every turn. Do not promise anything the map's data cannot answer. No headings, no bullet points, no quotation marks around the whole text.",
  "If the author left a note, follow it and write in the note's language. Otherwise write in English.",
].join("\n");

export interface IntentDraftInput {
  readonly mapTitle: string;
  readonly layers: readonly LayerInfo[];
  /** What the author already has in mind, if anything. */
  readonly note?: string;
}

export class IntentDraftError extends Error {}

export function buildIntentDraftMessage({ mapTitle, layers, note }: IntentDraftInput): string {
  return [
    `Web map: ${mapTitle}`,
    "",
    ...layers.map(describeLayer),
    "",
    note?.trim() ? `The author's note: ${note.trim()}` : "The author left no note.",
  ].join("\n");
}

export async function draftIntent(model: BaseLanguageModel, input: IntentDraftInput, signal?: AbortSignal): Promise<string> {
  if (input.layers.length === 0) throw new IntentDraftError("This web map has no feature layers, so there is nothing for an app to ask about.");
  const reply = await model.invoke([new SystemMessage(INTENT_DRAFT_PROMPT), new HumanMessage(buildIntentDraftMessage(input))], { signal });
  const content = (reply as { content?: unknown }).content;
  const text = (typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => (typeof part === "string" ? part : (part as { text?: unknown }).text ?? "")).join("")
      : "").trim();
  if (!text) throw new IntentDraftError("The model returned no draft.");
  // A draft past the limit would be refused at save; trimming it here would
  // cut a sentence in half. Say so, and let the author decide.
  if (text.length > MAX_INTENT_CHARACTERS) throw new IntentDraftError(`The draft came back ${text.length} characters long, over the ${MAX_INTENT_CHARACTERS} an intent may have.`);
  return text;
}
