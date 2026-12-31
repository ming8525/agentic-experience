/**
 * A panel changed for the app it is saved to, as its author chose: a condition its queries fix made an input its users set,
 * or taken out, and what keeps it from being saved put right.
 *
 * The Host writes what each query is to be (`planChange`), as what an input or a query without a condition asks is known
 * without a model: a condition becomes the input asking exactly the same, set to what it was (`map/session/fixed.ts`); a
 * place found becomes a shape drawn, as far from it. The surface agent fits the ui and the words to them. Only what the
 * Host cannot write, features by object id and a fixed day it cannot take apart, is left open in its query, that part
 * alone. What the model sends is compared with this (`queryProblems`, `buttonProblems`), never taken at its word.
 */

import { drawApi } from "@agentic-workspace/a2ui/inputs.js";
import { componentsOf, eventsOf } from "@agentic-workspace/a2ui/tree.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { Surface, SurfaceData } from "@agentic-workspace/definition/app-definition.js";
import type { LayerInfo } from "@agentic-workspace/map/port.js";
import type { ReadingQuestion } from "@agentic-workspace/map/results.js";
import { clauseIds, dayKey, fixedConditions, fixedPlace, whereWithout, type FixedCondition, type FixedPlace } from "@agentic-workspace/map/session/fixed.js";
import { stringComparisons } from "@agentic-workspace/map/session/where.js";
import { comparesWithLiteral, daysHeld, numbersIn, wheresIn, wordsOf, type Problem } from "./surface-kernel.js";

type Query = Readonly<Record<string, unknown>>;

/** What an author makes of a condition their panel fixes: an input its users set, starting at what it was, or nothing. */
export type ConditionChoice = "input" | "remove";

/** A condition a panel's queries fix, once however many of them ask it. */
export interface PanelCondition {
  readonly id: string;
  /** In the Host's words, with its layer. */
  readonly words: string;
  /** What it may be made, beside staying fixed. */
  readonly takes: readonly ConditionChoice[];
  /** Why it cannot be an input, or changed at all. */
  readonly why?: string;
  readonly days: readonly string[];
}

/** One condition where a query has it: in its where clause, or as its place. */
type Found = { readonly id: string; readonly layer: LayerInfo } & ({ readonly at: "where"; readonly condition: FixedCondition } | { readonly at: "place"; readonly condition: FixedPlace });

const record = (value: unknown): Readonly<Record<string, unknown>> => (value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {});
const whereOf = (query: Query): string | undefined => (typeof query["where"] === "string" ? query["where"] : undefined);
const layerOf = (query: Query, layers: readonly LayerInfo[]) => layers.find(({ id }) => id === query["layer"]);

function foundIn(query: Query, layers: readonly LayerInfo[]): Found[] {
  const layer = layerOf(query, layers);
  if (!layer) return [];
  const place = fixedPlace(record(query["spatial"]), layers);
  return [
    ...fixedConditions(whereOf(query), layer).map((condition): Found => ({ id: `${layer.id} ${condition.id}`, layer, at: "where", condition })),
    ...(place ? [{ id: `${layer.id} ${place.id}`, layer, at: "place" as const, condition: place }] : []),
  ];
}

/** The conditions a panel's queries fix, in the order they are asked. */
export function conditionsOf(data: readonly SurfaceData[], layers: readonly LayerInfo[]): PanelCondition[] {
  return [...new Map(data.flatMap(({ query }) => foundIn(query, layers)).map((found): [string, PanelCondition] => {
    const { condition, layer } = found;
    const stays = "stays" in condition && condition.stays;
    return [found.id, {
      id: found.id, words: `“${layer.title}”: ${condition.words}`, takes: [...(condition.input ? ["input" as const] : []), ...(stays ? [] : ["remove" as const])],
      ...(condition.whyNoInput ? { why: condition.whyNoInput } : {}), days: condition.days,
    }];
  })).values()];
}

/** The values those conditions compare with, as its words would say them. */
export const valuesFixed = (data: readonly SurfaceData[], layers: readonly LayerInfo[]): string[] =>
  [...new Set(data.flatMap(({ query }) => foundIn(query, layers)).flatMap(({ condition }) => condition.values))];

/** The part of a query left to the surface agent: what in it must go, and the rest of its where clause, which stays. */
interface OpenPart {
  readonly at: "where" | "spatial" | "inputs";
  readonly what: string;
  /** Its parts (`clauseIds`) that must go; an input's name. */
  readonly gone: readonly string[];
}

