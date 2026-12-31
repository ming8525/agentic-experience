/**
 * A workspace kept as its user goes on in it (`saved-workspace.ts`), with nothing to press: its record is made once
 * something was asked, and written again as each turn ends and shortly after its user's hand changed something. One write
 * at a time, and only ever of one record. It goes on with the page: the record outlives the workspace it follows, which a
 * map tried again makes anew.
 *
 * Not written: while something is being asked, as what it holds is about to change; what is as it was last written, so a
 * workspace only opened stays where it is listed; and one not opened whole, whose record stays as it was.
 *
 * How it is left, where it is only looked at, is no change: it is kept beside the record as last written (`onLeft`), soon after it changes
 * and as the page is left, and never while something here is in no record.
 *
 * A write that failed is tried again as its user asks, or with the next change, never by the clock. One refused because
 * another tab saved or deleted the record since stops all writing until its user says what becomes of what is here, which
 * goes on meanwhile, not saved.
 */

import type { WorkspaceContent, WorkspaceLook } from "@agentic-workspace/definition/workspace-record.js";
import type { SavedWorkspace } from "./saved-workspace.js";

/** The record written: which, as of when, and its name. */
export interface KeptRecord {
  readonly id: string;
  readonly savedAt: string;
  readonly title: string;
}

/** What another tab did to the record since this page read or wrote it. */
export type Elsewhere = "newer" | "deleted";

export interface AutosaveState<R extends KeptRecord> {
  /** As last read or written; none until something was asked and written. */
  readonly record?: R;
  /**
   * `quiet`: nothing to say, as nothing was asked, it is being opened or not whole, or an answer is on its way. `saving`: written now or
   * shortly. `saved`: what is here is in the record.
   */
  readonly phase: "quiet" | "saving" | "saved" | "failed" | "elsewhere";
  /** Why the last write failed. */
  readonly reason?: string;
  readonly elsewhere?: Elsewhere;
  /** Something set in a panel and not run, which a record does not hold. */
  readonly unsent: boolean;
}

export interface Autosave<R extends KeptRecord> {
  getState(): AutosaveState<R>;
  subscribe(listener: () => void): () => void;
  /** Keeps this workspace from now on; null while the page has none. */
  follow(workspace: SavedWorkspace | null): void;
  /** Tries once more what failed. */
  retry(): void;
  /** Keeps what is here now as a record of its own, called `title`, once nothing is being asked, and goes on in that one. */
  separate(title: string): void;
  /** The record was found gone, or was renamed here. */
  gone(): void;
  renamed(title: string): void;
  /** Something is to be written, and can be now: `settle` writes it. */
  pending(): boolean;
  /** Settles once what can be written now was, or was not. */
  settle(): Promise<void>;
  /** Keeps how it is left now, at once: with the record as last written, so not while something here is not in it. */
  keepLook(): void;
  /** What leaving now loses, nothing more being written: an answer on its way, or what is in no record. */
  loses(): "answer" | "changes" | undefined;
  dispose(): void;
}

export interface AutosaveOptions<R extends KeptRecord> {
  /** The record opened, if one was. */
  readonly opened?: R;
  /** Writes `content` in place of a record as last known, or as a new one. */
  save(content: WorkspaceContent, as: { readonly title: string } | { readonly id: string; readonly savedAt: string }): Promise<{ readonly saved: R } | { readonly refused: Elsewhere }>;
  /** What one never written is called, from its first question. */
  titleFrom(question: string): string;
  /** A record was made, whose address the page takes. */
  onMade(record: R): void;
  /** The record is left as `look`: to be kept beside it. */
  onLeft?(record: R, look: WorkspaceLook): void;
  /** How long after the last change by hand it is written, in milliseconds. */
  readonly delay?: number;
  /** The same, for how it is left. */
  readonly lookDelay?: number;
}

