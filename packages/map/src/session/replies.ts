/** What a reply shows of what was read: a date as a person reads it, and rows and values within what one reply carries. */

import type { Row } from "../port.js";
import { SAMPLE_ROWS } from "../results.js";
import { quoteList } from "./args.js";

/** A date as a person reads it: the day, and the time only when there is one. */
export function formatDate(value: unknown): unknown {
  if (typeof value !== "number" || !Number.isFinite(value)) return value;
  const iso = new Date(value).toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

/** Characters a sample row's cell shows; a longer value is cut there with "…", and its path holds it whole. */
export const SAMPLE_CELL_CHARACTERS = 200;
/** Characters a reply's sample rows take together: past it, fewer rows are shown, and the reply says so. */
export const SAMPLE_CHARACTERS = 4_000;
/** Characters a list of a field's values takes: past it, fewer values are named, never one cut, and the reply says how many. */
export const VALUES_CHARACTERS = 6_000;

/** A reply's sample of its rows, within `SAMPLE_CHARACTERS`: what it shows, and what it leaves out. */
export function sampleOf(rows: readonly Row[]): string[] {
  const wanted = Math.min(rows.length, SAMPLE_ROWS);
  const lines: string[] = [];
  let used = 0;
  let cut = false;
  for (const row of rows.slice(0, wanted)) {
    let cells = false;
    const shown = Object.fromEntries(Object.entries(row).map(([column, value]) => {
      if (typeof value !== "string" || value.length <= SAMPLE_CELL_CHARACTERS) return [column, value];
      cells = true;
      return [column, `${value.slice(0, SAMPLE_CELL_CHARACTERS)}…`];
    }));
    const line = `  ${JSON.stringify(shown)}`;
    if (used + line.length > SAMPLE_CHARACTERS) break;
    lines.push(line);
    used += line.length + 1;
    cut ||= cells;
  }
  const head = lines.length === wanted ? `First ${wanted} row(s):`
    : lines.length === 0 ? "Its rows are too long to show here; bind their paths to show them."
    : `First ${lines.length} row(s), not ${wanted}, as its rows are long:`;
  return [head, ...lines, ...(cut ? [`A value longer than ${SAMPLE_CELL_CHARACTERS} characters is cut here at "…"; its path holds it whole.`] : [])];
}

/** How many of `texts`, in order, fit in `characters`, one per line; none is ever cut. */
export function fitting(texts: readonly string[], characters: number): number {
  let used = 0;
  let count = 0;
  for (const text of texts) {
    if (used + text.length > characters) break;
    used += text.length + 1;
    count += 1;
  }
  return count;
}

/** A field's most common values, as many as fit a third of `VALUES_CHARACTERS`, saying how many more there are. */
export function commonValues(values: readonly string[]): string {
  const shown = fitting(values, VALUES_CHARACTERS / 3);
  return quoteList(values.slice(0, shown)) + (shown < values.length ? ` (${values.length - shown} more, too long to name here)` : "");
}
