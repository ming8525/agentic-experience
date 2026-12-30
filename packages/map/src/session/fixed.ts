/**
 * What a query kept with an app always asks, taken apart: each condition its where clause joins by AND, in the Host's
 * words, with the input that asks exactly the same where there is one, and the days it holds. Two parts that bound one
 * field, from and to, are one condition. What cannot be taken apart with certainty (an OR, a clause this does not read, a
 * CASE) is one condition, saying so. Nothing here asks the map.
 */

import { ANY, nodeWords, parseWhere, type WhereNode, type WhereValue } from "../conditions.js";
import type { FieldInfo, LayerInfo } from "../port.js";
import type { InputOperator, InputValue } from "../result-inputs.js";
import { MAX_TYPED_CHARACTERS } from "./inputs.js";
import { RELATION_TEXT } from "./named.js";
import { conjuncts, isoDay } from "./where.js";

/** An input asking what a condition did, as a query names it, set to what it was fixed at. */
export interface FixedInput {
  readonly field: string;
  readonly operator: InputOperator;
  readonly initial: InputValue | readonly InputValue[];
}

export interface FixedCondition {
  /** What it compares, however it is written: the same condition in two queries has one. */
  readonly id: string;
  readonly words: string;
  /** As its clause is written. */
  readonly text: string;
  /** The parts of the where clause it is, each by what it compares: two for from and to. */
  readonly parts: readonly string[];
  /** The input asking exactly the same; without one, why there is none. */
  readonly input?: FixedInput;
  readonly whyNoInput?: string;
  /** More than one comparison, or one this does not read: it is changed only whole. */
  readonly joined?: true;
  /** It cannot be told apart from the rest of its clause, so it stays. */
  readonly stays?: true;
  /** The days it holds (`daysIn`). */
  readonly days: readonly string[];
  /** Its values as a surface's words would say them: a code by its name, a day also by its year. */
  readonly values: readonly string[];
}

const DAY = /^\d{4}-\d{2}-\d{2}/;
const moved = (day: string, by: number) => isoDay(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000);
const rawOf = (value: WhereValue): string | number => ("string" in value ? value.string : "number" in value ? value.number : value.date);
const valuesOf = (node: WhereNode): readonly WhereValue[] => ("value" in node ? [node.value] : "values" in node ? node.values : "low" in node ? [node.low, node.high] : []);
const partsOf = (node: WhereNode): readonly WhereNode[] => ("and" in node ? node.and.flatMap(partsOf) : "or" in node ? node.or.flatMap(partsOf) : "not" in node ? partsOf(node.not) : [node]);

/** A comparison however it is written: a field by its name, one value of a list as that value, a list in any order. */
function idOf(node: WhereNode): string {
  if ("all" in node) return String(node.all);
  if ("and" in node) return `(${node.and.map(idOf).sort().join(" and ")})`;
  if ("or" in node) return `(${node.or.map(idOf).sort().join(" or ")})`;
  if ("not" in node) return `not ${idOf(node.not)}`;
  const { field: { name }, ...rest } = node;
  if ("values" in rest) {
    const values = [...new Set(rest.values.map((value) => JSON.stringify(value)))].sort();
    if (values.length === 1) return idOf({ field: node.field, upper: rest.upper, op: rest.negated ? "<>" : "=", value: rest.values[0]! });
    return JSON.stringify([name, rest.negated, rest.upper, values]);
  }
  return JSON.stringify([name, ...Object.entries(rest).sort(([one], [other]) => (one < other ? -1 : 1))]);
}

/** A clause this does not read, as itself: its text, spaces aside. */
const textId = (clause: string) => `where ${clause.replace(/\s+/g, " ").trim()}`;
/** A CASE holds ANDs of its own, so a clause with one is not taken apart. */
const holdsCase = (where: string) => /\bCASE\b/i.test(where.replace(/'(?:[^']|'')*'/g, "''"));
const split = (where: string) => (holdsCase(where) ? [where.trim()] : conjuncts(where));

/** Each part a where clause joins by AND, by what it compares. */
export function clauseIds(where: string | undefined, layer: LayerInfo): string[] {
  return split(where?.trim() || "1=1").map((clause) => { const node = parseWhere(clause, layer); return node ? idOf(node) : textId(clause); });
}

