/**
 * The builder's questions to the author: the few decisions it cannot reasonably make itself, asked together.
 *
 * `askAuthor` takes one to three questions, each with the choice the builder recommends and one to three others, each
 * saying what choosing it means for the app. The recommendation is its own argument, so it is always there and always
 * first. The Host draws them as a card — fixed Express, the questions put in as its data model, like the plan card —
 * with an Other… row that the page answers by focusing the composer, with no model.
 *
 * One question asks at a click, as an idea row does: the choice's title is the author's message. Two or three are
 * answered one choice each, which the runner keeps, and sent together by Send answers, in words the Host writes. A card
 * holds until the next turn starts: answered, or put aside by what the author typed.
 */

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { ASK_ACTION } from "@agentic-workspace/chat/transcript.js";

export const ASK_AUTHOR_TOOL = "askAuthor";
/** A choice taken on a card of several questions; the runner answers it, not the model. */
export const CHOOSE_ANSWER_ACTION = "chooseAnswer";
/** A card's answers, all chosen, sent as the author's message. */
export const SEND_ANSWERS_ACTION = "sendAnswers";
export const SEND_ANSWERS_LABEL = "Send answers";
/** The page answers it: the author types their own answer. */
export const ANSWER_OTHER_ACTION = "answerOther";
export const MAX_QUESTIONS = 3;
/** Choices besides the recommended one. */
export const MAX_OTHER_CHOICES = 3;
export const MAX_QUESTION = 160;
export const MAX_CHOICE_TITLE = 64;
export const MAX_CHOICE_MEANS = 160;

export interface AuthorChoice {
  /** The answer as the author would say it. */
  readonly title: string;
  /** What choosing it means for the app. */
  readonly means: string;
}

export interface AuthorQuestion {
  readonly question: string;
  /** The recommended choice first. */
  readonly choices: readonly AuthorChoice[];
}

export interface AuthorQuestions {
  /** `q1`, `q2`…: the card's buttons carry it. */
  readonly id: string;
  readonly questions: readonly AuthorQuestion[];
}

const CHOICE_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", maxLength: MAX_CHOICE_TITLE, description: "The answer as the author would say it, in their language." },
    means: { type: "string", maxLength: MAX_CHOICE_MEANS, description: "What choosing it means for the app, in a short sentence." },
  },
  required: ["title", "means"],
  additionalProperties: false,
};

/** `askAuthor`'s parameters. */
export const ASK_AUTHOR_SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array", minItems: 1, maxItems: MAX_QUESTIONS,
      description: "The decisions only the author can make, each a question with the choice you recommend and the others.",
      items: {
        type: "object",
        properties: {
          question: { type: "string", maxLength: MAX_QUESTION, description: "The question, in the author's language." },
          recommended: { ...CHOICE_SCHEMA, description: "The choice you would make: shown first, marked recommended." },
          others: { type: "array", minItems: 1, maxItems: MAX_OTHER_CHOICES, items: CHOICE_SCHEMA, description: "The other likely answers." },
        },
        required: ["question", "recommended", "others"],
        additionalProperties: false,
      },
    },
    say: { type: "string", description: "A sentence to the author, in their language, before the questions: what you are deciding and why it is theirs." },
  },
  required: ["questions", "say"],
  additionalProperties: false,
};

function choiceOf(value: unknown, where: string): AuthorChoice {
  const { title, means, ...rest } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  if (Object.keys(rest).length > 0) throw new Error(`${where} has ${Object.keys(rest).map((name) => `"${name}"`).join(", ")}: give title and means.`);
  if (typeof title !== "string" || !title.trim() || title.trim().length > MAX_CHOICE_TITLE) throw new Error(`${where}.title must be a short answer, at most ${MAX_CHOICE_TITLE} characters.`);
  if (typeof means !== "string" || !means.trim() || means.trim().length > MAX_CHOICE_MEANS) throw new Error(`${where}.means must say what it means for the app, at most ${MAX_CHOICE_MEANS} characters.`);
  return { title: title.trim(), means: means.trim() };
}

/** `askAuthor`'s arguments checked: one to three questions, each a recommended choice and one to three others, no two alike. Throws what to fix. */
export function checkQuestions(args: unknown, id: string): AuthorQuestions {
  const { questions, ...rest } = (args ?? {}) as Record<string, unknown>;
  const extra = Object.keys(rest).filter((name) => name !== "say");
  if (extra.length > 0) throw new Error(`askAuthor has ${extra.map((name) => `"${name}"`).join(", ")}: give questions and say.`);
  if (!Array.isArray(questions) || questions.length === 0 || questions.length > MAX_QUESTIONS) {
    throw new Error(`questions must hold 1 to ${MAX_QUESTIONS} questions: only the decisions you cannot reasonably make yourself.`);
  }
  const asked = questions.map((entry, index): AuthorQuestion => {
    const where = `questions[${index}]`;
    const { question, recommended, others, ...more } = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    if (Object.keys(more).length > 0) throw new Error(`${where} has ${Object.keys(more).map((name) => `"${name}"`).join(", ")}: give question, recommended and others.`);
    if (typeof question !== "string" || !question.trim() || question.trim().length > MAX_QUESTION) throw new Error(`${where}.question must be a question, at most ${MAX_QUESTION} characters.`);
    if (!Array.isArray(others) || others.length === 0 || others.length > MAX_OTHER_CHOICES) throw new Error(`${where}.others must hold 1 to ${MAX_OTHER_CHOICES} other choices.`);
    const choices = [choiceOf(recommended, `${where}.recommended`), ...others.map((other, at) => choiceOf(other, `${where}.others[${at}]`))];
    const titles = choices.map((choice) => choice.title.toLowerCase());
    const twice = titles.find((title, at) => titles.indexOf(title) !== at);
    if (twice !== undefined) throw new Error(`${where} offers "${choices[titles.indexOf(twice)]!.title}" twice: give each choice once.`);
    return { question: question.trim(), choices };
  });
  const questionsSeen = asked.map((each) => each.question.toLowerCase());
  if (new Set(questionsSeen).size !== questionsSeen.length) throw new Error("two questions are the same: ask each once.");
  return { id, questions: asked };
}

