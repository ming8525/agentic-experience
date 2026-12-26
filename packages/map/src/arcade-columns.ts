/**
 * A statistics query's Arcade columns (`arcade`): each a value worked out from a row's columns, and the Arcade columns
 * before it, once the service has answered. They are what its SQL cannot ask: a value between a row's statistics, such as
 * one sum's share of another, which no statistic is and so nothing could order by. A value per feature is the service's
 * own (an outFields expression, or a statistic over one), so a feature query has none.
 *
 * Kept with the query as it was called, so a panel asked again, or a saved surface opened, works them out on its rows
 * then. Arcade reaches nothing but the row: an expression that would reach for data is refused.
 */

import type { ArcadeRun, FieldInfo, Row } from "./port.js";

/** At most this many Arcade columns a query works out. */
export const MAX_ARCADE_COLUMNS = 8;

export interface ArcadeColumn {
  readonly as: string;
  readonly expression: string;
  readonly run: ArcadeRun;
}

const COLUMN_NAME = /^[A-Za-z_]\w*$/;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The Arcade columns `value` asks, compiled, read against the row's `columns`; or each problem, while the model can fix
 * it. Undefined where it asks none.
 */
export async function arcadeColumnsOf(
  value: unknown, columns: readonly string[], compile: ((expression: string) => Promise<ArcadeRun>) | undefined,
): Promise<{ readonly columns: readonly ArcadeColumn[] } | { readonly problems: readonly string[] } | undefined> {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length === 0) return { problems: ['"arcade" must be a non-empty array of { as, expression }'] };
  if (value.length > MAX_ARCADE_COLUMNS) return { problems: [`"arcade" asks ${value.length} columns; at most ${MAX_ARCADE_COLUMNS}`] };
  if (!compile) return { problems: ['"arcade" cannot be worked out on this map; leave it out'] };
  const asked: { as: string; expression: string }[] = [];
  const problems: string[] = [];
  value.forEach((entry, index) => {
    const item = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
    const as = item["as"], expression = item["expression"];
    if (typeof as !== "string" || !COLUMN_NAME.test(as)) problems.push(`arcade[${index}].as must name its column: letters, digits and _, not starting with a digit`);
    else if (typeof expression !== "string" || expression.trim() === "") problems.push(`arcade[${index}].expression must be an Arcade expression`);
    else asked.push({ as, expression });
  });
  if (problems.length > 0) return { problems };
  const compiled = await Promise.all(asked.map(({ expression }) => compile(expression).then((run) => ({ run }), (error: unknown) => ({ error: messageOf(error) }))));
  const known = new Map(columns.map((column) => [column.toLowerCase(), column]));
  const made: ArcadeColumn[] = [];
  asked.forEach(({ as, expression }, index) => {
    const before = [...known.values()];
    const read = new Set(known.keys());
    if (known.has(as.toLowerCase())) problems.push(`arcade "${as}" is named as another column is; name it otherwise`);
    known.set(as.toLowerCase(), as);
    const done = compiled[index]!;
    if ("error" in done) return void problems.push(`arcade "${as}" does not compile: ${done.error}`);
    if (done.run.isAsync) return void problems.push(`arcade "${as}" reaches for data, which a column cannot: it reads only $feature, the row`);
    const missing = done.run.fieldsUsed.find((field) => field !== "*" && !read.has(field));
    if (missing !== undefined) return void problems.push(`arcade "${as}" reads $feature.${missing}, which the rows lack; each has ${before.map((column) => `"${column}"`).join(", ")}`);
    made.push({ as, expression, run: done.run });
  });
  return problems.length > 0 ? { problems } : { columns: made };
}

/** What a column holds: a number, a text, true or false, or a date as `date` writes it; NaN and Infinity as nothing. */
function columnValue(value: unknown, date: (ms: number) => unknown): { value: unknown } | undefined {
  if (value === null || value === undefined) return { value: null };
  if (typeof value === "number") return { value: Number.isFinite(value) ? value : null };
  if (typeof value === "string" || typeof value === "boolean") return { value };
  if (value instanceof Date) return { value: Number.isNaN(value.getTime()) ? null : date(value.getTime()) };
  return undefined;
}

/**
 * `rows`, each with its Arcade columns worked out in order, typed by `fields` (`ArcadeRun.run`). A value one cannot give
 * is null, and what went wrong is in `problems`, once a column: refused when the model asked, drawn blank when the app
 * asks again.
 */
export function withArcadeColumns(
  rows: readonly Row[], columns: readonly ArcadeColumn[], date: (ms: number) => unknown, fields?: readonly FieldInfo[],
): { rows: Row[]; problems: string[] } {
  const problems = new Map<string, string>();
  const worked = rows.map((row) => {
    const out: Record<string, unknown> = { ...row };
    for (const { as, run } of columns) {
      let value: { value: unknown } | undefined;
      try {
        const given = run.run(out, fields);
        value = columnValue(given, date);
        if (!value && !problems.has(as)) {
          problems.set(as, `arcade "${as}" gives ${Array.isArray(given) ? "a list" : "a dictionary or a shape"}; a column holds a number, a text, true or false, or a date`);
        }
      } catch (error) {
        if (!problems.has(as)) problems.set(as, `arcade "${as}" fails on a row: ${messageOf(error)}`);
      }
      out[as] = value?.value ?? null;
    }
    return out;
  });
  return { rows: worked, problems: [...problems.values()] };
}
