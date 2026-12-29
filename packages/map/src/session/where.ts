/**
 * Where clauses and expressions as text: written from what a user set, read for what they compare, split into their
 * parts, and made decimal where a service would divide as integers. Nothing here asks the map.
 */

import type { FieldInfo } from "../port.js";
import type { InputOperator, InputValue, TimeUnit } from "../result-inputs.js";

/** A value as a where clause compares it: a string quoted, never part of the clause; a code as it is. */
function sqlValue(value: InputValue): string {
  return typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`;
}

/**
 * Where a field holds what a user set for an input, written as Experience Builder writes its SQL clauses: one of its
 * values, any of several, or, case aside, a text held in it or at its start, the text a quoted value whose LIKE wildcards
 * stand for themselves; a number compared; a day compared, a date-only field's as a `DATE`, a moment's as the `TIMESTAMP`s
 * bounding that day; or the span back from `now` to it, worked out here so one form serves every service.
 */
export function inputCondition(field: FieldInfo, operator: InputOperator, values: readonly InputValue[], unit?: TimeUnit, now = Date.now()): string {
  const name = field.name;
  if (field.type === "date") {
    const dayOnly = field.dateKind === "date-only";
    const day = (value: InputValue) => (dayOnly ? `DATE '${String(value)}'` : `TIMESTAMP '${String(value)} 00:00:00'`);
    const after = (value: InputValue) => day(nextDay(String(value)));
    if (operator === "isBefore") return `${name} < ${day(values[0]!)}`;
    if (operator === "isAfter") return dayOnly ? `${name} > ${day(values[0]!)}` : `${name} >= ${after(values[0]!)}`;
    if (operator === "isBetween") return dayOnly ? `${name} BETWEEN ${day(values[0]!)} AND ${day(values[1]!)}` : `${name} >= ${day(values[0]!)} AND ${name} < ${after(values[1]!)}`;
    // In the last: from as far back as it counts to now.
    const from = countedBack(now, Number(values[0]), unit ?? "days");
    return dayOnly ? `${name} BETWEEN DATE '${isoDay(from)}' AND DATE '${isoDay(now)}'` : `${name} BETWEEN ${isoTimestamp(from)} AND ${isoTimestamp(now)}`;
  }
  if (operator === "isAtLeast") return `${name} >= ${sqlValue(values[0]!)}`;
  if (operator === "isAtMost") return `${name} <= ${sqlValue(values[0]!)}`;
  if (operator === "isBetween") return `${name} BETWEEN ${sqlValue(values[0]!)} AND ${sqlValue(values[1]!)}`;
  if (operator === "is") return `${name} = ${sqlValue(values[0]!)}`;
  if (operator === "isAnyOf") return `${name} IN (${values.map(sqlValue).join(", ")})`;
  const upper = String(values[0]).toUpperCase().replaceAll("'", "''");
  const wild = /[\\%_]/.test(upper);
  const literal = wild ? upper.replace(/[\\%_]/g, (character) => `\\${character}`) : upper;
  return `UPPER(${name}) LIKE '${operator === "contains" ? "%" : ""}${literal}%'${wild ? " ESCAPE '\\'" : ""}`;
}

/** A day as `YYYY-MM-DD`, in UTC as the session reads dates (`formatDate`). */
export function isoDay(moment: number): string {
  return new Date(moment).toISOString().slice(0, 10);
}

function isoTimestamp(moment: number): string {
  return `TIMESTAMP '${new Date(moment).toISOString().slice(0, 19).replace("T", " ")}'`;
}

function nextDay(day: string): string {
  return isoDay(Date.parse(`${day}T00:00:00Z`) + 86_400_000);
}

/** The moment `count` of `unit` before `now`, a month and a year by the calendar, its day kept within the month (31 March less a month is 28 February). */
function countedBack(now: number, count: number, unit: TimeUnit): number {
  const date = new Date(now);
  if (unit === "days" || unit === "weeks") return now - count * (unit === "weeks" ? 7 : 1) * 86_400_000;
  const months = date.getUTCFullYear() * 12 + date.getUTCMonth() - count * (unit === "years" ? 12 : 1);
  const [year, month] = [Math.floor(months / 12), ((months % 12) + 12) % 12];
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(date.getUTCDate(), last), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds());
}

/**
 * What a where clause holds that a service refuses with no more than "'where'
 * parameter is invalid", and where it belongs instead; nothing when it is one
 * condition. Each was refused so live; quoted strings are not read.
 */
export function whereProblem(where: string): string | undefined {
  let bare = "";
  for (let at = 0; at < where.length;) {
    if (where[at] === "'") {
      at = stringEnd(where, at);
      bare += "''";
    } else bare += where[at++];
  }
  if (/--|\/\*/.test(bare)) return "holds a comment, which a service refuses: leave it out, and say what the query is for in its description";
  if (bare.includes(";")) return 'ends with ";": a where clause is one condition, with no statement around it';
  if (/[{}]/.test(bare)) return "holds a placeholder in braces, which nothing fills: write the condition itself";
  const word = /\b(SELECT|GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT)\b/i.exec(bare)?.[1]?.toUpperCase().replace(/\s+/, " ");
  if (word === "SELECT") return "holds a subquery, which a service refuses: a total over the layer is a query of its own (outStatistics with no groupByFieldsForStatistics)";
  if (word === "GROUP BY") return "holds GROUP BY, which belongs in groupByFieldsForStatistics, with outStatistics";
  if (word === "ORDER BY") return "holds ORDER BY, which belongs in orderByFields";
  if (word === "HAVING") return "holds HAVING, which a service refuses: a where clause keeps features before they are grouped; rank groups with orderByFields and num";
  if (word === "LIMIT") return "holds LIMIT, which belongs in num";
  return undefined;
}

export const STRING_LITERAL = "'(?:[^']|'')*'";
const EQUALS = new RegExp(`([A-Za-z_][\\w.]*)\\s*=\\s*(${STRING_LITERAL})`, "g");
const IN_LIST = new RegExp(`([A-Za-z_][\\w.]*)\\s+IN\\s*\\(((?:\\s*${STRING_LITERAL}\\s*,?)+)\\)`, "gi");
const NOT_EQUALS = new RegExp(`([A-Za-z_][\\w.]*)\\s*(?:<>|!=)\\s*(${STRING_LITERAL})`, "g");
const NOT_IN_LIST = new RegExp(`([A-Za-z_][\\w.]*)\\s+NOT\\s+IN\\s*\\(((?:\\s*${STRING_LITERAL}\\s*,?)+)\\)`, "gi");

/** The string values a where clause compares a field with, by `=` or `IN`: what a model types from memory. */
export function stringComparisons(where: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const add = (field: string, literal: string) => {
    const values = found.get(field) ?? [];
    found.set(field, [...values, literal.slice(1, -1).replaceAll("''", "'")]);
  };
  for (const [, field, literal] of where.matchAll(EQUALS)) add(field!, literal!);
  for (const [, field, list] of where.matchAll(IN_LIST)) {
    for (const [literal] of list!.matchAll(new RegExp(STRING_LITERAL, "g"))) add(field!, literal);
  }
  return found;
}

/**
 * The string values a where clause compares a field with, each saying whether it is excluded (`<>`, `!=`, `NOT IN`) or
 * matched (`=`, `IN`), in the order the fields come. The empty string is a blank, which any field may lack: never one.
 */
export function comparedValues(where: string): Map<string, { readonly value: string; readonly negated: boolean }[]> {
  const found = new Map<string, { value: string; negated: boolean }[]>();
  const add = (negated: boolean) => (field: string, value: string) => {
    if (value === "" || (!negated && field.toUpperCase() === "NOT")) return;
    found.set(field, [...(found.get(field) ?? []), { value, negated }]);
  };
  for (const [field, values] of stringComparisons(where)) values.forEach((value) => add(false)(field, value));
  const unquote = (literal: string) => literal.slice(1, -1).replaceAll("''", "'");
  for (const [, field, literal] of where.matchAll(NOT_EQUALS)) add(true)(field!, unquote(literal!));
  for (const [, field, list] of where.matchAll(NOT_IN_LIST)) {
    for (const [literal] of list!.matchAll(new RegExp(STRING_LITERAL, "g"))) add(true)(field!, unquote(literal));
  }
  return found;
}

/**
 * A where clause's parts joined by a top-level AND, each without the
 * parentheses around it: `(A) AND (B AND C)` is A, B, C. A BETWEEN's AND and
 * anything in quotes or under an OR stay in their part.
 */
export function conjuncts(where: string): string[] {
  /** Past the quoted string that opens at `index`. */
  const quoted = (text: string, index: number) => {
    const close = text.indexOf("'", index + 1);
    return close < 0 ? text.length : close;
  };
  const unwrapped = (part: string): string => {
    const trimmed = part.trim();
    if (!trimmed.startsWith("(") || !trimmed.endsWith(")")) return trimmed;
    let depth = 0;
    for (let index = 0; index < trimmed.length - 1; index++) {
      if (trimmed[index] === "'") index = quoted(trimmed, index);
      else if (trimmed[index] === "(") depth++;
      else if (trimmed[index] === ")" && --depth === 0) return trimmed;
    }
    return unwrapped(trimmed.slice(1, -1));
  };
  const whole = unwrapped(where);
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let between = false;
  for (let index = 0; index < whole.length; index++) {
    const char = whole[index]!;
    if (char === "'") index = quoted(whole, index);
    else if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (depth === 0 && /[a-z]/i.test(char) && !/\w/.test(whole[index - 1] ?? "")) {
      const word = /^\w+/.exec(whole.slice(index))![0].toUpperCase();
      if (word === "OR") return [whole];
      if (word === "BETWEEN") between = true;
      else if (word === "AND" && between) between = false;
      else if (word === "AND") {
        parts.push(whole.slice(start, index));
        start = index + 3;
      }
      index += word.length - 1;
    }
  }
  if (parts.length === 0) return whole.replace(/\s/g, "") === "1=1" ? [] : [whole];
  parts.push(whole.slice(start));
  return parts.flatMap(conjuncts);
}

/** A condition as two clauses that mean it alike are compared. */
export function sameClause(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Two where clauses together, `1=1` standing for none. */
export function and(left: string, right: string): string {
  return left === "1=1" ? right : right === "1=1" ? left : `(${left}) AND (${right})`;
}

/** `FIELD [ASC|DESC]`, split. The name is whatever precedes the direction, so `st_area(shape) DESC` is a name. */
export function splitOrderTerm(term: string): { readonly name: string; readonly direction?: "ASC" | "DESC" } {
  const match = /^\s*(.*?)(?:\s+(ASC|DESC))?\s*$/i.exec(term)!;
  return { name: match[1]!, ...(match[2] ? { direction: match[2].toUpperCase() as "ASC" | "DESC" } : {}) };
}

/**
 * A term that is not one name — operators, parentheses, spaces — is a SQL
 * expression for the service to evaluate. A name may have dots.
 */
export function isExpression(term: string): boolean {
  return !/^[\w.]+$/.test(term.trim());
}

/**
 * An expression whose every division is decimal: `a / b` sent as
 * `a / CAST(b AS FLOAT)`. Integers divide as integers in SQL, so a share of two
 * counts would come back cut to a whole number, or 0, a rule no prompt can
 * make hold. A hosted service types the column from the expression, so only a
 * cast makes it decimal: `a * 1.0 / b` and `a / 100.0` still come back whole.
 * The divisor binds tightest — a name, a number, a call, a parenthesis or a
 * CASE … END, with its sign — so casting it changes nothing else. One already
 * cast, and quoted strings, are left as they are.
 */
export function decimalDivision(expression: string): string {
  let out = "";
  let at = 0;
  while (at < expression.length) {
    const char = expression[at]!;
    if (char === "'") {
      const end = stringEnd(expression, at);
      out += expression.slice(at, end);
      at = end;
    } else if (char === "/") {
      const from = at + 1 + /^\s*/.exec(expression.slice(at + 1))![0].length;
      const end = operandEnd(expression, from);
      if (end === undefined) {
        out += char;
        at += 1;
        continue;
      }
      const operand = decimalDivision(expression.slice(from, end));
      out += /^CAST\s*\(.*\bAS\s+FLOAT\s*\)$/is.test(operand) ? `/ ${operand}` : `/ CAST(${operand} AS FLOAT)`;
      at = end;
    } else {
      out += char;
      at += 1;
    }
  }
  return out;
}

/**
 * An average over an expression, made decimal: the expression sent as
 * `CAST(<expression> AS FLOAT)`. A hosted service types an average over an
 * expression as the expression's type, so a share as the average of a
 * CASE of 100.0 and 0.0 comes back cut to a whole number; an average over a
 * field, or a sum, comes back as it is. One already cast is left as it is.
 */
export function decimalAverage(expression: string): string {
  const term = expression.trim();
  return operandEnd(term, 0) === term.length && /^CAST\s*\(.*\bAS\s+FLOAT\s*\)$/is.test(term) ? term : `CAST(${term} AS FLOAT)`;
}

/** Just past the quoted string that opens at `at`, its doubled quotes inside it. */
function stringEnd(text: string, at: number): number {
  let end = at + 1;
  while (end < text.length) {
    if (text[end] === "'" && text[end + 1] === "'") end += 2;
    else if (text[end] === "'") return end + 1;
    else end += 1;
  }
  return end;
}

/** Just past the parenthesis or CASE … END that opens at `at`, nested ones and quoted strings skipped; undefined if it never closes. */
function groupEnd(text: string, at: number): number | undefined {
  let depth = 0;
  let end = at;
  while (end < text.length) {
    const rest = text.slice(end);
    if (rest[0] === "'") {
      end = stringEnd(text, end);
      continue;
    }
    const word = /^[A-Za-z_]\w*/.exec(rest)?.[0];
    if (word) {
      const upper = word.toUpperCase();
      if (upper === "CASE") depth += 1;
      else if (upper === "END" && --depth === 0) return end + word.length;
      end += word.length;
      continue;
    }
    if (rest[0] === "(") depth += 1;
    else if (rest[0] === ")" && --depth === 0) return end + 1;
    end += 1;
  }
  return undefined;
}

/** Just past the operand that starts at `at` — its sign, then a CASE … END, a parenthesis, a number, or a name with any call — or undefined. */
function operandEnd(text: string, at: number): number | undefined {
  const sign = /^[-+]\s*/.exec(text.slice(at))?.[0].length ?? 0;
  const from = at + sign;
  const rest = text.slice(from);
  if (/^CASE\b/i.test(rest) || rest[0] === "(") return groupEnd(text, from);
  const atom = /^(?:\d+(?:\.\d+)?|[A-Za-z_][\w.]*)/.exec(rest)?.[0];
  if (!atom) return undefined;
  const call = /^\s*\(/.exec(text.slice(from + atom.length));
  return call ? groupEnd(text, from + atom.length + call[0].length - 1) : from + atom.length;
}
