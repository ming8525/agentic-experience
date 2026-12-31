/**
 * A conversation as a saved workspace keeps it and takes it back (`definition/workspace-conversation.ts`), with no model and
 * nothing asked of the map.
 *
 * Kept: every entry but those each opening makes anew, the app's opening, the divider and what was not put back. An answer
 * drawn in the chat is kept as it was compiled and accepted, with its results; one placed as a panel by its words, and what
 * it showed is not. Taken back, an answer is drawn from the same components and data, so it is
 * what it was; its buttons act on the results it names, held again under their ids.
 *
 * It is taken back from the record alone (`takeBack`), before there is a map or a session, so it is read while they load;
 * the conversation then goes on in the same transcript, with the same surfaces, once they are there.
 *
 * What answered an entry is told by `drawnBy`, for one taken back as for one just answered.
 */

import { createTranscript, momentText, type AnswerQuote, type ChatEntry, type Transcript } from "@agentic-workspace/chat/transcript.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { componentsOf } from "@agentic-workspace/a2ui/tree.js";
import { bindsLayerRows, boundResults, withResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { resultsNamed, type SavedAnswer, type SavedConversation, type SavedEntry, type SavedPlaced, type SavedQuote, type SavedSurfaceEntry } from "@agentic-workspace/definition/workspace-conversation.js";
import { readingOptions } from "@agentic-workspace/map/conditions.js";
import type { ReadingQuestion } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { readingChosen } from "../ui/reading-card.js";
import { showsOf, type ConversationSurface, type SurfaceRenderer } from "./surface-panels.js";

/** The Host's question which reading is meant, drawn in the chat: what it asks and what was chosen, open until the user's next message. */
export interface QuestionCard<S> {
  readonly asked: readonly ReadingQuestion[];
  readonly view: S;
  readonly replyTo?: AnswerQuote;
  readonly chosen: number[];
  open: boolean;
}

/** What an answer of the conversation drew: the results it was answered with, and the panel it was placed as, if it was. */
export interface Drawn {
  readonly title: string;
  readonly shows: readonly string[];
  readonly placed?: Pick<SavedPlaced, "key" | "title">;
}

/** A conversation as it starts: a saved one taken back, read until its workspace is set out, or an empty one. */
export interface TakenBack<S> {
  readonly transcript: Transcript<S>;
  /** The Host's questions in it, by the surface each is drawn on. */
  readonly cards: Map<string, QuestionCard<S>>;
  /** What each answer's quote stands for: the handles it targets. */
  readonly references: WeakMap<AnswerQuote, readonly string[]>;
  /** The surfaces of answers taken back, as they were kept. */
  readonly surfaces: ReadonlyMap<string, SavedSurfaceEntry>;
  /** Entries each opening makes anew. */
  readonly once: WeakSet<ChatEntry<S>>;
  drawnBy(surfaceId: string): Drawn | undefined;
  /** Why not all of it could be taken back: the opening fails with it. */
  readonly failure?: unknown;
  /** Lets go of the surfaces it drew. */
  dispose(): void;
}

export interface TakeBackOptions<S> {
  /** The catalog its answers are drawn from, by id. */
  readonly catalogId: string;
  createSurface(): S;
  questionCard(surfaceId: string, questions: readonly ReadingQuestion[]): readonly AgentToRendererMessage[];
}

const messagesOf = (surfaceId: string, { components }: SavedAnswer, catalogId: string) => [{ version: "1.0", createSurface: { surfaceId, catalogId, components } }] as unknown as AgentToRendererMessage[];

/** Takes back the conversation of the record `from`, which its store has checked, above a divider that says when it was saved. */
export function takeBack<S extends SurfaceRenderer & { dispose?(): void }>(from: { readonly conversation: SavedConversation; readonly savedAt: string } | undefined, { catalogId, createSurface, questionCard }: TakeBackOptions<S>): TakenBack<S> {
  const transcript = createTranscript<S>();
  const cards = new Map<string, QuestionCard<S>>();
  const references = new WeakMap<AnswerQuote, readonly string[]>();
  const surfaces = new Map<string, SavedSurfaceEntry>();
  const once = new WeakSet<ChatEntry<S>>();
  const views: S[] = [];
  let failure: unknown;

  /** A kept surface drawn again: an answer from what it was drawn from, a question with what was chosen of it; nothing for one placed, which the chat draws none of. */
  function viewOf(kept: SavedSurfaceEntry, open: boolean, { results, questions }: SavedConversation["results"]): S {
    const { id } = kept;
    const view = createSurface();
    views.push(view);
    surfaces.set(id, kept);
    if ("answer" in kept) {
      const messages = messagesOf(id, kept.answer, catalogId);
      view.ingest(withResults(messages, boundResults(messages).flatMap((result) => results.find((each) => each.id === result) ?? []), kept.answer.layers));
    } else if ("question" in kept) {
      const { asked: at, chosen, replyTo } = kept.question;
      // The record's own, which the session takes back too: a question is known by being the same one.
      const asked = at.map((index) => questions[index]!.question);
      view.ingest(questionCard(id, asked));
      const card: QuestionCard<S> = { asked, view, ...(replyTo ? { replyTo: quoteOf(replyTo) } : {}), chosen: [], open };
      chosen.forEach((option, index) => {
        const label = option === null ? undefined : readingOptions(asked[index]!)[option]?.label;
        if (label === undefined) return;
        card.chosen[index] = option!;
        view.ingest(readingChosen(id, index, label));
      });
      cards.set(id, card);
    }
    return view;
  }

  function quoteOf({ question, answer, targets }: SavedQuote): AnswerQuote {
    const quote = { question, answer };
    references.set(quote, targets);
    return quote;
  }

  function entryOf(kept: SavedEntry, later: readonly SavedEntry[], results: SavedConversation["results"]): ChatEntry<S> {
    if (kept.kind !== "assistant") return kept;
    const { quote, surface, ...rest } = kept;
    return {
      ...rest, ...(quote ? { quote: quoteOf(quote) } : {}),
      // A question stands until the user's next message.
      ...(surface ? { surface: { id: surface.id, view: viewOf(surface, !later.some(({ kind }) => kind === "user"), results), ...(surface.dialogueText !== undefined ? { dialogueText: surface.dialogueText } : {}) } } : {}),
    };
  }

  if (from && from.conversation.entries.length > 0) {
    const { entries, results } = from.conversation;
    transcript.setOpening();
    try {
      entries.forEach((entry, index) => transcript.append(entryOf(entry, entries.slice(index + 1), results)));
    } catch (error) {
      failure = error;
    }
    const divider: ChatEntry<S> = { kind: "divider", text: `Saved ${momentText(from.savedAt)}. Earlier answers keep their original data; panels show current data.` };
    once.add(divider);
    transcript.append(divider);
  }

  return {
    transcript, cards, references, surfaces, once,
    ...(failure !== undefined ? { failure } : {}),
    drawnBy(surfaceId) {
      const before = surfaces.get(surfaceId);
      if (!before || "question" in before) return undefined;
      return "placed" in before ? { title: before.placed.title, shows: before.placed.shows, placed: { key: before.placed.key, title: before.placed.title } }
        : { title: before.answer.title, shows: boundResults(messagesOf(surfaceId, before.answer, catalogId)) };
    },
    dispose: () => views.forEach((view) => view.dispose?.()),
  };
}

export interface ConversationKeeping {
  /** The conversation now; `panels`: the results its panels show, or closed ones did. */
  capture(panels: readonly string[]): SavedConversation;
  /** Says something each opening finds anew: in the chat, never kept. */
  sayOnce(text: string): void;
  /** How much of it there is to keep, compared to tell whether any of it is new. */
  extent(): string;
  drawnBy(surfaceId: string): Drawn | undefined;
  /** Whether `surfaceId` is an answer of the transcript. */
  holds(surfaceId: string): boolean;
}

export function createConversationKeeping<S extends SurfaceRenderer>(options: {
  readonly session: MapSession;
  readonly answers: ReadonlyMap<string, ConversationSurface>;
  /** What the conversation started as, which it goes on in. */
  readonly taken: TakenBack<S>;
}): ConversationKeeping {
  const { session, answers, taken: { transcript, cards, references, surfaces: recalled, once, drawnBy: drawnBefore } } = options;

  const quoted = (quote: AnswerQuote): SavedQuote => ({ question: quote.question, answer: quote.answer, targets: references.get(quote) ?? [] });
  const entries = () => transcript.getState().entries.filter((entry) => !once.has(entry));

  function surfaceOf({ id, dialogueText }: { readonly id: string; readonly dialogueText?: string }): SavedSurfaceEntry | undefined {
    const own = { id, ...(dialogueText !== undefined ? { dialogueText } : {}) };
    const card = cards.get(id);
    if (card) {
      const asked = session.saved.questions();
      return { ...own, question: {
        asked: card.asked.map((question) => asked.indexOf(question)), chosen: card.asked.map((_, index) => card.chosen[index] ?? null), ...(card.replyTo ? { replyTo: quoted(card.replyTo) } : {}),
      } };
    }
    const before = recalled.get(id);
    if (before) return before;
    const answer = answers.get(id);
    if (!answer) return undefined;
    if (answer.placed) return { ...own, placed: { key: answer.key, title: answer.title, shows: showsOf(answer) } };
    const layers = bindsLayerRows(answer.messages)
      ? (answer.messages as readonly { readonly createSurface?: { readonly dataModel?: { readonly layers?: SavedAnswer["layers"] } } }[]).find(({ createSurface }) => createSurface)?.createSurface?.dataModel?.layers : undefined;
    return { ...own, answer: { title: answer.title, components: componentsOf(answer.messages), ...(layers ? { layers } : {}) } };
  }

  function drawnBy(surfaceId: string): Drawn | undefined {
    const answer = answers.get(surfaceId);
    if (answer) return { title: answer.title, shows: showsOf(answer), ...(answer.placed ? { placed: { key: answer.key, title: answer.title } } : {}) };
    return drawnBefore(surfaceId);
  }

  function appendOnce(entry: ChatEntry<S>): void {
    once.add(entry);
    transcript.append(entry);
  }

  return {
    capture(panels) {
      const own = entries();
      const kept = own.flatMap((entry): SavedEntry[] => {
        if (entry.kind === "divider") return [];
        if (entry.kind === "user") {
          const { kind, text, replyTo, dialogueText } = entry;
          return [{ kind, text, ...(replyTo ? { replyTo: { question: replyTo.question, answer: replyTo.answer } } : {}), ...(dialogueText !== undefined ? { dialogueText } : {}) }];
        }
        if (entry.kind === "note" || entry.kind === "error") return [{ kind: entry.kind, text: entry.text }];
        if (entry.kind !== "assistant") return [entry];
        const { kind, text, at, quote, conditions } = entry;
        const surface = entry.surface && surfaceOf(entry.surface);
        return [{ kind, text, at: at!, ...(quote ? { quote: quoted(quote) } : {}), ...(conditions ? { conditions } : {}), ...(surface ? { surface } : {}) }];
      });
      const surfaces = kept.flatMap((entry) => (entry.kind === "assistant" && entry.surface ? [entry.surface] : []));
      const placed = surfaces.flatMap((surface) => ("placed" in surface ? surface.placed.shows : []));
      const quotes = kept.flatMap((entry) => (entry.kind === "assistant" && entry.quote ? [entry.quote] : []));
      return { entries: kept, results: session.saved.captureResults({
        drawn: surfaces.flatMap((surface) => ("answer" in surface ? Object.values(resultsNamed(surface.answer.components)).flat() : [])), panels: [...placed, ...panels],
        named: [...placed, ...panels, ...quotes.flatMap(({ targets }) => targets), ...surfaces.flatMap((surface) => ("question" in surface ? surface.question.replyTo?.targets ?? [] : []))],
      }) };
    },
    sayOnce: (text) => appendOnce({ kind: "note", text }),
    extent: () => JSON.stringify([entries().length, [...cards.values()].reduce((sum, { chosen }) => sum + chosen.filter((each) => each !== undefined).length, 0)]),
    drawnBy,
    holds: (surfaceId) => transcript.getState().entries.some((entry) => entry.kind === "assistant" && entry.surface?.id === surfaceId),
  };
}
