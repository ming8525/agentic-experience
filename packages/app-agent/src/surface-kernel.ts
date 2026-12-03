/**
 * The source kernel: what every surface is drawn from, and all that is done
 * with one. A source is a surface's Express and the queries behind its
 * bindings, numbered r1, r2… in the order they ran; a widget (`Widget`) is a
 * source with a key, a title, a purpose and `follows`, kept with the app.
 *
 * - **capture**: the source of an accepted surface (`captureSource`), or the
 *   widget one makes (`captureWidget`), as the model called its queries and
 *   sent its Express, never what it showed;
 * - **open**: a source made again with no model, its queries asked as new
 *   results and its Express compiled through `send_ui`'s checks against the
 *   map as it is then (`openSource`); one that no longer holds throws why;
 * - **check**: what a widget may not hold, because it would be true only the
 *   day it was made (`widgetProblems`): words that state a number its queries
 *   do not ask, a fixed date, features or a row chosen by id, a place found in
 *   that conversation;
 * - **measure**: how much an opened source's results hold (`measureSource`):
 *   rows, distinct values, nulls, and flags for what is likely weak. Advice
 *   for whoever made it, never a refusal;
 * - **derive**: a new source from a change to a panel's current one: new
 *   arguments for some of its queries, new Express, or both
 *   (`deriveSource`), written in the source's ids or in the handles the
 *   session holds its results under (`HeldSource`). Nothing about it is
 *   trusted for where it came from.
 *
 * Nothing else asks a kept query again or renumbers one
 * (`tests/boundaries.test.ts`).
 */

import type { SendUi, AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { componentsOf, eventsOf } from "@agentic-workspace/a2ui/tree.js";
import type { ColumnMeasure, ResultMeasure, SourceFlag, SourceMeasure } from "@agentic-workspace/core/model/surface-measures.js";
import { AppDefinitionError, checkWidget, type Widget } from "@agentic-workspace/definition/app-definition.js";
import { handlesOf, parseHandle, renamedHandles, renamedResultsIn, resultId, resultOf, resultsBoundIn, type MapResult, type Replacing } from "@agentic-workspace/map/results.js";
import { NO_VALUE, type MapSession } from "@agentic-workspace/map/session.js";
import { refreshProblem } from "./answer-checks.js";
import { withFilterActions } from "./filter-control.js";
import { boundResults } from "./result-bindings.js";

/** What a surface is drawn from: its Express, and the queries behind its bindings, r1, r2… in order. */
export type Source = Pick<Widget, "queries" | "ui" | "follows">;

/** A source captured in a conversation, with the session's result each of its queries stands for, by the source's id. */
export interface HeldSource {
  readonly source: Source;
  readonly held: ReadonlyMap<string, string>;
}

/** A surface `send_ui`'s checks accepted, before the Host put data in. */
export interface AcceptedSurface {
  /** The Express it was accepted from. */
  readonly ui: string;
  readonly messages: readonly AgentToRendererMessage[];
  /** The results it binds. */
  readonly shows: readonly string[];
}

/** A source made again, ready to show. */
export interface OpenedSurface extends AcceptedSurface {
  readonly surfaceId: string;
  /** Rewritten to the results this session minted. */
  readonly ui: string;
}

/** How a source is opened: on which session, through which checks, under which surface id. */
export interface OpenOptions {
  readonly session: MapSession;
  readonly sendUi: SendUi;
  readonly surfaceId: string;
  /** How each query is asked: by default as the app asks a kept one; a widget's author asks as their own calls. */
  ask?(args: Readonly<Record<string, unknown>>, replacing?: Replacing): Promise<MapResult>;
  /** Said when the surface would break `follows`, where whoever opens it cannot leave `follows` out. */
  followsKept?: string;
}

/** A date written as a value: what compares a date field to one day. */
const DATE_LITERAL = /\b(?:DATE|TIMESTAMP)\s*'[^']*'|'\d{4}-\d{2}-\d{2}[^']*'/i;

/** The numbers a text states, as digits: "1,250" and "1250" are one. */
function numbersIn(text: string): string[] {
  return numbersAt(text).map(({ number }) => number);
}

/** Each number a text states, with what is just before it, and the words around it to quote. */
function numbersAt(text: string): { readonly number: string; readonly before: string; readonly phrase: string }[] {
  const plain = text.replace(/\$\{[^}]*\}/g, "…");
  return [...plain.matchAll(/\d+(?:[.,]\d+)*/g)].map((match) => {
    const start = match.index, end = start + match[0].length;
    const from = Math.max(0, start - 24), to = Math.min(plain.length, end + 24);
    const phrase = `${from > 0 ? "…" : ""}${plain.slice(from, to).trim()}${to < plain.length ? "…" : ""}`;
    return { number: match[0].replace(/,/g, ""), before: plain.slice(0, start), phrase };
  });
}

