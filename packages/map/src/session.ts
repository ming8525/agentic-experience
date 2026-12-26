/**
 * One conversation's hold on one map: the tools a model calls, the actions a
 * click runs, and the state a turn is told about.
 *
 * The tools are where a model's call becomes a query, and they carry the rules
 * nothing else would: names are checked against the layer's real fields, and
 * a refusal lists the ones that exist, because the reader of that refusal is a
 * model about to try again; a query runs inside whatever filter the layer
 * already has, and says so; dates leave as dates, not as epoch milliseconds;
 * a feature query selects its features on the map unless asked not to. That
 * last one is Experience Builder's choice and a good one — selecting and
 * zooming to what was just found is what the user meant, and making it a
 * separate step only adds a call that can be forgotten.
 *
 * The map has one selection, whoever makes it: the user's click on the map, a
 * button, a model's tool. Each changes it here (`select`), as asked — replacing
 * it, adding to it, taking from it, clearing it — and says what it was before.
 *
 * Three of the operations are also click actions: a button in a generated
 * surface may zoom to a feature or set or clear a filter, and runs here
 * directly, with no model in between. Anything else a button names is a
 * request for the model, and is the caller's business.
 */

import { reportRefusal } from "@agentic-workspace/core/model/refusals.js";
import { ANY_ARGUMENTS, ContractTool } from "@agentic-workspace/core/model/tool-loop.js";
import {
  type Condition, type DistanceUnit, type DrawnShape, type FieldInfo, type GeometrySource, type LayerInfo, type MapPort, type PlaceCandidate, type PortQuery, type Row,
  type SpatialCondition, type SpatialRelation, type StatisticSpec, type StatisticType,
} from "./port.js";
import {
  CODE_OPERATORS, DATE_OPERATORS, INPUT_NAME, MAX_RESULT_ROWS, NUMBER_OPERATORS, STRING_OPERATORS, TIME_UNITS, NO_FILTER, SAMPLE_ROWS, askedColumns, columnFormats, createResultStore, layersDataModel, parseHandle, picksValues, resultOf, resultPath, rowsAsAsked, shapeWords,
  type InputEditor, type InputOperator, type InputValue, type TimeUnit, type KeptCondition, type MapResult, type ReadingQuestion, type Replacing, type ReplyScope, type ResultInput, type ResultStore, type RowCondition,
} from "./results.js";
import {
  DATE_PARTS, DISTANCE_UNITS, MAX_AREAS, MAX_GROUPS, MAX_SELECTED, SPATIAL_RELATIONS, STATISTIC_TYPES, OFFERED_STILL, SELECT_FOUND, SELECT_HOW, toolContracts, type MapToolName, type SelectHow,
} from "./session-tools.js";
import { arcadeColumnsOf, withArcadeColumns } from "./arcade-columns.js";
import { fieldLabel, whereWords } from "./conditions.js";
import { bestFields, DESCRIBE_LIMIT, describeLayer, fieldWords, searchFields } from "./schema-index.js";
import { askedTwiceIfTransient } from "./transient.js";

type Calculated = NonNullable<PortQuery["calculated"]>[number];

/** A spatial condition, and how a reply says it. */
interface Place {
  readonly condition: SpatialCondition;
  readonly text: string;
  /** The place in the Host's words for a person, with no handle, where clause or model's words (`MapResult.counted`). */
  readonly words?: string;
  /** Its source was the map's selection of a layer: what it held then. */
  readonly selection?: NonNullable<MapResult["selection"]>;
}

/** Features an action is aimed at, named by a result or a row of one rather than by retyped values. */
interface Target {
  readonly layer: LayerInfo;
  readonly condition: Condition;
  readonly place?: string;
  /** Its place in the Host's words (`Place.words`). */
  readonly placeWords?: string;
  /** Which result or row it came from, for the reply. */
  readonly from?: string;
  /** That result's id or row's ref. */
  readonly id?: string;
  /** What it is, in words: the result's description, and the row's values. */
  readonly words?: string;
}

/** A place the geocoder found, under an id a spatial source or zoomTo names. */
interface FoundPlace {
  readonly id: string;
  /** What was asked for. */
  readonly asked: string;
  readonly candidate: PlaceCandidate;
}

/** Below this score a geocoder's best candidate is a guess, and the reply says so. */
const WEAK_MATCH = 80;

/**
 * What "these" refers to next: the result or row the last query produced or
 * the last action by ref or result aimed at. A query's `base` names it.
 */
interface Referent {
  /** A result id or a row's ref. */
  readonly id: string;
  readonly text: string;
  readonly layerId: string;
  /** Set by a filter on this layer, so clearing that filter clears it too. */
  readonly byFilter?: boolean;
}

/**
 * What an operation did, said explicitly rather than written into the
 * session's state from inside it: the text its caller reads, and the referent it
 * leaves — `null` clears it, absent leaves it as it was.
 */
interface Outcome {
  readonly text: string;
  readonly referent?: Referent | null;
  /** A filter's conditions of earlier questions; a query's are on its result. */
  readonly kept?: readonly KeptCondition[];
}

/** The actions a generated button may run without asking the model. */
export const MAP_ACTIONS = ["zoomTo", "selectFeatures", "setLayerFilter", "clearLayerFilter", "setLayerVisibility"] as const;
export type MapActionName = (typeof MAP_ACTIONS)[number];

export function isMapAction(name: string): name is MapActionName {
  return (MAP_ACTIONS as readonly string[]).includes(name);
}

/** The map's own tools, as a reply names them. */

const RELATION_TEXT: Record<SpatialRelation, string> = {
  intersects: "intersecting",
  inside: "inside",
  contains: "containing",
  touches: "sharing a boundary with",
};

/** Source features a spatial condition may combine into one shape: one service page. */
export const MAX_SPATIAL_SOURCE = 1000;
/** Distinct values a field is read for at most, most common first. */
const MAX_DISTINCT_VALUES = 100;
/** Fields of a where clause checked when it matched nothing, and the values named for each. */
const MAX_CHECKED_FIELDS = 3;
const NAMED_VALUES = 20;

/** What a group of features with no value is shown as: no words, so no language. */
export const NO_VALUE = "—";
/** Queries a per-group run keeps in flight at once. */
const PARALLEL = 6;

/** What a turn found already there: results and places of earlier questions. */
interface Earlier {
  readonly results: ReadonlySet<string>;
  readonly places: ReadonlySet<string>;
}

/** A refusal the model can act on. Thrown inside a tool, returned as its text. */
class Refusal extends Error {}

export interface ActionOutcome {
  readonly ok: boolean;
  /** One line for whoever reads the log, and for the model if it is told. */
  readonly text: string;
}

/** The features of one layer the map has selected. */
export interface LayerSelection {
  readonly layerId: string;
  readonly objectIds: readonly number[];
  /** What last changed it, as a turn is told. */
  readonly from?: string;
}


export interface MapSessionHooks {
  /** A query produced a result; the turn's surface needs it in its data model. */
  onResult?(result: MapResult): void;
  /** A successful operation targeted a result or statistics row. */
  onTarget?(handle: string): void;
  /** Any tool ran, in order. The text is what the model was told; `ok`, that it was not refused and did not fail. */
  onCalled?(name: string, text: string, ok: boolean): void;
  /** `getFieldValues` read a field's values: what it read, for a Host that draws them. */
  onValues?(read: ValuesRead): void;
  /** A filter the model set keeps conditions of earlier questions; a query's are its result's `kept`. */
  onKept?(kept: readonly KeptCondition[]): void;
  /** While a change to a surface asks a query of it, the query it replaces. */
  replacing?(): Replacing | undefined;
  /**
   * A model's query or filter was not answered: what it compared has other readings in its scope, which the Host asks the
   * user about first, and the turn ends (`neighboursOf`).
   */
  onQuestion?(questions: readonly ReadingQuestion[]): void;
}

/** One field's distinct values across a layer, most common first, as `getFieldValues` read them. */
export interface ValuesRead {
  readonly layer: { readonly id: string; readonly title: string };
  readonly field: { readonly name: string; readonly label: string };
  readonly values: readonly { readonly value: string | number | boolean | null; readonly count: number }[];
  /** It read `MAX_DISTINCT_VALUES`, so there may be more. */
  readonly more: boolean;
}

export interface MapSession {
  readonly port: MapPort;
  readonly results: ResultStore;
  /** Made `still` (`MapSessionOptions.still`): it moves nothing, and offers only what is asked again later the same way. */
  readonly still: boolean;
  /** The model's tools. Built per turn, so a turn's hooks, and the layers it described, never outlive it. */
  tools(hooks?: MapSessionHooks, scope?: ReplyScope): ContractTool[];
  /**
   * Runs a click. `stay`: a zoom selects its features and leaves the view where
   * it is, for a click from something that watches the view.
   */
  act(name: MapActionName, args: Record<string, unknown>, options?: { readonly stay?: boolean }): Promise<ActionOutcome>;
  /**
   * The map as a turn should know it: the view, the filters, what is selected, the results so far. A reply's `selected`
   * handles are the only earlier results it lists; otherwise it lists the latest and every one in `named`, the handles the
   * turn is told elsewhere, each with its columns.
   */
  describeState(selected?: readonly string[], named?: readonly string[]): Promise<string>;
  /**
   * Asks a result's query again, inside its layer's filter and the view as they
   * are now, as a new result; nothing on the map moves. Only for a result that
   * ran inside the filter or the view (`MapResult.layerFilter`, `MapResult.view`);
   * a refusal or a failure is thrown.
   */
  requery(id: string): Promise<MapResult>;
  /**
   * Asks a result's query again with what a surface's user set for the inputs it follows (`UserInputs`). An input not
   * given keeps what the result ran with. A new result; nothing on the map moves. Only for a result whose query follows
   * an input; a refusal or a failure is thrown.
   */
  askWith(id: string, given: UserInputs): Promise<MapResult>;
  /**
   * The values of input `name`'s field, a text typed for it (`contains`, `startsWith`), that match `text` as it would: at
   * most `MAX_SUGGESTIONS`, most common first, within the query's own where and the layer's filter where it ran inside
   * it, its place and other inputs aside. None for a text shorter than `LEAST_SUGGESTED`. Nothing on the map moves; a
   * failure is thrown.
   */
  suggest(id: string, name: string, text: string): Promise<readonly string[]>;
  /**
   * The values input `name`'s user picks from (`is`, `isAnyOf`, or another layer's field as a place), each with how
   * many features hold it: of the query's own field within its own where and the filter it ran inside, its place and
   * other inputs aside; of another layer's, inside that layer's filter. At most `MAX_OPTIONS`, the most common, in order
   * of their words. Nothing on the map moves; a failure is thrown.
   */
  inputOptions(id: string, name: string): Promise<readonly InputOption[]>;
  /** What a query was called with, for the app to keep how a result is made (a `Surface`). */
  askedOf(id: string): Readonly<Record<string, unknown>> | undefined;
  /**
   * Runs a query the app kept, as the model would call it, as a new result;
   * nothing on the map moves. A refusal or a failure is thrown.
   */
  replay(args: Readonly<Record<string, unknown>>): Promise<MapResult>;
  /** Whether a result ran inside its layer's filter, and the view it followed, as they are now. */
  isCurrent(id: string): boolean;
  /**
   * The filters this conversation set, a layer at a time, in the Host's words: its where clause by field labels and
   * values, and its place; never the web map's own expression, which is the layer's scope.
   */
  filters(): readonly { readonly layerId: string; readonly title: string; readonly words: string }[];
  /** The map's selection, a layer at a time: empty when nothing is selected. */
  selection(): readonly LayerSelection[];
  /** Calls `listener` each time the selection changes, whoever changed it. */
  onSelectionChange(listener: () => void): () => void;
  /**
   * The rows of a result the map has chosen now, by position: a feature row
   * whose feature is selected (`selection`), a statistics row
   * whose features are exactly what its layer's filter keeps.
   */
  chosenRows(id: string): number[];
  /** The map's layers as a surface binds them at `/layers`, shown or hidden as they are now; `followed`, for a panel (`layersDataModel`). */
  layersData(followed?: boolean): Record<string, unknown>;
  /**
   * Lets go of the map, at once: the session's conversation is over, and the map goes on to another. It stops
   * following the user's clicks, and whatever a tool still running would do to the map is dropped.
   */
  dispose(): void;
  /** Settles once nothing the session asked of the map is still changing it. */
  idle(): Promise<void>;
}

// --- reading a model's arguments ------------------------------------------

function record(args: unknown): Record<string, unknown> {
  return args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
}

/**
 * What a surface's user set for an input: values of a field (one for `is` and a place, a text for `contains` and
 * `startsWith`, several for `isAnyOf`), or a shape drawn and how far from it (null: the query's own distance).
 */
export type InputSet = { readonly values: readonly InputValue[] } | { readonly shape: DrawnShape | null; readonly distance?: number | null };

/** What a surface's user set for its queries' inputs, by name, null for nothing, which asks a query without it. */
export type UserInputs = ReadonlyMap<string, InputSet | null>;

/** A value an input's user may pick, with the Host's words for it (a code by what it means) and how many features hold it. */
export interface InputOption {
  readonly value: InputValue;
  readonly label: string;
  readonly count: number;
}

/** Values an input offers to pick at most: the most common, as a long list is a field to type in. */
export const MAX_OPTIONS = 100;

