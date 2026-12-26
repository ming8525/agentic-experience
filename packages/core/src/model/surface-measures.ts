/**
 * Each surface the surface agent made, measured on the results it opened with
 * (`measureSurface`, `app-agent/src/surface-kernel.ts`), for whoever is watching in
 * development: how much it holds and says, and flags for what is likely weak. Advice,
 * never a refusal: the surface agent is told it once, and may send again.
 *
 * Reported only while someone listens, as refusals are (`refusals.ts`): the
 * app installs a listener in development alone
 * (`apps/app/src/dev/model-usage-log.ts`). Numbers, column names, flags and the
 * model's own words, never a value. It is how an evaluation counts weak surfaces.
 */

/**
 * What may make a surface weak, as advice, never a refusal: `empty`, nothing matched; `single`, a breakdown of one
 * group, or a column with one value across its rows; `mostlyNull`, a column empty in most of its rows; `wordy`, more
 * words than a panel needs that no data is bound to; `repeated`, words another of the app's surfaces says too.
 */
export type SurfaceFlag = "empty" | "single" | "mostlyNull" | "wordy" | "repeated";

/** What a surface says in words no data is bound to: its Text and captions longer than a label. */
export interface ProseMeasure {
  readonly words: number;
  readonly said: readonly string[];
  /** Words another of the app's surfaces says too, by its title. */
  readonly repeated?: readonly { readonly words: string; readonly in: string }[];
}

export interface ColumnMeasure {
  readonly name: string;
  /** Values apart, nulls not counted. */
  readonly distinct: number;
  /** Rows with no value (null, empty or the Host's `NO_VALUE`), as a share of the rows measured. */
  readonly nullShare: number;
}

export interface ResultMeasure {
  readonly id: string;
  readonly kind: "features" | "statistics";
  /** Everything that matched, and the rows kept of it. */
  readonly total: number;
  readonly rows: number;
  /** Whether the columns were measured on every row that matched, not only those kept. */
  readonly whole: boolean;
  /** A breakdown: statistics grouped by fields or areas. */
  readonly grouped: boolean;
  readonly columns: readonly ColumnMeasure[];
  readonly flags: readonly SurfaceFlag[];
}

export interface SurfaceMeasure {
  readonly results: readonly ResultMeasure[];
  readonly prose?: ProseMeasure;
  /** Every result's flags and its words', once each. */
  readonly flags: readonly SurfaceFlag[];
}

/** A surface made, by its key and title, and what its results held when it was. */
export interface SurfaceMeasured extends SurfaceMeasure {
  readonly key: string;
  readonly title: string;
  /** The flags the surface agent was advised on and sent it again for. */
  readonly advised?: readonly SurfaceFlag[];
}

const listeners = new Set<(measured: SurfaceMeasured) => void>();

/** Calls `listener` with each surface made, measured, until the returned function is called. */
export function watchSurfaceMeasures(listener: (measured: SurfaceMeasured) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Whether anyone listens: a surface is measured only then. */
export function surfaceMeasuresWatched(): boolean {
  return listeners.size > 0;
}

export function reportSurfaceMeasure(measured: SurfaceMeasured): void {
  for (const listener of listeners) {
    try { listener(measured); } catch { /* A listener never fails a turn. */ }
  }
}

/**
 * One input of a surface the Host tried once it was made (`app-agent/surface-trial.ts`): which, the sample it took in
 * words that name no value, the data it asked again, and what came of it. `problem`: it failed, or matched nothing where
 * the sample was one it should match, which alone the author's card shows; `flags` are the measure's, for the record.
 */
export interface InputTried {
  readonly input: "open" | "picked" | "typed" | "ranged" | "suggested" | "drawn" | "selection";
  readonly sample: string;
  readonly data?: string;
  readonly outcome: "matched" | "nothing" | "failed" | "notTried";
  /** Everything it matched: features, or groups. */
  readonly total?: number;
  readonly flags?: readonly SurfaceFlag[];
  readonly reason?: string;
  readonly problem: boolean;
}

/** A surface made, by its key and title, and each of its inputs the Host tried. */
export interface SurfaceTried {
  readonly key: string;
  readonly title: string;
  readonly tried: readonly InputTried[];
}

const trialListeners = new Set<(tried: SurfaceTried) => void>();

/** Calls `listener` with each surface whose inputs were tried, until the returned function is called. */
export function watchSurfaceTrials(listener: (tried: SurfaceTried) => void): () => void {
  trialListeners.add(listener);
  return () => { trialListeners.delete(listener); };
}

export function reportSurfaceTrial(tried: SurfaceTried): void {
  for (const listener of trialListeners) {
    try { listener(tried); } catch { /* A listener never fails a turn. */ }
  }
}

/**
 * A question the Host asked before an answer, and how it was answered: an option's words, or typed in the user's own.
 * Development's record, for the task evaluation; `asked` when it is drawn, then once more as it is answered.
 */
export interface ReadingAsked {
  readonly conversation: "app" | "builder";
  /** The chat's surface it is drawn on, or the builder's surface key it holds back. */
  readonly on: string;
  readonly options: readonly string[];
  readonly chosen?: string;
  readonly typed?: true;
}

const readingListeners = new Set<(asked: ReadingAsked) => void>();

/** Calls `listener` with each question the Host asks or has answered, until the returned function is called. */
export function watchReadingQuestions(listener: (asked: ReadingAsked) => void): () => void {
  readingListeners.add(listener);
  return () => { readingListeners.delete(listener); };
}

export function reportReadingQuestion(asked: ReadingAsked): void {
  for (const listener of readingListeners) {
    try { listener(asked); } catch { /* A listener never fails a turn. */ }
  }
}
