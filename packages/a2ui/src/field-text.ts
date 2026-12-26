/**
 * A value drawn as the map shows its field: a code by what it means, a number in the map's decimals and grouping. The
 * data model keeps the value itself, which queries, tones and choices compare; only what is drawn changes.
 *
 * The Host puts it in once a surface is accepted, never a model: a value bound alone becomes `fieldText(value, format)`,
 * and a Table or Filter is given `formats`, by column. Both name a format by a key (`formatKey`) rather than
 * holding it, so a format's words and numbers are not in the surface's own, which its checks read as stated.
 */

import type { FunctionImplementation } from "@a2ui/web_core/v1_0";

import { z } from "./catalog.js";

/** How a column is drawn: the same as `ColumnFormat` (`map/results.ts`), which this package does not import. */
export interface FieldFormat {
  readonly codes?: readonly { readonly code: string | number; readonly name: string }[];
  readonly places?: number;
  readonly grouping?: boolean;
}

export const FIELD_TEXT = "fieldText";
export const FIELD_ROWS = "fieldRows";

/** Formats by key, for the page: a key is the format's own, so whoever registers it, the same format has the same key. */
const registered = new Map<string, FieldFormat>();

/** Letters only, so a key is never read as a number a surface states. */
function letters(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  let key = "";
  do {
    key += String.fromCharCode(97 + (hash % 26));
    hash = Math.floor(hash / 26);
  } while (hash > 0);
  return key;
}

/** The key a format is drawn by, registered for the page. */
export function formatKey(format: FieldFormat): string {
  const text = JSON.stringify(format);
  let key = `fmt${letters(text)}`;
  while (registered.has(key) && JSON.stringify(registered.get(key)) !== text) key += "x";
  registered.set(key, format);
  return key;
}

/** The format a key names; none where it was not registered on this page, and the value is drawn as it is. */
export function formatNamed(key: unknown): FieldFormat | undefined {
  return typeof key === "string" ? registered.get(key) : undefined;
}

/** What a code means, or the value itself where it is not one of its codes. */
function decoded(value: unknown, format: FieldFormat): unknown {
  const code = format.codes?.find((entry) => String(entry.code) === String(value));
  return code ? code.name : value;
}

/**
 * A value as its format draws it; a value with none, or not a number, as it is. A number has at most its format's
 * decimals, none trailing (a pop-up's six places are a publishing default more often than a choice), or else up to three;
 * grouped as its format says, or else from five digits, so a year reads whole and an amount grouped.
 */
export function fieldText(value: unknown, format: FieldFormat | undefined, locale?: string): string {
  if (value === null || value === undefined) return "";
  if (!format) return String(value);
  const named = decoded(value, format);
  if (named !== value || typeof value !== "number") return String(named);
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: format.places ?? 3,
    useGrouping: format.grouping ?? "min2",
  } as unknown as Intl.NumberFormatOptions).format(value);
}

/** Rows with each coded column by what its codes mean, for what draws them whole (a chart); numbers stay numbers. */
export function decodedRows(rows: unknown, formats: Readonly<Record<string, unknown>>): unknown {
  if (!Array.isArray(rows)) return rows;
  const coded = Object.entries(formats).flatMap(([column, key]) => {
    const format = formatNamed(key);
    return format?.codes ? [[column, format] as const] : [];
  });
  if (coded.length === 0) return rows;
  return rows.map((row) => (row && typeof row === "object"
    ? { ...(row as Record<string, unknown>), ...Object.fromEntries(coded.map(([column, format]) => [column, decoded((row as Record<string, unknown>)[column], format)])) }
    : row));
}

/** The user's locale, as the browser says it; none outside one. */
export const userLocale = (): string | undefined => (typeof navigator === "undefined" ? undefined : navigator.language);

/** `fieldText(value, format)`: the Host's, for a value bound alone; never told to a model, which is refused it. */
export const fieldTextFunction: FunctionImplementation = {
  name: FIELD_TEXT,
  returnType: "string" as const,
  description: "A value as the map shows its field.",
  schema: z.object({ value: z.any(), format: z.string() }).strict(),
  execute: (args: Record<string, unknown>) => fieldText(args["value"], formatNamed(args["format"]), userLocale()),
};

/** `fieldRows(rows, formats)`: the Host's, for a chart's rows, their coded columns by what they mean. */
export const fieldRowsFunction: FunctionImplementation = {
  name: FIELD_ROWS,
  returnType: "any" as const,
  description: "Rows with their coded values by what they mean.",
  schema: z.object({ rows: z.any(), formats: z.record(z.string()) }).strict(),
  execute: (args: Record<string, unknown>) => decodedRows(args["rows"], (args["formats"] ?? {}) as Record<string, unknown>),
};

/** A Table's or Filter's `formats`: the Host's, by column; a model leaves it out. */
export const formatsProperty = z.record(z.string()).describe("Set by the app; leave it out.").optional();

/** A cell's or option's value drawn by its column's format, given as `formats`; none where it has none. */
export function columnFormat(formats: unknown, column: string): FieldFormat | undefined {
  return formats && typeof formats === "object" ? formatNamed((formats as Record<string, unknown>)[column]) : undefined;
}