export interface ChangePlan {
  /** What each query is to be, in the surface's order: exactly, but for its description and what is open in it. */
  readonly data: readonly SurfaceData[];
  readonly open: ReadonlyMap<string, readonly OpenPart[]>;
  /** What was chosen and what is put right without the model, as its author and the model are told. */
  readonly lines: readonly string[];
  /** Each input the Host named, and what it is for: the model's to know. */
  readonly named: ReadonlyMap<string, string>;
  /** The inputs drawn in place of a place found, which was a point: a point may be drawn for each. */
  readonly points: ReadonlySet<string>;
  /** What is left for its ui, or in an open part, to put right, each with what to do instead. */
  readonly problems: readonly string[];
  /** What was no longer fixed was fixed at, which words may still say. */
  readonly values: readonly string[];
  /** The fixed days it may hold (`SaveOptions.days`). */
  readonly days: ReadonlySet<string>;
  /** The days its inputs start at as its author chose: theirs, as those they keep are. */
  readonly startDays: ReadonlySet<string>;
  /** The parts taken out or made an input, by layer: a button keeping one would keep what is no longer the surface's. */
  readonly gone: ReadonlySet<string>;
  /** The string values its queries compared before, by layer and field: which was meant is not asked again. */
  readonly compared: ReadonlySet<string>;
}

const compares = (layer: string, field: string, value: string) => JSON.stringify([layer, field.toLowerCase(), value]);
const comparedIn = (query: Query): string[] => wheresIn(query).flatMap(({ where, layer = "" }) => [...stringComparisons(where)].flatMap(([field, values]) => values.map((value) => compares(layer, field, value))));

/** A name an input takes: its field's, as a word starting lowercase, none of `taken`. */
function nameOf(field: string, taken: ReadonlySet<string>): string {
  const words = field.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const joined = words.map((word, index) => { const plain = word === word.toUpperCase() ? word.toLowerCase() : word; return index === 0 ? plain.charAt(0).toLowerCase() + plain.slice(1) : plain.charAt(0).toUpperCase() + plain.slice(1); }).join("");
  const base = /^[a-z]/.test(joined) ? joined : `set${joined}`;
  let name = base;
  for (let count = 2; taken.has(name); count++) name = `${base}${count}`;
  return name;
}

const inputsIn = (query: Query) => record(query["inputs"]);

/**
 * What each query of `surface` is to be once `chosen` conditions are made inputs or taken out, and what of `problems`
 * (`captureSavedSurface`) is left to its maker. `kept`: the fixed days its author keeps.
 */
