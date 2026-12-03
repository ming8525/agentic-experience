/**
 * Each widget the widget agent made, measured on the results it opened with
 * (`measureSource`, `app-agent/src/surface-kernel.ts`), for whoever is watching in
 * development: how much it holds, and flags for what is likely weak. Advice,
 * never a refusal: the widget agent is told it once, and may send again.
 *
 * Reported only while someone listens, as refusals are (`refusals.ts`): the
 * app installs a listener in development alone
 * (`apps/app/src/dev/model-usage-log.ts`). Numbers, column names and flags,
 * never a value. It is how an evaluation counts weak widgets.
 */

/**
 * What may make a widget weak, as advice, never a refusal: `empty`, nothing matched; `single`, a breakdown of one
 * group, or a column with one value across its rows; `mostlyNull`, a column empty in most of its rows.
 */
export type SourceFlag = "empty" | "single" | "mostlyNull";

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
  readonly flags: readonly SourceFlag[];
}

export interface SourceMeasure {
  readonly results: readonly ResultMeasure[];
  /** Every result's flags, once each. */
  readonly flags: readonly SourceFlag[];
}

/** A widget made, by its key and title, and what its results held when it was. */
export interface WidgetMeasured extends SourceMeasure {
  readonly key: string;
  readonly title: string;
  /** The flags the widget agent was advised on and sent it again for. */
  readonly advised?: readonly SourceFlag[];
}

const listeners = new Set<(measured: WidgetMeasured) => void>();

/** Calls `listener` with each widget made, measured, until the returned function is called. */
export function watchWidgetMeasures(listener: (measured: WidgetMeasured) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Whether anyone listens: a widget is measured only then. */
export function widgetMeasuresWatched(): boolean {
  return listeners.size > 0;
}

export function reportWidgetMeasure(measured: WidgetMeasured): void {
  for (const listener of listeners) {
    try { listener(measured); } catch { /* A listener never fails a turn. */ }
  }
}
