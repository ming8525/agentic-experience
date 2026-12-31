/**
 * A conversation as a transcript, with no React in it.
 *
 * What the app's chat and the builder's share: the entries, whether a turn is
 * running, and the sentences a next turn carries. What answers a turn — an
 * agent, its tools, a surface — is the runner's, built on top of this.
 */

/** Earlier sentences a turn carries. Older ones drop off; what matters beyond them is the runner's to carry. */
export const HISTORY_LIMIT = 12;

/** The button action whose text comes back as the user's next message, in any conversation. */
export const ASK_ACTION = "ask";

/** What a click asks, when it is an `ask` with words in it. */
export function askedText(name: string, context: Readonly<Record<string, unknown>>): string | undefined {
  const text = name === ASK_ACTION ? context["text"] : undefined;
  return typeof text === "string" && text.trim() ? text.trim() : undefined;
}

/** One line of the conversation as a model is told it. Sentences only — never a tool result. */
export interface DialogueMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly replyingTo?: string;
  /** The surface an answer drew, for its runner to tell what it showed. */
  readonly surfaceId?: string;
}

/** The visible part of a reference. Its source conversation owns any attached data. */
export interface AnswerQuote {
  readonly question: string;
  readonly answer: string;
}

/** One completed answer an author can refer to when editing the app. */
export interface AnswerExample extends AnswerQuote {
  readonly operations: readonly string[];
  readonly components: readonly string[];
  readonly actions: readonly string[];
}

/** What an answer's queries counted, as the Host words it (`ChatEntry`'s `conditions`). */
export interface Conditions {
  readonly heading: "Counted" | "Asked this turn";
  readonly lines: readonly string[];
}

/** `S` is whatever the runner draws an answer with; the transcript only keeps it. */
export type ChatEntry<S = unknown> =
  | { readonly kind: "user"; readonly text: string; readonly replyTo?: AnswerQuote;
    /** What the next turns are told instead of `text`: words the Host sent for the user, marked as the Host's. */
    readonly dialogueText?: string }
  | { readonly kind: "assistant"; readonly text: string;
    /** When it was answered, as an ISO time: shown once a divider sets it apart as earlier. */
    readonly at?: string;
    readonly quote?: AnswerQuote; readonly example?: AnswerExample;
    /**
     * What the answer's queries counted, which the Host draws under it in its own words and the model cannot leave out:
     * "Counted" for the results its surface binds, "Asked this turn" for a text answer. Not carried to the next turn.
     */
    readonly conditions?: Conditions;
    readonly surface?: {
    readonly id: string; readonly view: S;
    /** Visible surface content needed in the dialogue, without repeating it below the surface. */
    readonly dialogueText?: string;
    /** A short set of actionable choices stays reachable even in a narrow chat. */
    readonly foldable?: boolean;
  } }
  /** A tool the model called during a turn, and what it said. */
  | { readonly kind: "step"; readonly name: string; readonly text: string }
  /** Something to say outside a turn, such as what a click ran. `failed`: as for an error. */
  | { readonly kind: "note"; readonly text: string; readonly failed?: string }
  /** Sets what is above it apart as of an earlier time: the conversation goes on below. */
  | { readonly kind: "divider"; readonly text: string }
  /** `failed`: what did not work for the user and why, in words of their own, for a page to say while the chat is folded. */
  | { readonly kind: "error"; readonly text: string; readonly failed?: string };

/** A moment as the chat says it: "Dec 30, 2:05 PM", with its year when it is not this one. */
export function momentText(iso: string, now = new Date()): string {
  const at = new Date(iso);
  return at.toLocaleString("en-US", { month: "short", day: "numeric", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }), hour: "numeric", minute: "2-digit" });
}

/** What a running turn is doing now: waiting on the model, or running one of its tools. */
export type ChatActivity = { readonly kind: "model" } | { readonly kind: "tool"; readonly name: string };

export interface ChatState<S = unknown> {
  readonly entries: readonly ChatEntry<S>[];
  readonly busy: boolean;
  /** Set only while busy. */
  readonly activity?: ChatActivity;
  /** Set only while busy: an earlier conversation, shown before what it is about is ready. It is read, and nothing in it used. */
  readonly opening?: true;
}

/** What a view needs: a transcript to read and a way to ask. */
export interface ChatSource<S = unknown> {
  getState(): ChatState<S>;
  subscribe(listener: () => void): () => void;
  ask(text: string): Promise<void>;
}

export interface Transcript<S = unknown> {
  getState(): ChatState<S>;
  subscribe(listener: () => void): () => void;
  append(entry: ChatEntry<S>): void;
  /** Puts an entry before all others: the opening of a conversation taken back, made once its map is there. */
  prepend(entry: ChatEntry<S>): void;
  /** Takes an entry away, such as an opening once the conversation has started. */
  remove(entry: ChatEntry<S>): void;
  /** Takes every entry away, for a new conversation. */
  clear(): void;
  /** A turn starts or ends; its activity ends with it, and so does an opening. */
  setBusy(busy: boolean): void;
  /** Busy as an earlier conversation shown while it opens, until `setBusy`. */
  setOpening(): void;
  setActivity(activity: ChatActivity): void;
  /** The last sentences, oldest first, for the next turn. */
  dialogue(): DialogueMessage[];
}

/** What an agent tells a running turn: each tool it called, and what it is doing now. */
export interface TurnHooks {
  onCalled(name: string, summary: string): void;
  onActivity(activity: ChatActivity): void;
}

/** The hooks that write an agent's turn into `transcript`. */
export function turnHooks(transcript: Pick<Transcript, "append" | "setActivity">): TurnHooks {
  return {
    onCalled: (name, summary) => transcript.append({ kind: "step", name, text: summary }),
    onActivity: (activity) => transcript.setActivity(activity),
  };
}

export function createTranscript<S = unknown>(): Transcript<S> {
  let state: ChatState<S> = { entries: [], busy: false };
  const listeners = new Set<() => void>();

  function update(patch: Partial<ChatState<S>>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    append: (entry) => update({ entries: [...state.entries, entry] }),
    prepend: (entry) => update({ entries: [entry, ...state.entries] }),
    remove: (entry) => update({ entries: state.entries.filter((each) => each !== entry) }),
    clear: () => update({ entries: [] }),
    setBusy: (busy) => update({ busy, activity: undefined, opening: undefined }),
    setOpening: () => update({ busy: true, activity: undefined, opening: true }),
    setActivity: (activity) => {
      if (state.busy) update({ activity });
    },
    dialogue: () => state.entries
      .flatMap((entry): DialogueMessage[] =>
        entry.kind === "user" ? [{ role: entry.kind, text: entry.dialogueText ?? entry.text, ...(entry.replyTo ? { replyingTo: entry.replyTo.question } : {}) }]
        : entry.kind === "assistant" && (entry.text || entry.surface?.dialogueText)
          ? [{ role: entry.kind, text: [entry.surface?.dialogueText, entry.text].filter(Boolean).join("\n"), ...(entry.surface ? { surfaceId: entry.surface.id } : {}) }] : [])
      .slice(-HISTORY_LIMIT),
  };
}
