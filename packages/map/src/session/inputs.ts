/**
 * A query's inputs (`inputs: { <name>: ... }`): checked on its layer, what a surface's user set for each written as its
 * condition or its place, the values offered to pick, and what a reply says of them.
 */

import { fieldLabel } from "../conditions.js";
import type { DistanceUnit, FieldInfo, LayerInfo, SpatialCondition, SpatialRelation } from "../port.js";
import {
  CODE_OPERATORS, DATE_OPERATORS, INPUT_NAME, NUMBER_OPERATORS, STRING_OPERATORS, TIME_UNITS, shapeWords,
  type InputEditor, type InputOperator, type InputValue, type ResultInput, type TimeUnit,
} from "../result-inputs.js";
import type { InputOption, InputSet, UserInputs } from "../session.js";
import { DISTANCE_UNITS, SPATIAL_RELATIONS } from "../session-tools.js";
import { optionalString, quoteList, record, Refusal } from "./args.js";
import type { Named } from "./named.js";
import { commonValues } from "./replies.js";
import type { Place, SessionContext } from "./context.js";
import { fieldNamed } from "./terms.js";
import { NAMED_VALUES } from "./values.js";
import { and, inputCondition, isoDay } from "./where.js";

/** Values an input offers to pick at most: the most common, as a long list is a field to type in. */
export const MAX_OPTIONS = 100;

/** The most a typed text may be: words to look for, not a document. */
export const MAX_TYPED_CHARACTERS = 200;
/** Values suggested for a typed text at most, and the least typed before any is. */
export const MAX_SUGGESTIONS = 8;
export const LEAST_SUGGESTED = 2;

/** How the Host words an input's operator. */
const OPERATOR_WORDS: Record<InputOperator, string> = {
  is: "is", isAnyOf: "is any of", contains: "holds", startsWith: "starts with", isAtLeast: "is at least", isAtMost: "is at most",
  isBetween: "is between", isBefore: "is before", isAfter: "is after", isInTheLast: "is in the last",
};

/** The Host's words for what a user set for a field: “Manufacturer is Eddy”, a code by what it means, a text quoted. */
function valueWords(field: FieldInfo, operator: InputOperator, values: readonly InputValue[], unit?: TimeUnit): string {
  const shown = values.map((value) => field.codes?.find((code) => code.code === value)?.name ?? (field.type === "string" ? `“${String(value)}”` : String(value)));
  const what = operator === "isInTheLast" ? `${shown[0]} ${Number(values[0]) === 1 ? unit?.replace(/s$/, "") : unit}` : operator === "isBetween" ? shown.join(" and ") : shown.join(", ");
  return `${fieldLabel(field)} ${OPERATOR_WORDS[operator]} ${what}`;
}

/** How an input is written, as a refusal says it. */
const INPUT_FORMS = '{ field, operator }, a value of one of the layer\'s fields its user sets; { spatial: { drawn: true, relation?, distance?, units? } },'
  + ' a shape they draw on the map; or { spatial: { layer, field, relation?, distance?, units? } }, a value they pick of another layer\'s field,'
  + " those features the place";

/**
 * The operators a field takes as an input, by what it holds: a code is picked by what it means, a text typed or picked,
 * a number compared, a day compared or counted back to; a moment held with its offset takes none.
 */
function operatorsOf(field: FieldInfo): readonly InputOperator[] {
  if (field.codes) return CODE_OPERATORS;
  if (field.type === "string") return STRING_OPERATORS;
  if (field.type === "integer" || field.type === "double") return NUMBER_OPERATORS;
  return field.type === "date" && field.dateKind !== "timestamp-offset" ? DATE_OPERATORS : [];
}

/** How a user sets a value of `field` as `operator` compares it (`InputEditor`). */
function editorOf(field: FieldInfo, operator: InputOperator): InputEditor {
  if (operator === "isAnyOf") return "picks";
  if (operator === "contains" || operator === "startsWith") return "text";
  if (operator === "isInTheLast") return "count";
  if (field.type === "date") return operator === "isBetween" ? "dates" : "date";
  if (field.codes || field.type === "string") return "pick";
  return operator === "isBetween" ? "numbers" : "number";
}

