/**
 * What a query produced, kept as a handle rather than handed to the model.
 *
 * Experience Builder's data-source agent never puts a large result in a
 * prompt: a query becomes an output data source with a name that says what it
 * is, and whatever shows it is given the id. The same idea here, sized to a
 * conversation: a result gets an id, a description written when it was asked
 * for, and a bounded set of rows that the turn's surface binds to at
 * `/results/<id>`. The model sees the count, the columns and a few rows — what
 * it needs to decide what to draw — and never retypes the values.
 */

import type { Condition, DistanceUnit, DrawnShape, FieldInfo, LayerInfo, MapPort, PortQuery, Row, StatisticSpec, ViewExtent } from "./port.js";

/** Rows a result keeps for a surface to bind. A query may match more; the count says so. */
export const MAX_RESULT_ROWS = 200;

/** Rows a result's tool reply shows the model. */
export const SAMPLE_ROWS = 10;

export interface RowCondition {
  readonly condition: Condition;
  /** What the row's group or area is called, in its values ("ROBBERY · 2015"), for what a person reads. */
  readonly label?: string;
  /** The place, as a reply says it, when the condition has one. */
  readonly place?: string;
}

/** How an input compares a field with the values its user sets: one of them, any of several, held in it, its start. */
export const INPUT_OPERATORS = ["is", "isAnyOf", "contains", "startsWith", "isAtLeast", "isAtMost", "isBetween", "isBefore", "isAfter", "isInTheLast"] as const;
export type InputOperator = (typeof INPUT_OPERATORS)[number];

/**
 * The operators a field takes as an input, by what it holds, named as Experience Builder's SQL clauses are: a string's
 * value picked or typed, a code picked by what it means, a number compared, a day compared or a span back from now.
 */
export const STRING_OPERATORS = ["is", "isAnyOf", "contains", "startsWith"] as const satisfies readonly InputOperator[];
export const CODE_OPERATORS = ["is", "isAnyOf"] as const satisfies readonly InputOperator[];
export const NUMBER_OPERATORS = ["is", "isAtLeast", "isAtMost", "isBetween"] as const satisfies readonly InputOperator[];
export const DATE_OPERATORS = ["isBefore", "isAfter", "isBetween", "isInTheLast"] as const satisfies readonly InputOperator[];

/** The spans `isInTheLast` counts back in, from the moment the query is asked. */
export const TIME_UNITS = ["days", "weeks", "months", "years"] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];

/**
 * How a user sets an input's value, as its field and operator say: one picked of those offered, several, a text typed, a
 * number or two (from and to), a day or two, or how many of a unit back from now.
 */
export const INPUT_EDITORS = ["pick", "picks", "text", "number", "numbers", "date", "dates", "count"] as const;
export type InputEditor = (typeof INPUT_EDITORS)[number];

/** Whether an input's user picks values the Host offers: a place, or a string's or code's value. */
export function picksValues(input: ResultInput): boolean {
  return input.form === "place" || (input.form === "field" && (input.editor === "pick" || input.editor === "picks"));
}

/** A value of a field a user sets, as the field holds it: a string, a code or a number, a day as `YYYY-MM-DD`, or a count of units. */
export type InputValue = string | number;

/**
 * A surface's input a query follows, by its name (`query.inputs`), with what its user set when it ran: none while
 * nothing was, and the query ran without it. Its form: a value of the query's own field, compared as `operator` says;
 * a shape the user draws; or a value of another layer's field the user picks, those features its place. `initial`: what
 * it is set to until its user sets it, as its query names it.
 */
export type ResultInput = {
  readonly name: string;
  /** The Host's words for what was set: “Manufacturer is Eddy”, “rectangle about 9.8 km across, within 5 km”. */
  readonly text?: string;
} & (
  | {
    readonly form: "field"; readonly field: string; readonly operator: InputOperator; readonly editor: InputEditor;
    /** What `isInTheLast` counts, as its query names it. */
    readonly unit?: TimeUnit;
    readonly values?: readonly InputValue[]; readonly initial?: readonly InputValue[];
  }
  | { readonly form: "drawn"; readonly shape?: DrawnShape; readonly distance?: { readonly value: number; readonly units: DistanceUnit } }
  | {
    readonly form: "place"; readonly layerId: string; readonly field: string; readonly values?: readonly InputValue[];
    readonly initial?: readonly InputValue[]; readonly distance?: { readonly value: number; readonly units: DistanceUnit };
  }
);

