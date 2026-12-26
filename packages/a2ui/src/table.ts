/**
 * A table: rows from the data model, one per item, under named columns.
 *
 * The basic catalog has none, and its maintainers are not adding components to
 * it now (a2ui-project/a2ui#2674); without one, columns are a Row per line that
 * never line up. This follows the shape proposed there — columns by `key` and
 * `label`, rows bound by path — so the structure is the model's and every value
 * is the data model's: the rows can change without the table being sent again.
 *
 * A row may be clicked: `action` is an Event like any button's, its context
 * resolved against the clicked row, so `{ref: $ref}` is that row's ref. It is
 * resolved here rather than by the binder, which resolves a property once,
 * against the component.
 *
 * A column's `tone` may be given for each row, as `arcade(...)` or bound: like the action, it is resolved here against
 * each row.
 *
 * The reader sorts the rows by a column, clicking its heading: up, down, then back to the order they came in, the
 * query's. Only the rows the table has are sorted, and the sort is the reader's alone: never in the data model, a
 * surface or what is saved, so a model orders rows by the query.
 *
 * A column of a measure may draw a bar in each cell (`bar`), as long as its value against the column's greatest, so rows
 * compare at a glance; none where a value is below 0 or none is above it, or the column is coded.
 *
 * `selected` is the Host's: the rows to show as selected — in a workspace
 * panel, those whose features the user selected. A model leaves it out.
 *
 * Schema here, React half in `TableView.tsx`, so headless code checks against what
 * the browser draws.
 */

import { type ComponentContext } from "@a2ui/web_core/v1_0";

import type { CatalogPart, SurfaceCheck } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import { fieldText, formatsProperty, type FieldFormat } from "./field-text.js";
import { toneSchema } from "./tone.js";
import { componentsOf, type ItemReads, type SurfaceComponent } from "./tree.js";

export const tableApi = {
  name: "Table" as const,
  schema: z.object({
    rows: CommonSchemas.DynamicValue.describe("The rows: an array in the data model, bound with $."),
    columns: z.array(z.object({
      key: z.string().describe("The column of each row it shows, named exactly."),
      label: z.string().describe("Its heading, in the user's language."),
      align: z.enum(["start", "end"]).describe("end for numbers. Defaults to start.").optional(),
      decimals: z.number().int().min(0).max(4).describe("A number shown with this many decimals. Numbers are grouped either way.").optional(),
      bar: z.boolean().describe("For a measure (a count, an amount, a share): a bar beside each number, as long as it is against the"
        + " column's greatest. Not for a code, a year or a rank.").optional(),
      tone: toneSchema("Its cells' tone, for each row"),
    }).strict()).min(1).describe("The columns, in order."),
    action: CommonSchemas.Action.describe("Runs when a row is clicked; paths in its context are relative to that row.").optional(),
    selected: CommonSchemas.DynamicValue.describe("Set by the app; leave it out.").optional(),
    formats: formatsProperty,
  }).strict().describe("Rows as a table under named columns."),
};

export interface TableColumn {
  readonly key: string;
  readonly label: string;
  readonly align?: "start" | "end";
  readonly decimals?: number;
  readonly bar?: boolean;
  readonly tone?: unknown;
}

/** A cell with no value: none, or a dash, a cell's nothing and the Host's for a group of features with no value (`NO_VALUE`). */
export const emptyCell = (value: unknown): boolean => value === null || value === undefined || value === "" || value === "—";

/** Which way the reader sorted a table's rows. */
export type SortDirection = "ascending" | "descending";

/**
 * The order of rows sorted by a column, as their positions: by number where both are and the column is not coded
 * (`byText`: a code sorts by what it means), else by their text as shown; empty cells last either way, and rows that tie
 * in the order they came.
 */
export function sortedOrder(rows: readonly Record<string, unknown>[], key: string, direction: SortDirection, text: (row: Record<string, unknown>) => string, locale?: string, byText = false): number[] {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  const sign = direction === "ascending" ? 1 : -1;
  return rows.map((_, index) => index).sort((a, b) => {
    const [x, y] = [rows[a]![key], rows[b]![key]];
    if (emptyCell(x) || emptyCell(y)) return Number(emptyCell(x)) - Number(emptyCell(y)) || a - b;
    const order = !byText && typeof x === "number" && typeof y === "number" ? x - y : collator.compare(text(rows[a]!), text(rows[b]!));
    return sign * order || a - b;
  });
}

/**
 * What a column's full bar stands for: its greatest value among `rows`. None where it draws no bars: a value is below 0,
 * or none is a number above 0.
 */
export function barFull(rows: readonly Record<string, unknown>[], key: string): number | undefined {
  const values = rows.flatMap((row) => (typeof row[key] === "number" && Number.isFinite(row[key]) ? [row[key] as number] : []));
  if (values.some((value) => value < 0)) return undefined;
  const greatest = values.reduce((most, value) => Math.max(most, value), 0);
  return greatest > 0 ? greatest : undefined;
}

/** The path a component's `property` is bound at, or undefined when it is not bound. */
export function boundPath(component: SurfaceComponent | Record<string, unknown>, property: string): string | undefined {
  const path = (component[property] as { "@path"?: unknown } | undefined)?.["@path"];
  return typeof path === "string" ? path : undefined;
}

