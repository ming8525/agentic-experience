/**
 * A conversation on screen: the transcript, what a running turn is doing, and
 * the composer. What the model called in a turn shows as it is called, then
 * folds to one line once the turn ends, so the answer is what the eye lands on.
 *
 * Shared by the app's chat and the builder's. It knows nothing about maps or
 * agents — only a source with a transcript to read and a way to ask — so the
 * two differ in what answers, not in how the answer is shown. A surface in an
 * answer is drawn by whoever owns the surfaces (`renderSurface`); a source that
 * never draws one needs none.
 */

import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";

import { AnswerToolbar } from "./AnswerToolbar.js";
import { holdReadingPlace, type ReadingPlace } from "./reading-place.js";
import { momentText, type ChatActivity, type ChatEntry, type ChatSource, type Conditions } from "./transcript.js";

type Answer<S> = Extract<ChatEntry<S>, { kind: "assistant" }>;
type Surface<S> = NonNullable<Answer<S>["surface"]>;

/** `renderElsewhere` for this conversation's entries; an earlier conversation's workspace is gone, so it gets none. */
const ElsewhereRenderer = createContext<((surface: Surface<unknown>) => ReactNode) | undefined>(undefined);
/** The entries above a divider, whose answers say when they were given. */
const EarlierEntries = createContext<ReadonlySet<ChatEntry>>(new Set());
const ConditionsRenderer = createContext<ChatViewProps<unknown>["renderConditions"]>(undefined);

export interface ChatViewProps<S> {
  readonly source: ChatSource<S>;
  /** False when there is no model to ask; the composer is not offered. */
  readonly ready: boolean;
  /** Shown while the transcript is empty. */
  readonly emptyText: string;
  /** The composer's accessible name; its placeholder is this with an ellipsis. */
  readonly composerLabel: string;
  /** What the composer says instead while an earlier conversation opens (`ChatState.opening`) and nothing can be asked. */
  readonly openingText?: string;
  readonly renderSurface?: (view: S, frame: (body: ReactNode, action?: ReactNode) => ReactNode) => ReactNode;
  /**
   * What the chat says, under an answer's words, of a surface set out somewhere
   * else, such as a panel beside the chat, which is then not drawn here; null for
   * one drawn here. It is said once and stands, wherever the surface goes after.
   */
  readonly renderElsewhere?: (surface: Surface<S>) => ReactNode;
  /** Draws what an answer's queries counted under it (`ChatEntry`'s `conditions`), by its entry's surface id or index. */
  readonly renderConditions?: (conditions: Conditions, key: string) => ReactNode;
  /** Controls beside the composer, such as which model answers. */
  readonly composerTools?: ReactNode;
  readonly composerContext?: ReactNode;
  readonly inputRef?: Ref<HTMLInputElement>;
  readonly onSend?: (text: string) => void;
  readonly canSend?: boolean;
  /** Host actions for the answer's toolbar and for the entire exchange. */
  readonly turnActions?: (answer: Answer<S>) => { readonly answer?: ReactNode; readonly exchange?: ReactNode };
  /**
   * Conversations before this one, oldest first, each ended by a change to
   * what answers (the builder's, once the map changes). Shown above a divider
   * to read, not to use: their buttons belong to a draft that is gone.
   */
  readonly earlier?: readonly (readonly ChatEntry<S>[])[];
  /** What ended each earlier conversation, as the divider says it. */
  readonly changed?: string;
}

type Step = Extract<ChatEntry, { kind: "step" }>;

/** Consecutive steps — what one turn called — folded to one line that opens to show them; open while the turn runs. */
function Steps({ steps, live }: { readonly steps: readonly Step[]; readonly live: boolean }) {
  const names = steps.map((step) => step.name).join(", ");
  return (
    <li className="chat-steps">
      <details open={live}>
        <summary>{steps.length === 1 ? "1 step" : `${steps.length} steps`}: {names}</summary>
        <ol>{steps.map((step, index) => <li key={index}>{step.name}: {step.text}</li>)}</ol>
      </details>
    </li>
  );
}

/**
 * What a running turn is doing, and for how long: a model round is most of a
 * turn's time, so the wait is named rather than left as one word.
 */