/**
 * A condition a result keeps from an earlier turn's question: named by its
 * handle (a base, a spatial source, a place found then) or retyped from its
 * where clause. A follow-up may mean it, or may not; an answer that keeps one
 * is not let to keep it silently.
 */
export interface KeptCondition {
  /** The earlier result's id or row's ref, or the place's id. */
  readonly from: string;
  /** What that was: the result's description, or the place's name. */
  readonly description: string;
  /** The part of its where clause retyped, when it was retyped rather than named. */
  readonly where?: string;
  /** Named by handle from a result the app opened (`MapResult.opened`), which no one asked in the conversation. */
  readonly opened?: true;
}

/**
 * What a result counted, in the Host's words for a person (`conditions.ts`): field labels and values, never a model's
 * words, a handle or, where it can be worded, a where clause. Drawn under the answer that shows it.
 */
export interface Counted {
  /** Its query's own condition, with what a panel's user chose or typed; absent when it asked every feature. */
  readonly where?: string;
  /** What a breakdown counted each group by: the fields' labels, a date's period of its field. */
  readonly by?: string;
  /** The layer's filter it ran inside, when one was on. */
  readonly filter?: string;
  /** Its place: near or inside what, or on what selection. */
  readonly place?: string;
}

/**
 * What the Host asks a user before a model's query or filter is answered: which values of a field they mean by those it
 * compared, where the field's other values hold one as a whole word and some of them are in its scope (`neighboursOf`).
 * The answer goes back to the model as the user's next message.
 */
export interface ReadingQuestion {
  readonly layer: { readonly id: string; readonly title: string };
  readonly field: { readonly name: string; readonly label: string };
  /** The values it compared, as written. */
  readonly compared: readonly string[];
  /** The field's other values that hold one of them, the most in its scope first; never how many. */
  readonly readings: readonly string[];
}

/** A question the Host asked, with the reply it had: the Host's words for the option chosen, or what was typed. */
export interface AnsweredReading {
  readonly question: ReadingQuestion;
  readonly reply: string;
}

/**
 * The query a change to a surface replaces, while the change's query is asked:
 * its where clause, and the result it made. What the two share is the surface's
 * own, kept from that result's question if it was one, and from nothing else.
 */
export interface Replacing {
  readonly where?: string;
  readonly result?: string;
}

