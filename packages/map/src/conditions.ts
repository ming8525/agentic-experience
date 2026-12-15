/**
 * A where clause in a person's words, for what the Host draws under an answer: what its queries counted. Fields by their
 * labels (alias, then pop-up label; the name only when there is neither), a coded value by its meaning, a date as
 * written, never moved into another time zone. A clause it cannot word whole is given as written, never half-worded.
 */

import type { FieldInfo, LayerInfo } from "./port.js";
import { parseHandle, resultOf, type KeptCondition, type MapResult } from "./results.js";

type Token =
  | { readonly kind: "word" | "number" | "op"; readonly text: string }
  | { readonly kind: "string"; readonly text: string }
  | { readonly kind: "(" | ")" | "," };

/** A value as a where clause writes it: a string, a number, or a date or timestamp literal. */
type Value = { readonly string: string } | { readonly number: number } | { readonly date: string };

type Node =
  | { readonly all: boolean }
  | { readonly and: readonly Node[] } | { readonly or: readonly Node[] } | { readonly not: Node }
  | { readonly field: FieldInfo; readonly upper: boolean; readonly op: string; readonly value: Value }
  | { readonly field: FieldInfo; readonly upper: boolean; readonly negated: boolean; readonly values: readonly Value[] }
  | { readonly field: FieldInfo; readonly upper: boolean; readonly negated: boolean; readonly like: string }
  | { readonly field: FieldInfo; readonly negated: boolean; readonly low: Value; readonly high: Value }
  | { readonly field: FieldInfo; readonly negated: boolean; readonly empty: true };

function tokens(where: string): Token[] | null {
  const out: Token[] = [];
  let at = 0;
  while (at < where.length) {
    const rest = where.slice(at);
    const space = /^\s+/.exec(rest);
    if (space) { at += space[0].length; continue; }
    if (rest[0] === "'") {
      let end = 1, text = "";
      for (;;) {
        const close = rest.indexOf("'", end);
        if (close < 0) return null;
        text += rest.slice(end, close);
        if (rest[close + 1] === "'") { text += "'"; end = close + 2; continue; }
        at += close + 1;
        break;
      }
      out.push({ kind: "string", text });
      continue;
    }
    const match = /^(?:(-?\d+(?:\.\d+)?)(?![\w.])|([A-Za-z_][\w]*)|(<=|>=|<>|!=|=|<|>)|([(),]))/.exec(rest);
    if (!match) return null;
    if (match[1] !== undefined) out.push({ kind: "number", text: match[1] });
    else if (match[2] !== undefined) out.push({ kind: "word", text: match[2] });
    else if (match[3] !== undefined) out.push({ kind: "op", text: match[3] });
    else out.push({ kind: match[4] as "(" | ")" | "," });
    at += match[0].length;
  }
  return out;
}

