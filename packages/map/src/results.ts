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

import type { Condition, Row, ViewExtent } from "./port.js";

/** Rows a result keeps for a surface to bind. A query may match more; the count says so. */
export const MAX_RESULT_ROWS = 200;

/** Rows a result's tool reply shows the model. */
export const SAMPLE_ROWS = 10;

export interface RowCondition {
  readonly condition: Condition;
  /** The comparison choosing the row's group alone, without its query's where or filter: what a widget's choice adds to its own. */
  readonly group?: string;
  /** The place, as a reply says it, when the condition has one. */
  readonly place?: string;
}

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
  /**
   * The map's view it ran inside, when its place was the view: asked again,
   * it runs inside the view as it is then (`MapSession.requery`).
   */
  readonly view?: ViewExtent;
  /** Everything that matched: features for a feature query, groups for statistics. */
  readonly total: number;
  /** Matching nothing: each string value its where clause compared that no feature holds, with the values the layer does, as its reply says. */
  readonly unheld?: readonly string[];
  /** Column names, in order. A feature row also has `objectId`. */
  readonly columns: readonly string[];
  readonly rows: readonly Row[];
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

/** The data model a surface is given: every result it binds, each at its path. */
export function resultsDataModel(results: readonly MapResult[]): Record<string, unknown> {
  return { results: Object.fromEntries(results.map((result) => [result.id, resultDataModel(result)])) };
}

/** What `layerFilter` says when the layer had none. */
export const NO_FILTER = "no filter";

/**
 * What a surface binds: the rows, and enough to label them honestly — with the
 * filter they are under, when they ran inside one; empty when the layer had
 * none, so no words of the Host's land in an answer's language.
 */
export function resultDataModel(result: MapResult): Record<string, unknown> {
  return {
    description: result.description,
    total: result.total,
    shown: result.rows.length,
    rows: result.rows,
    ...(result.layerFilter !== undefined ? { filter: result.layerFilter === NO_FILTER ? "" : result.layerFilter } : {}),
  };
}

export interface ResultStore {
  /** The id the next result will get, for rows that name it. */
  nextId(): string;
  add(result: Omit<MapResult, "id">): MapResult;
  get(id: string): MapResult | undefined;
  list(): readonly MapResult[];
}

/** A reply can use the selected answer's handles and any results it creates itself.
 * The session's other results and its actual map focus are left alone. */
export function replyScope(store: ResultStore, targets: readonly string[]) {
  const earlier = new Set(store.list().map(result => result.id));
  const allowed = new Set(targets);
  const root = (handle: string) => handle.split("/")[0]!;
  const allows = (handle: string) => !earlier.has(root(handle)) || allowed.has(root(handle)) || allowed.has(handle);
  return {
    allows,
    refusal: (handle: string) => `"${handle}" is not from the selected answer or this turn. Selected handles: ${targets.join(", ") || "none"}. Use those for the referenced features, or clarify what the user means.`,
  };
}
export type ReplyScope = ReturnType<typeof replyScope>;

export function createResultStore(): ResultStore {
  const results: MapResult[] = [];
  const nextId = () => `r${results.length + 1}`;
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