export interface MapResult {
  readonly id: string;
  readonly layerId: string;
  /** What the result is, as the model named it when it asked: "robberies in 2015". */
  readonly description: string;
  readonly kind: "features" | "statistics";
  /** What ran, including any filter the layer had. */
  readonly condition: Condition;
  /** Its place, as the reply said it: "inside 1 feature of \"USA - States\" where …". */
  readonly spatial?: string;
  /** Conditions it keeps from earlier turns' questions. */
  readonly kept?: readonly KeptCondition[];
  /** What it counted, in the Host's words: absent on a result not made by a query. */
  readonly counted?: Counted;
  /**
   * Asked as the app keeps it (a surface opening, or a refresh of what one
   * showed), not a question the model asked: its conditions are no earlier
   * question's, so a retyped one is never kept from it.
   */
  readonly opened?: true;
  /**
   * Statistics: the features each row stands for, by position. A row carries
   * `ref` (`<id>/<n>`) naming its entry, so a click can zoom to or filter by a
   * group without anyone retyping its values.
   */
  readonly rowConditions?: readonly RowCondition[];
  /**
   * The layer's filter it ran inside, as a reply says it, or `NO_FILTER`.
   * Absent when it ran within a base or ignoring the filter: only a result
   * with one can be queried again on a new filter (`MapSession.requery`).
   */
  readonly layerFilter?: string;
  /** That filter in words, for what a person reads: as the model described it, or the result or row it was set by. */
  readonly layerFilterWords?: string;
  /**
   * The map's view it ran inside, when its place was the view: asked again,
   * it runs inside the view as it is then (`MapSession.requery`).
   */
  readonly view?: ViewExtent;
  /**
   * The map's selection it ran on, of one layer, when it asked for the selected features or features near them: asked
   * again, it runs on the selection as it is then (`MapSession.requery`). Never changed by it.
   */
  readonly selection?: { readonly layerId: string; readonly objectIds: readonly number[] };
  /** Asked on the selection while nothing of its layer was selected: that layer's title, as what it waits on is said. */
  readonly waitingOn?: string;
  /** The inputs its query follows, with what was set for each when it ran: asked again, it keeps them (`MapSession.askWith`). */
  readonly inputs?: readonly ResultInput[];
  /** Everything that matched: features for a feature query, groups for statistics. */
  readonly total: number;
  /** Matching nothing: each string value its where clause compared that no feature holds, with the values the layer does, as its reply says. */
  readonly unheld?: readonly string[];
  /**
   * The questions its conversation asked the user that its comparisons rest on: asked once, a comparison asks no one again
   * (`neighboursOf`).
   */
  readonly answered?: readonly ReadingQuestion[];
  /**
   * On a still session, which asks no one: what its comparisons would have its user asked. The builder asks its author
   * before the surface is written.
   */
  readonly unasked?: readonly ReadingQuestion[];
  /** Column names, in order. A feature row also has `objectId`. */
  readonly columns: readonly string[];
  readonly rows: readonly Row[];
  /** How its columns are drawn, those the map says how (`columnFormats`): read from the layer, never told to a model. */
  readonly formats?: Readonly<Record<string, ColumnFormat>>;
  /** Features: the layer's id field, which each row carries as `objectId`, not by its name. */
  readonly objectIdField?: string;
}

/** Why a row of `result` has no column `name`, with the column that holds it when there is one. */
export function noSuchColumn(result: Pick<MapResult, "columns" | "objectIdField">, name: string): string {
  const id = result.objectIdField && name.toLowerCase() === result.objectIdField.toLowerCase() && result.columns.includes("objectId");
  return id
    ? `"${name}" is the layer's id field, which each row has as "objectId": read "objectId" instead`
    : `each row has: ${result.columns.join(", ")}`;
}

const RESULTS = "/results/";

/** Where a result sits in a surface's data model, or a part of it: `resultPath("r1", "rows")`. */
export function resultPath(id: string, ...parts: readonly (string | number)[]): string {
  return [`${RESULTS}${id}`, ...parts].join("/");
}

/** A data-model path read back: which result, and the part, row and column it names. Undefined outside the results. */
export function parseResultPath(path: string): { readonly id: string; readonly part?: string; readonly row?: string; readonly column?: string } | undefined {
  if (!path.startsWith(RESULTS)) return undefined;
  const [id, part, row, column] = path.slice(RESULTS.length).split("/");
  if (!id) return undefined;
  return { id, ...(part ? { part } : {}), ...(row ? { row } : {}), ...(column ? { column } : {}) };
}

/** How an input is named, by the queries it narrows and the control for it: a word of letters and digits, starting lowercase. */
export const INPUT_NAME = /^[a-z][A-Za-z0-9]*$/;

/**
 * A surface's inputs, beside the results and the layers, each under its name: `/inputs/<name>/value`, what the user's
 * hand set (a value, several, or a text typed), `/inputs/<name>/drawn`, the Host's words for the shape drawn, and
 * `/inputs/<name>/distance`, how far from it a user asks. The Host binds an AttributeInput or a Draw there; only the user's
 * hand writes them, and no query reads them until Run takes them. Beside them the Host's own, which only it writes and
 * nothing sends: `/inputs/<name>/options`, the values to pick, and `/inputs/<name>/suggested`, those for a text typed.
 */
