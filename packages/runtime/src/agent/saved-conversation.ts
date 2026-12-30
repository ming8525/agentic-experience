/**
 * A conversation as a saved workspace keeps it and takes it back (`definition/workspace-conversation.ts`), with no model and
 * nothing asked of the map.
 *
 * Kept: every entry but those each opening makes anew, the app's opening, the divider and what was not put back. An answer
 * drawn in the chat is kept as it was compiled and accepted, with its results; one placed as a panel by its words, and what
 * it showed is not. Taken back, an answer is drawn from the same components and data, so it is
 * what it was; its buttons act on the results it names, held again under their ids.
 *
 * What answered an entry is told by `drawnBy`, for one taken back as for one just answered.
 */

import { momentText, type AnswerQuote, type ChatEntry, type Transcript } from "@agentic-workspace/chat/transcript.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { componentsOf } from "@agentic-workspace/a2ui/tree.js";
import { bindsLayerRows, boundResults, withResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { resultsNamed, type SavedAnswer, type SavedConversation, type SavedEntry, type SavedPlaced, type SavedQuote, type SavedSurfaceEntry } from "@agentic-workspace/definition/workspace-conversation.js";
import { readingOptions } from "@agentic-workspace/map/conditions.js";
import type { ReadingQuestion } from "@agentic-workspace/map/results.js";
import type { SavedPlace } from "@agentic-workspace/map/saved-state.js";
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

export interface ConversationKeeping<S> {
  /** The conversation now; `panels`: the results its panels show, or closed ones did. */
  capture(panels: readonly string[]): SavedConversation;
  /** Takes a saved one back, saved at `savedAt`, with the places it names, above a divider that says so. */
  recall(saved: SavedConversation, places: readonly SavedPlace[], savedAt: string): void;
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
  readonly transcript: Pick<Transcript<S>, "append" | "getState">;
  readonly answers: ReadonlyMap<string, ConversationSurface>;
  readonly cards: Map<string, QuestionCard<S>>;
  /** What each answer's quote stands for: the handles it targets. */
  readonly references: WeakMap<AnswerQuote, readonly string[]>;
  /** The catalog its answers are drawn from, by id. */
  readonly catalogId: string;
  createSurface(): S;
  questionCard(surfaceId: string, questions: readonly ReadingQuestion[]): readonly AgentToRendererMessage[];
}): ConversationKeeping<S> {
  const { session, transcript, answers, cards, references, catalogId } = options;
  /** Entries each opening makes anew. */
  const once = new WeakSet<ChatEntry<S>>(transcript.getState().entries);
  /** The surfaces of answers taken back, as they were kept. */
  const recalled = new Map<string, SavedSurfaceEntry>();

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
    const before = recalled.get(surfaceId);
    if (!before || "question" in before) return undefined;
    return "placed" in before ? { title: before.placed.title, shows: before.placed.shows, placed: { key: before.placed.key, title: before.placed.title } } : { title: before.answer.title, shows: boundResults(messagesOf(surfaceId, before.answer)) };
  }

  const messagesOf = (surfaceId: string, { components }: SavedAnswer) => [{ version: "1.0", createSurface: { surfaceId, catalogId, components } }] as unknown as AgentToRendererMessage[];

  /** A kept surface drawn again: an answer from what it was drawn from, a question with what was chosen of it; nothing for one placed, which the chat draws none of. */
  function viewOf(kept: SavedSurfaceEntry, open: boolean): S {
    const { id } = kept;
    const view = options.createSurface();
    recalled.set(id, kept);
    if ("answer" in kept) {
      const messages = messagesOf(id, kept.answer);
      view.ingest(withResults(messages, boundResults(messages).flatMap((result) => session.results.get(result) ?? []), kept.answer.layers));
    } else if ("question" in kept) {
      const { asked: at, chosen, replyTo } = kept.question;
      const questions = session.saved.questions();
      const asked = at.map((index) => questions[index]!);
      view.ingest(options.questionCard(id, asked));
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

  function entryOf(kept: SavedEntry, later: readonly SavedEntry[]): ChatEntry<S> {
    if (kept.kind !== "assistant") return kept;
    const { quote, surface, ...rest } = kept;
    return {
      ...rest, ...(quote ? { quote: quoteOf(quote) } : {}),
      // A question stands until the user's next message.
      ...(surface ? { surface: { id: surface.id, view: viewOf(surface, !later.some(({ kind }) => kind === "user")), ...(surface.dialogueText !== undefined ? { dialogueText: surface.dialogueText } : {}) } } : {}),
    };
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
    recall({ entries: kept, results }, places, savedAt) {
      session.saved.recall(places, results, savedAt);
      kept.forEach((entry, index) => transcript.append(entryOf(entry, kept.slice(index + 1))));
      if (kept.length > 0) appendOnce({ kind: "divider", text: `Saved ${momentText(savedAt)}. Earlier answers keep their original data; panels show current data.` });
    },
    sayOnce: (text) => appendOnce({ kind: "note", text }),
    extent: () => JSON.stringify([entries().length, [...cards.values()].reduce((sum, { chosen }) => sum + chosen.filter((each) => each !== undefined).length, 0)]),
    drawnBy,
    holds: (surfaceId) => transcript.getState().entries.some((entry) => entry.kind === "assistant" && entry.surface?.id === surfaceId),
  };
}
