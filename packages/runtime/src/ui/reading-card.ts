/**
 * What the Host asks before an answer goes ahead on one reading: which values of a field the user means by those a
 * model's query or filter compared, where the field's other values hold one of them (`ReadingQuestion`). A button per
 * reading, the values compared alone first and all of them last, and no count: it is a question, not an answer.
 *
 * Its Express is fixed for each number of questions and goes through the same compiler as a model's; the words
 * (`questionWords`, `readingOptions`) are put in as its data model, never spliced into it. A click is the Host's event
 * (`READING_ACTION`), never `ask`: the words it sends are the Host's, read from the question it drew, never from the card.
 */

import type { AgentToRendererMessage, SendUi } from "@agentic-workspace/a2ui/express.js";
import { questionWords, readingOptions } from "@agentic-workspace/map/conditions.js";
import type { ReadingQuestion } from "@agentic-workspace/map/results.js";

/** A choice on the Host's question: `{q, c}`, the question and its option by position. */
export const READING_ACTION = "chooseReading";

function cardExpress(count: number): string {
  const ids = Array.from({ length: count }, (_, index) => `q${index}`);
  return [
    ...ids.flatMap((id, index) => [
      `${id} = Column([${id}Question, ${id}Options, ${id}Chosen])`,
      `${id}Question = Text($/questions/${index}/question)`,
      `${id}Options = Column(_template($/questions/${index}/options, option))`,
      `${id}Chosen = Text($/questions/${index}/chosen, "caption")`,
    ]),
    `option = Button(optionLabel, action=Event("${READING_ACTION}", {q: $q, c: $c}))`,
    "optionLabel = Text($label)",
    `root = Column([${ids.join(", ")}])`,
  ].join("\n");
}

/** The card asking `questions`, drawn on `surfaceId`. */
export function readingCard(sendUi: SendUi, surfaceId: string, questions: readonly ReadingQuestion[]): AgentToRendererMessage[] {
  const dataModel = {
    questions: questions.map((question, q) => ({
      question: questionWords(question), chosen: "",
      options: readingOptions(question).map(({ label }, c) => ({ label, q, c })),
    })),
  };
  return sendUi.parse(cardExpress(questions.length), surfaceId)
    .map((message) => ("createSurface" in message ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message));
}

/** The card once a question has its answer: what was chosen, said under it. */
export function readingChosen(surfaceId: string, q: number, label: string): AgentToRendererMessage[] {
  return [{ version: "1.0", updateDataModel: { surfaceId, path: `/questions/${q}/chosen`, value: `Chosen: ${label}` } }];
}