/** The values a text input or a picked one takes as they are: not blank, nor spaced in a way it would not keep. */
const keepsText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value === value.replace(/\s+/g, " ").trim() && value.length <= MAX_TYPED_CHARACTERS;
const isDay = (value: WhereValue | undefined): value is { readonly date: string } => value !== undefined && "date" in value && /^\d{4}-\d{2}-\d{2}$/.test(value.date);

/** The input that asks exactly what a comparison does, or why none does. `clause`: how it is written, for what the parse lets go. */
function inputOf(node: WhereNode, clause: string): FixedInput | string {
  if (!("field" in node)) return "it is several conditions in one";
  const { field } = node;
  const asked = (operator: InputOperator, ...initial: InputValue[]): FixedInput => ({ field: field.name, operator, initial: initial.length === 1 ? initial[0]! : initial });
  if ("empty" in node) return "nothing a user sets asks for features with or without a value";
  if ("negated" in node && node.negated || "op" in node && node.op === "<>") return "nothing a user sets leaves values out";
  if (field.type === "date") return dayInput(node, asked);
  if (field.type === "oid" || field.type === "other") return "it is not a value a user sets";
  if ("like" in node) {
    const leading = node.like.startsWith(ANY), trailing = node.like.length > 1 && node.like.endsWith(ANY);
    const text = node.like.slice(leading ? 1 : 0, trailing ? -1 : undefined);
    // Case aside only as an input compares: the field and the text both in one case.
    const cased = /^(UPPER|LOWER)\s*\(\s*\w+\s*\)\s*LIKE\s*((?:UPPER|LOWER)\s*\()?/i.exec(clause.trim());
    const aside = cased && (cased[2] ? cased[2].slice(0, 5).toUpperCase() === cased[1]!.toUpperCase()
      : text === (cased[1]!.toUpperCase() === "UPPER" ? text.toUpperCase() : text.toLowerCase()));
    if (!trailing || !aside || text.includes(ANY) || !keepsText(text) || field.type !== "string" || field.codes) return "nothing a user sets compares a text just so";
    return asked(leading ? "contains" : "startsWith", text);
  }
  if ("upper" in node && node.upper) return "nothing a user sets compares a value case aside";
  const values = valuesOf(node).map(rawOf);
  const text = field.type === "string";
  if (!values.every((value, index) => (text ? "string" in valuesOf(node)[index]! && keepsText(value) : typeof value === "number"))) return "its value is not written as the field holds it";
  const picked = text || field.codes !== undefined;
  if ("values" in node) return values.length === 1 ? asked("is", values[0]!) : picked ? asked("isAnyOf", ...new Set(values)) : "a user sets one number, or from and to, not a list";
  if ("low" in node) return !picked && values[0]! <= values[1]! ? asked("isBetween", ...values) : "nothing a user sets compares it so";
  if (node.op === "=") return asked("is", values[0]!);
  if (!picked && node.op === ">=") return asked("isAtLeast", values[0]!);
  if (!picked && node.op === "<=") return asked("isAtMost", values[0]!);
  return picked ? "nothing a user sets compares it so" : "a user sets at least or at most, which would also count the number itself";
}

/** A day compared, as the days an input bounds: a moment's day ends as the next begins, a day alone is itself. */
function dayInput(node: WhereNode & { readonly field: FieldInfo }, asked: (operator: InputOperator, ...initial: InputValue[]) => FixedInput): FixedInput | string {
  const no = "no day a user picks counts exactly the same";
  if (node.field.dateKind === "timestamp-offset" || !("op" in node || "low" in node)) return no;
  const from = "low" in node ? firstDay(node.field, ">=", node.low) : firstDay(node.field, node.op, node.value);
  const to = "low" in node ? lastDay(node.field, "<=", node.high) : lastDay(node.field, node.op, node.value);
  if ("low" in node) return from && to && from <= to ? asked("isBetween", from, to) : no;
  return from ? asked("isAfter", moved(from, -1)) : to ? asked("isBefore", moved(to, 1)) : no;
}

/** The first day a lower bound keeps whole, and the last an upper one does; undefined where it keeps part of one. */
function firstDay(field: FieldInfo, op: string, value: WhereValue): string | undefined {
  if (!isDay(value)) return undefined;
  return op === ">=" ? value.date : op === ">" && field.dateKind === "date-only" ? moved(value.date, 1) : undefined;
}
function lastDay(field: FieldInfo, op: string, value: WhereValue): string | undefined {
  if (!isDay(value)) return undefined;
  return op === "<" ? moved(value.date, -1) : op === "<=" && field.dateKind === "date-only" ? value.date : undefined;
}

type Bound = Extract<WhereNode, { readonly op: string }>;
const boundOf = (node: WhereNode | null): Bound | undefined => (node && "op" in node && !node.upper && /^[<>]=?$/.test(node.op) && ["date", "integer", "double"].includes(node.field.type) ? node : undefined);

/** From and to on one field, as the one input asking both. */
function rangeInput(bounds: readonly Bound[]): FixedInput | string {
  const [lower, ...lowers] = bounds.filter(({ op }) => op.startsWith(">"));
  const [upper, ...uppers] = bounds.filter(({ op }) => op.startsWith("<"));
  if (lowers.length + uppers.length > 0) return "it bounds the field more than once";
  const { field } = lower!;
  if (field.type === "date") {
    const from = field.dateKind === "timestamp-offset" ? undefined : firstDay(field, lower!.op, lower!.value), to = lastDay(field, upper!.op, upper!.value);
    return from && to && from <= to ? { field: field.name, operator: "isBetween", initial: [from, to] } : "no days a user picks count exactly the same";
  }
  const [from, to] = [rawOf(lower!.value), rawOf(upper!.value)];
  return !field.codes && lower!.op === ">=" && upper!.op === "<=" && typeof from === "number" && typeof to === "number" && from <= to
    ? { field: field.name, operator: "isBetween", initial: [from, to] } : "a user sets from and to, both counted, which it does not";
}

/** What the words of a surface would say of a comparison: its values, a code by its name alone, a day and its year. */
function saidIn(node: WhereNode): string[] {
  return partsOf(node).flatMap((part) => {
    if (!("field" in part)) return [];
    if ("like" in part) return part.like.split(ANY).filter(Boolean);
    return valuesOf(part).flatMap((value) => {
      const raw = rawOf(value);
      if (part.field.type === "date" && DAY.test(String(raw))) {
        const day = String(raw).slice(0, 10);
        // The day before an open end is the last one it keeps.
        const last = "op" in part && part.op === "<" ? moved(day, -1) : day;
        return [day, last, last.slice(0, 4)];
      }
      if (!part.field.codes) return [String(raw)];
      const code = part.field.codes.find((each) => String(each.code) === String(raw));
      return code ? [code.name] : [];
    });
  });
}

/** The conditions a where clause on `layer` fixes, in order. */
export function fixedConditions(where: string | undefined, layer: LayerInfo): FixedCondition[] {
  const clauses = split(where?.trim() || "1=1").map((clause) => ({ clause, node: parseWhere(clause, layer) })).filter(({ node }) => !(node && "all" in node && node.all));
  const done = new Set<string>();
  return clauses.flatMap(({ clause, node }): FixedCondition[] => {
    const bound = boundOf(node);
    if (bound) {
      const { name } = bound.field;
      if (done.has(name)) return [];
      const own = clauses.filter((each) => boundOf(each.node)?.field.name === name);
      const bounds = own.map((each) => boundOf(each.node)!);
      if (bounds.some(({ op }) => op.startsWith(">")) && bounds.some(({ op }) => op.startsWith("<"))) {
        done.add(name);
        const input = rangeInput(bounds);
        return [{
          id: bounds.map(idOf).sort().join(" and "), parts: bounds.map(idOf), words: nodeWords({ and: bounds }, false), text: own.map((each) => each.clause).join(" AND "), days: daysOfNodes(bounds, layer),
          values: [...new Set(bounds.flatMap(saidIn))], ...(typeof input === "string" ? { whyNoInput: input } : { input }),
        }];
      }
    }
    if (!node) {
      const id = textId(clause), stays = holdsCase(clause);
      return [{
        id, parts: [id], words: id, text: clause, joined: true, ...(stays ? { stays: true as const } : {}), days: looseDays(clause, layer), values: [],
        whyNoInput: stays ? "it cannot be told apart with certainty" : "its value is worked out as it is asked, or is written in a way this does not read",
      }];
    }
    const input = inputOf(node, clause);
    return [{
      id: idOf(node), parts: [idOf(node)], words: nodeWords(node, false), text: clause, days: daysOfNodes([node], layer), values: [...new Set(saidIn(node))],
      ...("field" in node ? {} : { joined: true as const }), ...(typeof input === "string" ? { whyNoInput: input } : { input }),
    }];
  });
}

/** `where` without the parts in `gone` (`clauseIds`), the rest as written; undefined when nothing is left. */
export function whereWithout(where: string | undefined, gone: ReadonlySet<string>, layer: LayerInfo): string | undefined {
  const clauses = split(where?.trim() || "1=1"), ids = clauseIds(where, layer);
  const left = clauses.filter((_, index) => !gone.has(ids[index]!));
  if (left.length === clauses.length) return where;
  return left.length === 0 ? undefined : left.length === 1 ? left[0]! : left.map((clause) => `(${clause})`).join(" AND ");
}

/** A place named by another layer's features (`spatial: { layer, where }`), as one condition. */
export interface FixedPlace extends Omit<FixedCondition, "input" | "parts" | "text"> {
  /** The input whose user picks which features it is, set to the one it was fixed at. */
  readonly input?: { readonly spatial: Readonly<Record<string, unknown>>; readonly initial: InputValue };
}

export function fixedPlace(spatial: Readonly<Record<string, unknown>>, layers: readonly LayerInfo[]): FixedPlace | undefined {
  const layer = layers.find((each) => each.id === spatial["layer"]);
  if (!layer) return undefined;
  const where = typeof spatial["where"] === "string" ? spatial["where"] : undefined;
  const parts = fixedConditions(where, layer);
  const relation = (spatial["relation"] ?? "intersects") as keyof typeof RELATION_TEXT;
  const { distance, units } = spatial;
  const far = distance === undefined || distance === null ? undefined : { distance, units };
  const [one] = parts;
  const picked = parts.length === 1 && one!.input?.operator === "is" ? one!.input : undefined;
  return {
    id: `place ${JSON.stringify([layer.id, relation, far ?? null, parts.map(({ id }) => id).sort()])}`,
    words: `${far ? `within ${String(distance)} ${String(units)} of` : RELATION_TEXT[relation] ?? relation} “${layer.title}”${parts.length > 0 ? ` where ${parts.map(({ words }) => words.replace(/^where /, "")).join(" and ")}` : ""}`,
    days: parts.flatMap(({ days }) => days), values: parts.flatMap(({ values }) => values), ...(parts.some(({ joined }) => joined) ? { joined: true as const } : {}),
    ...(picked ? { input: { spatial: { layer: layer.id, field: picked.field, relation, ...far }, initial: picked.initial as InputValue } }
      : { whyNoInput: "a user picks a place by one value of one field" }),
  };
}

/** A day held fixed, by its layer, its field and itself, however the condition is written. */
export const dayKey = (layer: string, field: string, day: string) => JSON.stringify([layer, field.toLowerCase(), day]);

function daysOfNodes(nodes: readonly WhereNode[], layer: LayerInfo): string[] {
  return [...new Set(nodes.flatMap(partsOf).flatMap((part) => ("field" in part ? valuesOf(part).flatMap((value) => {
    const raw = String(rawOf(value));
    return DAY.test(raw) ? [dayKey(layer.id, part.field.name, raw.slice(0, 10))] : part.field.type === "date" ? [dayKey(layer.id, part.field.name, raw)] : [];
  }) : [])))];
}

/** The days in text this does not read whole: each value that may be one, of each date field named there. */
function looseDays(text: string, layer: LayerInfo): string[] {
  const fields = layer.fields.filter(({ name, type }) => type === "date" && new RegExp(`(?:^|\\W)${name.replace(/\W/g, "\\$&")}(?:\\W|$)`, "i").test(text));
  const literals = [...text.matchAll(/'([^']*\d[^']*)'|(?<![\w.'-])(-?\d{5,})(?![\w.'-])/g)].map((match) => { const raw = match[1] ?? match[2]!; return DAY.test(raw) ? raw.slice(0, 10) : raw; });
  return [...new Set((fields.length > 0 ? fields.map(({ name }) => name) : ["?"]).flatMap((name) => literals.filter((each) => fields.length > 0 || DAY.test(each)).map((each) => dayKey(layer.id, name, each))))];
}

/** The days a where clause on `layer` compares with, or, `written` in a surface's Express, any it may. */
export function daysIn(where: string, layer: LayerInfo, written = false): string[] {
  if (written) return looseDays(where, layer);
  return [...new Set(split(where).flatMap((clause) => { const node = parseWhere(clause, layer); return node ? daysOfNodes([node], layer) : looseDays(clause, layer); }))];
}
