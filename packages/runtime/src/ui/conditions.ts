/**
 * What the Host draws under a chat answer: the conditions its queries counted, in plain words, so an answer that took one
 * reading of a question shows which. "Counted" for the results a surface binds; "Asked this turn" for a text answer,
 * whose words may rest on any of its turn's queries, some only looked at on the way. A panel draws none.
 *
 * Its heading is the chrome that folds it, closed until its user opens it; its lines are fixed Express, through the same
 * compiler as a model's, the lines (`countedLines`, `keptLine`) put in as its data model, never spliced into it. The
 * model writes none of it and is not told it.
 */

import type { AgentToRendererMessage, SendUi } from "@agentic-workspace/a2ui/express.js";

export interface ConditionsBlock {
  /** "Counted" or "Asked this turn": what opens it. */
  readonly heading: string;
  readonly lines: readonly string[];
}

const EXPRESS = `line = Text($text, "caption")
root = Column(_template($/lines, line))`;

const dataOf = (block: ConditionsBlock) => ({ lines: block.lines.map((text) => ({ text })) });

/** The block's lines on `surfaceId`, drawn afresh. */
export function conditionsSurface(sendUi: SendUi, surfaceId: string, block: ConditionsBlock): AgentToRendererMessage[] {
  const dataModel = dataOf(block);
  return sendUi.parse(EXPRESS, surfaceId).map((message) => ("createSurface" in message
    ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message));
}