/** A field an input sets a value of, checked to take one: a string, number or date field, or one holding codes. */
function inputField(layer: LayerInfo, named: unknown, at: string): FieldInfo {
  if (typeof named !== "string") throw new Refusal(`${at}.field must be one of the fields of "${layer.id}"`);
  const field = fieldNamed(layer, named);
  if (operatorsOf(field).length === 0) {
    const takes = layer.fields.filter((each) => operatorsOf(each).length > 0).map((each) => each.name);
    throw new Refusal(`${at}: ${field.name} is a ${field.dateKind ?? field.type} field; an input sets a value of a string, number or date field, or of one holding codes.`
      + ` Of "${layer.id}" these are: ${takes.length > 0 ? quoteList(takes) : "none"}`);
  }
  return field;
}

/** How an input's place relates to the features asked, checked as a spatial source's is. */
function relatingOf(spec: Record<string, unknown>, at: string): { readonly relation: SpatialRelation; readonly distance?: { readonly value: number; readonly units: DistanceUnit } } {
  const relation = (optionalString(spec, "relation") ?? "intersects") as SpatialRelation;
  if (!SPATIAL_RELATIONS.includes(relation)) throw new Refusal(`${at}.relation must be one of ${quoteList(SPATIAL_RELATIONS)}`);
  if (spec["distance"] === undefined || spec["distance"] === null) return { relation };
  const value = spec["distance"];
  const units = spec["units"];
  if (typeof value !== "number" || !(value > 0)) throw new Refusal(`${at}.distance must be a positive number`);
  if (typeof units !== "string" || !DISTANCE_UNITS.includes(units as DistanceUnit)) throw new Refusal(`${at}.distance needs "units", one of ${quoteList(DISTANCE_UNITS)}`);
  if (relation !== "intersects") throw new Refusal(`${at}.distance means "within that distance of it"; use it with relation "intersects"`);
  return { relation, distance: { value, units: units as DistanceUnit } };
}

/**
 * What a user set of a field, checked: one value, a text, several, or from and to, as `operator` takes; none for nothing
 * set. A day is `YYYY-MM-DD`; `isInTheLast` takes how many of its unit, more than none.
 */
function valuesSet(set: InputSet | null, field: FieldInfo, operator: InputOperator, at: string): readonly InputValue[] | undefined {
  if (set === null) return undefined;
  if (!("values" in set)) throw new Refusal(`${at} is a value of ${field.name}, not a shape`);
  // As the field holds it: a number field's value a number, whatever its domain names, as the features hold it.
  const values = set.values.flatMap((value): InputValue[] => {
    const words = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : value;
    if (words === "") return [];
    if (typeof words === "string" && words.length > MAX_TYPED_CHARACTERS) throw new Refusal(`what was set for ${at} is longer than ${MAX_TYPED_CHARACTERS} characters`);
    if (operator === "isInTheLast") {
      const count = Number(words);
      if (!(Number.isFinite(count) && count > 0)) throw new Refusal(`${at} counts back a number of units more than none, not "${String(words)}"`);
      return [count];
    }
    if (field.type === "date") {
      const day = String(words);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || isoDay(Date.parse(`${day}T00:00:00Z`) || 0) !== day) throw new Refusal(`${at}: ${field.name} is compared with a day, as YYYY-MM-DD, not "${day}"`);
      return [day];
    }
    if (field.type === "string") return [String(words)];
    const number = Number(words);
    if (!Number.isFinite(number)) throw new Refusal(`${at}: ${field.name} holds numbers, not "${String(words)}"`);
    return [number];
  });
  if (values.length === 0) return undefined;
  if (operator === "isBetween") {
    if (values.length !== 2) throw new Refusal(`${at} takes two values, from and to, as isBetween compares it`);
    // From the lesser to the greater, as BETWEEN asks.
    return values[0]! > values[1]! ? [values[1]!, values[0]!] : values;
  }
  if (operator !== "isAnyOf" && values.length > 1) throw new Refusal(`${at} takes one value, as ${operator} compares it`);
  return [...new Set(values)];
}