const DELAY_MS = 1_000;
const LOOK_DELAY_MS = 300;

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createAutosave<R extends KeptRecord>({ opened, save, titleFrom, onMade, onLeft, delay = DELAY_MS, lookDelay = LOOK_DELAY_MS }: AutosaveOptions<R>): Autosave<R> {
  let record = opened;
  let workspace: SavedWorkspace | null = null;
  let unfollow = () => {};
  /** The workspace followed was set out: until then nothing of it is said. */
  let begun = false;
  /** Something changed since the last write began, or its user asked for one. */
  let due = false;
  let failed: string | undefined;
  let elsewhere: Elsewhere | undefined;
  /** What it is to be kept as, apart from the record it had. */
  let apart: string | undefined;
  let writing: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let looking: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const listeners = new Set<() => void>();
  let state = read();

  /** What is here is in no record, and its user asked something here: before that there is nothing to keep. */
  function unkept(): boolean {
    const status = workspace?.getStatus();
    if (!workspace || !status || status.failed !== undefined) return false;
    return apart !== undefined || (status.unsaved && (record !== undefined || workspace.firstAsked() !== undefined));
  }

  function read(): AutosaveState<R> {
    const status = workspace?.getStatus();
    const rest = { ...(record ? { record } : {}), unsent: status?.unsent ?? false };
    if (!status || !begun || status.failed !== undefined) return { ...rest, phase: "quiet" };
    if (elsewhere) return { ...rest, phase: "elsewhere", elsewhere };
    if (writing || apart !== undefined && failed === undefined) return { ...rest, phase: "saving" };
    if (unkept()) {
      // Changed since, it is about to be tried again: until it is, why it is not saved stands.
      if (failed !== undefined) return { ...rest, phase: "failed", reason: failed };
      return { ...rest, phase: status.busy ? "quiet" : "saving" };
    }
    return { ...rest, phase: record ? "saved" : "quiet" };
  }

  function changed(): void {
    if (disposed) return;
    const next = read();
    if (next.phase === state.phase && next.record === state.record && next.reason === state.reason && next.elsewhere === state.elsewhere && next.unsent === state.unsent) return;
    state = next;
    for (const listener of listeners) listener();
  }

  const pending = () => !disposed && !elsewhere && (writing !== undefined || (due && unkept() && !workspace!.getStatus().busy));

  function keepLook(): void {
    clearTimeout(looking);
    if (disposed || !record || elsewhere || writing || unkept()) return;
    // Worth less than what goes on: a map being let go of has no view to read.
    try {
      const look = workspace?.left();
      if (!look) return;
      workspace!.keptLeft(look);
      onLeft?.(record, look);
    } catch { /* It opens as it was last kept. */ }
  }

  /** Writes what is here, and again while it changed meanwhile; what comes while something is asked waits for its end. */
  function settle(): Promise<void> {
    if (writing) return writing.then(() => (pending() ? settle() : undefined));
    if (!pending()) return Promise.resolve();
    clearTimeout(timer);
    due = false;
    const from = workspace!;
    const title = apart ?? (record ? undefined : titleFrom(from.firstAsked()!));
    writing = (async () => {
      let made: R | undefined;
      try {
        // Gathered at once, as it is as this is called.
        const content = from.content();
        const result = await save(content, title !== undefined ? { title } : { id: record!.id, savedAt: record!.savedAt });
        if ("refused" in result) {
          elsewhere = result.refused;
          failed = undefined;
        } else {
          from.kept(content);
          if (title !== undefined) made = result.saved;
          record = result.saved;
          failed = apart = undefined;
        }
      } catch (error) {
        failed = reasonOf(error);
      }
      writing = undefined;
      // Left otherwise while it was written, it is as of this record.
      keepLook();
      changed();
      if (made && !disposed) onMade(made);
    })();
    changed();
    return writing;
  }

  const write = () => { void settle(); };

  function onEdited(): void {
    due = true;
    clearTimeout(timer);
    timer = setTimeout(write, delay);
    changed();
  }

  /** As something asked ends, what changed is written at once. */
  let busy = true;
  function onStatus(): void {
    const now = workspace!.getStatus().busy;
    const ended = busy && !now;
    busy = now;
    if (ended) {
      begun = true;
      if (due) write();
    }
    changed();
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    follow(next) {
      if (next === workspace) return;
      unfollow();
      clearTimeout(timer);
      clearTimeout(looking);
      workspace = next;
      due = false;
      begun = false;
      busy = true;
      if (next) {
        const stops = [next.onEdited(onEdited), next.subscribe(onStatus), next.onLeft(() => {
          clearTimeout(looking);
          looking = setTimeout(keepLook, lookDelay);
        })];
        unfollow = () => stops.forEach((stop) => stop());
        onStatus();
      } else {
        unfollow = () => {};
        changed();
      }
    },
    retry() {
      due = true;
      write();
    },
    separate(title) {
      if (!elsewhere) return;
      elsewhere = undefined;
      apart = title;
      due = true;
      write();
      changed();
    },
    gone() {
      elsewhere = "deleted";
      changed();
    },
    renamed(title) {
      if (record) record = { ...record, title };
      changed();
    },
    pending,
    settle,
    keepLook,
    loses() {
      if (disposed || !unkept()) return undefined;
      // An answer on its way is said first: what else there is to lose goes with it.
      return workspace!.getStatus().answering ? "answer" : "changes";
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(looking);
      unfollow();
      listeners.clear();
    },
  };
}
