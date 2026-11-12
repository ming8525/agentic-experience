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

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import type { ChatActivity, ChatEntry, ChatSource } from "./transcript.js";

export interface ChatViewProps<S> {
  readonly source: ChatSource<S>;
  /** False when there is no model to ask; the composer is not offered. */
  readonly ready: boolean;
  /** Shown while the transcript is empty. */
  readonly emptyText: string;
  /** The composer's accessible name; its placeholder is this with an ellipsis. */
  readonly composerLabel: string;
  readonly renderSurface?: (view: S) => ReactNode;
  /** Controls beside the composer, such as which model answers. */
  readonly composerTools?: ReactNode;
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
function SurfaceFrame({ id, children }: { readonly id: string; readonly children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [open, setOpen] = useState(false);
  // A chart draws after the first paint, so the height is watched, not read once.
  useLayoutEffect(() => {
    const measure = () => {
      if (!frame.current || !content.current) return;
      const fold = parseFloat(getComputedStyle(frame.current).getPropertyValue("--chat-fold")) || Infinity;
      setOverflows(content.current.offsetHeight > fold * 1.15);
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, []);
  const folded = overflows && !open;
  return (
    <div ref={frame} className={`chat-surface${folded ? " is-folded" : ""}`} data-surface={id}>
      <div ref={content}>{children}</div>
      {overflows && (
        <button
          type="button"
          className="chat-fold"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            if (open) frame.current?.scrollIntoView({ block: "nearest" });
          }}
        >
          {open ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
}

function Entry<S>({ entry, renderSurface }: { readonly entry: Exclude<ChatEntry<S>, Step>; readonly renderSurface?: (view: S) => ReactNode }) {
  switch (entry.kind) {
    case "user":
      return <li className="chat-user">{entry.text}</li>;
    case "note":
      return <li className="chat-note">{entry.text}</li>;
    case "error":
      return <li className="chat-error" role="alert">{entry.text}</li>;
    case "assistant":
      return (
        <li className="chat-assistant">
          {entry.surface && renderSurface && (
            <SurfaceFrame id={entry.surface.id}>{renderSurface(entry.surface.view)}</SurfaceFrame>
          )}
          {entry.text && <p>{entry.text}</p>}
        </li>
      );
  }
}

export function ChatView<S>({ source, ready, emptyText, composerLabel, renderSurface, composerTools }: ChatViewProps<S>) {
  const state = useSyncExternalStore(source.subscribe, source.getState);
  const [draft, setDraft] = useState("");
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    void end.current?.scrollIntoView({ block: "end" });
  }, [state.entries.length, state.busy]);
  const groups = grouped(state.entries);

  return (
    <>
      <ol className="chat-log" data-testid="chat-log">
        {state.entries.length === 0 && <li className="chat-note">{emptyText}</li>}
        {groups.map((item, index) => ("kind" in item
          ? <Entry key={index} entry={item as Exclude<ChatEntry<S>, Step>} renderSurface={renderSurface} />
          : <Steps key={index} steps={item} live={state.busy && index === groups.length - 1} />))}
        {state.busy && <Pending activity={state.activity} />}
        <li ref={end} aria-hidden="true" />
      </ol>
      {ready
        ? (
          <form
            className="chat-composer"
            onSubmit={(event) => {
              event.preventDefault();
              const text = draft.trim();
              if (!text || state.busy) return;
              setDraft("");
              void source.ask(text);
            }}
          >
            <div className="chat-composer-box">
              <input
                type="text"
                aria-label={composerLabel}
                placeholder={`${composerLabel}…`}
                value={draft}
                disabled={state.busy}
                onChange={(event) => setDraft(event.target.value)}
              />
              <div className="chat-composer-bar">
                {composerTools}
                <button type="submit" className="chat-send" aria-label="Send" title="Send" disabled={state.busy || !draft.trim()}>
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