/** What an input starts at, as its query names it (`initial`), checked as what a user sets: one value, or several for isAnyOf. */
function initialOf(initial: unknown, field: FieldInfo, operator: InputOperator, at: string): readonly InputValue[] | undefined {
  if (initial === undefined) return undefined;
  const named = Array.isArray(initial) ? initial : [initial];
  if (!named.every((value) => typeof value === "string" || typeof value === "number")) throw new Refusal(`${at}.initial is a value of ${field.name}, or several for isAnyOf`);
  const values = valuesSet({ values: named }, field, operator, `${at}.initial`);
  if (!values) throw new Refusal(`${at}.initial names no value; leave it out to start with none`);
  return values;
}

/** What a user set for an input as a result ran with it, to ask it again so; null for nothing. */
export function setOf(input: ResultInput): InputSet | null {
  if (input.form !== "drawn") return input.values ? { values: input.values } : null;
  return input.shape || input.distance ? { shape: input.shape ?? null, distance: input.distance?.value ?? null } : null;
}

/** How a reply says a user sets an input's value, by its editor. */
const EDITOR_WORDS: Record<InputEditor, string> = {
  pick: "picks", picks: "picks several of", text: "types", number: "types as a number", numbers: "types from and to, as numbers",
  date: "picks as a day", dates: "picks from and to, as days", count: "types as how many",
};