/**
 * Whether a number in words is one a widget may state whatever its data: none or one ("0 incidents", a "0.0" pattern),
 * or a number the queries ask, shortened after a dash or an apostrophe ("2000–07", "’07" for 2007).
 */
function statedFreely(number: string, before: string, held: ReadonlySet<string>): boolean {
  if (Number(number) === 0 || Number(number) === 1) return true;
  return /[-‐–—/'’]\s*$/.test(before) && [...held].some((each) => each.length > number.length && each.endsWith(number));
}

/**
 * Where a chart's spec holds an expression or a format, not words: `datum.n * 100 / datum.total` or ".1%" states no
 * number anyone sees.
 */
const EXPRESSION_KEYS = new Set(["calculate", "filter", "expr", "labelExpr", "test", "signal", "format", "timeFormat"]);

/** The words a surface writes itself: literal strings, not names, bindings, expressions or what its buttons and filters send. */
function wordsOf(messages: readonly AgentToRendererMessage[]): string[] {
  const words: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === "string") {
      if (!/^[A-Za-z_][\w-]*$/.test(node)) words.push(node);
    } else if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === "object" && !("@path" in node) && !("event" in node)) {
      for (const [key, value] of Object.entries(node)) {
        if (key !== "id" && key !== "component" && key !== "action" && key !== "componentId" && key !== "path" && !EXPRESSION_KEYS.has(key)) walk(value);
      }
    }
  };
  componentsOf(messages).forEach(walk);
  return words;
}

/** What in a widget would be true only when it was made, each with what to do instead. */
function frozenProblems(
  surface: AcceptedSurface, said: readonly string[], asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, session: MapSession,
): string[] {
  const problems: string[] = [];
  const description = (id: string) => String(asked.get(id)?.["description"] ?? id);
  for (const [id, args] of asked) {
    const spatial = args["spatial"] as { place?: unknown } | undefined;
    if (spatial?.place !== undefined) {
      problems.push(`"${description(id)}" is near a place found in this conversation, which is not found again when the widget opens.`
        + " Ask about an area of a layer instead.");
    }
    const base = typeof args["base"] === "string" ? args["base"].trim() : undefined;
    if (base && parseHandle(base)?.row !== undefined) {
      problems.push(`"${description(id)}" is within one row (${base}) of an earlier answer, chosen by its position. Ask with that row's condition in the where clause.`);
    } else if (base && session.results.get(base)?.kind === "features") {
      problems.push(`"${description(id)}" is within the features ${base} found, fixed by their ids. Ask with that condition in the where clause.`);
    }
    const ref = (args["spatial"] as { ref?: unknown } | undefined)?.ref;
    if (typeof ref === "string" && parseHandle(ref)?.row !== undefined) {
      problems.push(`"${description(id)}" is within the features one row (${ref.trim()}) of an earlier answer counted, chosen by its position.`
        + " Ask within them by spatial { layer, where } with that row's condition.");
    }
    const wheres: string[] = [];
    JSON.stringify(args, (key, value: unknown) => {
      if (key === "where" && typeof value === "string") wheres.push(value);
      return value;
    });
    const dated = wheres.find((where) => DATE_LITERAL.test(where));
    if (dated) {
      problems.push(`"${description(id)}" compares a date to a fixed day (${dated}), which grows stale.`
        + " Ask relative to the current date, or let a Filter control choose.");
    }
  }
  for (const { name, context } of eventsOf(componentsOf(surface.messages))) {
    for (const [key, value] of Object.entries(context ?? {})) {
      if (typeof value === "string" && parseHandle(value)?.row !== undefined) {
        problems.push(`a "${name}" button names row ${value.trim()} by its position. Bind it to the row ($ref inside the row's template).`);
      } else if ((key === "objectId" || key === "objectIds") && (typeof value === "number" || Array.isArray(value))) {
        problems.push(`a "${name}" button names features by their ids. Bind it to the row ($objectId inside the row's template).`);
      } else if (key === "place" && typeof value === "string") {
        problems.push(`a "${name}" button names a place found in this conversation, which is not found again when the widget opens.`);
      }
    }
  }
  // A number in words is something the answer saw, unless the question asked it: its arguments, or its description,
  // which is written before the query runs ("the last 30 days" asked as 29 days before today).
  const held = new Set([...asked.values()].flatMap((args) => {
    const layers = session.port.layers.filter((layer) => JSON.stringify(args).includes(JSON.stringify(layer.id))).map((layer) => layer.title);
    return numbersIn(JSON.stringify(args) + " " + layers.join(" "));
  }));
  const stated = new Map<string, string>();
  for (const text of [...said, ...wordsOf(surface.messages)]) {
    for (const { number, before, phrase } of numbersAt(text)) {
      if (!held.has(number) && !statedFreely(number, before, held) && !stated.has(number)) stated.set(number, phrase);
    }
  }
  if (stated.size > 0) {
    problems.push(`its words state ${[...stated].map(([number, phrase]) => `${number} (in “${phrase}”)`).join(", ")}, which its queries do not ask for:`
      + " a number seen when it was made. Bind the value from a result, or leave it out.");
  }
  return problems;
}