function Pending({ activity }: { readonly activity?: ChatActivity }) {
  const [started] = useState(() => Date.now());
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((count) => count + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.floor((Date.now() - started) / 1000);
  const doing = !activity ? "Working" : activity.kind === "model" ? "Thinking" : `Running ${activity.name}`;
  return (
    <li className="chat-note chat-pending" data-testid="chat-pending">
      {doing}…{seconds > 0 && <span className="chat-elapsed">{seconds}s</span>}
    </li>
  );
}

const keys = new WeakMap<ChatEntry, number>();
let keysGiven = 0;

/** An entry's own key: one put in before others leaves theirs, so what their user unfolded stays so and nothing is drawn again. */
function keyOf(entry: ChatEntry): number {
  const key = keys.get(entry) ?? ++keysGiven;
  keys.set(entry, key);
  return key;
}

/** The entries, with each run of steps as one group. */
function grouped<S>(entries: readonly ChatEntry<S>[]): (ChatEntry<S> | readonly Step[])[] {
  const out: (ChatEntry<S> | Step[])[] = [];
  for (const entry of entries) {
    const last = out.at(-1);
    if (entry.kind === "step" && Array.isArray(last)) last.push(entry);
    else out.push(entry.kind === "step" ? [entry] : entry);
  }
  return out;
}

/**
 * An answer's frame. A tall answer — a long list, a chart with a table under
 * it — is folded to the frame's height (`--chat-fold`) with "Show all" under
 * it, rather than scrolled inside a conversation that already scrolls. The
 * height is the page's to decide, not the answer's: the model writes no
 * height, and the same answer may sit in a narrower or taller place.
 */
function SurfaceFrame({ id, children, action, foldable = true }: { readonly id: string; readonly children: ReactNode; readonly action?: ReactNode; readonly foldable?: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const bodyId = useId();
  const [overflows, setOverflows] = useState(false);
  const [open, setOpen] = useState(false);
  // A chart draws after the first paint, so the height is watched, not read once.
  useLayoutEffect(() => {
    if (!foldable) return;
    const measure = () => {
      if (!frame.current || !content.current) return;
      const fold = parseFloat(getComputedStyle(frame.current).getPropertyValue("--chat-fold")) || Infinity;
      setOverflows(content.current.offsetHeight > fold * 1.15);
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [foldable]);
  const folded = foldable && overflows && !open;
  const toggleLabel = action ? ["Show details", "Hide details"] : ["Show all", "Show less"];
  const toggle = foldable && overflows && (
    <button
      type="button"
      className="chat-fold"
      aria-controls={bodyId}
      aria-expanded={open}
      onClick={() => {
        setOpen(!open);
        if (open) frame.current?.scrollIntoView({ block: "nearest" });
      }}
    >
      {toggleLabel[open ? 1 : 0]}
    </button>
  );
  return (
    <div ref={frame} className={`chat-surface${action ? " has-action" : ""}${folded ? " is-folded" : ""}`} data-surface={id}>
      <div className="chat-surface-body" id={bodyId}><div ref={content}>{children}</div></div>
      {action ? <div className="chat-surface-footer">{toggle}<div className="chat-surface-action">{action}</div></div> : toggle}
    </div>
  );
}

function Entry<S>({ entry, renderSurface, answerAction }: { readonly entry: Exclude<ChatEntry<S>, Step>; readonly renderSurface?: ChatViewProps<S>["renderSurface"]; readonly answerAction?: ReactNode }) {
  const content = useRef<HTMLDivElement>(null);
  const renderElsewhere = useContext(ElsewhereRenderer);
  const renderConditions = useContext(ConditionsRenderer);
  const earlier = useContext(EarlierEntries);
  const key = useId();
  switch (entry.kind) {
    case "user":
      return <li className="chat-user">{entry.replyTo && <small className="chat-reply-source">Replying to: {entry.replyTo.question}</small>}{entry.text}</li>;
    case "note":
      return <li className="chat-note">{entry.text}</li>;
    case "divider":
      return <li className="chat-divider" role="separator">{entry.text}</li>;
    case "error":
      return <li className="chat-error" role="alert">{entry.text}</li>;
    case "assistant": {
      const { surface } = entry;
      const elsewhere = surface && renderElsewhere?.(surface as Surface<unknown>);
      const drawn = surface && !elsewhere;
      const body = <>
        {drawn && renderSurface?.(surface.view, (content, action) => <SurfaceFrame id={surface.id} action={action} foldable={surface.foldable}>{content}</SurfaceFrame>)}
        {entry.text && <p>{entry.text}</p>}
      </>;
      // The Host's, not the answer's: under it, outside what is copied or quoted.
      const conditions = entry.conditions && renderConditions?.(entry.conditions, surface?.id ?? key);
      // Set out elsewhere with no words of its own, the answer is only what the chat says of it.
      const said = drawn || !!entry.text;
      return (
        <li className="chat-assistant">
          {answerAction ? <>
            <AnswerToolbar content={content}>{answerAction}</AnswerToolbar>
            {said && <div className="chat-answer-bubble" ref={content}>{body}</div>}
          </> : said && body}
          {elsewhere}
          {conditions}
          {entry.at && earlier.has(entry as ChatEntry) && <time className="chat-at" dateTime={entry.at}>{momentText(entry.at)}</time>}
        </li>
      );
    }
  }
}

/** A transcript's entries, each run of steps folded; the last run is open while `live`. */
type EntriesProps<S> = Pick<ChatViewProps<S>, "renderSurface"> & { readonly entries: readonly ChatEntry<S>[]; readonly live: boolean };

function Entries<S>({ entries, live, renderSurface, answerAction }: EntriesProps<S> & { readonly answerAction?: ReactNode }) {
  const groups = grouped(entries);
  return groups.map((item, index) => ("kind" in item
    ? <Entry key={keyOf(item)} entry={item as Exclude<ChatEntry<S>, Step>} renderSurface={renderSurface} answerAction={answerAction} />
    : <Steps key={keyOf(item[0]!)} steps={item} live={live && index === groups.length - 1} />));
}

/** Only a completed exchange gets actions. Openings and notes after an answer stand alone. */
function TurnEntries<S>({ entries, live, renderSurface, turnActions }: EntriesProps<S> & { turnActions: NonNullable<ChatViewProps<S>["turnActions"]> }) {
  const blocks: ReactNode[] = [];
  for (let start = 0; start < entries.length;) {
    const first = entries[start]!;
    let end = start + 1;
    let answer: Answer<S> | undefined;
    while (end < entries.length && entries[end]!.kind !== "user" && entries[end]!.kind !== "divider") {
      const entry = entries[end++]!;
      if (first.kind === "user" && entry.kind === "assistant") {
        answer = entry;
        break;
      }
    }
    const actions = answer && turnActions(answer);
    const items = <Entries key={keyOf(first)} entries={entries.slice(start, end)} live={live && end === entries.length} renderSurface={renderSurface} answerAction={actions?.answer} />;
    blocks.push(first.kind !== "user" ? items : (
      <li key={keyOf(first)}>
        <div className="chat-exchange" role="group" aria-label={`Q&A: ${first.text}`}>
          <ol className="chat-exchange-entries">{items}</ol>
          {actions?.exchange && <div className="chat-exchange-actions">{actions.exchange}</div>}
        </div>
      </li>
    ));
    start = end;
  }
  return blocks;
}

/** A conversation before the change that ended it, folded to one line that says what it was; open, it is read, not used. */
function Earlier<S>({ entries, changed, renderSurface }: { readonly entries: readonly ChatEntry<S>[]; readonly changed: string; readonly renderSurface?: ChatViewProps<S>["renderSurface"] }) {
  const asked = entries.flatMap((entry) => (entry.kind === "user" ? [entry.text] : []));
  return (
    <li className="chat-earlier">
      <details>
        <summary>
          Before {changed} · {asked.length === 1 ? "1 question" : `${asked.length} questions`}
          {asked[0] && <span className="chat-earlier-first">“{asked[0]}”</span>}
        </summary>
        <ol inert><Entries entries={entries} live={false} renderSurface={renderSurface} /></ol>
      </details>
    </li>
  );
}

export function ChatView<S>({ source, ready, emptyText, composerLabel, openingText, renderSurface, renderElsewhere, renderConditions, composerTools, composerContext, inputRef, onSend, canSend = true, turnActions, earlier = [], changed = "the map changed" }: ChatViewProps<S>) {
  const state = useSyncExternalStore(source.subscribe, source.getState);
  const [draft, setDraft] = useState("");
  const end = useRef<HTMLLIElement>(null);
  const divider = useRef<HTMLLIElement>(null);
  const log = useRef<HTMLOListElement>(null);
  const opening = state.opening === true;
  /** Held from a conversation's opening until something is said after it. */
  const place = useRef<ReadingPlace>(undefined);
  const wasOpening = useRef(false);
  useLayoutEffect(() => {
    if (opening) place.current ??= holdReadingPlace(log.current!);
    place.current?.watch();
  }, [opening, state.entries]);
  useEffect(() => () => place.current?.end(), []);
  useEffect(() => {
    // Opening, and opened, it stays where it is read.
    if (opening || wasOpening.current) { wasOpening.current = opening; return; }
    place.current?.end();
    place.current = undefined;
    void end.current?.scrollIntoView({ block: "end" });
  }, [state.entries.length, state.busy, opening]);
  // A new conversation is read from its top. The one before is drawn again above it, its answers
  // growing as they draw, so the divider is kept at the top while they settle.
  useEffect(() => {
    const line = divider.current;
    const before = line?.previousElementSibling;
    if (!line || !before) return;
    const pin = () => line.scrollIntoView({ block: "start" });
    pin();
    const observer = new ResizeObserver(pin);
    observer.observe(before);
    const settled = setTimeout(() => observer.disconnect(), 1500);
    return () => {
      clearTimeout(settled);
      observer.disconnect();
    };
  }, [earlier.length]);

  const above = state.entries.map(({ kind }) => kind).lastIndexOf("divider");
  const before = useMemo(() => new Set(state.entries.slice(0, Math.max(0, above))), [state.entries[0], above]);

  return (
    <>
      <EarlierEntries.Provider value={before}>
      <ConditionsRenderer.Provider value={renderConditions as ChatViewProps<unknown>["renderConditions"]}>
      <ol ref={log} className="chat-log" data-testid="chat-log" data-opening={opening || undefined}>
        {earlier.map((entries, index) => [
          <Earlier key={`earlier-${index}`} entries={entries} changed={changed} renderSurface={renderSurface} />,
          <li key={`divider-${index}`} ref={index === earlier.length - 1 ? divider : undefined} className="chat-divider" role="separator">{changed[0]!.toUpperCase() + changed.slice(1)}. A new conversation starts here.</li>,
        ])}
        {state.entries.length === 0 && <li className="chat-note">{emptyText}</li>}
        <ElsewhereRenderer.Provider value={renderElsewhere as ((surface: Surface<unknown>) => ReactNode) | undefined}>
          {turnActions
            ? <TurnEntries entries={state.entries} live={state.busy && !opening} renderSurface={renderSurface} turnActions={turnActions} />
            : <Entries entries={state.entries} live={state.busy && !opening} renderSurface={renderSurface} />}
        </ElsewhereRenderer.Provider>
        {state.busy && !opening && <Pending activity={state.activity} />}
        <li ref={end} aria-hidden="true" />
      </ol>
      </ConditionsRenderer.Provider>
      </EarlierEntries.Provider>
      {ready
        ? (
          <form
            className="chat-composer"
            onSubmit={(event) => {
              event.preventDefault();
              const text = draft.trim();
              if (!text || state.busy || !canSend) return;
              setDraft("");
              if (onSend) onSend(text);
              else void source.ask(text);
            }}
          >
            <div className="chat-composer-box">
              {composerContext}
              <input
                ref={inputRef}
                type="text"
                aria-label={composerLabel}
                placeholder={opening && openingText ? openingText : `${composerLabel}…`}
                value={draft}
                disabled={state.busy}
                onChange={(event) => setDraft(event.target.value)}
              />
              <div className="chat-composer-bar">
                {composerTools}
                <button type="submit" className="chat-send" aria-label="Send" title="Send" disabled={state.busy || !draft.trim() || !canSend}>
                  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                    <path d="M12 19V5M5 12l7-7 7 7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </div>
            </div>
          </form>
        )
        : <p className="chat-note">Not signed in.</p>}
    </>
  );
}