export function createInputs(s: SessionContext, named: Named) {
  const { port } = s;
  const { layerNamed, spatialOf } = named;

  /**
   * A query's inputs (`inputs: { <name>: ... }`), each checked on its layer, with what `given` set for it, or none: what
   * the values set add to its where, and the place a shape drawn or a value picked of another layer gives it. `placing`:
   * one of them is its place, so it names no other.
   */
  async function inputsOf(value: unknown, layer: LayerInfo, given: UserInputs) {
    const inputs: ResultInput[] = [];
    const where: string[] = [];
    let place: Place | undefined;
    let placing: string | undefined;
    /** A value picked of another layer's field as the place, as a query's spatial would name it: what a copy of the query asks. */
    let placeArgs: Record<string, unknown> | undefined;
    /** The values picked it starts at, to be held where it is asked: of the query's own layer (`own`), or another's as a place. */
    const starts: { readonly name: string; readonly layer: LayerInfo; readonly field: FieldInfo; readonly values: readonly InputValue[]; readonly own: boolean }[] = [];
    if (value === undefined || value === null) return { inputs, where, place, placing, placeArgs, starts };
    if (typeof value !== "object" || Array.isArray(value) || Object.keys(value).length === 0) {
      throw new Refusal(`inputs is { <name>: <how it narrows the query> }, each one of ${INPUT_FORMS}`);
    }
    for (const [name, spec] of Object.entries(value as Record<string, unknown>)) {
      const at = `inputs.${name}`;
      if (!INPUT_NAME.test(name)) throw new Refusal(`${at}: an input is named by a word of letters and digits that starts lowercase, such as "region"`);
      const { field: named, operator, spatial, initial, unit, ...rest } = record(spec);
      // What its user set, else what it starts at.
      const setFor = (start: readonly InputValue[] | undefined): InputSet | null => (given.has(name) ? given.get(name) ?? null : start ? { values: start } : null);
      if (spatial === undefined) {
        if (Object.keys(rest).length > 0 || named === undefined) throw new Refusal(`${at} is one of ${INPUT_FORMS}`);
        const field = inputField(layer, named, at);
        const takes = operatorsOf(field);
        if (typeof operator !== "string" || !(takes as readonly string[]).includes(operator)) {
          throw new Refusal(`${at}.operator: ${field.name} takes ${quoteList(takes)}${field.codes ? ", as it holds codes, picked by what they mean" : ""}`);
        }
        const compared = operator as InputOperator;
        if (compared === "isInTheLast" ? !(TIME_UNITS as readonly unknown[]).includes(unit) : unit !== undefined) {
          throw new Refusal(compared === "isInTheLast" ? `${at}.unit: isInTheLast counts back in one of ${quoteList(TIME_UNITS)}, its user setting how many` : `${at}.unit is isInTheLast's alone`);
        }
        const counted = compared === "isInTheLast" ? unit as TimeUnit : undefined;
        const start = initialOf(initial, field, compared, at);
        const set = setFor(start);
        const values = valuesSet(set, field, compared, at);
        const editor = editorOf(field, compared);
        inputs.push({
          name, form: "field", field: field.name, operator: compared, editor, ...(counted ? { unit: counted } : {}),
          ...(values ? { values, text: valueWords(field, compared, values, counted) } : {}), ...(start ? { initial: start } : {}),
        });
        if (start && (editor === "pick" || editor === "picks") && !given.has(name)) starts.push({ name, layer, field, values: start, own: true });
        if (values) where.push(inputCondition(field, compared, values, counted));
        continue;
      }
      if (named !== undefined || operator !== undefined || unit !== undefined || Object.keys(rest).length > 0) throw new Refusal(`${at} is one of ${INPUT_FORMS}`);
      if (placing) throw new Refusal(`${at} and inputs.${placing} are each a place: a query is asked within one`);
      placing = name;
      const { drawn, layer: source, field: sourceField, relation: _relation, distance: _distance, units: _units, ...other } = record(spatial);
      const kinds = [drawn !== undefined, source !== undefined || sourceField !== undefined].filter(Boolean).length;
      if (kinds !== 1 || Object.keys(other).length > 0 || (drawn !== undefined && drawn !== true)) {
        throw new Refusal(`${at}.spatial is { drawn: true, relation?, distance?, units? }, the shape a user draws, which no one writes; or`
          + " { layer, field, relation?, distance?, units? }, a value a user picks of that layer's field");
      }
      const { relation, distance: own } = relatingOf(record(spatial), `${at}.spatial`);
      if (drawn === true) {
        if (initial !== undefined) throw new Refusal(`${at}: a shape drawn starts with none; initial is a value's`);
        const set = setFor(undefined);
        const shape = set === null ? null : "shape" in set ? set.shape : (() => { throw new Refusal(`${at} is a shape drawn, not a value`); })();
        // How far from the shape a query naming a distance asks: as far as its user set, in its units, else its own.
        const far = set !== null && "shape" in set ? set.distance ?? null : null;
        if (far !== null && !(Number.isFinite(far) && far > 0)) throw new Refusal("the distance a user sets from the shape drawn must be a positive number");
        const distance = own && far !== null ? { ...own, value: far } : own;
        inputs.push({
          name, form: "drawn", ...(shape ? { shape, text: distance ? `${shapeWords(shape)}, within ${distance.value} ${distance.units}` : shapeWords(shape) } : {}),
          ...(distance ? { distance } : {}),
        });
        if (shape) place = await spatialOf({ drawn: true, relation, ...(distance ? { distance: distance.value, units: distance.units } : {}) }, true, shape);
        continue;
      }
      if (typeof source !== "string") throw new Refusal(`${at}.spatial.layer must be a layer whose features are the place`);
      const sourceLayer = layerNamed(source);
      const field = inputField(sourceLayer, sourceField, `${at}.spatial`);
      if (!(operatorsOf(field) as readonly string[]).includes("is")) {
        throw new Refusal(`${at}.spatial.field: a place is picked by a value of a string, number or coded field; ${field.name} holds dates`);
      }
      const start = initialOf(initial, field, "is", at);
      const values = valuesSet(setFor(start), field, "is", at);
      inputs.push({
        name, form: "place", layerId: sourceLayer.id, field: field.name, ...(values ? { values, text: `${valueWords(field, "is", values)} of “${sourceLayer.title}”` } : {}),
        ...(start ? { initial: start } : {}), ...(own ? { distance: own } : {}),
      });
      if (start && !given.has(name)) starts.push({ name, layer: sourceLayer, field, values: start, own: false });
      if (values) {
        placeArgs = { layer: sourceLayer.id, where: inputCondition(field, "is", values), relation, ...(own ? { distance: own.value, units: own.units } : {}) };
        place = await spatialOf(placeArgs);
      }
    }
    return { inputs, where, place, placing, placeArgs, starts };
  }

  /**
   * The values of `field` within `where` (and a place), each with how many features hold it: at most `MAX_OPTIONS`, the
   * most common, in order of their words, a code by what it means.
   */
  async function optionsIn(layer: LayerInfo, field: FieldInfo, where: string, spatial?: SpatialCondition): Promise<InputOption[]> {
    const rows = await port.query(layer.id, {
      where: and(where, `${field.name} IS NOT NULL`),
      outFields: [field.name],
      groupByFieldsForStatistics: [field.name],
      outStatistics: [{ statisticType: "count", onStatisticField: layer.objectIdField, outStatisticFieldName: "count" }],
      orderByFields: ["count DESC", `${field.name} ASC`],
      num: MAX_OPTIONS,
      ...(spatial ? { spatial } : {}),
    });
    const options = rows.flatMap((row): InputOption[] => {
      const value = row[field.name];
      if ((typeof value !== "string" || value.trim() === "") && typeof value !== "number") return [];
      const label = field.codes?.find((code) => code.code === value)?.name ?? String(value);
      return [{ value, label, count: typeof row["count"] === "number" ? row["count"] : 0 }];
    });
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    return options.sort((left, right) => collator.compare(left.label, right.label));
  }

  /**
   * Refuses a model's query whose input starts at a value picked that no feature holds where its user picks from (its
   * own where and the filter it runs inside; another layer's inside that layer's filter), naming those held.
   */
  async function refuseUnheldStarts(starts: Awaited<ReturnType<typeof inputsOf>>["starts"], own: string | undefined, filtered: boolean): Promise<void> {
    for (const start of starts) {
      const filter = !start.own || filtered ? port.filterOf(start.layer.id) : null;
      const scope = [filter?.where ?? "1=1", start.own ? own?.trim() || "1=1" : "1=1"].reduce(and);
      const held = await optionsIn(start.layer, start.field, and(scope, inputCondition(start.field, "isAnyOf", start.values)), filter?.spatial);
      const missing = start.values.filter((value) => !held.some((option) => option.value === value));
      if (missing.length === 0) continue;
      const offered = [...await optionsIn(start.layer, start.field, scope, filter?.spatial)].sort((left, right) => right.count - left.count);
      const words = (option: InputOption) => `${JSON.stringify(option.value)}${option.label === String(option.value) ? "" : ` (${option.label})`}`;
      const near = offered.filter((option) => missing.some((value) => String(value).toLowerCase() === String(option.value).toLowerCase()));
      throw new Refusal(`inputs.${start.name}.initial: no feature where its user picks holds ${quoteList(missing.map((value) => JSON.stringify(value)))}; values are exact.`
        + (near.length > 0 ? ` There is ${quoteList(near.map(words))}.` : "")
        + (offered.length > 0 ? ` Its most common values there: ${commonValues(offered.slice(0, NAMED_VALUES).map(words))}.` : " No feature holds any value there."));
    }
  }

  /** What a reply says of a query's inputs: what each ran with, or that it ran without it, and how its user sets it. */
  function inputsReply(inputs: readonly ResultInput[]): string[] {
    return inputs.map((input) => {
      const starting = input.form !== "drawn" && input.initial !== undefined;
      if (input.text !== undefined && !starting) return `inputs.${input.name}: it ran with what a user set, ${input.text}.`;
      const how = input.form === "field" ? `a value of ${input.field} a panel's user ${EDITOR_WORDS[input.editor]}${input.unit ? ` of ${input.unit} back from when it is asked` : ""} (AttributeInput(name="${input.name}"))`
        : input.form === "place" ? `a value of ${input.field} of "${layerNamed(input.layerId).title}" a panel's user picks, its features the place (AttributeInput(name="${input.name}"))`
        : `a shape a panel's user draws on the map (Draw(name="${input.name}"))`;
      const far = input.form !== "field" && input.distance ? ` Its distance, ${input.distance.value} ${input.distance.units}, is where the user starts${input.form === "drawn" ? `: the Draw lets them set another, in ${input.distance.units}` : ""}.` : "";
      const now = starting ? `it starts at its initial, so it ran with ${input.text}, until its user sets another or none` : "none is set now, so it ran without it, over all of them";
      return `inputs.${input.name} is ${how}; ${now}.${far}`;
    });
  }

  return { inputsOf, optionsIn, refuseUnheldStarts, inputsReply };
}

export type Inputs = ReturnType<typeof createInputs>;