export function planChange(
  { data, ui }: Pick<Surface, "data" | "ui">, chosen: ReadonlyMap<string, ConditionChoice>, problems: readonly Problem[], kept: ReadonlySet<string>, layers: readonly LayerInfo[],
): ChangePlan {
  const taken = new Set(data.flatMap(({ query }) => Object.keys(inputsIn(query))));
  const names = new Map<string, string>();
  const named = (what: string, field: string) => {
    const name = names.get(what) ?? nameOf(field, taken);
    names.set(what, name);
    taken.add(name);
    return name;
  };
  const inputNames = new Map<string, string>(), points = new Set<string>();
  const lines = new Set<string>(), values = new Set<string>(), startDays = new Set<string>(), gone = new Set<string>();
  const open = new Map<string, OpenPart[]>();
  const planned = data.map(({ id, query }): SurfaceData => {
    const layer = layerOf(query, layers);
    const next: Record<string, unknown> = structuredClone({ ...query });
    if (!layer) return { id, query: next };
    const inputs: Record<string, unknown> = { ...inputsIn(query) };
    const out = new Set<string>();
    for (const found of foundIn(query, layers)) {
      const choice = chosen.get(found.id);
      const { condition } = found;
      if (!choice || (choice === "input" && !condition.input) || ("stays" in condition && condition.stays)) continue;
      condition.values.forEach((value) => values.add(value));
      if (choice === "input") {
        const field = found.at === "where" ? found.condition.input!.field : String(found.condition.input!.spatial["field"]);
        const name = named(found.id, field);
        inputs[name] = condition.input;
        inputNames.set(name, condition.words);
        if (layer.fields.find((each) => each.name === field)?.type === "date") [condition.input!.initial].flat().forEach((day) => startDays.add(dayKey(layer.id, field, String(day))));
        lines.add(`${condition.words} is no longer fixed: its users choose it, starting at what it was.`);
      } else lines.add(`${condition.words} is taken out: nothing keeps to it any more.`);
      if (found.at === "where") found.condition.parts.forEach((part) => { out.add(part); gone.add(JSON.stringify([layer.id, part])); });
      else delete next["spatial"];
    }
    const spatial = record(next["spatial"]);
    if (spatial["place"] !== undefined) {
      const { place, ...rest } = spatial;
      const name = named(`place ${JSON.stringify([place, rest["distance"] ?? null, rest["units"] ?? null])}`, "area");
      inputs[name] = { spatial: { drawn: true, ...rest } };
      inputNames.set(name, "the place drawn");
      points.add(name);
      delete next["spatial"];
      lines.add(`The place it was near is no longer fixed: its users draw it on the map${rest["distance"] !== undefined ? `, asked within ${String(rest["distance"])} ${String(rest["units"])} of it as before` : ""}, and until they do nothing is left out by place.`);
    }
    if (out.size > 0) {
      const where = whereWithout(whereOf(query), out, layer);
      if (where === undefined) delete next["where"];
      else next["where"] = where;
    }
    if (Object.keys(inputs).length > 0) next["inputs"] = inputs;
    const parts = openIn(next, Object.keys(inputsIn(query)), layer, kept, layers);
    if (parts.length > 0) open.set(id, parts);
    return { id, query: next };
  });
  const still = new Set(planned.flatMap(({ query }) => foundIn(query, layers)).flatMap(({ condition }) => condition.values));
  const days = new Set(kept);
  for (const day of daysHeld({ data: planned.map(({ id, query }) => ({ id, query: closed(query, open.get(id) ?? [], layers) })), ui: "" }, layers)) days.add(day);
  return {
    data: planned, open, lines: [...lines], named: inputNames, points, values: [...values].filter((value) => !still.has(value)), days, startDays, gone, compared: new Set(data.flatMap(({ query }) => comparedIn(query))),
    problems: problems.flatMap(({ kind, what, button, instead = "", days: held = [] }) => (kind === "ui" || (button && held.some((day) => !kept.has(day))) ? [what + instead] : [])),
  };
}

/** What in a query, as the Host leaves it, only its maker can put right: features by id, and a fixed day in a condition that is not one comparison, or that an input it had (`asked`) starts at. */
function openIn(query: Query, asked: readonly string[], layer: LayerInfo, kept: ReadonlySet<string>, layers: readonly LayerInfo[]): OpenPart[] {
  const unkept = (days: readonly string[]) => days.some((day) => !kept.has(day));
  const partsAt = (at: "where" | "spatial", where: string | undefined, of: LayerInfo): OpenPart[] => {
    const parts = fixedConditions(where, of).flatMap(({ parts: ids, words, text, joined, days }) => {
      return comparesWithLiteral(text, [of.objectIdField]) ? [{ ids, why: `“${words}” keeps features by their object ids` }] : joined && unkept(days) ? [{ ids, why: `“${words}” keeps to a fixed day` }] : [];
    });
    return parts.length === 0 ? [] : [{ at, what: parts.map(({ why }) => why).join("; "), gone: parts.flatMap(({ ids }) => ids) }];
  };
  const spatial = record(query["spatial"]);
  const source = layers.find(({ id }) => id === spatial["layer"]);
  const starts = Object.entries(inputsIn(query)).filter(([name]) => asked.includes(name)).flatMap(([name, spec]) => {
    const { field, initial } = record(spec);
    const date = layer.fields.find((each) => each.name === field)?.type === "date";
    return date && initial !== undefined && typeof initial !== "number" && record(spec)["operator"] !== "isInTheLast" && unkept([initial].flat().map((day) => dayKey(layer.id, String(field), String(day)))) ? [name] : [];
  });
  return [
    ...partsAt("where", whereOf(query), layer),
    ...(source && typeof spatial["where"] === "string" ? partsAt("spatial", spatial["where"], source) : []),
    ...(starts.length > 0 ? [{ at: "inputs" as const, what: `inputs.${starts.join(", inputs.")} starts at a fixed day`, gone: starts }] : []),
  ];
}

