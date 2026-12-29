/** A result's columns: how each is drawn, those a query asks for, and a service's answer read under those names. */

import type { FieldInfo, LayerInfo, PortQuery, Row, StatisticSpec } from "./port.js";

/**
 * How a column of a result is drawn where a surface shows it: a code by what it means, a number in the map's decimals
 * and grouping, at most `places` and grouped as `grouping` says, else from five digits. The rows keep the value itself,
 * which queries, tones and choices compare.
 */
export interface ColumnFormat {
  readonly codes?: readonly { readonly code: string | number; readonly name: string }[];
  readonly places?: number;
  readonly grouping?: boolean;
}

/**
 * A field's own: its coded values, else how the map's pop-up shows it as a number, else, for a number, none of its own
 * (drawn as a number is: grouped from five digits).
 */
function fieldFormat(field: FieldInfo | undefined): ColumnFormat | undefined {
  if (!field || field.type === "date") return undefined;
  if (field.codes && field.codes.length > 0) return { codes: field.codes };
  return field.format ?? (field.type === "integer" || field.type === "double" ? {} : undefined);
}

/** What a statistic of a field is drawn as: a count whole and grouped, an amount grouped, an average with decimals. */
function statisticFormat(stat: StatisticSpec, field: FieldInfo | undefined): ColumnFormat | undefined {
  if (stat.statisticType === "count") return { places: 0, grouping: true };
  if (field?.type === "date") return undefined;
  const own = field?.format;
  if (stat.statisticType === "min" || stat.statisticType === "max") return fieldFormat(field);
  if (stat.statisticType === "sum") return field ? { ...own, grouping: own?.grouping ?? true } : undefined;
  return { places: own?.places ?? 2, grouping: own?.grouping ?? true };
}

/**
 * How each column of a query's rows is drawn, where the map says: a field's, or a group's, as its field; a statistic by
 * what it counts. Columns it makes itself (calculated, a date's period) and ids have none, and are drawn as they are.
 */
export function columnFormats(
  layer: LayerInfo,
  query: Pick<PortQuery, "outFields" | "groupByFieldsForStatistics" | "outStatistics" | "calculated">,
): Record<string, ColumnFormat> {
  const field = (of: LayerInfo, name: string) => of.fields.find((each) => each.name === name);
  const made = new Set((query.calculated ?? []).map((column) => column.as));
  const formats: Record<string, ColumnFormat> = {};
  const set = (column: string, format: ColumnFormat | undefined) => {
    if (format && !made.has(column)) formats[column] = format;
  };
  for (const name of [...query.outFields, ...(query.groupByFieldsForStatistics ?? [])]) set(name, fieldFormat(field(layer, name)));
  for (const stat of query.outStatistics ?? []) set(stat.outStatisticFieldName, statisticFormat(stat, field(layer, stat.onStatisticField)));
  return formats;
}

/**
 * The columns a query asks for, by the names it gave them: its fields, groups, statistics and calculated columns, and,
 * for a feature query, the layer's object id, which every feature row carries.
 */
export function askedColumns(query: PortQuery, objectIdField: string | undefined): string[] {
  return [...new Set([
    ...(query.outStatistics || objectIdField === undefined ? [] : [objectIdField]), ...query.outFields, ...(query.groupByFieldsForStatistics ?? []),
    ...(query.outStatistics ?? []).map((stat) => stat.outStatisticFieldName), ...(query.calculated ?? []).map((column) => column.as),
  ])];
}

/**
 * The rows a service answered, under the names they were asked by (`askedColumns`), holding those columns and no other:
 * each found by its own name, or else by the one name a service gave it in another case, null in a row without it.
 * A column no row holds, or one more than one name could be, would draw blank or wrong, so it is a problem instead,
 * naming the columns the service answered with. An answer with no rows holds nothing to read.
 */
export function rowsAsAsked(asked: readonly string[], rows: readonly Row[]): { readonly rows: Row[] } | { readonly problem: string } {
  if (rows.length === 0) return { rows: [] };
  const answered = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const named = new Map<string, string>();
  const missing: string[] = [];
  const ambiguous: string[] = [];
  for (const name of asked) {
    const cased = answered.includes(name) ? [name] : answered.filter((key) => key.toLowerCase() === name.toLowerCase());
    if (cased.length === 1) named.set(name, cased[0]!);
    else if (cased.length === 0) missing.push(`"${name}"`);
    else ambiguous.push(`"${name}" (${cased.map((key) => `"${key}"`).join(", ")})`);
  }
  if (missing.length > 0 || ambiguous.length > 0) {
    const columns = answered.map((key) => `"${key}"`).join(", ") || "none";
    return { problem: `the service answered with columns ${columns}${missing.length > 0 ? `, without ${missing.join(", ")}` : ""}`
      + `${ambiguous.length > 0 ? `${missing.length > 0 ? ";" : ","} and more than one of them differs only in case from ${ambiguous.join(", ")}` : ""}` };
  }
  return { rows: rows.map((row) => Object.fromEntries(asked.map((name) => {
    const key = named.get(name)!;
    return [name, key in row ? row[key] : null];
  }))) };
}