/** The most a typed text may be: words to look for, not a document. */
const MAX_TYPED_CHARACTERS = 200;
/** Values suggested for a typed text at most, and the least typed before any is. */
export const MAX_SUGGESTIONS = 8;
export const LEAST_SUGGESTED = 2;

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
function inputCondition(field: FieldInfo, operator: InputOperator, values: readonly InputValue[], unit?: TimeUnit, now = Date.now()): string {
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
function isoDay(moment: number): string {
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

/** One of `choices`, or undefined when not given. */
function optionalChoice<T extends string>(args: Record<string, unknown>, key: string, choices: readonly T[]): T | undefined {
  const value = optionalString(args, key)?.trim();
  if (value === undefined) return undefined;
  if (!(choices as readonly string[]).includes(value)) throw new Refusal(`"${key}" must be one of ${quoteList(choices)}; it was "${value}"`);
  return value as T;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Refusal(`"${key}" must be a string`);
  return value;
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = optionalString(args, key);
  if (value === undefined) throw new Refusal(`"${key}" is required`);
  return value;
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
  if (word === "SELECT") return "holds a subquery, which a service refuses: a total over the layer is a query of its own (statistics with no groupBy)";
  if (word === "GROUP BY") return "holds GROUP BY, which belongs in groupBy, with statistics";
  if (word === "ORDER BY") return "holds ORDER BY, which belongs in orderBy";
  if (word === "HAVING") return "holds HAVING, which a service refuses: a where clause keeps features before they are grouped; rank groups with orderBy and limit";
  if (word === "LIMIT") return "holds LIMIT, which belongs in limit";
  return undefined;
}

/** A where clause given as `key`, refused with what to do when it holds what a service will not take (`whereProblem`). */
function optionalWhere(args: Record<string, unknown>, key = "where"): string | undefined {
  const where = optionalString(args, key);
  const problem = where === undefined ? undefined : whereProblem(where);
  if (problem) throw new Refusal(`"${key}" ${problem}. It was: ${where}`);
  return where;
}

function optionalStrings(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) {
    throw new Refusal(`"${key}" must be an array of strings`);
  }
  return list.length > 0 ? list as string[] : undefined;
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new Refusal(`"${key}" must be true or false`);
  return value;
}

/** Object ids from a click arrive as whatever the data model held: numbers, or numeric strings. */
function objectIdsOf(args: Record<string, unknown>): number[] {
  const raw = args["objectIds"] ?? (args["objectId"] !== undefined ? [args["objectId"]] : undefined);
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const ids = list.map((value) => (typeof value === "string" && value.trim() !== "" ? Number(value) : value));
  if (ids.length === 0 || ids.some((id) => typeof id !== "number" || !Number.isInteger(id))) {
    throw new Refusal('"objectIds" must be a non-empty array of integer object ids (or "objectId", one of them);'
      + ` it was given ${JSON.stringify(raw ?? null)}`);
  }
  return ids as number[];
}

// --- formatting ------------------------------------------------------------

/** A date as a person reads it: the day, and the time only when there is one. */
export function formatDate(value: unknown): unknown {
  if (typeof value !== "number" || !Number.isFinite(value)) return value;
  const iso = new Date(value).toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

function quoteList(names: readonly string[]): string {
  return names.join(", ");
}

const STRING_LITERAL = "'(?:[^']|'')*'";
const EQUALS = new RegExp(`([A-Za-z_][\\w.]*)\\s*=\\s*(${STRING_LITERAL})`, "g");
const IN_LIST = new RegExp(`([A-Za-z_][\\w.]*)\\s+IN\\s*\\(((?:\\s*${STRING_LITERAL}\\s*,?)+)\\)`, "gi");
const NOT_EQUALS = new RegExp(`([A-Za-z_][\\w.]*)\\s*(?:<>|!=)\\s*(${STRING_LITERAL})`, "g");
const NOT_IN_LIST = new RegExp(`([A-Za-z_][\\w.]*)\\s+NOT\\s+IN\\s*\\(((?:\\s*${STRING_LITERAL}\\s*,?)+)\\)`, "gi");

/** The string values a where clause compares a field with, by `=` or `IN`: what a model types from memory. */
function stringComparisons(where: string): Map<string, string[]> {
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
function comparedValues(where: string): Map<string, { readonly value: string; readonly negated: boolean }[]> {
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

/** A field's compared values no feature of its layer holds, those it excluded among them, and the field's most common values. */
interface Unheld {
  readonly field: FieldInfo;
  readonly rows: readonly Row[];
  readonly missing: readonly string[];
  readonly excluded: readonly string[];
}

/** Other readings a question offers at most for each compared field, beside the values compared. */
const NEIGHBOURS = 5;

/** What a condition's comparisons have the user asked (`neighboursOf`), and the questions asked before that they rest on. */
interface Readings {
  readonly ask: readonly ReadingQuestion[];
  /** Each question's values found holding one compared, those its scope held none of too. */
  readonly found: ReadonlyMap<ReadingQuestion, ReadonlySet<string>>;
  readonly answered: readonly ReadingQuestion[];
}
const NO_READINGS: Readings = { ask: [], found: new Map(), answered: [] };

/** `part` in a regular expression, as itself. */
const escaped = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a value of a field is another reading of one compared: it holds the compared value as a whole word, case aside
 * ("Y X" beside "X"), and is not the same value. Never the other way: a value the compared one holds ("X" beside "X+") is
 * another category, not another reading of the same words.
 */
function holdsWord(value: string, compared: string): boolean {
  const part = compared.trim();
  return part !== "" && value.toLowerCase() !== compared.toLowerCase()
    && new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped(part)}(?:$|[^\\p{L}\\p{N}])`, "iu").test(value);
}

/** Whether a part of a where clause is only `field = '…'` or `field IN ('…', …)`. */
function comparesOnly(part: string, field: string): boolean {
  return new RegExp(`^${escaped(field)}\\s*(?:=\\s*${STRING_LITERAL}|IN\\s*\\((?:\\s*${STRING_LITERAL}\\s*,?)+\\))$`, "i").test(part.trim());
}

/**
 * A where clause's parts joined by a top-level AND, each without the
 * parentheses around it: `(A) AND (B AND C)` is A, B, C. A BETWEEN's AND and
 * anything in quotes or under an OR stay in their part.
 */
function conjuncts(where: string): string[] {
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
function sameClause(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Characters a sample row's cell shows; a longer value is cut there with "…", and its path holds it whole. */
export const SAMPLE_CELL_CHARACTERS = 200;
/** Characters a reply's sample rows take together: past it, fewer rows are shown, and the reply says so. */
export const SAMPLE_CHARACTERS = 4_000;
/** Characters a list of a field's values takes: past it, fewer values are named, never one cut, and the reply says how many. */
export const VALUES_CHARACTERS = 6_000;

/** A reply's sample of its rows, within `SAMPLE_CHARACTERS`: what it shows, and what it leaves out. */
function sampleOf(rows: readonly Row[]): string[] {
  const wanted = Math.min(rows.length, SAMPLE_ROWS);
  const lines: string[] = [];
  let used = 0;
  let cut = false;
  for (const row of rows.slice(0, wanted)) {
    let cells = false;
    const shown = Object.fromEntries(Object.entries(row).map(([column, value]) => {
      if (typeof value !== "string" || value.length <= SAMPLE_CELL_CHARACTERS) return [column, value];
      cells = true;
      return [column, `${value.slice(0, SAMPLE_CELL_CHARACTERS)}…`];
    }));
    const line = `  ${JSON.stringify(shown)}`;
    if (used + line.length > SAMPLE_CHARACTERS) break;
    lines.push(line);
    used += line.length + 1;
    cut ||= cells;
  }
  const head = lines.length === wanted ? `First ${wanted} row(s):`
    : lines.length === 0 ? "Its rows are too long to show here; bind their paths to show them."
    : `First ${lines.length} row(s), not ${wanted}, as its rows are long:`;
  return [head, ...lines, ...(cut ? [`A value longer than ${SAMPLE_CELL_CHARACTERS} characters is cut here at "…"; its path holds it whole.`] : [])];
}

/** How many of `texts`, in order, fit in `characters`, one per line; none is ever cut. */
function fitting(texts: readonly string[], characters: number): number {
  let used = 0;
  let count = 0;
  for (const text of texts) {
    if (used + text.length > characters) break;
    used += text.length + 1;
    count += 1;
  }
  return count;
}

/** `FIELD [ASC|DESC]`, split. The name is whatever precedes the direction, so `st_area(shape) DESC` is a name. */
function splitOrderTerm(term: string): { readonly name: string; readonly direction?: "ASC" | "DESC" } {
  const match = /^\s*(.*?)(?:\s+(ASC|DESC))?\s*$/i.exec(term)!;
  return { name: match[1]!, ...(match[2] ? { direction: match[2].toUpperCase() as "ASC" | "DESC" } : {}) };
}

/**
 * A term that is not one name — operators, parentheses, spaces — is a SQL
 * expression for the service to evaluate. A name may have dots.
 */
function isExpression(term: string): boolean {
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

/** Sorts rows the session assembled itself, which no service ordered. Missing values last. */
function sortRows(rows: readonly Row[], orderBy: readonly string[] | undefined): Row[] {
  if (!orderBy) return [...rows];
  const terms = orderBy.map(splitOrderTerm);
  return [...rows].sort((a, b) => {
    for (const { name, direction } of terms) {
      const x = a[name] as number | string | null | undefined;
      const y = b[name] as number | string | null | undefined;
      if (x === y) continue;
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      const order = x < y ? -1 : 1;
      return direction === "DESC" ? -order : order;
    }
    return 0;
  });
}

/** Runs one query per item, a few at a time, keeping the items' order. */
async function eachLimited<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await run(items[index]!);
    }
  }));
  return out;
}

// --- the session -----------------------------------------------------------

export interface MapSessionOptions {
  /** Layers the schema does not give whole (`SchemaIndex.describeFirst`): each is described before it is used. */
  readonly describeFirst?: readonly string[];
  /**
   * The map is someone else's to move, and what is asked is asked again later with nothing of this session (the builder
   * drafting a surface beside the Design view): queries neither select nor zoom, the user's clicks select nothing, actions
   * are refused, and only the tools `OFFERED_STILL` names are offered.
   */
  readonly still?: boolean;
  /**
   * A still session's own selection as it starts, which no click or tool changes and the map never draws: never given
   * to `port.select`. The Host's trial of a surface asked on the selection (`app-agent/surface-trial.ts`).
   */
  readonly selected?: readonly LayerSelection[];
  /**
   * Questions asked before this session, which its comparisons need not ask again: a still session making a surface whose
   * author chose a reading, or one an answer referenced from a conversation rests on.
   */
  readonly asked?: readonly ReadingQuestion[];
}

/** The tools that read a layer's fields through a where clause, a statistic or a column, and the layers they name. */
const USES_FIELDS: Partial<Record<MapToolName, (args: Record<string, unknown>) => unknown[]>> = {
  queryFeatures: (args) => [args["layer"], record(args["spatial"])["layer"], record(args["groupByArea"])["layer"]],
  setLayerFilter: (args) => [args["layer"], record(args["spatial"])["layer"]],
};

/** What a session may do to the map. */
type MapMoves = Pick<MapPort, "setFilter" | "setVisible" | "select" | "goTo" | "showPlace">;

/**
 * The map as a session moves it: once the session is let go (`stopped`), what it would still do is dropped, and what it
 * started is counted until it settles. What it asks is read under the names it asked by (`rowsAsAsked`).
 */
/** What the service was sent, by the error it failed with: a rejected query is reported with it (`refusals.ts`). */
const sentBy = new WeakMap<object, Record<string, unknown>>();

/** Whether two lists hold the same ids, in any order. */
function sameIds(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((id) => right.includes(id));
}

/**
 * Each open map's fields' most common values, read once for the life of the page, whichever conversation asks: across the
 * whole layer, so no filter, turn or conversation changes them.
 */
const VALUES_READ = new WeakMap<MapPort, Map<string, Promise<readonly Row[]>>>();

function stoppablePort(port: MapPort, stopped: () => boolean, moving: Set<Promise<unknown>>): MapPort {
  // A service failing for a moment is asked once more; what it refuses, or fails again, is the session's to say.
  const sending = <T>(sent: Record<string, unknown>, ask: () => Promise<T>): Promise<T> => askedTwiceIfTransient(ask).catch((error: unknown) => {
    if (error && typeof error === "object") sentBy.set(error, sent);
    throw error;
  });
  const track = (move: () => Promise<void>): Promise<void> => {
    if (stopped()) return Promise.resolve();
    const running = move().finally(() => moving.delete(running));
    moving.add(running);
    return running;
  };
  const moves: MapMoves = {
    setFilter: (layerId, filter) => track(() => port.setFilter(layerId, filter)),
    setVisible: (layerId, visible) => { if (!stopped()) port.setVisible(layerId, visible); },
    select: (selection) => track(() => port.select(selection)),
    goTo: (layerId, target) => track(() => port.goTo(layerId, target)),
    showPlace: (place) => track(() => port.showPlace(place)),
  };
  const asks: Pick<MapPort, "query" | "count"> = {
    // Every answer read under the names its query asked by, or refused where it cannot be: a column drawn blank says nothing.
    query: (layerId, query) => sending({ call: "query", layerId, ...query }, () => port.query(layerId, query)).then((rows) => {
      const read = rowsAsAsked(askedColumns(query, port.layers.find((layer) => layer.id === layerId)?.objectIdField), rows);
      if ("problem" in read) throw new Refusal(`layer "${layerId}" cannot be read as asked: ${read.problem}.`);
      return read.rows;
    }),
    count: (layerId, where, spatial) => sending({ call: "count", layerId, where, ...(spatial ? { spatial } : {}) }, () => port.count(layerId, where, spatial)),
  };
  const own: Record<string, unknown> = { ...moves, ...asks };
  return new Proxy(port, { get: (target, key) => (typeof key === "string" && key in own ? own[key] : Reflect.get(target, key)) });
}

export function createMapSession(given: MapPort, options: MapSessionOptions = {}): MapSession {
  let disposed = false;
  const moving = new Set<Promise<unknown>>();
  const port = stoppablePort(given, () => disposed, moving);
  const results = createResultStore();
  const describeFirst = new Set(options.describeFirst ?? []);
  if (options.selected && !options.still) throw new Error("Only a still session starts with a selection of its own: another's is the map's.");
  /** The map's selection now, so a turn can be told and a panel can mark it; a still session's own, as it started. */
  let selection: readonly LayerSelection[] = options.selected ?? [];
  const selectionListeners = new Set<() => void>();
  /** How the session said each filter's place when it set it; the port keeps only the condition. */
  const filterPlaces = new Map<string, string>();
  /** Each layer's filter's place in the Host's words (`Place.words`). */
  const filterPlaceWords = new Map<string, string>();
  /** Each layer's filter in words, as the model described it or the result or row it was set by. */
  const filterWords = new Map<string, string>();
  let referent: Referent | null = null;
  /** Places found in this conversation: kept in memory only, as an unstored geocode allows. */
  const places: FoundPlace[] = [];
  /** What each result was asked with, to ask it again. */
  const askedWith = new Map<string, Record<string, unknown>>();
  /**
   * The questions the user was asked in this conversation, each once (`neighboursOf`), with every value its comparison
   * found holding one compared, those its scope held none of too: what a later comparison would find again.
   */
  const questions = new Map<ReadingQuestion, ReadonlySet<string>>((options.asked ?? []).map((question) => [question, new Set([...question.compared, ...question.readings])]));

  /** The features of a layer the map's selection holds now. */
  function selectedOf(layerId: string): readonly number[] {
    return selection.find((entry) => entry.layerId === layerId)?.objectIds ?? [];
  }

  /** What a selection holds, as a reply says it: `3 feature(s) of "Crimes"`, or `nothing`. */
  function selectionText(held: readonly LayerSelection[]): string {
    if (held.length === 0) return "nothing";
    return held.map(({ layerId, objectIds }) => `${objectIds.length} feature(s) of "${port.layers.find((layer) => layer.id === layerId)?.title ?? layerId}"`).join(" and ");
  }

  /**
   * Changes the selection, the one there is, and says so to whoever follows it: these features of a layer replace it,
   * join it or leave it, or it is emptied. A layer would hold more than `MAX_SELECTED`, it is left as it was. Returns
   * what a reply says of it, with what it held before, so no one believes a selection is still there.
   */
  async function select(how: SelectHow, layerId?: string, objectIds: readonly number[] = [], from?: string): Promise<string> {
    const before = selection;
    if (how === "clear" && before.length === 0) return "Nothing was selected.";
    const own = before.find((entry) => entry.layerId === layerId)?.objectIds ?? [];
    const others = before.filter((entry) => entry.layerId !== layerId);
    const held = (ids: readonly number[]): LayerSelection[] => (layerId !== undefined && ids.length > 0 ? [{ layerId, objectIds: ids, ...(from ? { from } : {}) }] : []);
    const next = how === "clear" ? []
      : how === "replace" ? held(objectIds)
      : how === "add" ? [...others, ...held([...new Set([...own, ...objectIds])])]
      : [...others, ...held(own.filter((id) => !objectIds.includes(id)))];
    if (next.some((entry) => entry.objectIds.length > MAX_SELECTED)) {
      return `The selection was left as it was (${selectionText(before)}): it would hold more than ${MAX_SELECTED} features of a layer.`;
    }
    await port.select(next.map((entry) => ({ layerId: entry.layerId, objectIds: entry.objectIds })));
    selection = next;
    for (const listener of selectionListeners) listener();
    const was = before.length > 0 ? ` It held ${selectionText(before)} before.` : "";
    if (how === "clear") return `The selection was cleared; it held ${selectionText(before)}.`;
    if (how === "replace") return `They are now the selection.${was}`;
    return `The selection ${how === "add" ? "took them in" : "let them go"} and now holds ${selectionText(next)}.${was}`;
  }

  // A feature the user clicks on the map becomes the selection, as a row's zoom would make it; a click on nothing clears
  // it. A still session selects nothing: the map and its clicks are someone else's.
  const unfollowClicks = options.still ? () => undefined : port.onFeatureClick((hit) => {
    if (hit) void select("replace", hit.layerId, [hit.objectId], `clicked on the map: objectId ${hit.objectId}`).catch(() => undefined);
    else if (selection.length > 0) void select("clear").catch(() => undefined);
  });

  function placeNamed(id: string): FoundPlace {
    const found = places.find((entry) => entry.id === id.trim());
    if (!found) {
      throw new Refusal(`there is no place "${id}". ${places.length ? `Places found so far: ${quoteList(places.map((entry) => entry.id))}` : "Find one with findPlace first."}`);
    }
    return found;
  }

  function placeText(place: FoundPlace): string {
    return `${place.candidate.name} (place ${place.id})`;
  }

  function layerNamed(id: string): LayerInfo {
    const layer = port.layers.find((entry) => entry.id === id);
    if (!layer) {
      throw new Refusal(`there is no layer "${id}". Layers: ${port.layers.map((entry) => `"${entry.id}" (${entry.title})`).join(", ")}`);
    }
    return layer;
  }

  function fieldNamed(layer: LayerInfo, name: string): FieldInfo {
    const field = layer.fields.find((entry) => entry.name === name)
      // Field names are case-insensitive in the services this reads, and a
      // model that wrote `primary_ty` meant `Primary_Ty`.
      ?? layer.fields.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
    if (!field) {
      throw new Refusal(`layer "${layer.id}" has no field "${name}". Its fields: ${quoteList(layer.fields.map((entry) => entry.name))}`);
    }
    return field;
  }

  /**
   * A field, by name in any case — a name a field has is a field, whatever its
   * characters (`st_area(shape)`) — or else an expression, which the service
   * evaluates and the session cannot check. Every layer evaluates them: a map
   * whose layers do not is stopped when it opens (`baseline.ts`).
   */
  function fieldOrExpression(layer: LayerInfo, term: string): string {
    const known = layer.fields.find((entry) => entry.name.toLowerCase() === term.toLowerCase());
    if (known || !isExpression(term)) return (known ?? fieldNamed(layer, term)).name;
    return decimalDivision(term.trim());
  }

  /**
   * A feature query's `outFields`: fields, and `<expression> AS <name>` for a
   * column the service calculates, where the layer says its service can.
   */
  function outFieldsOf(layer: LayerInfo, names: readonly string[]): { fields: string[]; calculated: Calculated[] } {
    const fields: string[] = [];
    const calculated: Calculated[] = [];
    for (const name of names) {
      const known = layer.fields.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
      if (known || !isExpression(name)) {
        fields.push((known ?? fieldNamed(layer, name)).name);
        continue;
      }
      if (!layer.outFieldExpressions) {
        throw new Refusal(`layer "${layer.id}" does not return calculated columns, so outFields takes fields: ${quoteList(layer.fields.map((entry) => entry.name))}.`
          + ` For a value per feature, make it a statistic over the expression, grouped by ${layer.objectIdField} and the fields to show.`);
      }
      const match = /^(.*\S)\s+AS\s+([A-Za-z_]\w*)$/is.exec(name.trim());
      if (!match) throw new Refusal(`outFields "${name}" is an expression; name its column: "<expression> AS <name>"`);
      const as = match[2]!;
      if (layer.fields.some((entry) => entry.name.toLowerCase() === as.toLowerCase()) || calculated.some((entry) => entry.as === as)) {
        throw new Refusal(`a calculated column is named "${as}", which another column has; name it otherwise`);
      }
      calculated.push({ expression: decimalDivision(match[1]!), as });
    }
    return { fields, calculated };
  }

  /**
   * A statistics query's groups: fields, and a part of a date field — its year,
   * month, day or hour — which the service calculates (`EXTRACT`, standardized
   * SQL) and the result names `<field>_<part>`. Grouping by a period is what a
   * model would otherwise do by hand, a statistic per period.
   */
  function groupsOf(layer: LayerInfo, value: unknown): { names: string[]; calculated: Calculated[]; words: string[] } | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length === 0) throw new Refusal('"groupBy" is a list of fields, or of { field, part } for a date field\'s period');
    const names: string[] = [];
    const calculated: Calculated[] = [];
    /** Each group in a person's words: its field's label, or a date field's period of it. */
    const words: string[] = [];
    for (const entry of value) {
      if (typeof entry === "string") {
        const field = fieldNamed(layer, entry);
        names.push(field.name);
        words.push(fieldLabel(field));
        continue;
      }
      const { field: name, part } = (entry ?? {}) as { field?: unknown; part?: unknown };
      if (typeof name !== "string") throw new Refusal('a groupBy entry is a field, or { field, part } for a date field\'s period');
      const field = fieldNamed(layer, name);
      if (field.type !== "date") throw new Refusal(`groupBy part takes a date field; "${field.name}" is not one. Date fields: ${quoteList(layer.fields.filter((each) => each.type === "date").map((each) => each.name))}`);
      if (typeof part !== "string" || !(DATE_PARTS as readonly string[]).includes(part)) {
        throw new Refusal(`groupBy part ${JSON.stringify(part)} is not one of ${quoteList(DATE_PARTS)}`);
      }
      const as = `${field.name}_${part}`;
      if (layer.fields.some((each) => each.name.toLowerCase() === as.toLowerCase()) || calculated.some((each) => each.as === as)) {
        throw new Refusal(`a group would be named "${as}", which another column has`);
      }
      calculated.push({ expression: `EXTRACT(${part.toUpperCase()} FROM ${field.name})`, as });
      names.push(as);
      words.push(`${part} of ${fieldLabel(field)}`);
    }
    return { names, calculated, words };
  }

  /**
   * `FIELD [ASC|DESC]`. A statistics query's rows carry only its columns, so it
   * orders by one of them; a feature query orders by a field, a calculated
   * column or an expression.
   */
  function orderTerm(layer: LayerInfo, term: string, columns: readonly string[] | undefined, calculated: readonly Calculated[] = []): string {
    const { name: asked, direction } = splitOrderTerm(term);
    let name: string;
    if (columns) {
      const column = columns.find((entry) => entry.toLowerCase() === asked.toLowerCase());
      if (!column) {
        throw new Refusal(`a statistics result orders by one of its columns: ${quoteList(columns)}. To rank by a calculated value, make it a statistic,`
          + " or an arcade column for a value between statistics.");
      }
      name = column;
    } else {
      name = calculated.find((entry) => entry.as.toLowerCase() === asked.toLowerCase())?.as ?? fieldOrExpression(layer, asked);
    }
    return direction ? `${name} ${direction}` : name;
  }

  /** A group in its values, as a person reads it: `TX`, `2015 · ROBBERY`, a date as a date, none as "no value". */
  function groupLabel(layer: LayerInfo, group: Row, fields: readonly string[]): string {
    return fields.map((column) => {
      const value = group[column];
      if (value === null || value === undefined) return "no value";
      const date = typeof value === "number" && layer.fields.some((field) => field.name === column && field.type === "date");
      return String(date ? formatDate(value) : value);
    }).join(" · ");
  }

  /** A comparison that selects one group's features: `st = 'TX'`, `Year = 2015`, `Zone IS NULL`. */
  function groupClause(layer: LayerInfo, group: Row, fields: readonly string[], calculated: readonly Calculated[] = []): string {
    return fields.map((column) => {
      const value = group[column];
      const name = calculated.find((entry) => entry.as === column)?.expression ?? column;
      if (value === null || value === undefined) return `${name} IS NULL`;
      if (typeof value === "number" && layer.fields.some((field) => field.name === name && field.type === "date")) {
        return `${name} = TIMESTAMP '${new Date(value).toISOString().slice(0, 19).replace("T", " ")}'`;
      }
      if (typeof value === "number") return `${name} = ${value}`;
      if (typeof value === "string") return `${name} = '${value.replace(/'/g, "''")}'`;
      throw new Refusal(`a group of ${name} on layer "${layer.id}" has a value that cannot be written in a where clause`);
    }).join(" AND ");
  }

  /**
   * The shape a query is restricted by, named by the model as features — of a
   * layer, of an earlier result, the map's selection, or the view — and counted
   * before it is used, so an empty or oversized source is refused with what to
   * do instead. `noneSelected`: a selection with nothing in it is a source that
   * matches nothing rather than a refusal, for a query that follows the selection.
   * `drawn`: the shape a user drew, for a query naming it (`inputsOf`).
   */
  async function spatialOf(value: unknown, noneSelected = false, drawn?: DrawnShape): Promise<Place | undefined> {
    if (value === undefined || value === null) return undefined;
    const spec = record(value);
    const given = ["layer", "result", "ref", "selection", "view", "place", "drawn"].filter((key) => spec[key] !== undefined && spec[key] !== null && spec[key] !== false);
    if (given.length !== 1) {
      throw new Refusal('"spatial" needs exactly one source: "layer" (with "where" choosing which of its features),'
        + ' "result" (the id of an earlier feature result), "ref" (a statistics row: the features it counted),'
        + ' "selection" (a layer id: its features selected on the map), "place" (a place findPlace found, with a distance), or "view": true');
    }
    const relation = (optionalString(spec, "relation") ?? "intersects") as SpatialRelation;
    if (!SPATIAL_RELATIONS.includes(relation)) throw new Refusal(`spatial.relation must be one of ${quoteList(SPATIAL_RELATIONS)}`);
    let distance: SpatialCondition["distance"];
    if (spec["distance"] !== undefined && spec["distance"] !== null) {
      const amount = spec["distance"];
      const units = spec["units"];
      if (typeof amount !== "number" || !(amount > 0)) throw new Refusal("spatial.distance must be a positive number");
      if (typeof units !== "string" || !DISTANCE_UNITS.includes(units as DistanceUnit)) {
        throw new Refusal(`spatial.distance needs "units", one of ${quoteList(DISTANCE_UNITS)}`);
      }
      if (relation !== "intersects") throw new Refusal('spatial.distance means "within that distance of the source"; use it with relation "intersects"');
      distance = { value: amount, units: units as DistanceUnit };
    }

    let source: GeometrySource;
    let what: string;
    let words: string;
    let chosen: Place["selection"];
    if (given[0] === "layer" || given[0] === "ref") {
      // A row stands for the features it counted: a condition on its layer, as a layer and where would be.
      const row = given[0] === "ref" ? handleOf({ ref: requiredString(spec, "ref") }, "spatial.ref") : undefined;
      if (row?.condition.spatial) {
        throw new Refusal(`${row.from} counted only features ${row.place ?? "in a place"}, so its shape is not one condition;`
          + ` use spatial { layer: "${row.layer.id}", where } with that row's condition instead`);
      }
      const sourceLayer = row?.layer ?? layerNamed(requiredString(spec, "layer"));
      const where = row?.condition.where ?? (optionalWhere(spec)?.trim() || "1=1");
      let matched: number;
      try {
        matched = await port.count(sourceLayer.id, where);
      } catch (error) {
        throw new Refusal(`spatial.where failed on layer "${sourceLayer.id}": ${error instanceof Error ? error.message : String(error)}`);
      }
      if (matched === 0) {
        throw new Refusal(`no feature of layer "${sourceLayer.id}" matches ${row ? `${row.from} now` : `spatial.where ${where}. Check the values with getFieldValues.`}`);
      }
      if (matched > MAX_SPATIAL_SOURCE) {
        throw new Refusal(`${row ? `${row.from} counted` : "spatial.where matches"} ${matched} features of layer "${sourceLayer.id}"; a source can`
          + ` combine at most ${MAX_SPATIAL_SOURCE}. Narrow it.`);
      }
      source = { layerId: sourceLayer.id, where };
      what = `${matched} feature${matched === 1 ? "" : "s"} of "${sourceLayer.title}" ${row ? `that ${row.from} counted` : `where ${where}`}`;
      const which = whereWords(where, sourceLayer);
      words = `${matched} feature${matched === 1 ? "" : "s"} of “${sourceLayer.title}”${which ? ` where ${which.replace(/^where /, "")}` : ""}`;
    } else if (given[0] === "result") {
      const id = requiredString(spec, "result");
      const result = results.get(id);
      const featureResults = results.list().filter((entry) => entry.kind === "features").map((entry) => entry.id);
      if (!result || result.kind !== "features") {
        throw new Refusal(`"${id}" is not a feature result. Feature results so far: ${featureResults.length ? quoteList(featureResults) : "none"}`);
      }
      const ids = result.rows.map((row) => row["objectId"]).filter((objectId): objectId is number => typeof objectId === "number");
      if (ids.length === 0) {
        // Asked on a selection that held nothing, it has no shape now and would have one once something is selected.
        throw new Refusal(`result ${id} has no features to take a shape from${result.selection?.objectIds.length === 0
          ? `: it was asked on the selection, and nothing was selected. For what is near what the user selects, give spatial { selection: "${result.selection.layerId}" }, which follows the selection`
          : ""}`);
      }
      source = { layerId: result.layerId, objectIds: ids };
      what = `the ${ids.length} feature${ids.length === 1 ? "" : "s"} of result ${id} (${result.description})`;
      words = `the ${ids.length} feature${ids.length === 1 ? "" : "s"} of “${layerNamed(result.layerId).title}” an earlier answer found`;
    } else if (given[0] === "place") {
      const place = placeNamed(requiredString(spec, "place"));
      // A geocoder gives a point and an extent to show it in, not a boundary:
      // "in <city>" by that extent would quietly count the wrong features.
      if (!distance) {
        throw new Refusal(`${placeText(place)} is a point the geocoder found, not a boundary. For features near it, give a`
          + " distance and units; for features in an area, use a layer whose features are that area: spatial { layer, where }.");
      }
      source = { point: place.candidate.point };
      what = placeText(place);
      words = place.candidate.name;
    } else if (given[0] === "drawn") {
      if (!drawn) throw new Refusal('a shape a panel\'s user draws is an input, for queryFeatures alone: inputs: { <name>: { spatial: { drawn: true } } }, with Draw(name) and Run in the panel');
      source = { drawn };
      what = drawnText(drawn);
      words = what;
    } else if (given[0] === "selection") {
      const sourceLayer = layerNamed(requiredString(spec, "selection"));
      const ids = selectedOf(sourceLayer.id);
      if (ids.length === 0 && !noneSelected) {
        throw new Refusal(`no feature of layer "${sourceLayer.id}" is selected on the map now (${selectionText(selection)} is)`);
      }
      source = { layerId: sourceLayer.id, objectIds: ids };
      what = `the ${ids.length} feature${ids.length === 1 ? "" : "s"} of "${sourceLayer.title}" selected on the map`;
      words = `the ${ids.length} selected feature${ids.length === 1 ? "" : "s"} of “${sourceLayer.title}”`;
      chosen = { layerId: sourceLayer.id, objectIds: ids };
    } else {
      source = { extent: port.viewExtent() };
      what = "the map view as it was then";
      words = "the map's view as it was then";
    }
    return {
      condition: { source, relation, ...(distance ? { distance } : {}) },
      text: distance ? `within ${distance.value} ${distance.units} of ${what}` : `${RELATION_TEXT[relation]} ${what}`,
      words: distance ? `within ${distance.value} ${distance.units} of ${words}` : `${RELATION_TEXT[relation]} ${words}`,
      ...(chosen ? { selection: chosen } : {}),
    };
  }

  /** "The top N of each group": one query where the service answers it (`LayerInfo.topFeatures`), else the session asks each group. */
  function topOf(layer: LayerInfo, value: unknown): { groupBy: string[]; count: number } | undefined {
    if (value === undefined || value === null) return undefined;
    const spec = record(value);
    const groupBy = optionalStrings(spec, "groupBy")?.map((name) => fieldNamed(layer, name));
    if (!groupBy) throw new Refusal('"top" needs "groupBy": the fields whose values make the groups');
    const date = groupBy.find((field) => field.type === "date");
    if (date) throw new Refusal(`"top" cannot group by the date field ${date.name}; group by a field holding the year, or query each period`);
    const count = spec["count"] ?? 1;
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1) throw new Refusal("top.count must be a positive integer");
    return { groupBy: groupBy.map((field) => field.name), count };
  }

  /** "Per area": one row per feature of a layer, aggregating what intersects it. */
  async function areasOf(value: unknown): Promise<{ layer: LayerInfo; where: string; labelField: string; rows: readonly Row[] } | undefined> {
    if (value === undefined || value === null) return undefined;
    const spec = record(value);
    const areaLayer = layerNamed(requiredString(spec, "layer"));
    const labelField = fieldNamed(areaLayer, requiredString(spec, "labelField")).name;
    const where = optionalWhere(spec)?.trim() || "1=1";
    let matched: number;
    try {
      matched = await port.count(areaLayer.id, where);
    } catch (error) {
      throw new Refusal(`groupByArea.where failed on layer "${areaLayer.id}": ${error instanceof Error ? error.message : String(error)}`);
    }
    if (matched === 0) throw new Refusal(`no feature of layer "${areaLayer.id}" matches groupByArea.where ${where}`);
    if (matched > MAX_AREAS) {
      throw new Refusal(`groupByArea would make ${matched} groups; at most ${MAX_AREAS}. Narrow them with groupByArea.where.`);
    }
    const rows = await port.query(areaLayer.id, { where, outFields: [labelField], orderBy: [labelField], num: MAX_AREAS });
    return { layer: areaLayer, where, labelField, rows };
  }

  function statisticsOf(layer: LayerInfo, value: unknown): StatisticSpec[] | undefined {
    if (value === undefined || value === null) return undefined;
    if (!Array.isArray(value) || value.length === 0) throw new Refusal('"statistics" must be a non-empty array of { type, field, as }');
    return value.map((entry, index) => {
      const item = record(entry);
      const type = item["type"];
      if (typeof type !== "string" || !STATISTIC_TYPES.includes(type as StatisticType)) {
        throw new Refusal(`statistics[${index}].type must be one of ${quoteList(STATISTIC_TYPES)}`);
      }
      const field = typeof item["field"] === "string" ? fieldOrExpression(layer, item["field"]) : layer.objectIdField;
      const named = typeof item["as"] === "string" && /^[A-Za-z_]\w*$/.test(item["as"]);
      if (!named && isExpression(field)) throw new Refusal(`statistics[${index}] is over an expression; name its column with "as"`);
      const as = named ? item["as"] as string : `${type}_${field}`;
      return { type: type as StatisticType, field: type === "avg" && isExpression(field) ? decimalAverage(field) : field, as };
    });
  }

  /** A filter as a reply says it: its where clause, and its place when it has one. */
  function filterText(layerId: string, filter: Condition): string {
    return conditionText(filter, filterPlaces.get(layerId));
  }

  /**
   * The layer's filter and the asked-for condition, together. A filter with a
   * place and a query with another would need the two shapes intersected,
   * which nothing does yet, so that is refused rather than half-applied.
   */
  function within(layerId: string, asked: string | undefined, place: Place | undefined): { where: string; place?: Place } {
    const filter = port.filterOf(layerId);
    const where = asked?.trim() || "1=1";
    if (!filter) return { where, ...(place ? { place } : {}) };
    if (filter.spatial && place) {
      throw new Refusal(`the layer's filter already keeps only features ${filterPlaces.get(layerId) ?? "in a place"}, and a query inside`
        + " it cannot add a second place. Use ignoreFilter, or clear the filter first.");
    }
    const merged = where === "1=1" ? filter.where : filter.where === "1=1" ? where : `(${filter.where}) AND (${where})`;
    const kept = place ?? (filter.spatial ? { condition: filter.spatial, text: filterPlaces.get(layerId) ?? "in the filter's place", words: filterPlaceWords.get(layerId) ?? "in the filter's place" } : undefined);
    return { where: merged, ...(kept ? { place: kept } : {}) };
  }

  function and(left: string, right: string): string {
    return left === "1=1" ? right : right === "1=1" ? left : `(${left}) AND (${right})`;
  }

  /**
   * The features of an earlier result or row, and the asked-for condition,
   * together. The base already holds whatever filter the layer had when it
   * was made, so the layer's filter now does not apply. A base with a place
   * and a query with another would need two shapes intersected, which is
   * refused as it is for a filter.
   */
  function onBase(base: Target, asked: string | undefined, place: Place | undefined): { where: string; place?: Place } {
    const where = and(base.condition.where, asked?.trim() || "1=1");
    if (base.condition.spatial && place) {
      throw new Refusal(`${base.from} already keeps only features ${base.place ?? "in a place"}, and a query within it cannot add`
        + " a second place. Drop base, or drop spatial.");
    }
    const kept = place ?? (base.condition.spatial ? { condition: base.condition.spatial, text: base.place ?? `in the place of ${base.from}` } : undefined);
    return { where, ...(kept ? { place: kept } : {}) };
  }

  function placed(where: string, place: { readonly condition: SpatialCondition } | undefined): Condition {
    return { where, ...(place ? { spatial: place.condition } : {}) };
  }

  /** A condition as a reply says it. */
  function conditionText(condition: Condition, place: string | undefined): string {
    return condition.spatial ? `${condition.where}, and only features ${place ?? "in a place"}` : condition.where;
  }

  /** Formats date columns, and gives a feature row the id a click carries. */
  function present(layer: LayerInfo, rows: readonly Row[], dateColumns: ReadonlySet<string>, features: boolean): Row[] {
    return rows.map((row) => {
      const out: Record<string, unknown> = {};
      if (features) out["objectId"] = row[layer.objectIdField];
      for (const [key, value] of Object.entries(row)) {
        if (features && key === layer.objectIdField) continue;
        out[key] = dateColumns.has(key) ? formatDate(value) : value;
      }
      return out;
    });
  }

  /**
   * The conditions of earlier questions a query keeps: what its base and
   * spatial source name, and kept themselves, and the parts of its where
   * clause an earlier question's where clause already had. A result the app
   * opened is no one's question: named by handle it is still kept, as the
   * app's; retyped, its where clause is never the source. A change's query
   * (`replacing`) names only its surface's own data, and what it shares
   * with the query it replaces is the surface's own: kept from that query's
   * question if it was one, never matched to another.
   */
  function keptFrom(earlier: Earlier, args: Record<string, unknown>, asked: string | undefined, handle: string | undefined, replacing?: Replacing): KeptCondition[] {
    const kept: KeptCondition[] = [];
    const named = (handle: string) => {
      const result = results.get(resultOf(handle));
      if (!result) return;
      if (earlier.results.has(result.id) && !(replacing && result.opened)) {
        kept.push({ from: handle, description: result.description, ...(result.opened ? { opened: true as const } : {}) });
      }
      kept.push(...result.kept ?? []);
    };
    if (handle) named(handle);
    const spatial = record(args["spatial"]);
    if (typeof spatial["result"] === "string") named(spatial["result"].trim());
    if (typeof spatial["ref"] === "string") named(spatial["ref"].trim());
    const place = typeof spatial["place"] === "string" ? places.find((entry) => entry.id === (spatial["place"] as string).trim()) : undefined;
    if (place && earlier.places.has(place.id)) kept.push({ from: place.id, description: place.candidate.name });
    const before = results.list().filter((result) => earlier.results.has(result.id) && !result.opened && !kept.some((entry) => resultOf(entry.from) === result.id)).reverse();
    const own = replacing ? conjuncts(replacing.where ?? "1=1").map(sameClause) : [];
    const replaced = replacing?.result ? results.get(replacing.result) : undefined;
    for (const part of conjuncts(asked ?? "1=1")) {
      if (own.includes(sameClause(part))) {
        if (replaced && earlier.results.has(replaced.id) && !replaced.opened) kept.push({ from: replaced.id, description: replaced.description, where: part });
        continue;
      }
      const source = before.find((result) => conjuncts(result.condition.where).some((clause) => sameClause(clause) === sameClause(part)));
      if (source) kept.push({ from: source.id, description: source.description, where: part });
    }
    return kept.filter((entry, index) => kept.findIndex((other) => other.from === entry.from && other.where === entry.where) === index);
  }

  function keptText(kept: readonly KeptCondition[], what: "query" | "filter"): string[] {
    return kept.length === 0 ? [] : [`It keeps what earlier questions asked for — ${kept.map((entry) => `${entry.from} (${entry.description}${entry.opened ? ", which the app showed" : ""})${entry.where ? `: ${entry.where}` : ""}`).join("; ")}.`
      + ` The user is shown this under the answer. If the question did not ask for it, ${what === "query" ? "query" : "set the filter"} again without it.`];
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
    /** The values picked it starts at, to be held where it is asked: of the query's own layer (`own`), or another's as a place. */
    const starts: { readonly name: string; readonly layer: LayerInfo; readonly field: FieldInfo; readonly values: readonly InputValue[]; readonly own: boolean }[] = [];
    if (value === undefined || value === null) return { inputs, where, place, placing, starts };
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
        place = await spatialOf({ layer: sourceLayer.id, where: inputCondition(field, "is", values), relation, ...(own ? { distance: own.value, units: own.units } : {}) });
      }
    }
    return { inputs, where, place, placing, starts };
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

  /**
   * The values of `field` within `where` (and a place), each with how many features hold it: at most `MAX_OPTIONS`, the
   * most common, in order of their words, a code by what it means.
   */
  async function optionsIn(layer: LayerInfo, field: FieldInfo, where: string, spatial?: SpatialCondition): Promise<InputOption[]> {
    const rows = await port.query(layer.id, {
      where: and(where, `${field.name} IS NOT NULL`),
      outFields: [field.name],
      groupBy: [field.name],
      statistics: [{ type: "count", field: layer.objectIdField, as: "count" }],
      orderBy: ["count DESC", `${field.name} ASC`],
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

  /** What a user set for an input as a result ran with it, to ask it again so; null for nothing. */
  function setOf(input: ResultInput): InputSet | null {
    if (input.form !== "drawn") return input.values ? { values: input.values } : null;
    return input.shape || input.distance ? { shape: input.shape ?? null, distance: input.distance?.value ?? null } : null;
  }

  /** A shape a user drew, as a reply words a place: "the shape a user drew (rectangle about 9.8 km across)". */
  function drawnText(shape: DrawnShape): string {
    return `the shape a user drew (${shapeWords(shape)})`;
  }

  /** How a reply says a user sets an input's value, by its editor. */
  const EDITOR_WORDS: Record<InputEditor, string> = {
    pick: "picks", picks: "picks several of", text: "types", number: "types as a number", numbers: "types from and to, as numbers",
    date: "picks as a day", dates: "picks from and to, as days", count: "types as how many",
  };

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

  /**
   * `again`: the result this asks again, keeping what it kept and what its user set for its inputs, unless `given` sets
   * others; `still`: the map is left alone, as it is by `again`.
   */
  async function query(
    called: Record<string, unknown>, hooks: MapSessionHooks, earlier: Earlier, again?: MapResult, still = !!again, given: UserInputs = new Map(),
  ): Promise<Outcome> {
    const layer = layerNamed(requiredString(called, "layer"));
    if (called["typed"] !== undefined) throw new Refusal(`"typed" is gone: a text a user types is an input, inputs: { <name>: { field, operator: "contains" } }, with AttributeInput(name)`);
    // What its user set, as it ran unless set again.
    const inputs = await inputsOf(called["inputs"], layer, new Map([...(again?.inputs ?? []).map((input) => [input.name, setOf(input)] as const), ...given]));
    const args = called;
    if (inputs.placing && args["spatial"] !== undefined) {
      throw new Refusal(`inputs.${inputs.placing} is the query's place, so it names no spatial: a query is asked within one place`);
    }
    if (inputs.placing && args["groupByArea"] !== undefined) throw new Refusal('"groupByArea" already restricts each row to its area; it cannot be combined with a place input');
    if (record(args["spatial"])["drawn"] !== undefined) {
      throw new Refusal('a shape a user draws is an input: inputs: { <name>: { spatial: { drawn: true } } }, with Draw(name) and Run, not spatial.drawn');
    }
    const description = requiredString(args, "description");
    const own = optionalWhere(args);
    const asked = inputs.where.length > 0 ? inputs.where.reduce(and, own?.trim() || "1=1") : own;
    const statistics = statisticsOf(layer, args["statistics"]);
    const groups = groupsOf(layer, args["groupBy"]);
    const groupBy = groups?.names;
    if (groupBy && !statistics) throw new Refusal('"groupBy" needs "statistics" — to count per group, use statistics: [{ type: "count", as: "count" }]');
    const top = topOf(layer, args["top"]);
    if (top && statistics) throw new Refusal('"top" lists features; it cannot be combined with "statistics". For the largest value per group alone, use statistics with groupBy.');
    if (args["groupByArea"] && !statistics) throw new Refusal('"groupByArea" needs "statistics" — to count per area, use statistics: [{ type: "count", as: "count" }]');
    if (args["groupByArea"] && args["spatial"]) throw new Refusal('"groupByArea" already restricts each row to its area; it cannot be combined with "spatial"');
    const baseName = optionalString(args, "base");
    const base = baseName === undefined ? undefined : handleOf(baseName.includes("/") ? { ref: baseName } : { result: baseName }, "base");
    if (base && base.layer.id !== layer.id) throw new Refusal(`base ${base.from} is on layer "${base.layer.id}", not "${layer.id}"`);
    const ignoreFilter = !base && (optionalBoolean(args, "ignoreFilter") ?? false);
    const filter = base ? null : port.filterOf(layer.id);
    const onSelection = optionalBoolean(args, "selection") ?? false;
    // A model's own clause, never what a panel's user chose or typed, nor one the app asks again with no model.
    if (!still) await refuseUnheld(layer, own, "query");
    if (!still) await refuseUnheldStarts(inputs.starts, own, !base && !ignoreFilter);
    const askedPlace = inputs.placing ? inputs.place : await spatialOf(args["spatial"], true);
    if (onSelection && askedPlace?.selection) throw new Refusal('give "selection" or spatial "selection", not both');
    const scope = base
      ? onBase(base, asked, askedPlace)
      : ignoreFilter ? { where: asked?.trim() || "1=1", ...(askedPlace ? { place: askedPlace } : {}) } : within(layer.id, asked, askedPlace);
    // On the selection, what it holds now; holding nothing, the query matches nothing, so it follows the selection still.
    const ranOn = onSelection ? { layerId: layer.id, objectIds: selectedOf(layer.id) } : askedPlace?.selection;
    const none = ranOn !== undefined && ranOn.objectIds.length === 0;
    const where = none ? "1=0" : onSelection ? and(scope.where, `${layer.objectIdField} IN (${ranOn!.objectIds.join(", ")})`) : scope.where;
    const spatial = none ? undefined : scope.place;
    if (args["groupByArea"] && spatial) {
      throw new Refusal(`"groupByArea" restricts each row to its area, and ${base ? `base ${base.from}` : "the layer's filter"} already keeps a place`
        + ` (${spatial.text}); ${base ? "drop base" : "use ignoreFilter, or clear the filter first"}`);
    }
    const areas = await areasOf(args["groupByArea"]);
    const columns = statistics && [...(areas ? [areas.labelField] : []), ...(groupBy ?? []), ...statistics.map((stat) => stat.as)];
    if (areas && statistics?.some((stat) => stat.as === areas.labelField)) {
      throw new Refusal(`a statistic is named "${areas.labelField}", which is groupByArea's label column; name it otherwise`);
    }
    const features = !statistics;
    if (features && args["arcade"] !== undefined) {
      throw new Refusal('"arcade" works out a value from each row of a statistics result, between its columns; a value per feature is the'
        + " service's: an outFields expression where the schema allows one, else a statistic over the expression");
    }
    const arcadeAsked = features ? undefined : await arcadeColumnsOf(args["arcade"], columns!, port.compileArcade);
    if (arcadeAsked && "problems" in arcadeAsked) throw new Refusal(arcadeAsked.problems.join("; "));
    const arcade = arcadeAsked?.columns ?? [];
    const rowColumns = columns && [...columns, ...arcade.map((column) => column.as)];
    // The id travels as every row's `objectId`; asked for again it would be a
    // second column holding the same value, and a duplicate field in a query.
    const askedOut = features ? optionalStrings(args, "outFields") : undefined;
    const { fields: askedFields, calculated } = askedOut ? outFieldsOf(layer, askedOut) : { fields: undefined, calculated: groups?.calculated ?? [] };
    const orderBy = optionalStrings(args, "orderBy")?.map((term) => orderTerm(layer, term, rowColumns, calculated));
    // An order by an Arcade column is the session's: the service is asked for every group, which are then ordered and cut.
    const arcadeOrder = arcade.length > 0 && groupBy !== undefined && !!orderBy?.some((term) => arcade.some((column) => column.as === splitOrderTerm(term).name));
    if (top && !orderBy) throw new Refusal('"top" needs "orderBy": what ranks the features within each group, e.g. ["<field> DESC"]');
    // What runs on the selection never changes it: it would be asked again on its own change.
    const selecting = still || options.still || ranOn ? "none" : optionalChoice(args, "select", SELECT_FOUND) ?? "replace";
    const zoom = !still && !options.still && (optionalBoolean(args, "zoom") ?? true);
    const limitValue = args["limit"];
    if (limitValue !== undefined && (typeof limitValue !== "number" || !Number.isInteger(limitValue) || limitValue < 1)) {
      throw new Refusal('"limit" must be a positive integer');
    }
    const limit = Math.min(typeof limitValue === "number" ? limitValue : MAX_RESULT_ROWS, MAX_RESULT_ROWS);
    const filtered = !ignoreFilter && filter !== null;

    const outFields = features
      ? [...new Set([...(askedFields?.filter((name) => name !== layer.objectIdField) ?? layer.fields.filter((field) => field.type !== "oid").map((field) => field.name)), ...(top?.groupBy ?? [])])]
      : [...(groupBy ?? [])].filter((name) => !calculated.some((entry) => entry.as === name));
    const withCalculated = calculated.length > 0 ? { calculated } : {};
    const dateFields = new Set(layer.fields.filter((field) => field.type === "date").map((field) => field.name));
    const dateColumns = new Set([
      ...outFields.filter((name) => dateFields.has(name)),
      ...(statistics ?? []).filter((stat) => dateFields.has(stat.field) && (stat.type === "min" || stat.type === "max")).map((stat) => stat.as),
    ]);
    // What types a row for its Arcade columns: the fields its groups hold, and a date field's least or greatest as a date;
    // a statistic's column of another name is as it is, whatever field shares its name.
    const arcadeFields: readonly FieldInfo[] = arcade.length === 0 ? [] : [
      ...layer.fields.filter((field) => outFields.includes(field.name) && !statistics!.some((stat) => stat.as === field.name)),
      ...statistics!.filter((stat) => dateColumns.has(stat.as)).map((stat): FieldInfo => {
        const dateKind = layer.fields.find((field) => field.name === stat.field)?.dateKind;
        return { name: stat.as, type: "date", ...(dateKind ? { dateKind } : {}) };
      }),
    ];

    // A statistic over the whole selection is one row, and a hosted service
    // refuses it outright ("Unable to perform query") when it also carries a
    // record count — which is what "how many are there in total" looked like.
    const oneRow = statistics !== undefined && groupBy === undefined;
    const statisticsQuery = (condition: SpatialCondition | undefined): PortQuery => ({
      where,
      outFields,
      ...(groupBy ? { groupBy, num: limit } : {}),
      ...withCalculated,
      ...(statistics ? { statistics } : {}),
      ...(condition ? { spatial: condition } : {}),
    });

    // Other readings of what it compared, in its own scope, asked alongside it so a query with none waits for nothing; never
    // on an empty selection, nor when the app asks it again with no model (a refresh, Run, a choice, a saved surface opened),
    // which asks no one and keeps the reading it was made with. A still session's query is still a model's question: its
    // author is asked instead. Only its own clause: an input's initial is a value its user sees picked, and may pick another.
    const neighbouring = none || still ? Promise.resolve(NO_READINGS) : neighboursOf(layer, own, where, spatial?.condition, groupBy).catch(() => NO_READINGS);

    /** Rows with their Arcade columns: one the model asked that cannot be worked out is refused; asked again, it is blank. */
    const worked = (found: readonly Row[]): Row[] => {
      if (arcade.length === 0) return [...found];
      const done = withArcadeColumns(found, arcade, formatDate, arcadeFields);
      if (done.problems.length > 0 && !still) throw new Refusal(`${done.problems.join("; ")}. Each row's columns: ${quoteList(columns!)}.`);
      return done.rows;
    };

    let rows: readonly Row[];
    let total: number;
    let shape = "";
    /** Statistics: what each row stands for. */
    let rowConditions: RowCondition[] | undefined;
    try {
      if (areas) {
        const areaLayer = areas.layer;
        const ofRow = new Map<Row, RowCondition>();
        port.loadShapes(areaLayer.id, areas.rows.map((area) => area[areaLayer.objectIdField]).filter((id): id is number => typeof id === "number"));
        const perArea = await eachLimited(areas.rows, async (area) => {
          const objectId = area[areaLayer.objectIdField];
          if (typeof objectId !== "number") return [];
          const condition: SpatialCondition = { source: { layerId: areaLayer.id, objectIds: [objectId] }, relation: "intersects" };
          const found = await port.query(layer.id, statisticsQuery(condition));
          return worked(found.map((row) => ({ [areas.labelField]: area[areas.labelField], ...row }))).map((labelled) => {
            ofRow.set(labelled, {
              condition: { where, spatial: condition }, label: String(area[areas.labelField]), place: `intersecting ${String(area[areas.labelField])} of "${areaLayer.title}"`,
            });
            return labelled;
          });
        });
        rows = sortRows(perArea.flat(), orderBy).slice(0, limit);
        rowConditions = rows.map((row) => ofRow.get(row)!);
        total = rows.length;
        shape = `One row per feature of "${areaLayer.title}" where ${areas.where} (${areas.rows.length}), aggregating the features that intersect it.`;
      } else if (top && layer.topFeatures && calculated.length === 0) {
        // One query where the service answers it, each group's in order of its values as the session's own would be.
        const found = await port.query(layer.id, {
          where, outFields, orderBy: [...top.groupBy, ...orderBy!], top: { ...top, orderBy: orderBy! }, num: MAX_RESULT_ROWS + 1, ...(spatial ? { spatial: spatial.condition } : {}),
        });
        if (found.length > MAX_RESULT_ROWS) {
          throw new Refusal(`"top" makes more than the ${MAX_RESULT_ROWS} rows a result keeps; ask for fewer per group or narrow the where clause`);
        }
        rows = found;
        total = rows.length;
        const groups = new Set(rows.map((row) => JSON.stringify(top.groupBy.map((name) => row[name])))).size;
        shape = `The top ${top.count} by ${quoteList(orderBy!)} in each of ${groups} group(s) of ${quoteList(top.groupBy)}.`;
      } else if (top) {
        const groups = await port.query(layer.id, {
          where,
          outFields: top.groupBy,
          groupBy: top.groupBy,
          statistics: [{ type: "count", field: layer.objectIdField, as: "count" }],
          orderBy: top.groupBy,
          num: MAX_GROUPS + 1,
          ...(spatial ? { spatial: spatial.condition } : {}),
        });
        if (groups.length > MAX_GROUPS) {
          throw new Refusal(`"top" would make more than ${MAX_GROUPS} groups of ${quoteList(top.groupBy)}; narrow the where clause`);
        }
        if (groups.length * top.count > MAX_RESULT_ROWS) {
          throw new Refusal(`${groups.length} groups of ${top.count} is more than the ${MAX_RESULT_ROWS} rows a result keeps; ask for fewer per group or narrow the where clause`);
        }
        const perGroup = await eachLimited(groups, (group) => port.query(layer.id, {
          where: `(${where}) AND (${groupClause(layer, group, top.groupBy)})`,
          outFields,
          ...withCalculated,
          orderBy: orderBy!,
          num: top.count,
          ...(spatial ? { spatial: spatial.condition } : {}),
        }));
        rows = perGroup.flat();
        total = rows.length;
        shape = `The top ${top.count} by ${quoteList(orderBy!)} in each of ${groups.length} group(s) of ${quoteList(top.groupBy)}.`;
      } else {
        const portQuery: PortQuery = features
          ? { where, outFields, ...withCalculated, ...(orderBy ? { orderBy } : {}), num: limit, ...(spatial ? { spatial: spatial.condition } : {}) }
          : { ...statisticsQuery(spatial?.condition), ...(orderBy && !oneRow && !arcadeOrder ? { orderBy } : {}), ...(arcadeOrder ? { num: MAX_RESULT_ROWS + 1 } : {}) };
        const found = await port.query(layer.id, portQuery);
        if (arcadeOrder && found.length > MAX_RESULT_ROWS) {
          throw new Refusal(`an order by an Arcade column needs every group, and there are more than ${MAX_RESULT_ROWS}; narrow the where clause, or order by a statistic`);
        }
        const all = features ? found : worked(found);
        rows = arcadeOrder ? sortRows(all, orderBy).slice(0, limit) : all;
        total = features ? await port.count(layer.id, where, spatial?.condition) : all.length;
        if (!features) {
          rowConditions = rows.map((row) => {
            const group = groupBy && groupClause(layer, row, groupBy, calculated);
            return {
              condition: placed(group ? and(where, group) : where, spatial),
              ...(group ? { label: groupLabel(layer, row, groupBy) } : {}),
              ...(spatial ? { place: spatial.text } : {}),
            };
          });
        }
      }
    } catch (error) {
      if (error instanceof Refusal) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const sent = error && typeof error === "object" ? sentBy.get(error) : undefined;
      if (sent) reportRefusal({ tool: "queryFeatures", reason: `the service rejected it: ${message}`, rejected: JSON.stringify(sent) });
      const asked = typeof sent?.["where"] === "string" && sent["where"] !== "1=1" ? ` The where clause it was sent: ${sent["where"]}` : "";
      throw new Refusal(`the query failed: ${message}. Check the where clause and the field names against the schema, and call again.${asked}`);
    }

    // Asked by the model, or asked again as the app keeps it (`again`, `still`): only the first is a question.
    const opened = again ? again.opened : still;
    const kept = again ? again.kept ?? [] : keptFrom(earlier, args, own, base?.id, still ? undefined : hooks.replacing?.());
    const id = results.nextId();
    // A group of features with no value would be a row with no label, which a
    // surface cannot word: a template has no condition. It is shown as NO_VALUE,
    // and the reply says what that means; its ref still stands for those features.
    const groupColumns = features ? [] : [...(areas ? [areas.labelField] : []), ...(groupBy ?? [])];
    const blank = groupColumns.filter((column) => rows.some((row) => row[column] === null || row[column] === undefined));
    const presented = present(layer, rows, dateColumns, features)
      .map((row) => (blank.length === 0 ? row : { ...row, ...Object.fromEntries(blank.filter((column) => row[column] === null || row[column] === undefined).map((column) => [column, NO_VALUE])) }))
      .map((row, index) => (features ? row : { ref: `${id}/${index + 1}`, ...row }));
    const unheld = presented.length === 0 && total === 0 && !none ? await unseenValues(layer, asked) : [];
    const readings = await neighbouring;
    // Not answered on one reading: the user is asked which they mean before anything is made, selected or moved.
    if (readings.ask.length > 0 && !options.still) {
      for (const [question, found] of readings.found) questions.set(question, found);
      hooks.onQuestion?.(readings.ask);
      return { text: questionText(readings.ask, "query") };
    }
    const filterSaid = filtered && !base && filter ? [whereWords(filter.where, layer), filter.spatial ? filterPlaceWords.get(layer.id) : undefined].filter(Boolean).join(", ") : "";
    const placeSaid = onSelection ? `on the ${ranOn!.objectIds.length} selected feature${ranOn!.objectIds.length === 1 ? "" : "s"}`
      : areas ? `per feature of “${areas.layer.title}”${whereWords(areas.where, areas.layer) ? ` where ${whereWords(areas.where, areas.layer)!.replace(/^where /, "")}` : ""}`
      : askedPlace?.words ?? base?.placeWords;
    // Within a base, what it counted is the base's condition too, which its kept line says whose it is.
    const ownWords = whereWords(base ? and(base.condition.where, asked?.trim() || "1=1") : asked, layer);
    const counted = {
      ...(ownWords ? { where: ownWords } : {}),
      ...(groups ? { by: groups.words.join(", ") } : {}),
      ...(filterSaid ? { filter: filterSaid } : {}),
      ...(placeSaid ? { place: placeSaid } : {}),
    };
    const formats = columnFormats(layer, { outFields, ...(groupBy ? { groupBy } : {}), ...(statistics ? { statistics } : {}), calculated }, areas);
    const result = results.add({
      layerId: layer.id,
      description,
      kind: features ? "features" : "statistics",
      condition: placed(where, spatial),
      ...(spatial ? { spatial: spatial.text } : {}),
      ...(kept.length > 0 ? { kept } : {}),
      counted,
      ...(opened ? { opened: true as const } : {}),
      ...(rowConditions ? { rowConditions } : {}),
      ...(base || ignoreFilter ? {} : { layerFilter: filter ? filterText(layer.id, filter) : NO_FILTER }),
      ...(!base && !ignoreFilter && filter && filterWords.has(layer.id) ? { layerFilterWords: filterWords.get(layer.id)! } : {}),
      ...(askedPlace && "extent" in askedPlace.condition.source ? { view: askedPlace.condition.source.extent } : {}),
      ...(ranOn ? { selection: ranOn } : {}),
      ...(none ? { waitingOn: port.layers.find((each) => each.id === ranOn!.layerId)?.title ?? ranOn!.layerId } : {}),
      ...(inputs.inputs.length > 0 ? { inputs: inputs.inputs } : {}),
      total,
      ...(unheld.length > 0 ? { unheld } : {}),
      ...(readings.answered.length > 0 ? { answered: readings.answered } : again?.answered ? { answered: again.answered } : {}),
      ...(readings.ask.length > 0 ? { unasked: readings.ask } : {}),
      columns: features ? ["objectId", ...outFields, ...calculated.map((entry) => entry.as)] : ["ref", ...rowColumns!],
      rows: presented,
      ...(Object.keys(formats).length > 0 ? { formats } : {}),
      ...(features ? { objectIdField: layer.objectIdField } : {}),
    });
    // As it was called: an input by its name, never by what was set for it.
    askedWith.set(result.id, called);
    hooks.onResult?.(result);

    let mapNote = "";
    // What is selected and zoomed to is the features this result kept; finding none changes neither.
    const ids = features ? presented.map((row) => row["objectId"]).filter((id): id is number => typeof id === "number") : [];
    if (ids.length > 0 && (selecting !== "none" || zoom)) {
      const selected = selecting !== "none" ? await select(selecting, layer.id, ids, `result ${result.id}`) : "The selection was left as it was.";
      // Features found near a place are shown with it, not zoomed away from it.
      const around = spatial && "point" in spatial.condition.source ? spatial.condition.source.point : undefined;
      if (zoom) await port.goTo(layer.id, { objectIds: ids, ...(around ? { around } : {}) });
      mapNote = [zoom ? "The view moved to them." : "The view did not move.", selected, ...hiddenNote(layer)].join(" ");
    }

    const path = resultPath(result.id);
    const text = [
      `Result ${result.id} — ${description}: ${total} ${features ? "feature" : "group"}${total === 1 ? "" : "s"}`
      + (rows.length < total ? `, of which the first ${rows.length} are kept.` : "."),
      ...(shape ? [shape] : []),
      ...(spatial ? [`Only features ${spatial.text}.`] : []),
      ...(ranOn ? [selectionNote(layer, ranOn, onSelection)] : []),
      ...inputsReply(inputs.inputs),
      ...(base ? [`It ran within ${base.from} rather than the layer's filter, so the condition was: ${conditionText(result.condition, spatial?.text)}`] : []),
      ...(filtered ? [`It ran inside the layer's active filter, so the condition was: ${conditionText(result.condition, spatial?.text)}`] : []),
      ...keptText(kept, "query"),
      ...(ignoreFilter && filter ? [`It ignored the layer's active filter (${filterText(layer.id, filter)}), which still decides what the map draws.`] : []),
      ...(mapNote ? [mapNote] : []),
      ...(blank.length > 0 ? [`A ${quoteList(blank)} of "${NO_VALUE}" is the group of features with no value there: word it for the user.`] : []),
      `Rows are at ${path}/rows, each with: ${quoteList(result.columns)}.`
      + ` ${path}/total is the count and ${path}/description the description`
      + (result.layerFilter !== undefined ? `; ${path}/filter the layer's filter it ran inside, empty when it had none.` : ".")
      + (features ? "" : " A row's ref names its features: zoomTo and setLayerFilter take { ref }."),
      `Bind these paths to show the values — one row's at ${path}/rows/<n>/<column> — rather than typing them; the words about them are yours.`,
      ...(presented.length > 0
        ? sampleOf(presented)
        : ["No rows.", ...unheld]),
    ].join("\n");
    return { text, referent: { id: result.id, text: description, layerId: layer.id } };
  }

  /** What a reply says of a query on the selection: what it held, and that the query follows it and never changes it. */
  function selectionNote(layer: LayerInfo, ranOn: NonNullable<MapResult["selection"]>, own: boolean): string {
    const title = port.layers.find((each) => each.id === ranOn.layerId)?.title ?? ranOn.layerId;
    const held = ranOn.objectIds.length === 0
      ? `Nothing of "${title}" is selected on the map now, so it has no rows.`
      : own ? `Only the ${ranOn.objectIds.length} feature(s) of "${layer.title}" selected on the map now.` : `The selection held ${ranOn.objectIds.length} feature(s) of "${title}".`;
    return `${held} It ran on the map's selection, so it left the selection as it was; a panel watching the selection (watch ["selection"]) is asked again whenever it changes.`;
  }

  /** A field's values across the whole layer, most common first, with how many features have each. */
  function distinctValues(layer: LayerInfo, field: FieldInfo): Promise<readonly Row[]> {
    return port.query(layer.id, {
      where: "1=1",
      outFields: [field.name],
      groupBy: [field.name],
      statistics: [{ type: "count", field: layer.objectIdField, as: "count" }],
      orderBy: ["count DESC"],
      num: MAX_DISTINCT_VALUES,
    });
  }

  /** Each field's most common values, read once a page (`VALUES_READ`). */
  const valuesRead = VALUES_READ.get(given) ?? new Map<string, Promise<readonly Row[]>>();
  VALUES_READ.set(given, valuesRead);
  function valuesOf(layer: LayerInfo, field: FieldInfo): Promise<readonly Row[]> {
    const key = `${layer.id}\u0000${field.name}`;
    let read = valuesRead.get(key);
    if (!read) {
      read = distinctValues(layer, field);
      valuesRead.set(key, read);
      read.catch(() => valuesRead.delete(key));
    }
    return read;
  }

  /**
   * Other readings of the string values a condition compares: for each field it compares (`=`, `IN`), the field's other
   * common values that hold one compared as a whole word ("MOTOR VEHICLE THEFT" beside "THEFT", `holdsWord`), counted by one
   * grouped query in the condition's own scope, `where` and `spatial` less the comparison. Those it counts none of there
   * ask no one, and nor does a field it is grouped by, whose rows show every reading. A value a question this conversation
   * asked found already is neither counted nor asked again: with no other reading, that question is what the comparison
   * rests on (`answered`), and the model follows the user's reply, whatever it chose. Where the comparison is no part of its own, under an OR, or the
   * count fails, it asks no one. The common values only choose which to count.
   */
  async function neighboursOf(layer: LayerInfo, compared: string | undefined, where: string, spatial: SpatialCondition | undefined, grouped: readonly string[] = []): Promise<Readings> {
    if (!compared) return NO_READINGS;
    const ask: ReadingQuestion[] = [];
    const found = new Map<ReadingQuestion, ReadonlySet<string>>();
    const answered: ReadingQuestion[] = [];
    for (const [name, values] of [...stringComparisons(compared)].slice(0, MAX_CHECKED_FIELDS)) {
      const field = layer.fields.find((each) => each.name.toLowerCase() === name.toLowerCase());
      if (!field || field.type !== "string" || grouped.some((each) => each.toLowerCase() === field.name.toLowerCase())) continue;
      let held: string[];
      try {
        held = (await valuesOf(layer, field)).map((row) => row[field.name]).filter((value): value is string => typeof value === "string");
      } catch {
        continue; // A question it cannot word is not asked.
      }
      const near = held.filter((value) => !values.includes(value) && values.some((each) => holdsWord(value, each))).slice(0, NEIGHBOURS);
      if (near.length === 0) continue;
      const earlier = [...questions].filter(([question]) => question.layer.id === layer.id && question.field.name === field.name);
      const offered = new Set(earlier.flatMap(([, values]) => [...values]));
      const rests = () => answered.push(...earlier.map(([question]) => question).filter((question) => !answered.includes(question)));
      const fresh = near.filter((value) => !offered.has(value));
      if (fresh.length === 0) {
        rests();
        continue;
      }
      const parts = conjuncts(where);
      const rest = parts.filter((part) => !comparesOnly(part, field.name));
      if (rest.length === parts.length || rest.some((part) => stringComparisons(part).has(name))) continue;
      let counts: Map<string, number>;
      try {
        const inList = `${field.name} IN (${fresh.map((value) => `'${value.replaceAll("'", "''")}'`).join(", ")})`;
        const rows = await port.query(layer.id, {
          where: [...rest, inList].map((part) => `(${part})`).join(" AND "),
          outFields: [field.name], groupBy: [field.name], statistics: [{ type: "count", field: layer.objectIdField, as: "count" }],
          ...(spatial ? { spatial } : {}),
        });
        counts = new Map(rows.map((row) => [String(row[field.name]), Number(row["count"])]));
      } catch {
        continue;
      }
      const readings = fresh.filter((value) => (counts.get(value) ?? 0) > 0).sort((a, b) => counts.get(b)! - counts.get(a)!);
      if (readings.length === 0) rests();
      else {
        const question = { layer: { id: layer.id, title: layer.title }, field: { name: field.name, label: fieldLabel(field) }, compared: [...new Set(values)], readings };
        ask.push(question);
        found.set(question, new Set([...values, ...near]));
      }
    }
    return { ask, found, answered };
  }

  /** What a model is told of a query or filter not answered, while the Host asks the user which reading they mean. */
  function questionText(asked: readonly ReadingQuestion[], what: "query" | "filter"): string {
    return `Not answered yet: ${asked.map(({ field, compared, readings }) => `${quoteList(compared.map((value) => JSON.stringify(value)))} in ${field.name}`
      + ` may also mean ${quoteList(readings.map((value) => JSON.stringify(value)))}`).join("; ")}. Before anything is counted the user is asked which`
      + ` they mean: the Host draws the question, and the user's reply is their next message. Nothing was ${what === "query" ? "counted, selected or moved" : "filtered"}, and this turn is over.`;
  }

  /**
   * When a where clause matched nothing: each string value it compares that no
   * feature of the layer holds, and the values the field does hold. A model
   * that guessed a value learns it here, in the same reply, rather than taking
   * the zero for an answer; a model's own clause is refused before it is asked
   * (`refuseUnheld`), so this is for one asked again with no model.
   */
  async function unseenValues(layer: LayerInfo, where: string | undefined): Promise<string[]> {
    if (!where) return [];
    try {
      return (await unheldOf(layer, where)).map((each) => unheldText(layer, each));
    } catch {
      return []; // Advice, not the answer: a failed lookup leaves the reply as it was.
    }
  }

  /**
   * Refuses a model's where clause that compares a string field with a value no feature of the layer holds
   * (`unheldOf`), naming those it does, before anything is asked: no result is made, no filter set. A failed read lets it
   * through, as `unseenValues` does: the read is advice and never decides the answer, and a clause matching nothing is
   * told the same as it is asked.
   */
  async function refuseUnheld(layer: LayerInfo, where: string | undefined, what: "query" | "filter"): Promise<void> {
    if (!where) return;
    let unheld: Unheld[];
    try {
      unheld = await unheldOf(layer, where);
    } catch {
      return;
    }
    if (unheld.length === 0) return;
    throw new Refusal(`${unheld.map((each) => unheldText(layer, each)).join(" ")}`
      + ` ${what === "query" ? "Nothing was asked" : "No filter was set"}: compare with values the field holds.`);
  }

  /**
   * The string values a where clause compares (`comparedValues`) that no feature of the layer holds, for its first
   * `MAX_CHECKED_FIELDS` string fields. Held means in the layer as the web map scopes it, never within the conversation's
   * filter, a place or the rest of the clause: a held value counting nothing there is a result of none. The field's most
   * common values are read once a page; past them, one grouped count asks for the rest.
   */
  async function unheldOf(layer: LayerInfo, where: string): Promise<Unheld[]> {
    const found: Unheld[] = [];
    for (const [name, compared] of [...comparedValues(where)].slice(0, MAX_CHECKED_FIELDS)) {
      const field = layer.fields.find((each) => each.name.toLowerCase() === name.toLowerCase());
      if (!field || field.type !== "string") continue;
      const rows = await valuesOf(layer, field);
      // A layer holding no features holds no value to name: a query of it answers none, which says so.
      if (rows.length === 0) continue;
      const held = new Set(rows.map((row) => row[field.name]));
      let unseen = [...new Set(compared.map(({ value }) => value))].filter((value) => !held.has(value));
      // Past the most common values, a value may still be there: ask the service.
      if (unseen.length > 0 && rows.length >= MAX_DISTINCT_VALUES) {
        const there = await port.query(layer.id, {
          where: `${field.name} IN (${unseen.map((value) => `'${value.replaceAll("'", "''")}'`).join(", ")})`,
          outFields: [field.name], groupBy: [field.name], statistics: [{ type: "count", field: layer.objectIdField, as: "count" }],
        });
        const counted = new Set(there.filter((row) => Number(row["count"]) > 0).map((row) => row[field.name]));
        unseen = unseen.filter((value) => !counted.has(value));
      }
      if (unseen.length === 0) continue;
      found.push({
        field, rows, missing: unseen,
        excluded: unseen.filter((value) => compared.some((each) => each.value === value && each.negated)),
      });
    }
    return found;
  }

  /**
   * What a reply says of a field's values no feature holds: which, that excluding one excludes nothing, then those that
   * differ only in case and the most common.
   */
  function unheldText(layer: LayerInfo, { field, rows, missing, excluded }: Unheld): string {
    const held = rows.map((row) => row[field.name]).filter((value): value is string => typeof value === "string");
    const near = missing.flatMap((value) => held.filter((each) => each.toLowerCase() === value.toLowerCase()));
    return `No feature of "${layer.title}" has ${field.name} ${quoteList(missing.map((value) => JSON.stringify(value)))}; values are exact and case-sensitive.`
      + (excluded.length > 0 ? ` So excluding ${quoteList(excluded.map((value) => JSON.stringify(value)))} (<>, != or NOT IN) excludes nothing.` : "")
      + (near.length ? ` The layer has ${quoteList(near.map((value) => JSON.stringify(value)))}.` : "")
      + ` Its most common values: ${commonValues(rows.slice(0, NAMED_VALUES).map((row) => `${JSON.stringify(row[field.name])} (${String(row["count"])})`))}.`;
  }

  /** A field's most common values, as many as fit a third of `VALUES_CHARACTERS`, saying how many more there are. */
  function commonValues(values: readonly string[]): string {
    const shown = fitting(values, VALUES_CHARACTERS / 3);
    return quoteList(values.slice(0, shown)) + (shown < values.length ? ` (${values.length - shown} more, too long to name here)` : "");
  }

  async function fieldValues(args: Record<string, unknown>, hooks: MapSessionHooks): Promise<string> {
    const layer = layerNamed(requiredString(args, "layer"));
    const field = fieldNamed(layer, requiredString(args, "field"));
    const rows = await distinctValues(layer, field);
    hooks.onValues?.({
      layer: { id: layer.id, title: layer.title }, field: { name: field.name, label: field.label ?? field.alias ?? field.name },
      values: rows.map((row) => {
        const value = field.type === "date" ? formatDate(row[field.name]) : row[field.name];
        return { value: typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : null, count: Number(row["count"]) };
      }),
      more: rows.length === MAX_DISTINCT_VALUES,
    });
    const values = rows.map((row) => {
      const value = field.type === "date" ? formatDate(row[field.name]) : row[field.name];
      return `  ${JSON.stringify(value)} (${String(row["count"])})`;
    });
    const shown = fitting(values, VALUES_CHARACTERS);
    return [
      `${field.name} on layer "${layer.id}" has ${rows.length}${rows.length === MAX_DISTINCT_VALUES ? " or more" : ""} distinct value(s) across the whole layer, most common first`
      + (shown < values.length ? `; the values are long, so ${shown} are named here and ${values.length - shown} left out:` : ":"),
      ...values.slice(0, shown),
      "Use these exact values, quoted as shown, in a where clause.",
    ].join("\n");
  }

  /** One name to places, through the portal's geocoder: one request, unstored. */
  async function findPlace(args: Record<string, unknown>): Promise<Outcome> {
    const text = requiredString(args, "text").trim();
    if (!text) throw new Refusal('"text" is the place\'s name or address, as the user said it');
    let candidates: readonly PlaceCandidate[];
    try {
      candidates = await port.geocode!(text);
    } catch (error) {
      throw new Refusal(`the geocoder failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (candidates.length === 0) return { text: `The geocoder found nothing for "${text}". Ask the user for a fuller name or an address.` };
    // A candidate of the same name inside the best one's extent is the same
    // place again (another entrance of one station, found live). One of another
    // name is an alternative even inside it: a canyon's extent holds a village.
    const [first, ...rest] = candidates as [PlaceCandidate, ...PlaceCandidate[]];
    const box = first.extent;
    const distinct = [first, ...rest.filter((candidate) => candidate.name !== first.name || !box || candidate.point.x < box.xmin
      || candidate.point.x > box.xmax || candidate.point.y < box.ymin || candidate.point.y > box.ymax)];
    const found = distinct.map((candidate) => {
      const place: FoundPlace = { id: `p${places.length + 1}`, asked: text, candidate };
      places.push(place);
      return place;
    });
    const said = (place: FoundPlace) => `${place.id} — ${place.candidate.name} (${place.candidate.kind}, score ${Math.round(place.candidate.score)}`
      + `${place.candidate.acrossKm !== undefined ? `, about ${place.candidate.acrossKm < 10 ? place.candidate.acrossKm.toFixed(1) : Math.round(place.candidate.acrossKm)} km across` : ""})`;
    const [best, ...others] = found as [FoundPlace, ...FoundPlace[]];
    return {
      text: [
        `Place ${said(best)}.` + (best.candidate.score < WEAK_MATCH ? " A weak match: say which place you took, or ask the user." : ""),
        ...(others.length ? [`Other candidates: ${others.map(said).join("; ")}.`] : []),
        "A place is a point, not a boundary; for one many kilometres across, a distance is measured from its centre, so say so"
        + " or choose a smaller candidate. For features near it: queryFeatures or setLayerFilter with spatial"
        + ` { place: "${best.id}", distance, units }. To show it: zoomTo { place: "${best.id}" }.`,
      ].join("\n"),
    };
  }

  /**
   * The features a result stands for: the rows it kept, not everything its
   * query matched — "the top 5" is five. A feature result is its rows' ids
   * unless it kept them all; a statistics result is its rows' conditions,
   * which must share one place to be one condition.
   */
  function keptBy(layer: LayerInfo, result: MapResult): Condition {
    if (result.kind === "features") {
      if (result.rows.length >= result.total) return result.condition;
      const ids = result.rows.map((row) => row["objectId"]).filter((id): id is number => typeof id === "number");
      return placed(`${layer.objectIdField} IN (${ids.join(", ")})`, undefined);
    }
    const rows = result.rowConditions ?? [];
    if (rows.length === 0) return result.condition;
    const spatial = rows[0]!.condition.spatial;
    if (rows.some((row) => JSON.stringify(row.condition.spatial) !== JSON.stringify(spatial))) {
      throw new Refusal(`each row of result ${result.id} has its own place; act on one row by its ref`);
    }
    const where = rows.length === 1 ? rows[0]!.condition.where : rows.map((row) => `(${row.condition.where})`).join(" OR ");
    return { where, ...(spatial ? { spatial } : {}) };
  }

  /**
   * What an action is aimed at, named the way a click can carry it: a row of a
   * statistics result (`ref`), a whole result (`result`), or — when `written`
   * — a condition on a layer. Undefined when none of them is given.
   */
  async function targetOf(args: Record<string, unknown>, written: boolean): Promise<Target | undefined> {
    const ref = optionalString(args, "ref");
    const resultId = optionalString(args, "result");
    if (ref === undefined && resultId === undefined) {
      if (!written) return undefined;
      const layer = layerNamed(requiredString(args, "layer"));
      const place = await spatialOf(args["spatial"]);
      const where = optionalWhere(args)?.trim();
      if (!where && !place) throw new Refusal('a filter needs "where", "spatial", or both — or "ref" or "result" to filter to what they hold');
      return { layer, condition: placed(where || "1=1", place), ...(place ? { place: place.text, ...(place.words ? { placeWords: place.words } : {}) } : {}) };
    }
    if (ref !== undefined && resultId !== undefined) throw new Refusal('give "ref" or "result", not both');
    const target = handleOf(ref !== undefined ? { ref } : { result: resultId! }, ref !== undefined ? "ref" : "result");
    const layerId = optionalString(args, "layer");
    if (layerId !== undefined && layerId !== target.layer.id) {
      throw new Refusal(`${target.from} is on layer "${target.layer.id}", not "${layerId}"`);
    }
    return target;
  }

  /** The features a statistics row's ref or a result's id stands for. `id` is what the target reports as its referent. */
  function handleOf(named: { readonly ref: string } | { readonly result: string }, key: string): Target {
    const said = key === "base" || key === "spatial.ref" ? `${key} ` : "";
    const ref = "ref" in named ? named.ref : undefined;
    const resultId = "result" in named ? named.result : undefined;
    const listed = (kind?: MapResult["kind"]) => {
      const ids = results.list().filter((entry) => !kind || entry.kind === kind).map((entry) => entry.id);
      return ids.length ? quoteList(ids) : "none";
    };
    if (ref !== undefined) {
      const handle = parseHandle(ref);
      const result = handle?.row !== undefined ? results.get(handle.id) : undefined;
      const row = result?.rowConditions?.[handle!.row! - 1];
      if (!result || !row) {
        throw new Refusal(`${said}"${ref}" is not a row of a statistics result. A row's ref is in its "ref" column (a feature row is`
          + ` named by layer and objectId instead); statistics results so far: ${listed("statistics")}`);
      }
      return {
        id: ref!.trim(), layer: layerNamed(result.layerId), ...row, ...(result.counted?.place ? { placeWords: result.counted.place } : {}),
        from: `row ${handle!.row} of result ${result.id} (${result.description})`,
        words: row.label ? `${result.description}: ${row.label}` : result.description,
      };
    }
    const result = results.get(resultId!.trim());
    if (!result) throw new Refusal(`${said}"${resultId}" is not a result. Results so far: ${listed()}`);
    const layer = layerNamed(result.layerId);
    return {
      id: result.id, layer, condition: keptBy(layer, result), ...(result.spatial ? { place: result.spatial } : {}),
      ...(result.counted?.place ? { placeWords: result.counted.place } : {}), from: `result ${result.id} (${result.description})`,
      words: result.description,
    };
  }

  /** The referent an action by ref or result leaves; one by a written condition or by object ids leaves none. */
  function referentOf(target: Target, byFilter = false): Referent | undefined {
    const { id } = target;
    return id ? { id, text: target.from ?? id, layerId: target.layer.id, ...(byFilter ? { byFilter } : {}) } : undefined;
  }

  /** `earlier` is set when the model asked, not a click: a click's condition is the user's own. */
  async function setFilter(args: Record<string, unknown>, earlier?: Earlier, hooks: MapSessionHooks = {}): Promise<Outcome> {
    const target = (await targetOf(args, true))!;
    const { layer, condition, place, from } = target;
    const aimed = referentOf(target, true);
    // A model's written condition; a click's is the user's own.
    if (earlier && !target.id) await refuseUnheld(layer, optionalWhere(args), "filter");
    // A model's written condition's other readings, counted as the same filter would keep them, asked alongside what it
    // keeps; a result's or row's is its own, and a click's is the user's.
    const neighbouring = earlier && !target.id ? neighboursOf(layer, condition.where, condition.where, condition.spatial).catch(() => NO_READINGS) : Promise.resolve(NO_READINGS);
    let matched: number;
    try {
      matched = await port.count(layer.id, condition.where, condition.spatial);
    } catch (error) {
      throw new Refusal(`the filter's where clause failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const all = await port.count(layer.id, "1=1");
    // Not set on one reading: the user is asked which they mean before the map or what is said of it changes.
    const readings = await neighbouring;
    if (readings.ask.length > 0) {
      for (const [question, found] of readings.found) questions.set(question, found);
      hooks.onQuestion?.(readings.ask);
      return { text: questionText(readings.ask, "filter") };
    }
    const previous = port.filterOf(layer.id);
    const previousText = previous && filterText(layer.id, previous);
    // Said before it is set: setting it asks again the panels that follow it, which say it.
    if (condition.spatial && place) filterPlaces.set(layer.id, place);
    else filterPlaces.delete(layer.id);
    if (condition.spatial && target.placeWords) filterPlaceWords.set(layer.id, target.placeWords);
    else filterPlaceWords.delete(layer.id);
    const words = optionalString(args, "description")?.trim() || target.words;
    if (words) filterWords.set(layer.id, words);
    else filterWords.delete(layer.id);
    await port.setFilter(layer.id, condition);
    if (matched > 0) await port.goTo(layer.id, condition);
    const kept = earlier ? keptFrom(earlier, args, target.id ? undefined : condition.where, target.id) : [];
    return {
      ...(aimed ? { referent: aimed } : {}),
      ...(kept.length > 0 ? { kept } : {}),
      text: `Filter on "${layer.title}" set to ${conditionText(condition, place)}${from ? ` (${from})` : ""}: ${matched} of ${all} features drawn.`
        + (previousText ? ` It replaced the previous filter ${previousText}.` : "")
        + (matched === 0 ? ["", ...await unseenValues(layer, condition.where)].join(" ") : "")
        + keptText(kept, "filter").map((line) => ` ${line}`).join("")
        + hiddenNote(layer).map((line) => ` ${line}`).join(""),
    };
  }

  async function clearFilter(args: Record<string, unknown>): Promise<Outcome> {
    const layer = layerNamed(requiredString(args, "layer"));
    const previous = port.filterOf(layer.id);
    const previousText = previous && filterText(layer.id, previous);
    await port.setFilter(layer.id, null);
    filterPlaces.delete(layer.id);
    filterPlaceWords.delete(layer.id);
    filterWords.delete(layer.id);
    return {
      ...(referent?.byFilter && referent.layerId === layer.id ? { referent: null } : {}),
      text: previousText ? `Filter ${previousText} cleared on "${layer.title}"; every feature is drawn.` : `"${layer.title}" had no filter.`,
    };
  }

  /** What a reply adds when what it drew is on a layer that is hidden: the map shows none of it. */
  function hiddenNote(layer: LayerInfo): string[] {
    return port.isVisible(layer.id) ? [] : [`"${layer.title}" is hidden on the map, so none of it is drawn until it is shown.`];
  }

  /**
   * Shows or hides layers. Showing one in a hidden group shows the group, and
   * with it any other layer it holds, which the reply names; `only` shows these
   * and hides every other layer. Nothing changes that the reply does not say.
   */
  async function setVisibility(args: Record<string, unknown>): Promise<Outcome> {
    const named = [...new Set((optionalStrings(args, "layers") ?? []).map((id) => layerNamed(id.trim())))];
    if (named.length === 0) throw new Refusal(`"layers" is required: the layers' ids, of ${port.layers.map((entry) => `"${entry.id}" (${entry.title})`).join(", ")}`);
    const visible = optionalBoolean(args, "visible");
    if (visible === undefined) throw new Refusal('"visible" is required: true shows the layers, false hides them');
    const only = optionalBoolean(args, "only") ?? false;
    if (only && !visible) throw new Refusal('"only" goes with "visible": true — it shows these layers and hides the others');
    const before = new Map(port.layers.map((layer) => [layer.id, port.isVisible(layer.id)]));
    for (const layer of named) if (before.get(layer.id) !== visible) port.setVisible(layer.id, visible);
    if (only) for (const layer of port.layers) if (!named.includes(layer) && port.isVisible(layer.id)) port.setVisible(layer.id, false);
    const titles = (layers: readonly LayerInfo[]) => quoteList(layers.map((layer) => `"${layer.title}"`));
    const changed = port.layers.filter((layer) => port.isVisible(layer.id) !== before.get(layer.id));
    const asked = changed.filter((layer) => named.includes(layer));
    const also = changed.filter((layer) => !named.includes(layer) && port.isVisible(layer.id));
    const others = changed.filter((layer) => !named.includes(layer) && !port.isVisible(layer.id));
    const already = named.filter((layer) => !changed.includes(layer));
    return {
      text: [
        ...(asked.length > 0 ? [`${visible ? "Shown" : "Hidden"}: ${titles(asked)}.`] : []),
        ...(also.length > 0 ? [`Also shown, with the group holding them: ${titles(also)}.`] : []),
        ...(others.length > 0 ? [`Hidden, so only these are shown: ${titles(others)}.`] : []),
        ...(already.length > 0 ? [`Already ${visible ? "shown" : "hidden"}: ${titles(already)}.`] : []),
      ].join(" "),
    };
  }

  /** `stay`: the features are selected and the view does not move, for a click from what watches the view. */
  async function zoomTo(args: Record<string, unknown>, stay = false): Promise<Outcome> {
    const placeId = optionalString(args, "place");
    if (placeId !== undefined) {
      const place = placeNamed(placeId);
      await port.showPlace(place.candidate);
      return { text: `Moved the view to ${placeText(place)} and marked it.` };
    }
    const selecting = optionalChoice(args, "select", SELECT_FOUND) ?? "replace";
    const target = await targetOf(args, false);
    if (!target && args["objectIds"] === undefined && args["objectId"] === undefined) {
      // A layer alone, as a layer list's row names it: what the map draws of it, the features its filter keeps or all of them.
      const layer = layerNamed(requiredString(args, "layer"));
      const filter = port.filterOf(layer.id);
      const what = filter ? `the features of "${layer.title}" its filter keeps` : `"${layer.title}"`;
      if (!stay) await port.goTo(layer.id, filter ?? { where: "1=1" });
      return { text: [stay ? `${what}; the view stayed.` : `Zoomed to ${what}.`, "The selection was left as it was.", ...hiddenNote(layer)].join(" ") };
    }
    if (!target) {
      const layer = layerNamed(requiredString(args, "layer"));
      const ids = objectIdsOf(args);
      const selected = selecting === "none" ? "The selection was left as it was." : await select(selecting, layer.id, ids, `objectId ${ids.join(", ")}`);
      if (!stay) await port.goTo(layer.id, { objectIds: ids });
      return { text: [stay ? `${ids.length} feature(s) of "${layer.title}"; the view stayed.` : `Zoomed to ${ids.length} feature(s) of "${layer.title}".`, selected, ...hiddenNote(layer)].join(" ") };
    }
    // A row or a result stands for features by condition: they are found again, and zoomed to.
    const { layer, condition, from } = target;
    const aimed = referentOf(target);
    const found = await featuresOf(target);
    if (found.matched === 0) return { ...(aimed ? { referent: aimed } : {}), text: `No feature of "${layer.title}" is in ${from} now; the map did not move.` };
    const selected = selecting === "none" ? "The selection was left as it was."
      : found.ids ? await select(selecting, layer.id, found.ids, from)
      : `They are more than ${MAX_SELECTED}, so the selection was left as it was.`;
    if (!stay) await port.goTo(layer.id, condition);
    const text = [stay ? `The ${found.matched} feature(s) of "${layer.title}" in ${from}; the view stayed.` : `Zoomed to the ${found.matched} feature(s) of "${layer.title}" in ${from}.`,
      selected, ...hiddenNote(layer)].join(" ");
    return { ...(aimed ? { referent: aimed } : {}), text };
  }

  /** The features a row or a result stands for now: how many match, and their ids when there are few enough to select. */
  async function featuresOf(target: Target): Promise<{ matched: number; ids?: number[] }> {
    const { layer, condition } = target;
    const matched = await port.count(layer.id, condition.where, condition.spatial);
    if (matched === 0 || matched > MAX_SELECTED) return { matched };
    const found = await port.query(layer.id, { ...condition, outFields: [], num: MAX_SELECTED });
    return { matched, ids: found.map((row) => row[layer.objectIdField]).filter((id): id is number => typeof id === "number") };
  }

  /** Changes the selection as the model asks, by object ids, a row or a result; the view does not move. */
  async function selectFeatures(args: Record<string, unknown>): Promise<Outcome> {
    const how = optionalChoice(args, "how", SELECT_HOW);
    if (how === undefined) throw new Refusal(`"how" is required: one of ${quoteList(SELECT_HOW)}`);
    if (how === "clear") return { text: await select("clear") };
    const target = await targetOf(args, false);
    if (!target) {
      const layer = layerNamed(requiredString(args, "layer"));
      const ids = objectIdsOf(args);
      return { text: [`${ids.length} feature(s) of "${layer.title}":`, await select(how, layer.id, ids, `objectId ${ids.join(", ")}`), ...hiddenNote(layer)].join(" ") };
    }
    const { layer, from } = target;
    const aimed = referentOf(target);
    const found = await featuresOf(target);
    const text = found.matched === 0 ? `No feature of "${layer.title}" is in ${from} now; the selection was left as it was.`
      : !found.ids ? `The ${found.matched} features of "${layer.title}" in ${from} are more than ${MAX_SELECTED}; the selection was left as it was.`
      : [`The ${found.matched} feature(s) of "${layer.title}" in ${from}:`, await select(how, layer.id, found.ids, from), ...hiddenNote(layer)].join(" ");
    return { ...(aimed ? { referent: aimed } : {}), text };
  }

  /** A layer's fields in full, or the ones named, within what one reply carries. */
  /**
   * A layer's fields: those named, then those a search finds, best first and
   * as many as one reply holds; or all, when they fit. A search that finds
   * nothing says the words the layer's fields are named by.
   */
  async function describe(args: Record<string, unknown>, described: Set<string>): Promise<Outcome> {
    const layer = layerNamed(requiredString(args, "layer"));
    const names = optionalStrings(args, "fields");
    const search = optionalString(args, "search")?.trim();
    const named = [...new Set((names ?? []).map((name) => fieldNamed(layer, name)))];
    if (names === undefined && !search) {
      const text = describeLayer(layer);
      if (text.length > DESCRIBE_LIMIT) {
        throw new Refusal(`layer "${layer.id}" has ${layer.fields.length} fields, too many to describe at once; call again with "search":`
          + ` words of what the fields this answer needs mean, or "fields": their names. Words its fields are named by: ${fieldWords(layer).join(", ")}`);
      }
      described.add(layer.id);
      return { text: `Layer "${layer.id}", which this turn may now query and filter:\n${text}` };
    }
    if (describeLayer(layer, named).length > DESCRIBE_LIMIT) {
      throw new Refusal(`these ${named.length} fields are too many to describe at once; name fewer, the ones this answer needs`);
    }
    const found = search ? searchFields(layer, search).filter((field) => !named.includes(field)) : [];
    if (named.length === 0 && found.length === 0) {
      throw new Refusal(`no field of layer "${layer.id}" is named by any of the words "${search}". Search again with other words —`
        + ` the fields are named in words like: ${fieldWords(layer).join(", ")}`);
    }
    const fields = [...named];
    for (const field of found) {
      if (describeLayer(layer, [...fields, field]).length > DESCRIBE_LIMIT) break;
      fields.push(field);
    }
    const more = named.length + found.length - fields.length;
    // More than one field found best is more than one field for what was asked: said, each named.
    const tied = search ? bestFields(layer, search) : [];
    described.add(layer.id);
    return {
      text: `Layer "${layer.id}", ${fields.length} of its ${layer.fields.length} fields${search ? ` (${named.length > 0 ? "those named, then " : ""}those "${search}" finds, best first)` : ""},`
        + ` which this turn may now query and filter:\n${describeLayer(layer, fields)}`
        + (more > 0 ? `\n${more} more fields match less well; search with more exact words if none of these is the one.` : "")
        + (tied.length > 1 ? `\n${tied.length} fields are found equally well by "${search}": ${quoteList(tied.map((field) => field.name))}; each may count different features.` : ""),
    };
  }

  /** Runs an operation and turns a refusal into text, which is how a model and a log both receive it. */
  async function guarded(name: string, run: () => Promise<Outcome>, onTarget?: (handle: string) => void): Promise<{ ok: boolean; text: string }> {
    try {
      const outcome = await run();
      if (outcome.referent !== undefined) referent = outcome.referent;
      if (outcome.referent) onTarget?.(outcome.referent.id);
      return { ok: true, text: outcome.text };
    } catch (error) {
      if (error instanceof Refusal) return { ok: false, text: `${name} was refused: ${error.message}` };
      return { ok: false, text: `${name} failed: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  const ACTIONS: Record<MapActionName, (args: Record<string, unknown>) => Promise<Outcome>> = {
    zoomTo,
    selectFeatures,
    setLayerFilter: setFilter,
    clearLayerFilter: clearFilter,
    setLayerVisibility: setVisibility,
  };

  return {
    still: !!options.still,
    port,
    results,
    tools(hooks = {}, scope) {
      const described = new Set<string>();
      const earlier: Earlier = { results: new Set(results.list().map((result) => result.id)), places: new Set(places.map((place) => place.id)) };
      const tool = (
        name: MapToolName,
        description: string,
        schema: Record<string, unknown>,
        run: (args: Record<string, unknown>) => Promise<Outcome>,
      ) => new ContractTool({
        name,
        description,
        schema: schema as unknown as typeof ANY_ARGUMENTS,
        func: async (args: unknown) => {
          const input = record(args);
          const { ok, text } = await guarded(name, () => {
            const named = USES_FIELDS[name]?.(input) ?? [];
            const undescribed = [...new Set(named.flatMap((id) => typeof id === "string" ? [id.trim()] : []))]
              .filter((id) => !described.has(id) && describeFirst.has(id));
            if (undescribed.length > 0) {
              throw new Refusal(`describe ${undescribed.map((id) => `layer "${id}"`).join(" and ")} first with describeLayer: the schema`
                + ` gives only field names, and a where clause, statistic or column needs their types and values. Then call ${name} again.`);
            }
            if (scope) {
              for (const handle of [input.base, input.result, input.ref, record(input.spatial).result, record(input.spatial).ref]) {
                if (typeof handle === "string" && !scope.allows(handle.trim())) throw new Refusal(scope.refusal(handle));
              }
            }
            return run(input).then((outcome) => {
              if (outcome.kept) hooks.onKept?.(outcome.kept);
              return outcome;
            });
          }, hooks.onTarget);
          hooks.onCalled?.(name, text, ok);
          return text;
        },
      });
      const action = (name: MapActionName) => (args: Record<string, unknown>) => ACTIONS[name](args);

      const run: Record<MapToolName, (args: Record<string, unknown>) => Promise<Outcome>> = {
        describeLayer: (args) => describe(args, described),
        queryFeatures: (args) => query(args, hooks, earlier),
        getFieldValues: async (args) => ({ text: await fieldValues(args, hooks) }),
        setLayerFilter: (args) => setFilter(args, earlier, hooks),
        clearLayerFilter: action("clearLayerFilter"),
        zoomTo: action("zoomTo"),
        selectFeatures: action("selectFeatures"),
        setLayerVisibility: action("setLayerVisibility"),
        findPlace,
      };
      return toolContracts(port.geocode !== undefined, describeFirst.size > 0)
        .filter(({ name }) => !options.still || OFFERED_STILL[name])
        .map(({ name, description, schema }) => tool(name, description, schema, run[name]));
    },
    async act(name, args, actOptions) {
      return guarded(name, async () => {
        if (options.still) throw new Refusal("the map is someone else's to move here");
        return name === "zoomTo" ? zoomTo(args, actOptions?.stay) : ACTIONS[name](args);
      });
    },
    async requery(id) {
      const before = results.get(id);
      const args = askedWith.get(id);
      if (!before || !args || (before.layerFilter === undefined && !before.view && !before.selection)) {
        throw new Error(`${id} ran inside neither its layer's filter, the view nor the selection, so nothing new would change it`);
      }
      let found: MapResult | undefined;
      await query(args, { onResult: (result) => { found = result; } }, { results: new Set(), places: new Set() }, before);
      return found!;
    },
    async askWith(id, given) {
      const before = results.get(id);
      const args = askedWith.get(id);
      if (!before?.inputs || !args) throw new Error(`${id} follows no input a user sets, so setting one would not change it`);
      let found: MapResult | undefined;
      await query(args, { onResult: (result) => { found = result; } }, { results: new Set(), places: new Set() }, before, true, given);
      return found!;
    },
    async suggest(id, name, text) {
      const result = results.get(id);
      const args = askedWith.get(id);
      const input = result?.inputs?.find((each) => each.name === name);
      if (!result || !args || input?.form !== "field" || input.editor !== "text") throw new Error(`${id} follows no input "${name}" a user types, so nothing is suggested for it`);
      const words = text.replace(/\s+/g, " ").trim().slice(0, MAX_TYPED_CHARACTERS);
      if (words.length < LEAST_SUGGESTED) return [];
      const filter = result.layerFilter !== undefined ? port.filterOf(result.layerId) : null;
      const own = optionalWhere(args)?.trim() || "1=1";
      const layer = layerNamed(result.layerId);
      const where = [filter?.where ?? "1=1", own, inputCondition(fieldNamed(layer, input.field), input.operator, [words])].reduce(and);
      const rows = await port.query(layer.id, {
        where,
        outFields: [input.field],
        groupBy: [input.field],
        statistics: [{ type: "count", field: layer.objectIdField, as: "count" }],
        orderBy: ["count DESC", `${input.field} ASC`],
        num: MAX_SUGGESTIONS,
      });
      return rows.map((row) => row[input.field]).filter((value): value is string => typeof value === "string" && value !== "");
    },
    async inputOptions(id, name) {
      const result = results.get(id);
      const args = askedWith.get(id);
      const input = result?.inputs?.find((each) => each.name === name);
      if (!result || !args || !input || input.form === "drawn" || !picksValues(input)) {
        throw new Error(`${id} follows no input "${name}" whose values a user picks`);
      }
      // Its own layer's within its own where and the filter it ran inside; another layer's inside that layer's filter.
      const layer = layerNamed(input.form === "place" ? input.layerId : result.layerId);
      const field = fieldNamed(layer, input.field);
      const filter = input.form === "place" || result.layerFilter !== undefined ? port.filterOf(layer.id) : null;
      const own = input.form === "place" ? "1=1" : optionalWhere(args)?.trim() || "1=1";
      return await optionsIn(layer, field, [filter?.where ?? "1=1", own].reduce(and), filter?.spatial);
    },
    askedOf: (id) => askedWith.get(id),
    async replay(args) {
      let found: MapResult | undefined;
      await query({ ...args }, { onResult: (result) => { found = result; } }, { results: new Set(), places: new Set() }, undefined, true);
      return found!;
    },
    isCurrent(id) {
      const result = results.get(id);
      if (!result) return false;
      const filter = port.filterOf(result.layerId);
      return (result.layerFilter === undefined || result.layerFilter === (filter ? filterText(result.layerId, filter) : NO_FILTER))
        && (!result.view || JSON.stringify(result.view) === JSON.stringify(port.viewExtent()))
        && (!result.selection || sameIds(result.selection.objectIds, selectedOf(result.selection.layerId)));
    },
    filters: () => port.layers.flatMap((layer) => {
      const filter = port.filterOf(layer.id);
      if (!filter) return [];
      const place = filter.spatial ? filterPlaceWords.get(layer.id) ?? "in a place" : undefined;
      return [{ layerId: layer.id, title: layer.title, words: [whereWords(filter.where, layer), place].filter(Boolean).join(", ") || "every feature" }];
    }),
    selection: () => selection,
    chosenRows(id) {
      const result = results.get(id);
      if (!result) return [];
      if (result.kind === "statistics") {
        const filter = JSON.stringify(port.filterOf(result.layerId));
        return result.rows.flatMap((row, at) => {
          const n = /\/(\d+)$/.exec(String(row["ref"] ?? ""))?.[1];
          const condition = n === undefined ? undefined : result.rowConditions?.[Number(n) - 1]?.condition;
          return condition && JSON.stringify(condition) === filter ? [at] : [];
        });
      }
      const ids = new Set(selection.find((entry) => entry.layerId === result.layerId)?.objectIds ?? []);
      return result.rows.flatMap((row, at) => (ids.has(row["objectId"] as number) ? [at] : []));
    },
    layersData: (followed) => layersDataModel(port.layers, port, followed),
    onSelectionChange(listener) {
      selectionListeners.add(listener);
      return () => selectionListeners.delete(listener);
    },
    dispose() {
      disposed = true;
      unfollowClicks();
      selectionListeners.clear();
    },
    async idle() {
      while (moving.size > 0) await Promise.allSettled([...moving]);
    },
    async describeState(selected, named = []) {
      const view = port.viewState();
      const lines = [
        `Map view: extent [${view.extent.map((value) => value.toFixed(3)).join(", ")}] (WGS84 xmin, ymin, xmax, ymax), scale 1:${Math.round(view.scale)}.`,
      ];
      for (const layer of port.layers) {
        const filter = port.filterOf(layer.id);
        if (!filter) {
          // A scope can keep few features or none, which the model cannot tell from the schema.
          lines.push(layer.scope
            ? `Layer "${layer.id}": no filter; the ${await port.count(layer.id, "1=1")} features the map keeps are drawn.`
            : `Layer "${layer.id}": no filter, every feature drawn.`);
          continue;
        }
        const [matched, all] = await Promise.all([port.count(layer.id, filter.where, filter.spatial), port.count(layer.id, "1=1")]);
        lines.push(`Layer "${layer.id}": filtered to ${filterText(layer.id, filter)} — ${matched} of ${all} features drawn.`);
      }
      const hidden = port.layers.filter((layer) => !port.isVisible(layer.id));
      if (hidden.length > 0) {
        lines.push(`Hidden, so nothing of them is drawn; they are still queried and filtered: ${hidden.map((layer) => `"${layer.id}"`).join(", ")}.`);
      }
      for (const { layerId, objectIds, from } of selection) {
        lines.push(`Selected: ${objectIds.length} feature(s) of layer "${layerId}"${from ? ` (${from})` : ""}.`);
      }
      if (places.length > 0) {
        lines.push(`Places found (spatial.place with a distance, zoomTo place): ${places.slice(-6).map((place) => `${place.id} — ${place.candidate.name}`).join("; ")}.`);
      }
      if (!selected && referent) lines.push(`What "these" and "of them" refer to (a query's base): ${referent.id} — ${referent.text}.`);
      const latest = new Set(results.list().slice(-8).map((result) => result.id));
      const earlier = selected
        ? results.list().filter(result => selected.some(handle => resultOf(handle) === result.id))
        : results.list().filter((result) => latest.has(result.id) || named.some((handle) => resultOf(handle) === result.id));
      if (earlier.length > 0) {
        lines.push(`Results earlier in this conversation (a surface may bind them at ${resultPath("<id>")}; each holds what it matched when it ran):`);
        for (const result of earlier) {
          lines.push(`  ${result.id} — ${result.description}: ${result.total} ${result.kind === "features" ? "features" : "groups"}, where ${result.condition.where}${result.spatial ? `, ${result.spatial}` : ""}${selected ? `; layer "${result.layerId}", kept ${result.rows.length} rows` : ""}; columns: ${result.columns.join(", ")}`);
        }
      }
      return lines.join("\n");
    },
  };
}