/** A query without what is open in it. */
function closed(query: Query, parts: readonly OpenPart[], layers: readonly LayerInfo[]): Record<string, unknown> {
  const next: Record<string, unknown> = { ...query };
  for (const { at, gone } of parts) {
    if (at === "spatial") delete next["spatial"];
    else if (at === "inputs") next["inputs"] = Object.fromEntries(Object.entries(inputsIn(query)).filter(([name]) => !gone.includes(name)));
    else next["where"] = whereWithout(whereOf(query), new Set(gone), layerOf(query, layers)!) ?? "1=1";
  }
  return next;
}

/** A value however its keys are ordered, with nothing for what is not given. */
function canonical(value: unknown): unknown {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([, each]) => each !== undefined && each !== null).sort(([one], [other]) => (one < other ? -1 : 1)).map(([key, each]) => [key, canonical(each)]));
}
const same = (one: unknown, other: unknown) => JSON.stringify(canonical(one)) === JSON.stringify(canonical(other));
const without = (query: Query, ...keys: readonly string[]) => Object.fromEntries(Object.entries(query).filter(([key]) => key !== "description" && !keys.includes(key)));

/** Whether a query is one the Host wrote whole: what it asks is no model's question. */
export function writtenWhole(plan: ChangePlan, index: number): boolean {
  const entry = plan.data[index];
  return entry !== undefined && !plan.open.has(entry.id);
}

/** Where the queries sent are not the plan's: one changed that is not open, one left out, or more than its open part. */
export function queryProblems(plan: ChangePlan, sent: readonly SurfaceData[], layers: readonly LayerInfo[]): string[] {
  if (sent.length !== plan.data.length) return [`the surface has ${plan.data.length} data and this has ${sent.length}: send each, in order, all of them shown`];
  return plan.data.flatMap(({ id, query }, index) => {
    const given = sent[index]!.query;
    const parts = plan.open.get(id) ?? [];
    const { description: _, ...exact } = query;
    if (parts.length === 0) return same(without(query), without(given)) ? [] : [`${id} is not as it was given: only its description may be reworded. Its query is ${JSON.stringify(exact)}`];
    const at = (key: OpenPart["at"]) => parts.find((part) => part.at === key);
    const layer = layerOf(query, layers)!;
    const problems: string[] = [];
    // What may differ: the open part itself, and what may stand in its place, the selection or an input more.
    if (!same(without(query, "where", "inputs", "selection", ...(at("spatial") ? ["spatial"] : [])), without(given, "where", "inputs", "selection", ...(at("spatial") ? ["spatial"] : [])))) problems.push("something else of it changed");
    const [was, now] = [clauseIds(whereOf(query), layer), clauseIds(whereOf(given), layer)];
    const openWhere = at("where")?.gone ?? [];
    if (was.some((part) => !openWhere.includes(part) && !now.includes(part))) problems.push("a condition of its where that was to stay is gone");
    if (openWhere.some((part) => now.includes(part))) problems.push("what was to be replaced is still in its where");
    if (!at("where") && now.some((part) => !was.includes(part))) problems.push("its where has a condition it was not to have");
    const openInputs = at("inputs")?.gone ?? [];
    const [before, after] = [inputsIn(query), inputsIn(given)];
    if (Object.keys(before).some((name) => !openInputs.includes(name) && !same(before[name], after[name]))) problems.push("one of its inputs changed or is gone");
    if (openInputs.some((name) => record(after[name])["field"] !== record(before[name])["field"])) problems.push(`inputs.${openInputs.join(", inputs.")} is to stay, starting elsewhere`);
    if (!at("where") && !at("spatial") && Object.keys(after).some((name) => !(name in before))) problems.push("it has an input it was not to have");
    if (!at("where") && !at("spatial") && !same(query["selection"] ?? false, given["selection"] ?? false)) problems.push("it is asked on the selection, which it was not");
    return problems.length === 0 ? [] : [`${id}: ${problems.join("; ")}. Change only that ${parts.map(({ what }) => what).join("; ")}, keeping the rest of ${JSON.stringify(exact)}`];
  });
}

/** What a surface's buttons still keep that its author took out or gave its users. */
export function buttonProblems(plan: ChangePlan, messages: readonly AgentToRendererMessage[], layers: readonly LayerInfo[]): string[] {
  return eventsOf(componentsOf(messages)).flatMap(({ name, context }) => wheresIn(context).flatMap(({ where, layer: id }) => {
    const layer = layers.find((each) => each.id === id);
    return layer && clauseIds(where, layer).some((part) => plan.gone.has(JSON.stringify([layer.id, part])))
      ? [`a "${name}" button still keeps a condition that is no longer fixed (${where}): name the result it acts on, or leave that condition out of it`] : [];
  }));
}