/** The queries behind what a surface binds, by the session's ids, with the ones those name; and those that cannot be asked again. */
function askedBehind(shows: readonly string[], session: MapSession): { readonly asked: Map<string, Readonly<Record<string, unknown>>>; readonly problems: string[] } {
  const problems: string[] = [];
  const asked = new Map<string, Readonly<Record<string, unknown>>>();
  const visit = (id: string): void => {
    if (asked.has(id)) return;
    const args = session.askedOf(id);
    if (!args) {
      problems.push(`${id} was not made by a query, so it cannot be made again.`);
      return;
    }
    asked.set(id, args);
    handlesOf(args).map(resultOf).forEach(visit);
  };
  shows.forEach(visit);
  return { asked, problems };
}

/** The queries renumbered r1, r2… in the order they ran, so one names only those before it, and the Express with them; and the session's id of each. */
function renumbered(asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, ui: string): Pick<Source, "queries" | "ui"> & Pick<HeldSource, "held"> {
  const order = [...asked.keys()].sort((a, b) => parseHandle(a)!.n - parseHandle(b)!.n);
  const to = new Map(order.map((id, index) => [id, resultId(index + 1)]));
  return {
    queries: order.map((id) => ({ id: to.get(id)!, args: renamedHandles(asked.get(id)!, to) })), ui: renamedResultsIn(ui, to),
    held: new Map(order.map((id) => [to.get(id)!, id])),
  };
}

/** The source of an accepted surface, any panel's: how it is made, and the results it stands for; or why it cannot be made again. */
export function captureSource(
  surface: Pick<AcceptedSurface, "ui" | "shows">, session: MapSession, follows?: Source["follows"],
): HeldSource | { readonly problems: readonly string[] } {
  const { asked, problems } = askedBehind(surface.shows, session);
  if (problems.length > 0) return { problems };
  const { held, ...made } = renumbered(asked, surface.ui);
  return { source: { ...made, ...(follows ? { follows } : {}) }, held };
}

/**
 * The source of what a panel shows now: the answer it shows, whose Express
 * binds the results it was answered with, and `now`, the results in their
 * place since the panel was asked again on the map, in the same order.
 */
export function capturePanel(
  answer: Pick<AcceptedSurface, "ui" | "shows">, now: readonly string[], session: MapSession, follows?: Source["follows"],
): HeldSource | { readonly problems: readonly string[] } {
  const ui = renamedResultsIn(answer.ui, new Map(answer.shows.map((id, index) => [id, now[index] ?? id])));
  return captureSource({ ui, shows: now }, session, follows);
}

/** A held source's queries and Express as the session calls its results: the handles a turn sees. */
export function sourceAsHeld({ source, held }: HeldSource): Pick<Source, "queries" | "ui"> {
  return {
    queries: source.queries.map(({ id, args }) => ({ id: held.get(id) ?? id, args: renamedHandles(args, held) })),
    ui: renamedResultsIn(source.ui, held),
  };
}

/** What in an accepted surface would not hold as a widget: what cannot be asked again, or is true only today. `said` is its own words. */
export function widgetProblems(surface: AcceptedSurface, said: readonly string[], session: MapSession): string[] {
  const { asked, problems } = askedBehind(surface.shows, session);
  return [...new Set([...problems, ...frozenProblems(surface, said, asked, session)])];
}

/**
 * The widget an accepted surface makes, named by `meta`, or what in it would
 * be true only today, or would not open again.
 */
