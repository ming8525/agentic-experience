/**
 * Widgets (`Widget`): what an app can show without generating, made in the
 * builder by its model in author mode (`map-agent.ts`), and made again each
 * time one opens.
 *
 * What is kept is how a widget is made, never what it showed: the query
 * behind each result its surface binds, as the model called it, with the ones
 * those name, and its Express as the model sent it. What would be true only
 * on the day it was made is refused when it is taken (`captureWidget`): words
 * that state a number its queries do not hold, a fixed date, features or a
 * row chosen by id, a place found in that conversation.
 *
 * Opening runs the queries again and compiles the surface through the checks
 * a turn's own are held to, against the map as it is then (`openWidget`). A
 * widget whose query or surface no longer holds does not open, and says why.
 *
 * A widget may ask which one: a later query names `<id>/chosen` as its base or
 * spatial ref — the row of `id`, a breakdown, that its Choice control chose —
 * and is asked without it while nothing is. A base chosen is the row's group
 * added to the query's where, so the query stays inside the layer's filter,
 * chosen or not, as one that follows the filter must. The choice is the conversation's,
 * kept by the groups it names, never stored; a click runs `CHOOSE_ACTION`.
 */

import type { SendUi, AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { choiceApi } from "@agentic-workspace/a2ui/filter.js";
import { boundPath } from "@agentic-workspace/a2ui/table.js";
import { componentsOf, eventsOf } from "@agentic-workspace/a2ui/tree.js";
import { AppDefinitionError, checkWidget, type RefreshOn, type Widget } from "@agentic-workspace/definition/app-definition.js";
import { resultPath, type MapResult } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { refreshProblem } from "./answer-checks.js";
import { withFilterActions } from "./filter-control.js";
import { boundResults } from "./result-bindings.js";

/** An accepted surface, as a widget is taken from it. */
export interface WidgetSource {
  /** The Express it was accepted from. */
  readonly ui: string;
  /** What it was accepted as, before the Host put data in. */
  readonly messages: readonly AgentToRendererMessage[];
  /** The results it binds. */
  readonly shows: readonly string[];
  readonly follows?: readonly RefreshOn[];
}

/** A widget made again, ready to show. */
export interface OpenedWidget {
  readonly surfaceId: string;
  /** Rewritten to the results this conversation minted. */
  readonly ui: string;
  readonly messages: readonly AgentToRendererMessage[];
  readonly shows: readonly string[];
  /** Each query as the widget keeps it, `<id>/chosen` and all, by the id this conversation minted it. */
  readonly asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
}

/** What a widget's Choice sends when clicked: `{ref}` of the row chosen, or nothing for all. */
export const CHOOSE_ACTION = "chooseInWidget";

/** A row of a widget's breakdown, by the groups it names (its columns but its ref and statistics): stable when asked again. */
export type Chosen = Readonly<Record<string, unknown>>;

const CHOSEN = "chosen";

const RESULT_IN_PATH = /(\/results\/)(r\d+)(?![\w])/g;
const QUOTED_RESULT = /(["'])(r\d+)\1/g;
const ROW_HANDLE = /^r\d+\/\d+$/;
/** A date written as a value: what compares a date field to one day. */
const DATE_LITERAL = /\b(?:DATE|TIMESTAMP)\s*'[^']*'|'\d{4}-\d{2}-\d{2}[^']*'/i;

/** The handles a query names: its base, and the result or row it searches within. */
function handlesOf(args: Readonly<Record<string, unknown>>): string[] {
  const spatial = args["spatial"] as { result?: unknown; ref?: unknown } | undefined;
  return [args["base"], spatial?.result, spatial?.ref].flatMap((handle) => typeof handle === "string" ? [handle.trim()] : []);
}

/** The results a query names. */
function named(args: Readonly<Record<string, unknown>>): string[] {
  return handlesOf(args).map((handle) => handle.split("/")[0]!);
}

/** A query with each handle it names — base, spatial result or ref — as `to` gives it, or left out where `to` gives nothing. */
function withHandles(args: Readonly<Record<string, unknown>>, to: (handle: string) => string | undefined): Record<string, unknown> {
  const copy = structuredClone(args) as Record<string, unknown>;
  if (typeof copy["base"] === "string") {
    const base = to(copy["base"].trim());
    if (base === undefined) delete copy["base"];
    else copy["base"] = base;
  }
  const spatial = copy["spatial"] as Record<string, unknown> | undefined;
  for (const key of ["result", "ref"]) {
    if (typeof spatial?.[key] !== "string") continue;
    const handle = to(spatial[key].trim());
    if (handle === undefined) delete copy["spatial"];
    else spatial[key] = handle;
  }
  return copy;
}

/** A query with the results it names called by the ids `to` gives them. */
function renamedArgs(args: Readonly<Record<string, unknown>>, to: ReadonlyMap<string, string>): Record<string, unknown> {
  return withHandles(args, (handle) => {
    const [id, row] = handle.split("/");
    return [to.get(id!) ?? id, ...(row ? [row] : [])].join("/");
  });
}

/** The query a widget's queries choose a row of (`<id>/chosen`), if any; throws when they name more than one, or a later one. */
function choiceOf(queries: Widget["queries"]): string | undefined {
  const named = new Set<string>();
  queries.forEach(({ id, args }, index) => {
    for (const handle of handlesOf(args)) {
      const [from, row] = handle.split("/");
      if (row !== CHOSEN) continue;
      if (!queries.slice(0, index).some((query) => query.id === from)) {
        throw new Error(`${id} names ${handle}, but ${from} is not a query before it: the breakdown chosen from is asked first`);
      }
      named.add(from!);
    }
  });
  if (named.size > 1) throw new Error(`the queries choose rows of ${[...named].join(" and ")}: a widget has one choice`);
  return [...named][0];
}

/**
 * A query within the row chosen of `options`, or over all of them while none is: a spatial ref is the row, and a base
 * the row's group added to the where clause, so that it stays inside the layer's filter whether chosen or not.
 */
function withChosen(
  args: Readonly<Record<string, unknown>>, options: string | undefined, row: number | undefined, session: MapSession,
): Record<string, unknown> {
  const copy = withHandles(args, (handle) => {
    const [id, part] = handle.split("/");
    return part !== CHOSEN ? handle : row === undefined ? undefined : `${id}/${row + 1}`;
  });
  const group = options && row !== undefined ? session.results.get(options)?.rowConditions?.[row]?.group : undefined;
  if (group && typeof args["base"] === "string" && args["base"].trim().endsWith(`/${CHOSEN}`)) {
    delete copy["base"];
    const where = typeof copy["where"] === "string" ? copy["where"].trim() : "";
    copy["where"] = where ? `(${where}) AND (${group})` : group;
  }
  return copy;
}

/** The groups a row names: what stays the same when its breakdown is asked again. */
export function chosenOf(session: MapSession, ref: string): Chosen | undefined {
  const [id, row] = ref.trim().split("/");
  const result = session.results.get(id!);
  const values = result?.kind === "statistics" ? result.rows[Number(row) - 1] : undefined;
  if (!values) return undefined;
  const statistics = (session.askedOf(id!)?.["statistics"] as readonly { as?: unknown }[] | undefined ?? []).map((statistic) => statistic.as);
  return Object.fromEntries(Object.entries(values).filter(([column]) => column !== "ref" && !statistics.includes(column)));
}

/** The chosen group in words: its values. */
function chosenText(chosen: Chosen): string {
  return Object.values(chosen).map(String).join(", ");
}

/** The index of the row of `result` that `chosen` names, or why there is none. */
function chosenRow(result: MapResult, chosen: Chosen): number {
  const index = result.rows.findIndex((row) => Object.entries(chosen).every(([column, value]) => row[column] === value));
  if (index < 0) {
    const options = result.rows.map((row) => chosenText(Object.fromEntries(Object.keys(chosen).map((column) => [column, row[column]]))));
    throw new Error(`"${chosenText(chosen)}" is not one of its options: ${options.join("; ")}`);
  }
  return index;
}

/** Express with the results it binds, and the ones its buttons name, called by the ids `to` gives them. */
function renamedUi(ui: string, to: ReadonlyMap<string, string>): string {
  return ui
    .replace(RESULT_IN_PATH, (whole, prefix: string, id: string) => (to.has(id) ? prefix + to.get(id) : whole))
    .replace(QUOTED_RESULT, (whole, quote: string, id: string) => (to.has(id) ? quote + to.get(id) + quote : whole));
}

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
  source: WidgetSource, said: readonly string[], asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, session: MapSession,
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
    if (base && ROW_HANDLE.test(base)) {
      problems.push(`"${description(id)}" is within one row (${base}) of an earlier answer, chosen by its position. Ask with that row's condition in the where clause,`
        + " or let the user choose the row: base <id>/chosen, with a Choice.");
    } else if (base && session.results.get(base)?.kind === "features") {
      problems.push(`"${description(id)}" is within the features ${base} found, fixed by their ids. Ask with that condition in the where clause.`);
    }
    const ref = (args["spatial"] as { ref?: unknown } | undefined)?.ref;
    if (typeof ref === "string" && ROW_HANDLE.test(ref.trim())) {
      problems.push(`"${description(id)}" is within the features one row (${ref.trim()}) of an earlier answer counted, chosen by its position.`
        + " Ask within them by spatial { layer, where } with that row's condition, or let the user choose the row: spatial ref <id>/chosen, with a Choice.");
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
  for (const { name, context } of eventsOf(componentsOf(source.messages))) {
    for (const [key, value] of Object.entries(context ?? {})) {
      if (typeof value === "string" && ROW_HANDLE.test(value.trim())) {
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
  const stated = [...new Set([...said, ...wordsOf(source.messages)].flatMap(numbersIn))].filter((number) => !held.has(number));
  if (stated.length > 0) {
    problems.push(`its words state ${stated.join(", ")}, which its queries do not ask for: a number seen when it was made.`
      + " Bind the value from a result, or leave it out.");
  }
  return problems;
}

/**
 * The widget an accepted surface makes, named by `meta`, or what in it would
 * be true only today, or would not open again. `kept`: queries as the widget
 * keeps them where they differ from what was asked (`OpenedWidget.asked`).
 */
export function captureWidget(
  source: WidgetSource, meta: Pick<Widget, "key" | "title" | "purpose">, session: MapSession,
  kept?: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
): { readonly widget: Widget } | { readonly problems: readonly string[] } {
  const problems: string[] = [];
  const asked = new Map<string, Readonly<Record<string, unknown>>>();
  const visit = (id: string): void => {
    if (asked.has(id)) return;
    const args = kept?.get(id) ?? session.askedOf(id);
    if (!args) {
      problems.push(`${id} was not made by a query, so it cannot be made again.`);
      return;
    }
    asked.set(id, args);
    named(args).forEach(visit);
  };
  source.shows.forEach(visit);
  problems.push(...frozenProblems(source, [meta.title, meta.purpose], asked, session));
  if (problems.length > 0) return { problems: [...new Set(problems)] };

  // Numbered in the order they ran: one names only those before it, and opening mints them in the same order.
  const order = [...asked.keys()].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const to = new Map(order.map((id, index) => [id, `r${index + 1}`]));
  try {
    return {
      widget: checkWidget({
        ...meta,
        queries: order.map((id) => ({ id: to.get(id), args: renamedArgs(asked.get(id)!, to) })),
        ui: renamedUi(source.ui, to),
        ...(source.follows ? { follows: source.follows } : {}),
      }),
    };
  } catch (error) {
    if (error instanceof AppDefinitionError) return { problems: [error.message] };
    throw error;
  }
}

/**
 * Makes a widget again: each query through the session — or `ask`, as a run in
 * author mode asks its own — the surface through `sendUi`, as a turn's would be;
 * within the row `chosen` names, when the widget has a choice and one is made.
 * Throws why, when a query or the surface no longer holds.
 */
export async function openWidget(
  widget: Pick<Widget, "queries" | "ui" | "follows">, session: MapSession, sendUi: SendUi, surfaceId: string,
  ask: (args: Readonly<Record<string, unknown>>) => Promise<MapResult> = (args) => session.replay(args),
  chosen?: Chosen,
): Promise<OpenedWidget> {
  const from = choiceOf(widget.queries);
  const to = new Map<string, string>();
  const asked = new Map<string, Readonly<Record<string, unknown>>>();
  let row: number | undefined;
  for (const { id, args } of widget.queries) {
    const kept = renamedArgs(args, to);
    try {
      const result = await ask(withChosen(kept, from && to.get(from), row, session));
      to.set(id, result.id);
      asked.set(result.id, kept);
      if (id === from && chosen) row = chosenRow(result, chosen);
    } catch (error) {
      throw new Error(`"${String(args["description"] ?? id)}" could not be asked: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const ui = renamedUi(widget.ui, to);
  const messages = sendUi.parse({ ui }, surfaceId);
  const stray = boundResults(messages).find((id) => ![...to.values()].includes(id));
  if (stray) throw new Error(`the surface binds ${stray}, which none of its queries makes: bind ${widget.queries.map(({ id }) => id).join(", ")}, its queries in order`);
  const unrefreshable = refreshProblem(widget.follows, messages, session.results, "follows");
  if (unrefreshable) throw new Error(unrefreshable);
  const choices = componentsOf(messages).filter((component) => component.component === choiceApi.name);
  const options = from && resultPath(to.get(from)!, "rows");
  if (!from && choices.length > 0) {
    throw new Error("a Choice chooses the row its widget's queries are asked within, and no query names one: give a later query base"
      + " or spatial ref <id>/chosen, <id> the breakdown the Choice shows");
  }
  if (from && (choices.length !== 1 || boundPath(choices[0]!, "options") !== options)) {
    throw new Error(`the queries are asked within ${from}/chosen, so the surface has one Choice(options=$/results/${from}/rows, …) for the user to choose it`);
  }
  for (const component of choices) {
    component["choose"] = { event: { name: CHOOSE_ACTION, context: { ref: { "@path": "ref" } } } };
    component["clear"] = { event: { name: CHOOSE_ACTION, context: {} } };
    component["selected"] = row === undefined ? [] : [row];
    component["unfiltered"] = row === undefined;
  }
  return { surfaceId, ui, messages: withFilterActions(messages, session.results), shows: boundResults(messages), asked };
}