const INPUTS = "/inputs";

/** The parts of an input in a surface's data model. */
export type InputPart = "value" | "drawn" | "distance" | "options" | "suggested";

/** Where a part of input `name` sits in a surface's data model. */
export function inputPath(name: string, part: InputPart): string {
  return `${INPUTS}/${name}/${part}`;
}
/** A shape a user drew, in words, as a reply and a panel say it: "rectangle about 9.8 km across", "point". */
export function shapeWords(shape: DrawnShape): string {
  const km = shape.acrossKm;
  return km === undefined ? shape.tool : `${shape.tool} about ${km < 10 ? km.toFixed(1) : Math.round(km)} km across`;
}

/** The id of the `n`th result, from 1, as a store keeps them. */
export function resultId(n: number): string {
  return `r${n}`;
}

/**
 * The id of a surface's `n`th data, from 1, in order: a surface names its own data d1, d2…, apart from the session's
 * results it stands for.
 */
export function dataId(n: number): string {
  return `d${n}`;
}

/** Which of a surface's data a handle names, by number: `d2`, or a row of it (`d2/3`). Undefined for anything else. */
export function parseDataId(handle: string): number | undefined {
  const match = /^d([1-9]\d*)(?:\/[^/]+)?$/.exec(handle.trim());
  return match ? Number(match[1]) : undefined;
}

/** A handle read back: a result's id, or a statistics row's ref (`r1/3`, rows from 1). Undefined for anything else. */
export function parseHandle(handle: string): { readonly id: string; readonly n: number; readonly row?: number } | undefined {
  const match = /^r([1-9]\d*)(?:\/([1-9]\d*))?$/.exec(handle.trim());
  if (!match) return undefined;
  return { id: `r${match[1]}`, n: Number(match[1]), ...(match[2] ? { row: Number(match[2]) } : {}) };
}

/** The result a handle names: itself, or the result a row's ref is of. */
export function resultOf(handle: string): string {
  return handle.trim().split("/")[0]!;
}

/** The handles a query's arguments name: its base, and the result or row its spatial source is. */
export function handlesOf(args: Readonly<Record<string, unknown>>): string[] {
  const spatial = args["spatial"] as { result?: unknown; ref?: unknown } | undefined;
  return [args["base"], spatial?.result, spatial?.ref].flatMap((handle) => typeof handle === "string" ? [handle.trim()] : []);
}

/** A query with the results its handles name called by the ids `to` gives them; a row keeps its number. */
export function renamedHandles(args: Readonly<Record<string, unknown>>, to: ReadonlyMap<string, string>): Record<string, unknown> {
  const rename = (handle: string) => {
    const [id, row] = handle.trim().split("/");
    return [to.get(id!) ?? id, ...(row ? [row] : [])].join("/");
  };
  const copy = structuredClone(args) as Record<string, unknown>;
  if (typeof copy["base"] === "string") copy["base"] = rename(copy["base"]);
  const spatial = copy["spatial"] as Record<string, unknown> | undefined;
  if (typeof spatial?.["result"] === "string") spatial["result"] = rename(spatial["result"]);
  if (typeof spatial?.["ref"] === "string") spatial["ref"] = rename(spatial["ref"]);
  return copy;
}