/** Parses the whole clause, or gives null where any part of it is not one this words. */
function parse(where: string, layer: LayerInfo): Node | null {
  const list = tokens(where);
  if (!list) return null;
  let at = 0;
  const peek = (offset = 0) => list[at + offset];
  const keyword = (word: string, offset = 0) => {
    const token = peek(offset);
    return token?.kind === "word" && token.text.toUpperCase() === word;
  };
  const take = (kind: Token["kind"]) => (peek()?.kind === kind ? list[at++] : undefined);
  const fail = (): never => { throw new SyntaxError(); };

  const value = (): Value => {
    const token = peek();
    if (token?.kind === "string") { at += 1; return { string: token.text }; }
    if (token?.kind === "number") { at += 1; return { number: Number(token.text) }; }
    if ((keyword("DATE") || keyword("TIMESTAMP")) && peek(1)?.kind === "string") {
      at += 2;
      return { date: (list[at - 1] as { text: string }).text.replace(/[ T]00:00:00(?:\.0+)?$/, "") };
    }
    return fail();
  };
  const fieldOf = (): { field: FieldInfo; upper: boolean } => {
    const upper = (keyword("UPPER") || keyword("LOWER")) && peek(1)?.kind === "(";
    if (upper) at += 2;
    const token = take("word") as { text: string } | undefined;
    const field = token && layer.fields.find((each) => each.name.toLowerCase() === token.text.toLowerCase());
    if (!field) return fail();
    if (upper && !take(")")) fail();
    return { field, upper };
  };

  const primary = (): Node => {
    if (take("(")) {
      const inner = or();
      if (!take(")")) fail();
      return inner;
    }
    if (peek()?.kind === "number" && peek(1)?.kind === "op" && peek(1 + 1)?.kind === "number") {
      const [left, op, right] = [list[at]!, list[at + 1]!, list[at + 2]!] as { text: string }[];
      at += 3;
      if (op!.text !== "=") fail();
      return { all: Number(left!.text) === Number(right!.text) };
    }
    const { field, upper } = fieldOf();
    const negated = keyword("NOT") && (keyword("IN", 1) || keyword("LIKE", 1) || keyword("BETWEEN", 1)) ? (at += 1, true) : false;
    if (keyword("IS")) {
      at += 1;
      const not = keyword("NOT") ? (at += 1, true) : false;
      if (!keyword("NULL")) fail();
      at += 1;
      return { field, negated: not, empty: true };
    }
    if (keyword("IN")) {
      at += 1;
      if (!take("(")) fail();
      const values = [value()];
      while (take(",")) values.push(value());
      if (!take(")")) fail();
      return { field, upper, negated, values };
    }
    if (keyword("LIKE")) {
      at += 1;
      const upperPattern = (keyword("UPPER") || keyword("LOWER")) && peek(1)?.kind === "(";
      if (upperPattern) at += 2;
      const pattern = take("string") as { text: string } | undefined;
      if (!pattern || (upperPattern && !take(")"))) return fail();
      let escape: string | undefined;
      if (keyword("ESCAPE")) {
        at += 1;
        escape = (take("string") as { text: string } | undefined)?.text;
        if (escape?.length !== 1) return fail();
      }
      const like = wildcards(pattern.text, escape);
      return like === undefined ? fail() : { field, upper, negated, like };
    }
    if (keyword("BETWEEN")) {
      at += 1;
      const low = value();
      if (!keyword("AND")) fail();
      at += 1;
      return { field, negated, low, high: value() };
    }
    const op = take("op") as { text: string } | undefined;
    if (!op || negated) return fail();
    return { field, upper, op: op.text === "!=" ? "<>" : op.text, value: value() };
  };
  const not = (): Node => (keyword("NOT") ? (at += 1, { not: not() }) : primary());
  const and = (): Node => {
    const parts = [not()];
    while (keyword("AND")) { at += 1; parts.push(not()); }
    return parts.length === 1 ? parts[0]! : { and: parts };
  };
  function or(): Node {
    const parts = [and()];
    while (keyword("OR")) { at += 1; parts.push(and()); }
    return parts.length === 1 ? parts[0]! : { or: parts };
  }
  try {
    const node = or();
    return at === list.length ? node : null;
  } catch {
    return null;
  }
}

/** Stands for a LIKE's `%` once its escapes are taken out. */
const ANY = "\u0000";

/**
 * A LIKE pattern with its escapes taken out and each `%` that is still a wildcard as `ANY`; undefined when it holds an
 * unescaped `_`, a one-character wildcard this does not word.
 */
function wildcards(pattern: string, escape: string | undefined): string | undefined {
  let out = "";
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index]!;
    if (character === escape && index + 1 < pattern.length) { out += pattern[++index]; continue; }
    if (character === "_") return undefined;
    out += character === "%" ? ANY : character;
  }
  return out;
}

const LIKE_WORDS = {
  contains: ["contains", "does not contain"], starts: ["starts with", "does not start with"], ends: ["ends with", "does not end with"],
  is: ["is", "is not"], matches: ["matches", "does not match"],
} as const;

/** A field as a person reads it: its alias, then its pop-up label, and its name only when it has neither. */
export function fieldLabel(field: FieldInfo): string {
  return field.alias ?? field.label ?? field.name;
}

const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 20 });
/** Grouped from five digits, so a year stays 2015. */
const number = (value: number) => (Math.abs(value) >= 10_000 ? NUMBER.format(value) : String(value));

function valueWords(field: FieldInfo, value: Value): string {
  if ("date" in value) return value.date;
  const raw = "string" in value ? value.string : value.number;
  const code = field.codes?.find((entry) => String(entry.code) === String(raw));
  if (code) return `“${code.name}”`;
  return "string" in value ? `“${value.string}”` : number(value.number);
}

