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
 * - **derive**: a new source from a change to a panel's current one: new
 *   arguments for some of its queries, new Express, or both
 *   (`deriveSource`). Nothing about it is trusted for where it came from.
 *
 * Nothing else asks a kept query again or renumbers one
 * (`tests/boundaries.test.ts`).
 */

import type { SendUi, AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { componentsOf, eventsOf } from "@agentic-workspace/a2ui/tree.js";
import { AppDefinitionError, checkWidget, type Widget } from "@agentic-workspace/definition/app-definition.js";
import { handlesOf, parseHandle, renamedHandles, renamedResultsIn, resultId, resultOf, type MapResult } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { refreshProblem } from "./answer-checks.js";
import { withFilterActions } from "./filter-control.js";
import { boundResults } from "./result-bindings.js";

/** What a surface is drawn from: its Express, and the queries behind its bindings, r1, r2… in order. */
export type Source = Pick<Widget, "queries" | "ui" | "follows">;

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
  ask?(args: Readonly<Record<string, unknown>>): Promise<MapResult>;
}

/** A date written as a value: what compares a date field to one day. */
const DATE_LITERAL = /\b(?:DATE|TIMESTAMP)\s*'[^']*'|'\d{4}-\d{2}-\d{2}[^']*'/i;

/** The numbers a text states, as digits: "1,250" and "1250" are one. */
function numbersIn(text: string): string[] {
  return [...text.replace(/\$\{[^}]*\}/g, "").matchAll(/\d+(?:[.,]\d+)*/g)].map((match) => match[0].replace(/,/g, ""));
}

/** The words a surface writes itself: literal strings, not names, bindings or what its buttons and filters send. */
function wordsOf(messages: readonly AgentToRendererMessage[]): string[] {
  const words: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === "string") {
      if (!/^[A-Za-z_][\w-]*$/.test(node)) words.push(node);
    } else if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === "object" && !("@path" in node) && !("event" in node)) {
      for (const [key, value] of Object.entries(node)) {
        if (key !== "id" && key !== "component" && key !== "action" && key !== "componentId" && key !== "path") walk(value);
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
  const stated = [...new Set([...said, ...wordsOf(surface.messages)].flatMap(numbersIn))].filter((number) => !held.has(number));
  if (stated.length > 0) {
    problems.push(`its words state ${stated.join(", ")}, which its queries do not ask for: a number seen when it was made.`
      + " Bind the value from a result, or leave it out.");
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

/** The queries renumbered r1, r2… in the order they ran, so one names only those before it, and the Express with them. */
function renumbered(asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, ui: string): Pick<Source, "queries" | "ui"> {
  const order = [...asked.keys()].sort((a, b) => parseHandle(a)!.n - parseHandle(b)!.n);
  const to = new Map(order.map((id, index) => [id, resultId(index + 1)]));
  return { queries: order.map((id) => ({ id: to.get(id)!, args: renamedHandles(asked.get(id)!, to) })), ui: renamedResultsIn(ui, to) };
}

/** The source of an accepted surface, any panel's: how it is made, or why it cannot be made again. */
export function captureSource(
  surface: AcceptedSurface, session: MapSession, follows?: Source["follows"],
): { readonly source: Source } | { readonly problems: readonly string[] } {
  const { asked, problems } = askedBehind(surface.shows, session);
  if (problems.length > 0) return { problems };
  return { source: { ...renumbered(asked, surface.ui), ...(follows ? { follows } : {}) } };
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
  surface: AcceptedSurface, meta: Pick<Widget, "key" | "title" | "purpose" | "follows">, session: MapSession,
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
export async function openSource(source: Source, { session, sendUi, surfaceId, ask = (args) => session.replay(args) }: OpenOptions): Promise<OpenedSurface> {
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
  const unrefreshable = refreshProblem(source.follows, messages, session.results, "follows");
  if (unrefreshable) throw new Error(unrefreshable);
  return { surfaceId, ui, messages: withFilterActions(messages, session.results), shows: boundResults(messages) };
}

/** A change to a source: new arguments for some of its queries, by id, new Express binding r1, r2…, or both. */
export interface SourceChange {
  readonly queries?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly ui?: string;
}

/**
 * The source `change` makes of `current`, opened as any source is: its queries
 * asked as new results, its Express through every check. Refused with why, in
 * the source's own ids: a query it has not, or a surface that no longer holds,
 * such as columns the Express binds that a changed query no longer gives.
 */
export async function deriveSource(
  current: Source, change: SourceChange, open: OpenOptions,
): Promise<{ readonly source: Source; readonly opened: OpenedSurface } | { readonly problems: readonly string[] }> {
  const ids = current.queries.map(({ id }) => id);
  const unknown = Object.keys(change.queries ?? {}).filter((id) => !ids.includes(id));
  if (unknown.length > 0) return { problems: [`it changes ${unknown.join(", ")}, which the source has no query for: its queries are ${ids.join(", ")}`] };
  if (Object.keys(change.queries ?? {}).length === 0 && change.ui === undefined) return { problems: ["it changes nothing: give new arguments for a query, new ui, or both"] };
  const source: Source = {
    queries: current.queries.map((query) => ({ id: query.id, args: change.queries?.[query.id] ?? query.args })),
    ui: change.ui ?? current.ui,
    ...(current.follows ? { follows: current.follows } : {}),
  };
  const to = new Map<string, string>();
  try {
    const opened = await openSource(source, {
      ...open,
      ask: async (args) => {
        const result = await (open.ask ?? ((each) => open.session.replay(each)))(args);
        to.set(result.id, source.queries[to.size]!.id);
        return result;
      },
    });
    return { source, opened };
  } catch (error) {
    // What the session called the new results is told as the source calls them.
    return { problems: [renamedResultsIn(error instanceof Error ? error.message : String(error), to)] };
  }
}
