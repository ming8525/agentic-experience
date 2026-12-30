/**
 * A where clause in a person's words, for what the Host draws under an answer: what its queries counted. Fields by their
 * labels (alias, then pop-up label; the name only when there is neither), a coded value by its meaning, a date as
 * written, never moved into another time zone. A clause it cannot word whole is given as written, never half-worded.
 */

import type { FieldInfo, LayerInfo } from "./port.js";
import { parseHandle, resultOf } from "./handles.js";
import type { KeptCondition, MapResult, ReadingQuestion } from "./results.js";

type Token =
  | { readonly kind: "word" | "number" | "op"; readonly text: string }
  | { readonly kind: "string"; readonly text: string }
  | { readonly kind: "(" | ")" | "," };

/** A value as a where clause writes it: a string, a number, or a date or timestamp literal. */
export type WhereValue = { readonly string: string } | { readonly number: number } | { readonly date: string };

export type WhereNode =
  | { readonly all: boolean }
  | { readonly and: readonly WhereNode[] } | { readonly or: readonly WhereNode[] } | { readonly not: WhereNode }
  | { readonly field: FieldInfo; readonly upper: boolean; readonly op: string; readonly value: WhereValue }
  | { readonly field: FieldInfo; readonly upper: boolean; readonly negated: boolean; readonly values: readonly WhereValue[] }
  | { readonly field: FieldInfo; readonly upper: boolean; readonly negated: boolean; readonly like: string }
  | { readonly field: FieldInfo; readonly negated: boolean; readonly low: WhereValue; readonly high: WhereValue }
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
export function parseWhere(where: string, layer: LayerInfo): WhereNode | null {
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

  const value = (): WhereValue => {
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

  const primary = (): WhereNode => {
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
  const not = (): WhereNode => (keyword("NOT") ? (at += 1, { not: not() }) : primary());
  const and = (): WhereNode => {
    const parts = [not()];
    while (keyword("AND")) { at += 1; parts.push(not()); }
    return parts.length === 1 ? parts[0]! : { and: parts };
  };
  function or(): WhereNode {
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
export const ANY = "\u0000";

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

function valueWords(field: FieldInfo, value: WhereValue): string {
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

export function nodeWords(node: WhereNode, nested: boolean): string {
  if ("all" in node) return node.all ? "every feature" : "no feature";
  if ("and" in node) return node.and.map((part) => nodeWords(part, true)).join(" and ");
  if ("or" in node) {
    const text = node.or.map((part) => nodeWords(part, true)).join(" or ");
    return nested ? `(${text})` : text;
  }
  if ("not" in node) return `not (${nodeWords(node.not, false)})`;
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
  const node = parseWhere(clause, layer);
  if (!node) return `where ${clause}`;
  if ("all" in node && node.all) return undefined;
  return nodeWords(node, false);
}

/** An order as a person reads it: "Population, highest first", a field by its label and its direction by its type. */
export function orderWords(layer: LayerInfo, terms: readonly string[]): string {
  return terms.map((term) => {
    const match = /^\s*(.*?)(?:\s+(ASC|DESC))?\s*$/i.exec(term)!;
    const name = match[1]!;
    const descending = match[2]?.toUpperCase() === "DESC";
    const field = layer.fields.find((each) => each.name.toLowerCase() === name.toLowerCase());
    const way = field?.type === "date" ? (descending ? "latest first" : "earliest first")
      : field?.type === "string" ? (descending ? "Z to A" : "A to Z")
      : descending ? "highest first" : "lowest first";
    return `${field ? fieldLabel(field) : name}, ${way}`;
  }).join(", then ");
}

/**
 * What a query's own count or top per group kept, as one says it: "the first 10 by Population, highest first", "the first 3
 * by Population, highest first, in each State".
 */
export function cutWords(layer: LayerInfo, count: number, order: readonly string[] | undefined, groups?: readonly string[], what = ""): string {
  const by = order && order.length > 0 ? ` by ${orderWords(layer, order)}` : "";
  const each = groups && groups.length > 0
    ? `, in each ${groups.map((name) => { const field = layer.fields.find((one) => one.name === name); return field ? fieldLabel(field) : name; }).join(" and ")}`
    : "";
  return `the first ${count}${what ? ` ${what}` : ""}${by}${each}`;
}

/** Results a block names one by one; past it, how many more. */
export const COUNTED_LINES = 4;

/**
 * What a result counted, as one line: `“Crimes”: Primary Type is “THEFT”, within 1 miles of PALMER; inside the map's
 * filter: …`, and what a breakdown counted each group by: `“Schools”: every feature, counted per Is_High_School`.
 */
export function countedLine(result: MapResult, layer: LayerInfo): string {
  const { where, by, place, filter, cut } = result.counted ?? {};
  const own = [where, place].filter(Boolean).join(", ");
  const said = [own, filter && `inside the map's filter: ${filter}`].filter(Boolean).join("; ");
  return `“${layer.title}”: ${said || "every feature"}${by ? `, counted per ${by}` : ""}${cut ? `; ${cut}` : ""}`;
}

/** The filter a result ran inside, in the Host's words; undefined when it had none. */
export function insideWords({ ranInside }: MapResult, layer: LayerInfo): string | undefined {
  return ranInside && ([whereWords(ranInside.condition.where, layer), ranInside.placeWords].filter(Boolean).join(", ") || "every feature");
}

/**
 * What a query kept with an app always asks, as one line: its own condition and place, never what its user set for an
 * input, as an app opens with nothing set. `result` is what it last made; `inside`: with the filter that ran inside.
 */
export function fixedLine(query: Readonly<Record<string, unknown>>, result: MapResult, layer: LayerInfo, inside: boolean): string {
  const own = typeof query["where"] === "string" ? whereWords(query["where"], layer) : undefined;
  const { by, cut, place } = result.counted ?? {};
  // The view and the selection are the app's when it is asked, not what they were here.
  const near = query["spatial"] || query["selection"] === true
    ? place?.replace(/\bthe \d+ selected features?\b/, "the selected features").replace(/^intersecting (the map's view) as it was then$/, "in $1") : undefined;
  const where = [inside ? insideWords(result, layer) : undefined, own].filter(Boolean).join(" and ");
  return countedLine({ ...result, counted: { ...(where ? { where } : {}), ...(near ? { place: near } : {}), ...(by ? { by } : {}), ...(cut ? { cut } : {}) } }, layer);
}

/**
 * The lines for `results`, each said once, at most `COUNTED_LINES` results and then how many more. Under a chat answer: a
 * result that counted every feature is how a user sees a question's condition unasked.
 */
export function countedLines(results: readonly MapResult[], layers: readonly LayerInfo[]): string[] {
  const seen = new Set<string>();
  const groups = results.flatMap((result) => {
    const layer = layers.find((each) => each.id === result.layerId);
    if (!layer || !result.counted) return [];
    const line = countedLine(result, layer);
    if (seen.has(line)) return [];
    seen.add(line);
    return [line];
  });
  return groups.length <= COUNTED_LINES ? groups : [...groups.slice(0, COUNTED_LINES - 1), `and ${groups.length - COUNTED_LINES + 1} more`];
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
  if (entry.where && layer) {
    // Copied from a result its own count cut: the condition, never the rows it kept.
    const not = result.cut === "query" ? `, not its ${result.rows.length} ${result.kind === "features" ? "features" : "groups"}` : "";
    return `${from}: “${layer.title}” where ${(whereWords(entry.where, layer) ?? entry.where).replace(/^where /, "")}${not}`;
  }
  // Not a result's: a place found then, by the geocoder's name for it.
  return `${from}: ${handleWords(entry.from, results, layers) ?? entry.description}`;
}

/** One answer to a question the Host asks (`ReadingQuestion`): its label on the card, and the words it sends as the user's. */
export interface ReadingOption {
  readonly label: string;
  readonly text: string;
}

const quotedValues = (values: readonly string[], joiner: "or" | "and") =>
  new Intl.ListFormat("en", { type: joiner === "or" ? "disjunction" : "conjunction" }).format(values.map((value) => `“${value}”`));

/** What the Host asks: `Which Primary Type do you mean by “THEFT”?` */
export function questionWords({ field, compared }: ReadingQuestion): string {
  return `Which ${field.label} do you mean by ${quotedValues(compared, "or")}?`;
}

/** The answers the Host offers, in order: the values compared alone, each other reading, then all of them. Never a count. */
export function readingOptions({ field, compared, readings }: ReadingQuestion): ReadingOption[] {
  const only = `${quotedValues(compared, "or")} only`;
  return [
    { label: only, text: `${field.label} ${only}` },
    ...readings.map((value) => ({ label: `“${value}”`, text: `${field.label} “${value}”` })),
    { label: "All of these", text: `${field.label} ${quotedValues([...compared, ...readings], "and")}: all of these` },
  ];
}

/** What the next turns are told was asked, in the Host's words: the turn's answer, which counted nothing. */
export function askedWords(questions: readonly ReadingQuestion[]): string {
  const each = questions.map((question) => {
    const { field, compared } = question;
    const named = field.label === field.name ? field.name : `${field.label} (${field.name})`;
    const labels = readingOptions(question).map(({ label }) => label);
    return `which values of ${named} they mean by ${quotedValues(compared, "or")}: ${labels.slice(0, -1).join(", ")}, or all of these`;
  });
  return `[Host: before answering, the user was asked ${each.join("; and ")}. Nothing was counted.]`;
}

/**
 * What the next turn is told of a choice on the Host's question: the Host's words, in English whatever the user writes in,
 * so the answer keeps to the user's language.
 */
export function chosenWords(chosen: string): string {
  return `[Host: the user chose, on the Host's question: ${chosen}. These are the Host's words for that choice, not the user's: answer in the language the user asked in.]`;
}