const COMPARED: Record<string, readonly [number: string, date: string]> = {
  "=": ["is", "is"], "<>": ["is not", "is not"],
  ">": ["is more than", "is after"], ">=": ["is at least", "is on or after"],
  "<": ["is less than", "is before"], "<=": ["is at most", "is on or before"],
};

function words(node: Node, nested: boolean): string {
  if ("all" in node) return node.all ? "every feature" : "no feature";
  if ("and" in node) return node.and.map((part) => words(part, true)).join(" and ");
  if ("or" in node) {
    const text = node.or.map((part) => words(part, true)).join(" or ");
    return nested ? `(${text})` : text;
  }
  if ("not" in node) return `not (${words(node.not, false)})`;
  const label = fieldLabel(node.field);
  const aside = "upper" in node && node.upper ? ", case aside" : "";
  if ("empty" in node) return `${label} ${node.negated ? "has a value" : "has no value"}`;
  if ("values" in node) {
    const values = node.values.map((value) => valueWords(node.field, value));
    const how = values.length === 1 ? (node.negated ? "is not" : "is") : node.negated ? "is none of" : "is one of";
    return `${label} ${how} ${values.join(", ")}${aside}`;
  }
  if ("like" in node) {
    const leading = node.like.startsWith(ANY), trailing = node.like.length > 1 && node.like.endsWith(ANY);
    const inner = node.like.slice(leading ? 1 : 0, trailing ? -1 : undefined);
    const how = inner.includes(ANY) ? "matches" : leading && trailing ? "contains" : leading ? "ends" : trailing ? "starts" : "is";
    return `${label} ${LIKE_WORDS[how][node.negated ? 1 : 0]} “${inner.replaceAll(ANY, "…")}”${aside}`;
  }
  if ("low" in node) {
    return `${label} is ${node.negated ? "not " : ""}between ${valueWords(node.field, node.low)} and ${valueWords(node.field, node.high)}`;
  }
  const [number, date] = COMPARED[node.op] ?? [node.op, node.op];
  return `${label} ${node.field.type === "date" ? date : number} ${valueWords(node.field, node.value)}${aside}`;
}

/**
 * `where` on `layer` in words: "Primary Type is “THEFT” and Year is at least 2015". Undefined for a clause that keeps
 * every feature; one it cannot word whole is given as written, after "where".
 */
export function whereWords(where: string | undefined, layer: LayerInfo): string | undefined {
  const clause = where?.trim();
  if (!clause) return undefined;
  const node = parse(clause, layer);
  if (!node) return `where ${clause}`;
  if ("all" in node && node.all) return undefined;
  return words(node, false);
}

/** Other values of `field`, as the block says what was not counted: `Primary Type is “MOTOR VEHICLE THEFT” (1,316)`. */
export function notCountedWords(field: FieldInfo, values: readonly { readonly value: string; readonly count?: number }[]): string {
  const said = values.map(({ value, count }) => `${valueWords(field, { string: value })}${count !== undefined ? ` (${NUMBER.format(count)})` : ""}`);
  return `${fieldLabel(field)} ${said.length === 1 ? "is" : "is one of"} ${said.join(", ")}`;
}

/** Results a block names one by one; past it, how many more. */
export const COUNTED_LINES = 4;

/**
 * What a result counted, as one line: `“Crimes”: Primary Type is “THEFT”, within 1 miles of PALMER; inside the map's
 * filter: …`, and what a breakdown counted each group by: `“Schools”: every feature, counted per Is_High_School`.
 */
export function countedLine(result: MapResult, layer: LayerInfo): string {
  const { where, by, place, filter } = result.counted ?? {};
  const own = [where, place].filter(Boolean).join(", ");
  const said = [own, filter && `inside the map's filter: ${filter}`].filter(Boolean).join("; ");
  return `“${layer.title}”: ${said || "every feature"}${by ? `, counted per ${by}` : ""}`;
}

/**
 * The lines for `results`, each said once, at most `COUNTED_LINES` results and then how many more; under each, what it
 * did not count that a question might have meant (`Counted.notCounted`). `narrowing` leaves out a result that counted
 * every feature, grouped by nothing, inside no filter, for a panel, where it says nothing of a saved surface's queries,
 * the author's; under a chat answer, the one that placed a panel too, it is how a user sees a question's condition unasked.
 */