/** Each Draw standing for a place found that offers no point, so the same could not be asked again. */
export function drawProblems(plan: ChangePlan, messages: readonly AgentToRendererMessage[]): string[] {
  return componentsOf(messages).filter((component) => component.component === drawApi.name && plan.points.has(String(component["name"]))
    && !(Array.isArray(component["tools"]) && component["tools"].includes("point")))
    .map((component) => `Draw(name="${String(component["name"])}") offers no point, which the place it stands for was: give it tools=["point"], or more with it`);
}

/** The questions a changed surface's comparisons raise, less those its panel already compared so. */
export function newQuestions(plan: ChangePlan, questions: readonly ReadingQuestion[]): ReadingQuestion[] {
  return questions.filter(({ layer, field, compared }) => compared.some((value) => !plan.compared.has(compares(layer.id, field.name, value))));
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** Values that are words of their own in any sentence: finding one says nothing. */
const PLAIN = new Set(["true", "false", "yes", "no", "none", "other", "unknown", "null"]);

/** Which of `values` a text still says, as whole words, case aside; one too short to tell is not looked for. */
export function valuesSaid(text: string, values: readonly string[]): string[] {
  const plain = text.replace(/(\d),(?=\d{3})/g, "$1");
  return values.filter((value) => {
    const word = value.trim();
    if (PLAIN.has(word.toLowerCase())) return false;
    if (CJK.test(word)) return word.length >= 2 && plain.includes(word);
    if (word.length < 3) return false;
    const edge = "[\\p{Script=Latin}\\p{Script=Cyrillic}\\p{Script=Greek}\\p{N}]";
    return new RegExp(`(?<!${edge})${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!${edge})`, "iu").test(plain);
  });
}

/** Where a changed surface's words still say what is no longer fixed: its title, its purpose, its ui. */
export function stillSaid(values: readonly string[], { title, purpose, messages }: { readonly title: string; readonly purpose: string; readonly messages: readonly AgentToRendererMessage[] }): string[] {
  const texts: [string, readonly string[]][] = [["Its title", [title]], ["What it answers", [purpose]], ["A text in it", wordsOf(messages)]];
  return texts.flatMap(([where, said]) => {
    const held = [...new Set(said.flatMap((text) => valuesSaid(text, values)))];
    return held.length > 0 ? [`${where} still says ${held.map((value) => `“${value}”`).join(", ")}, which is no longer fixed.`] : [];
  });
}

/** Numbers what is no longer fixed was fixed at: a word may still state them, for its author to see. */
export const numbersOf = (plan: ChangePlan): Set<string> => new Set(plan.values.flatMap(numbersIn));

/** What the surface agent is told to do, beside the surface as it is made now. */
export function changeWords(plan: ChangePlan): string {
  return [
    "Its queries as they are to be, in the same order. Send each exactly as it is here, but for its description, which says what it asks now:",
    JSON.stringify(plan.data),
    ...[...plan.open].map(([id, parts]) => `In ${id}, ${parts.map(({ at, what }) => `${what}: replace only that ${at === "where"
      ? "part of its where, with the selection (selection: true, watching it, or a Run), an input or a condition on another field that keeps what it was for, or one relative to the current date"
      : at === "spatial" ? "place, with spatial { selection } or a place its user picks or draws (inputs)" : "initial, with one relative to the current date (isInTheLast) or none"}`).join("; ")}. Keep everything else of it.`),
    ...(plan.lines.length > 0 ? ["What this changes:", ...plan.lines.map((line) => `- ${line}`)] : []),
    ...(plan.named.size > 0 ? [`The new inputs: ${[...plan.named].map(([name, what]) => `inputs.${name} (${what})`).join("; ")}.`] : []),
    ...(plan.problems.length > 0 ? ["What else keeps it from being saved, to put right in its ui:", ...plan.problems.map((line) => `- ${line}`)] : []),
    ...(plan.days.size > 0 ? ["A fixed day these queries still hold is its author's to keep: leave it as it is, and add no other."] : []),
    "Change its ui only as far as these need: one control for each new input (a Draw in place of a place found has tools=[\"point\"]), and the title, purpose, headings, labels, notes and buttons that say or do what no longer holds."
      + " Where its users now choose, say what they choose, never the value it starts at. Everything else stays as it is: what it shows, in which order, how it looks and every word that still holds. Write in the language its words are in.",
  ].join("\n");
}
