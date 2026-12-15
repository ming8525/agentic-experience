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