export function captureWidget(
  surface: AcceptedSurface, meta: Pick<Widget, "key" | "title" | "purpose" | "follows" | "icon">, session: MapSession,
): { readonly widget: Widget } | { readonly problems: readonly string[] } {
  const problems = widgetProblems(surface, [meta.title, meta.purpose], session);
  if (problems.length > 0) return { problems };
  const { follows, ...named } = meta;
  try {
    return { widget: checkWidget({ ...named, ...renumbered(askedBehind(surface.shows, session).asked, surface.ui), ...(follows ? { follows } : {}) }) };
  } catch (error) {
    if (error instanceof AppDefinitionError) return { problems: [error.message] };
    throw error;
  }
}

/**
 * Makes a source again: each query asked as a new result, the surface through
 * `sendUi`, as a turn's would be. Throws why, when a query or the surface no
 * longer holds.
 */
export async function openSource(source: Source, { session, sendUi, surfaceId, ask = (args) => session.replay(args), followsKept }: OpenOptions): Promise<OpenedSurface> {
  const ids = source.queries.map(({ id }) => id);
  // Before any is asked, while an id it binds cannot yet be one just made.
  const unasked = resultsBoundIn(source.ui).find((id) => !ids.includes(id));
  if (unasked) throw new Error(`the surface binds ${unasked}, which none of its queries makes: bind ${ids.join(", ")}, its queries in order`);
  const to = new Map<string, string>();
  for (const { id, args } of source.queries) {
    try {
      to.set(id, (await ask(renamedHandles(args, to))).id);
    } catch (error) {
      throw new Error(`"${String(args["description"] ?? id)}" could not be asked: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const ui = renamedResultsIn(source.ui, to);
  const messages = sendUi.parse({ ui }, surfaceId);
  const stray = boundResults(messages).find((id) => ![...to.values()].includes(id));
  if (stray) throw new Error(`the surface binds ${stray}, which none of its queries makes: bind ${source.queries.map(({ id }) => id).join(", ")}, its queries in order`);
  const unrefreshable = refreshProblem(source.follows, messages, session.results, "follows", followsKept);
  if (unrefreshable) throw new Error(unrefreshable);
  return { surfaceId, ui, messages: withFilterActions(messages, session.results), shows: boundResults(messages) };
}

/** A change to a source: new arguments for some of its queries, new Express, or both; naming its queries by their ids, or by the handles it is held under. */
export interface SourceChange {
  readonly queries?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly ui?: string;
}

/** How a derived source is opened: as any source is, and, for one held in a conversation, by the handles a turn sees. */
export interface DeriveOptions extends OpenOptions {
  /**
   * The results the source stands for (`HeldSource.held`). The change and its
   * refusals name the source's queries by them, and a query the change leaves
   * alone, naming none it changes, keeps its result rather than being asked again.
   */
  readonly held?: ReadonlyMap<string, string>;
}

/**
 * The source `change` makes of `current`, opened as any source is: the queries
 * it changes asked by `open.ask`, the ones naming them asked again as a kept
 * query is, its Express through every check. Refused with why, named as the
 * change names the queries: one the source has not, a changed query naming
 * another result than the source's own before it, Express binding a result
 * neither makes, or a surface that no longer holds, such as columns the Express
 * binds that a changed query no longer gives.
 */
export async function deriveSource(
  current: Source, change: SourceChange, open: DeriveOptions,
): Promise<{ readonly source: Source; readonly opened: OpenedSurface } | { readonly problems: readonly string[] }> {
  const ids = current.queries.map(({ id }) => id);
  const named = ids.map((id) => open.held?.get(id) ?? id);
  /** The source's query each name stands for. */
  const idOf = new Map(named.map((name, index) => [name, ids[index]!]));
  const changes = Object.entries(change.queries ?? {});
  const unknown = changes.map(([name]) => name).filter((name) => !idOf.has(name));
  if (unknown.length > 0) return { problems: [`it changes ${unknown.join(", ")}, which the source has no query for: its queries are ${named.join(", ")}`] };
  if (changes.length === 0 && change.ui === undefined) return { problems: ["it changes nothing: give new arguments for a query, new ui, or both"] };
  const problems: string[] = [];
  for (const [name, args] of changes) {
    const before = named.slice(0, named.indexOf(name));
    const outside = handlesOf(args).find((handle) => !before.includes(resultOf(handle)));
    if (outside) {
      problems.push(`the query for ${name} names ${outside}, which is not one of the source's queries before it (${before.join(", ") || "none"}):`
        + " a change stays within the source's own queries");
    }
  }
  // Checked as the change names them, before any is asked: an id it binds is never taken for one just made.
  const unbound = change.ui === undefined ? undefined : resultsBoundIn(change.ui).find((id) => !idOf.has(id));
  if (unbound) problems.push(`the ui binds ${unbound}, which neither the change nor the source makes: bind ${named.join(", ")}`);
  if (problems.length > 0) return { problems };

  const changed = new Map(changes.map(([name, args]) => [idOf.get(name)!, renamedHandles(args, idOf)]));
  const source: Source = {
    queries: current.queries.map((query) => ({ id: query.id, args: changed.get(query.id) ?? query.args })),
    ui: change.ui === undefined ? current.ui : renamedResultsIn(change.ui, idOf),
    ...(current.follows ? { follows: current.follows } : {}),
  };
  // Asked again: what the change gives new arguments, and what names one asked again.
  const again = new Set<string>();
  for (const { id, args } of source.queries) {
    if (changed.has(id) || handlesOf(args).some((handle) => again.has(resultOf(handle)))) again.add(id);
  }
  const replay = (args: Readonly<Record<string, unknown>>) => open.session.replay(args);
  /** The session's results, as the change names the queries they are of. */
  const to = new Map<string, string>();
  let next = 0;
  try {
    const opened = await openSource(source, {
      ...open,
      // A derived source keeps its source's follows, so a change cannot leave it out.
      followsKept: "A change keeps what the source follows; to show this without it, draw a new surface.",
      ask: async (args) => {
        const { id } = source.queries[next++]!;
        const held = open.held?.get(id);
        const same = held !== undefined && !again.has(id) ? open.session.results.get(held) : undefined;
        // A changed query is asked with the one it replaces: what they share is the source's own, not kept from another question.
        const where = current.queries.find((query) => query.id === id)?.args["where"];
        const result = same ?? await (changed.has(id) && open.ask
          ? open.ask(args, { ...(typeof where === "string" ? { where } : {}), ...(held !== undefined ? { result: held } : {}) })
          : replay(args));
        to.set(result.id, held ?? id);
        return result;
      },
    });
    return { source, opened };
  } catch (error) {
    // Told as the change names them: a refusal names results bare ("r4 ran…") as well as at their paths.
    const said = error instanceof Error ? error.message : String(error);
    return { problems: [said.replace(/\br\d+\b/g, (id) => to.get(id) ?? id)] };
  }
}