/** The card as the next turns read it: what the author was asked. */
export function questionsText({ questions }: AuthorQuestions): string {
  return [
    `Asked the author (a card; they answer with a choice or in their own words):`,
    ...questions.map(({ question, choices }, index) => `${index + 1}. ${question} ${choices.map((choice, at) => `${JSON.stringify(choice.title)}${at === 0 ? " (recommended)" : ""}: ${choice.means}`).join("; ")}.`),
  ].join("\n");
}

/** The author's message for a card's answers, one per question, by choice index. */
export function answersText({ questions }: AuthorQuestions, chosen: readonly number[]): string {
  return questions.map(({ question, choices }, index) => `${question} ${choices[chosen[index]!]?.title ?? ""}`).join("\n");
}

/** Whether each question has a choice. */
export const allChosen = ({ questions }: AuthorQuestions, chosen: readonly (number | undefined)[]): boolean =>
  questions.every((_, index) => chosen[index] !== undefined);

/**
 * The card's Express: fixed for one question, and for each count of several, with every word of the model's in the
 * data model.
 */
function cardExpress(count: number): string {
  const several = count > 1;
  const ids = Array.from({ length: count }, (_, index) => `q${index}`);
  return [
    ...ids.flatMap((id, index) => [
      `${id} = Column([${id}Question, ${id}Choices${several ? `, ${id}Answer` : ""}])`,
      `${id}Question = Text($/questions/${index}/question)`,
      `${id}Choices = Column(_template($/questions/${index}/choices, choice))`,
      ...(several ? [`${id}Answer = Text($/questions/${index}/answer, "caption")`] : []),
    ]),
    several
      ? `choice = ChoiceRow($label, $detail, $/open, Event("${CHOOSE_ANSWER_ACTION}", {id: $/id, q: $q, c: $c}))`
      : `choice = ChoiceRow($label, $detail, $/open, Event("${ASK_ACTION}", {text: $text}))`,
    `other = ChoiceRow("Other…", "Answer in your own words in the box below.", $/open, Event("${ANSWER_OTHER_ACTION}", {id: $/id}))`,
    ...(several ? [
      `body = Column([${[...ids, "other"].join(", ")}])`,
      `send = Button(Text("${SEND_ANSWERS_LABEL}"), checks=[{condition: $/open, message: "Answered."}, {condition: $/complete, message: "Choose an answer to each question."}], action=Event("${SEND_ANSWERS_ACTION}", {id: $/id}))`,
      "root = ActionCard(body, Row([send], justify=\"end\"))",
    ] : [`root = Column([${[...ids, "other"].join(", ")}])`]),
  ].join("\n");
}

const NO_ANSWER = "Not answered yet";

/** The card for `asked`, drawn on `surfaceId`. */
export function questionsCard(catalog: ComposedCatalog<ComponentApi>, asked: AuthorQuestions, surfaceId: string): AgentToRendererMessage[] {
  const dataModel = {
    id: asked.id, open: true, complete: false,
    questions: asked.questions.map(({ question, choices }, q) => ({
      question, answer: NO_ANSWER,
      choices: choices.map(({ title, means }, c) => ({ label: c === 0 ? `${title} (recommended)` : title, detail: means, text: title, q, c })),
    })),
  };
  return createSendUi(catalog.catalog, { macros: catalog.macros }).parse(cardExpress(asked.questions.length), surfaceId)
    .map((message) => ("createSurface" in message ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message));
}

/** What a card shows, as its answers and the turn now stand: whether it still takes answers, and each one chosen. */
export function questionsState(surfaceId: string, asked: AuthorQuestions, chosen: readonly (number | undefined)[], open: boolean): AgentToRendererMessage[] {
  return [
    { version: "1.0", updateDataModel: { surfaceId, path: "/open", value: open } },
    { version: "1.0", updateDataModel: { surfaceId, path: "/complete", value: allChosen(asked, chosen) } },
    ...asked.questions.map((question, q) => ({ version: "1.0" as const, updateDataModel: {
      surfaceId, path: `/questions/${q}/answer`, value: chosen[q] === undefined ? NO_ANSWER : `Your answer: ${question.choices[chosen[q]!]!.title}`,
    } })),
  ];
}
