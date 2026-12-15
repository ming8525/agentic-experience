/**
 * What the Host draws under an answer or in a panel: the conditions its queries counted, in plain words, so an answer
 * that took one reading of a question shows which. "Counted" for the results a surface binds; "Asked this turn" for
 * a text answer, whose words may rest on any of its turn's queries, some only looked at on the way.
 *
 * Its Express is fixed and goes through the same compiler as a model's; the lines (`countedLines`, `keptLine`) are put
 * in as its data model, never spliced into it. The model writes none of it and is not told it.
 */

import type { AgentToRendererMessage, SendUi } from "@agentic-workspace/a2ui/express.js";

export interface ConditionsBlock {
  /** "Counted" or "Asked this turn"; a panel's folded, "Counted: " and the one line it shows (`foldedCounted`). */
  readonly heading: string;
  readonly lines: readonly string[];
}

const EXPRESS = `heading = Text($/heading, "caption")
line = Text($text, "caption")
lines = Column(_template($/lines, line))
root = Column([heading, lines])`;

const dataOf = (block: ConditionsBlock) => ({ heading: block.heading, lines: block.lines.map((text) => ({ text })) });

/** The block on `surfaceId`, drawn afresh. */
export function conditionsSurface(sendUi: SendUi, surfaceId: string, block: ConditionsBlock): AgentToRendererMessage[] {
  const dataModel = dataOf(block);
  return sendUi.parse(EXPRESS, surfaceId).map((message) => ("createSurface" in message
    ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message));
}

/** The block on `surfaceId` with new lines: a panel asked again says what it was asked with this time. */
export function conditionsUpdate(surfaceId: string, block: ConditionsBlock): AgentToRendererMessage[] {
  const data = dataOf(block);
  return [
    { version: "1.0", updateDataModel: { surfaceId, path: "/heading", value: data.heading } },
    { version: "1.0", updateDataModel: { surfaceId, path: "/lines", value: data.lines } },
  ];
}