export function countedLines(results: readonly MapResult[], layers: readonly LayerInfo[], { narrowing = false } = {}): string[] {
  const seen = new Set<string>();
  const groups = results.flatMap((result) => {
    const layer = layers.find((each) => each.id === result.layerId);
    if (!layer || !result.counted) return [];
    const { where, by, place, filter, notCounted } = result.counted;
    if (narrowing && !where && !by && !place && !filter && !notCounted?.length) return [];
    const lines = [countedLine(result, layer), ...(result.counted.notCounted ?? []).map((words) => `Not counted: ${words}`)];
    const key = lines.join("\n");
    if (seen.has(key)) return [];
    seen.add(key);
    return [lines];
  });
  return groups.length <= COUNTED_LINES ? groups.flat() : [...groups.slice(0, COUNTED_LINES - 1).flat(), `and ${groups.length - COUNTED_LINES + 1} more`];
}

/** A panel's block folded: the one line it shows, what stays shown under it, and how many lines it folds away. */
export interface FoldedCounted {
  readonly line: string;
  readonly shown: readonly string[];
  readonly more: number;
}

/** Values a folded line lists one by one; past it, how many. */
const FOLDED_VALUES = 3;

const NOT_COUNTED = "Not counted: ";
const MORE = /^and (\d+) more$/;
/** A result's line that only says what it grouped by, of every feature: what a panel's title most often says already. */
const GROUPED_ONLY = /^“[^”]*”: every feature, counted per /;

/**
 * `lines` (`countedLines`, then what was kept) folded to one: the first that names a condition, a place, a filter or what
 * was kept, else the first, its long value lists said as how many. What it did not count stays shown, as it is what a
 * question may have meant. Undefined when folding would hide nothing.
 */
export function foldedCounted(lines: readonly string[]): FoldedCounted | undefined {
  const shown = lines.filter((line) => line.startsWith(NOT_COUNTED));
  const said = lines.filter((line) => !line.startsWith(NOT_COUNTED) && !MORE.test(line));
  const first = said.find((line) => !GROUPED_ONLY.test(line)) ?? said[0];
  if (first === undefined) return undefined;
  const line = first.replace(/\b(is (?:one|none) of) (“[^”]*”(?:, “[^”]*”)+)/g, (whole, how: string, values: string) => {
    const count = values.split(/”, “/).length;
    return count > FOLDED_VALUES ? `${how} ${count} values` : whole;
  });
  const beyond = lines.map((each) => Number(MORE.exec(each)?.[1] ?? 0)).reduce((sum, count) => sum + count, 0);
  const more = said.length - 1 + beyond;
  return more === 0 && line === first ? undefined : { line, shown, more };
}

/**
 * The features an earlier result or row stands for, as it is now, in the Host's words: `“Crimes” where Primary Type is
 * “ROBBERY”`; undefined when the handle names nothing held.
 */
export function handleWords(handle: string, results: { get(id: string): MapResult | undefined }, layers: readonly LayerInfo[]): string | undefined {
  const named = parseHandle(handle);
  const result = named && results.get(named.id);
  const layer = result && layers.find((each) => each.id === result.layerId);
  if (!result || !layer) return undefined;
  const where = named.row !== undefined ? result.rowConditions?.[named.row - 1]?.condition.where : result.condition.where;
  const which = whereWords(where, layer);
  const place = result.counted?.place;
  return `“${layer.title}”${which ? ` where ${which.replace(/^where /, "")}` : ""}${place ? `, ${place}` : ""}`;
}

/** A condition kept from an earlier question, or from what the app showed, in the Host's words (`MapResult.kept`). */
export function keptLine(entry: KeptCondition, results: { get(id: string): MapResult | undefined }, layers: readonly LayerInfo[]): string {
  const from = entry.opened ? "Kept from what the app showed" : "Kept from an earlier question";
  const result = results.get(resultOf(entry.from));
  const layer = result && layers.find((each) => each.id === result.layerId);
  if (entry.where && layer) return `${from}: “${layer.title}” where ${(whereWords(entry.where, layer) ?? entry.where).replace(/^where /, "")}`;
  // Not a result's: a place found then, by the geocoder's name for it.
  return `${from}: ${handleWords(entry.from, results, layers) ?? entry.description}`;
}
