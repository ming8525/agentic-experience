/**
 * A conversation on screen: the transcript, "Working…", and the composer.
 *
 * Shared by the app's chat and the builder's. It knows nothing about maps or
 * agents — only a source with a transcript to read and a way to ask — so the
 * two differ in what answers, not in how the answer is shown. A surface in an
 * answer is drawn by whoever owns the surfaces (`renderSurface`); a source that
 * never draws one needs none.
 */

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import type { ChatEntry, ChatState, TurnSurface } from "./agent/chat-runner.js";

export interface ChatSource<S extends TurnSurface = TurnSurface> {
  getState(): ChatState<S>;
  subscribe(listener: () => void): () => void;
  ask(text: string): Promise<void>;
}

export interface ChatViewProps<S extends TurnSurface> {
  readonly source: ChatSource<S>;
  /** False when there is no model to ask; the composer is not offered. */
  readonly ready: boolean;
  /** Shown while the transcript is empty. */
  readonly emptyText: string;
  /** The composer's accessible name; its placeholder is this with an ellipsis. */
  readonly composerLabel: string;
  readonly renderSurface?: (view: S) => ReactNode;
}

function Entry<S extends TurnSurface>({ entry, renderSurface }: { readonly entry: ChatEntry<S>; readonly renderSurface?: (view: S) => ReactNode }) {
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
            <div className="chat-surface" data-surface={entry.surface.id}>
              {renderSurface(entry.surface.view)}
            </div>
          )}
          {entry.text && <p>{entry.text}</p>}
        </li>
      );
  }
}

export function ChatView<S extends TurnSurface>({ source, ready, emptyText, composerLabel, renderSurface }: ChatViewProps<S>) {
  const state = useSyncExternalStore(source.subscribe, source.getState);
  const [draft, setDraft] = useState("");
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    void end.current?.scrollIntoView({ block: "end" });
  }, [state.entries.length, state.busy]);

  return (
    <>
      <ol className="chat-log" data-testid="chat-log">
        {state.entries.length === 0 && <li className="chat-note">{emptyText}</li>}
        {state.entries.map((entry, index) => <Entry key={index} entry={entry} renderSurface={renderSurface} />)}
        {state.busy && <li className="chat-note chat-pending">Working…</li>}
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
            <input
              type="text"
              aria-label={composerLabel}
              placeholder={`${composerLabel}…`}
              value={draft}
              disabled={state.busy}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button type="submit" disabled={state.busy || !draft.trim()}>Send</button>
          </form>
        )
        : <p className="chat-note">Not signed in.</p>}
    </>
  );
}