/** A column is mostly null above this share of its rows: a preference, tuned from live runs. */
export const MOSTLY_NULL_SHARE = 0.5;

const blank = (value: unknown): boolean => value === null || value === undefined || value === "" || value === NO_VALUE;

/**
 * How much each result a source shows holds, with the query it was asked by (`MapSession.askedOf`): numbers and
 * flags, never a value, and nothing refused. Columns are measured on the rows kept, which `whole` says are all.
 */
export function measureSource(shown: readonly { readonly result: MapResult; readonly asked?: Readonly<Record<string, unknown>> }[]): SourceMeasure {
  const results = shown.map(({ result, asked }): ResultMeasure => {
    const { rows } = result;
    const groupBy = asked?.["groupBy"];
    const grouped = result.kind === "statistics" && ((Array.isArray(groupBy) ? groupBy.length > 0 : Boolean(groupBy)) || asked?.["groupByArea"] !== undefined);
    const columns = result.columns.filter((name) => name !== "objectId" && name !== "ref").map((name): ColumnMeasure => {
      const values = rows.map((row) => row[name]);
      const held = values.filter((value) => !blank(value));
      return {
        name,
        distinct: new Set(held.map((value) => JSON.stringify(value))).size,
        nullShare: rows.length === 0 ? 0 : Math.round((100 * (values.length - held.length)) / rows.length) / 100,
      };
    });
    const flags: SourceFlag[] = [];
    if (result.total === 0 || rows.length === 0) flags.push("empty");
    if ((grouped && result.total === 1) || (rows.length >= 2 && columns.some((column) => column.distinct === 1 && column.nullShare === 0))) flags.push("single");
    if (rows.length > 0 && columns.some((column) => column.nullShare > MOSTLY_NULL_SHARE)) flags.push("mostlyNull");
    return { id: result.id, kind: result.kind, total: result.total, rows: rows.length, whole: rows.length >= result.total, grouped, columns, flags };
  });
  return { results, flags: [...new Set(results.flatMap((result) => result.flags))] };
}

/** How much each result an opened source shows holds, with the query it was asked by. */
export function measureOpened(opened: Pick<OpenedSurface, "shows">, session: MapSession): SourceMeasure {
  return measureSource(opened.shows.flatMap((id) => {
    const result = session.results.get(id);
    const asked = session.askedOf(id);
    return result ? [{ result, ...(asked ? { asked } : {}) }] : [];
  }));
}