/** The path a table's rows are bound at, or undefined when they are not bound. */
export function tableRowsPath(component: SurfaceComponent | Record<string, unknown>): string | undefined {
  return boundPath(component, "rows");
}

/** The column of its row a value bound relative to the row reads, if it is so bound. */
function rowRead(value: unknown): string[] {
  const path = (value as { "@path"?: unknown } | null)?.["@path"];
  return typeof path === "string" && !path.startsWith("/") ? [path.split("/")[0]!] : [];
}

/** The relative paths an action's context reads from its row. */
export function actionReads(action: unknown): string[] {
  const context = (action as { event?: { context?: Record<string, unknown> } } | undefined)?.event?.context ?? {};
  return Object.values(context).flatMap(rowRead);
}

/** Rows written out are values typed by the model, and which rows show as selected is the app's. */
const boundRows: SurfaceCheck = (messages) => {
  const tables = componentsOf(messages).filter((component) => component.component === tableApi.name);
  const unbound = tables.filter((component) => tableRowsPath(component) === undefined);
  const written = (component: SurfaceComponent) => ["selected", "formats"].filter((name) => component[name] !== undefined);
  const selecting = tables.filter((component) => written(component).length > 0);
  const reasons = [
    ...(unbound.length > 0 ? [`table ${unbound.map((component) => `"${component.id}"`).join(", ")} has rows that are not bound from the data model`] : []),
    ...(selecting.length > 0 ? selecting.map((component) => `table "${component.id}" sets ${written(component).join(" and ")}, which the app sets`) : []),
  ];
  return reasons.length > 0
    ? {
      reason: reasons.join("; "),
      advice: "A table's rows are bound — rows=$<path of the rows> — and each column's key is one of their columns, named exactly. Leave selected and formats out.",
    }
    : undefined;
};

/** The columns a table reads from each of its rows: its columns' keys and bound tones, and what its action's context binds. */
function tableReads(component: SurfaceComponent): ItemReads[] {
  if (component.component !== tableApi.name) return [];
  const path = tableRowsPath(component);
  if (!path) return [];
  const columns = Array.isArray(component["columns"]) ? component["columns"] as { key?: unknown; tone?: unknown }[] : [];
  const names = [
    ...columns.flatMap((column) => [...(typeof column.key === "string" ? [column.key] : []), ...rowRead(column.tone)]),
    ...actionReads(component["action"]),
  ];
  return [{ path, bindings: [...new Set(names)].map((name) => ({ componentId: component.id, name })) }];
}

/**
 * Runs a component's action for one of the rows it binds at `property` (a
 * table's rows, a filter's options): its context resolved against that row.
 * Nothing when it has no such action or the rows are not bound.
 */
export async function clickRow(context: ComponentContext, index: number, property = "rows", action = "action"): Promise<void> {
  const properties = context.componentModel.properties as Record<string, unknown>;
  const rows = boundPath(properties, property);
  if (!properties[action] || rows === undefined) return;
  const row = context.dataContext.nested(`${rows}/${index}`, index);
  const resolved = row.resolveAction(properties[action] as never, { userActivation: true });
  if (resolved !== undefined) await context.dispatchAction(resolved as never);
}

/** The rows a table shows as selected, by position. */
export function selectedRows(value: unknown): ReadonlySet<number> {
  return new Set(Array.isArray(value) ? value.filter((index): index is number => typeof index === "number") : []);
}

/**
 * How a cell shows its value: as its column's format draws it, where the map gives one, unless the column asks for its
 * own decimals; else numbers grouped, with a column's decimals; nothing as a dash.
 */
export function cellText(value: unknown, column: Pick<TableColumn, "decimals">, locale?: string, format?: FieldFormat): string {
  if (value === null || value === undefined || value === "") return "—";
  if (format && (format.codes || column.decimals === undefined)) return fieldText(value, format, locale) || "—";
  if (typeof value === "number") {
    // Grouped from five digits: a year or a four-digit code reads whole ("2010"), an amount grouped ("12,345").
    const digits = column.decimals === undefined ? {} : { minimumFractionDigits: column.decimals, maximumFractionDigits: column.decimals };
    return new Intl.NumberFormat(locale, { ...digits, useGrouping: "min2" } as unknown as Intl.NumberFormatOptions).format(value);
  }
  return String(value);
}

/** Tables of rows. */
export const TABLE: CatalogPart = {
  components: [tableApi],
  checks: [boundRows],
  reads: tableReads,
  instructions: "Table shows rows under named columns: Table(rows=$/rows, columns=[{key: \"<column>\", label: \"<heading>\"},"
    + " {key: \"<number column>\", label: \"<heading>\", align: \"end\", decimals: 1}], action=Event(...)). Its rows are bound with $;"
    + " each key is one of their columns. Its action runs when a row is clicked, with paths in its context relative to"
    + " that row. A column of a measure may draw bars, bar: true: a ranking compared by size is a Table ordered by its query with"
    + " a bar on its measure. A column's tone colours its cells, for each row with tone: arcade(\"<expression>\"), $feature the row:"
    + " where a value's meaning matters, as over a threshold. The reader sorts it by a column with its heading, so order its rows"
    + " by the query. Use it to compare several values across many rows; a few items read better as a List.",
};