/** A result's id or a surface's data id, at its path or quoted. */
const RESULT_IN_PATH = /(\/results\/)([rd]\d+)(?![\w])/g;
const QUOTED_RESULT = /(["'])([rd]\d+)\1/g;

/** The results a surface's source binds at their paths, by the session's ids or its own data ids. */
export function resultsBoundIn(ui: string): string[] {
  return [...new Set([...ui.matchAll(RESULT_IN_PATH)].map((match) => match[2]!))];
}

/** A surface's source with the results it binds, and the ones its events name, called by the ids `to` gives them. */
export function renamedResultsIn(ui: string, to: ReadonlyMap<string, string>): string {
  return ui
    .replace(RESULT_IN_PATH, (whole, prefix: string, id: string) => (to.has(id) ? prefix + to.get(id) : whole))
    .replace(QUOTED_RESULT, (whole, quote: string, id: string) => (to.has(id) ? quote + to.get(id) + quote : whole));
}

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
  if (stat.type === "count") return { places: 0, grouping: true };
  if (field?.type === "date") return undefined;
  const own = field?.format;
  if (stat.type === "min" || stat.type === "max") return fieldFormat(field);
  if (stat.type === "sum") return field ? { ...own, grouping: own?.grouping ?? true } : undefined;
  return { places: own?.places ?? 2, grouping: own?.grouping ?? true };
}

/**
 * How each column of a query's rows is drawn, where the map says: a field's, or a group's, as its field; a statistic by
 * what it counts. Columns it makes itself (calculated, a date's period) and ids have none, and are drawn as they are.
 */
export function columnFormats(
  layer: LayerInfo,
  query: Pick<PortQuery, "outFields" | "groupBy" | "statistics" | "calculated">,
  area?: { readonly layer: LayerInfo; readonly labelField: string },
): Record<string, ColumnFormat> {
  const field = (of: LayerInfo, name: string) => of.fields.find((each) => each.name === name);
  const made = new Set((query.calculated ?? []).map((column) => column.as));
  const formats: Record<string, ColumnFormat> = {};
  const set = (column: string, format: ColumnFormat | undefined) => {
    if (format && !made.has(column)) formats[column] = format;
  };
  if (area) set(area.labelField, fieldFormat(field(area.layer, area.labelField)));
  for (const name of [...query.outFields, ...(query.groupBy ?? [])]) set(name, fieldFormat(field(layer, name)));
  for (const stat of query.statistics ?? []) set(stat.as, statisticFormat(stat, field(layer, stat.field)));
  return formats;
}

/**
 * The columns a query asks for, by the names it gave them: its fields, groups, statistics and calculated columns, and,
 * for a feature query, the layer's object id, which every feature row carries.
 */
export function askedColumns(query: PortQuery, objectIdField: string | undefined): string[] {
  return [...new Set([
    ...(query.statistics || objectIdField === undefined ? [] : [objectIdField]), ...query.outFields, ...(query.groupBy ?? []),
    ...(query.statistics ?? []).map((stat) => stat.as), ...(query.calculated ?? []).map((column) => column.as),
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

/** The data model a surface is given: every result it binds, each at its path. */
export function resultsDataModel(results: readonly MapResult[]): Record<string, unknown> {
  return { results: Object.fromEntries(results.map((result) => [result.id, resultDataModel(result)])) };
}

/**
 * Where a result says, in the Host's words, what stands in place of its rows when it has none: what it waits on, or that
 * nothing matched; empty when it has rows. What draws its rows draws it instead (`withNoRows`); no model is told it.
 */
export const NO_ROWS = "none";

/** What a result with no rows shows in their place; empty when it has rows. */
export function noRowsLine(result: Pick<MapResult, "rows" | "waitingOn">): string {
  if (result.rows.length > 0) return "";
  return result.waitingOn !== undefined ? `Select features of “${result.waitingOn}”.` : "No results.";
}

/** What `layerFilter` says when the layer had none. */
export const NO_FILTER = "no filter";

/**
 * What a surface binds: the rows, and enough to label them honestly — with the
 * filter they are under, when they ran inside one; empty when the layer had
 * none, so no words of the Host's land in an answer's language. Beside them,
 * what the Host draws in their place when there are none (`NO_ROWS`).
 */
export function resultDataModel(result: MapResult): Record<string, unknown> {
  return {
    description: result.description,
    total: result.total,
    shown: result.rows.length,
    rows: result.rows,
    [NO_ROWS]: noRowsLine(result),
    ...(result.layerFilter !== undefined ? { filter: result.layerFilter === NO_FILTER ? "" : result.layerFilter } : {}),
  };
}

/**
 * The map's layers, beside the results: each surface that binds them is given
 * them as the map has them, and a panel keeps them so, whoever shows or hides
 * one. Not a query, so nothing about them is ever asked again or saved.
 */
const LAYERS = "/layers";

/** What each row of the map's layers has: its id, its title, the group holding it ("" when none), whether it is drawn, its legend. */
export const LAYER_COLUMNS = ["layer", "title", "group", "shown", "legend"] as const;

/** What each entry of a layer's legend has: its label, and its symbol as an image (`LegendEntry`). */
export const LEGEND_COLUMNS = ["label", "symbol"] as const;

/** Where the map's layers sit in a surface's data model, or a part of them: `layersPath("rows")`. */
export function layersPath(...parts: readonly (string | number)[]): string {
  return [LAYERS, ...parts].join("/");
}

/**
 * A data-model path read back, when it names the map's layers: the part, row and column it names, and into a row's
 * legend, the entry and its column. A row is `*` where the path is any row's, as inside a template over them.
 */
export function parseLayersPath(path: string): {
  readonly part?: string; readonly row?: string; readonly column?: string; readonly entry?: string; readonly entryColumn?: string;
} | undefined {
  if (path !== LAYERS && !path.startsWith(`${LAYERS}/`)) return undefined;
  const [part, row, column, entry, entryColumn] = path.slice(LAYERS.length + 1).split("/");
  return {
    ...(part ? { part } : {}), ...(row ? { row } : {}), ...(column ? { column } : {}),
    ...(entry ? { entry } : {}), ...(entryColumn ? { entryColumn } : {}),
  };
}

/** Whether a path, as a template iterates it, is a layer's legend: `/layers/rows/<n>/legend`, or `*` for each row's. */
export function isLegendPath(path: string): boolean {
  const named = parseLayersPath(path);
  return named?.part === "rows" && named.row !== undefined && named.column === "legend" && named.entry === undefined;
}

/** Whether a surface's source binds the map's layers. */
export function bindsLayers(ui: string): boolean {
  return /\$\/layers(?![\w])/.test(ui);
}

/**
 * The map's layers as a surface binds them: a row each. `followed`, where a panel keeps them as the map has them, also
 * which rows are shown (`selected`, by position, as a Check reads it); a surface drawn once, as in the chat, is not told,
 * so its checks draw no box.
 */
export function layersDataModel(
  layers: readonly LayerInfo[], map: Pick<MapPort, "isVisible" | "legend">, followed = false,
): Record<string, unknown> {
  const rows = layers.map((layer) => ({
    layer: layer.id, title: layer.title, group: layer.group ?? "", shown: map.isVisible(layer.id), legend: map.legend(layer.id),
  }));
  return { rows, ...(followed ? { selected: rows.flatMap((row, at) => (row.shown ? [at] : [])) } : {}) };
}

export interface ResultStore {
  /** The id the next result will get, for rows that name it. */
  nextId(): string;
  add(result: Omit<MapResult, "id">): MapResult;
  get(id: string): MapResult | undefined;
  list(): readonly MapResult[];
}

/** A reply can use the selected answer's handles and any results it creates itself.
 * The session's other results and what "these" refers to on the map are left alone. */
export function replyScope(store: ResultStore, targets: readonly string[]) {
  const earlier = new Set(store.list().map(result => result.id));
  const allowed = new Set(targets);
  const allows = (handle: string) => !earlier.has(resultOf(handle)) || allowed.has(resultOf(handle)) || allowed.has(handle);
  return {
    allows,
    refusal: (handle: string) => `"${handle}" is not from the selected answer or this turn. Selected handles: ${targets.join(", ") || "none"}. Use those for the referenced features, or clarify what the user means.`,
  };
}
export type ReplyScope = ReturnType<typeof replyScope>;

export function createResultStore(): ResultStore {
  const results: MapResult[] = [];
  const nextId = () => resultId(results.length + 1);
  return {
    nextId,
    add(result) {
      const stored = { ...result, id: nextId() };
      results.push(stored);
      return stored;
    },
    get: (id) => results.find((result) => result.id === id),
    list: () => results,
  };
}
