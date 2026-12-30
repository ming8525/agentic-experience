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

import type { ColumnFormat } from "./columns.js";
import { parseHandle, resultId, resultOf } from "./handles.js";
import type { Condition, Row, ViewExtent } from "./port.js";
import type { ResultInput } from "./result-inputs.js";

/** Rows a result keeps for a surface to bind. A query may match more; the count says so. */
export const MAX_RESULT_ROWS = 200;

/** Rows a result's tool reply shows the model. */
export const SAMPLE_ROWS = 10;

export interface RowCondition {
  readonly condition: Condition;
  /** What the row's group is called, in its values ("ROBBERY · 2015"), for what a person reads. */
  readonly label?: string;
  /** The place, as a reply says it, when the condition has one. */
  readonly place?: string;
}

/**
 * A condition a result keeps from an earlier turn's question: named by its
 * handle (an action's target, a place found then) or copied from its where
 * clause. A follow-up may mean it, or may not; an answer that keeps one is not
 * let to keep it silently.
 */
export interface KeptCondition {
  /** The earlier result's id or row's ref, or the place's id. */
  readonly from: string;
  /** What that was: the result's description, or the place's name. */
  readonly description: string;
  /** The part of its where clause copied, when it was copied rather than named. */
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
  /** What its query's own order and count kept (`MapResult.cut`): "the first 10 by Population, highest first". */
  readonly cut?: string;
}

/**
 * Why a result holds fewer rows than its definition matches: its query's own count or top per group (`query`), so its rows
 * are not what copying its definition asks; or only the rows a result keeps (`cap`, `MAX_RESULT_ROWS`), so copying its
 * definition asks every one it matched.
 */
export type Cut = "query" | "cap";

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
   * Absent when it ignored the filter: only a result with one can be queried
   * again on a new filter (`MapSession.requery`).
   */
  readonly layerFilter?: string;
  /** That filter in words, for what a person reads: as the model described it, or the result or row it was set by. */
  readonly layerFilterWords?: string;
  /** That filter as it was set, with its place in the Host's words: what a surface kept without the filter takes it from. Absent when it had none. */
  readonly ranInside?: { readonly condition: Condition; readonly placeWords?: string };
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
  /** Absent when it holds every row its definition matches. */
  readonly cut?: Cut;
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

/** What `layerFilter` says when the layer had none. */
export const NO_FILTER = "no filter";

/**
 * A result a saved workspace's panel showed, which is not saved: what it was and how it was asked, never what it held.
 * There is no result under its id until the panel is asked again with it.
 */
export interface LapsedResult extends Pick<MapResult, "id" | "layerId" | "description" | "kept" | "opened"> {
  /** How it was asked, as queryFeatures arguments a model may copy. */
  readonly definition: Readonly<Record<string, unknown>>;
  /** The result its panel showed in its place when the workspace was saved, asked again since. */
  readonly now?: string;
}

export interface ResultStore {
  /** The id the next result will get, for rows that name it. */
  nextId(): string;
  /** `id`: that of a lapsed result, whose panel is asked again; else the next. */
  add(result: Omit<MapResult, "id">, id?: string): MapResult;
  get(id: string): MapResult | undefined;
  /** In the order of their ids. */
  list(): readonly MapResult[];
  /** A saved workspace's results taken back under their ids, before any other: the next id is `next`'s. */
  recall(saved: { readonly results: readonly MapResult[]; readonly lapsed: readonly LapsedResult[]; readonly next: number }): void;
  /** What an id was, while no result is held under it. */
  lapsed(id: string): LapsedResult | undefined;
  lapses(): readonly LapsedResult[];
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
  const lapsed = new Map<string, LapsedResult>();
  let next = 1;
  const nextId = () => resultId(next);
  const numberOf = (id: string) => parseHandle(id)!.n;
  return {
    nextId,
    add(result, id) {
      const stored = { ...result, id: id ?? nextId() };
      if (id === undefined) next += 1;
      lapsed.delete(stored.id);
      const after = results.findIndex((each) => numberOf(each.id) > numberOf(stored.id));
      results.splice(after < 0 ? results.length : after, 0, stored);
      return stored;
    },
    get: (id) => results.find((result) => result.id === id),
    list: () => results,
    recall(saved) {
      results.push(...saved.results);
      for (const each of saved.lapsed) lapsed.set(each.id, each);
      next = saved.next;
    },
    lapsed: (id) => lapsed.get(id),
    lapses: () => [...lapsed.values()],
  };
}
