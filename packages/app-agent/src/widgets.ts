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
 */

import type { SendUi, AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { componentsOf, eventsOf } from "@agentic-workspace/a2ui/tree.js";
import { AppDefinitionError, checkWidget, type RefreshOn, type Widget } from "@agentic-workspace/definition/app-definition.js";
import type { MapResult } from "@agentic-workspace/map/results.js";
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
}

const RESULT_IN_PATH = /(\/results\/)(r\d+)(?![\w])/g;
const QUOTED_RESULT = /(["'])(r\d+)\1/g;
const ROW_HANDLE = /^r\d+\/\d+$/;
/** A date written as a value: what compares a date field to one day. */
const DATE_LITERAL = /\b(?:DATE|TIMESTAMP)\s*'[^']*'|'\d{4}-\d{2}-\d{2}[^']*'/i;

/** The results a query names: its base, and the result or row whose features it searches within. */
function named(args: Readonly<Record<string, unknown>>): string[] {
  const spatial = args["spatial"] as { result?: unknown; ref?: unknown } | undefined;
  return [args["base"], spatial?.result, spatial?.ref].flatMap((handle) => typeof handle === "string" ? [handle.trim().split("/")[0]!] : []);
}

/** A query with the results it names called by the ids `to` gives them. */
function renamedArgs(args: Readonly<Record<string, unknown>>, to: ReadonlyMap<string, string>): Record<string, unknown> {
  const copy = structuredClone(args) as Record<string, unknown>;
  if (typeof copy["base"] === "string") {
    const [id, row] = copy["base"].trim().split("/");
    copy["base"] = [to.get(id!) ?? id, ...(row ? [row] : [])].join("/");
  }
  const spatial = copy["spatial"] as Record<string, unknown> | undefined;
  if (typeof spatial?.["result"] === "string") spatial["result"] = to.get(spatial["result"].trim()) ?? spatial["result"];
  if (typeof spatial?.["ref"] === "string") {
    const [id, row] = spatial["ref"].trim().split("/");
    spatial["ref"] = [to.get(id!) ?? id, ...(row ? [row] : [])].join("/");
  }
  return copy;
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
      problems.push(`"${description(id)}" is within one row (${base}) of an earlier answer, chosen by its position. Ask with that row's condition in the where clause.`);
    } else if (base && session.results.get(base)?.kind === "features") {
      problems.push(`"${description(id)}" is within the features ${base} found, fixed by their ids. Ask with that condition in the where clause.`);
    }
    const ref = (args["spatial"] as { ref?: unknown } | undefined)?.ref;
    if (typeof ref === "string" && ROW_HANDLE.test(ref.trim())) {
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
 * be true only today, or would not open again.
 */
export function captureWidget(
  source: WidgetSource, meta: Pick<Widget, "key" | "title" | "purpose">, session: MapSession,
): { readonly widget: Widget } | { readonly problems: readonly string[] } {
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
 * author mode asks its own — the surface through `sendUi`, as a turn's would be.
 * Throws why, when a query or the surface no longer holds.
 */
export async function openWidget(
  widget: Pick<Widget, "queries" | "ui" | "follows">, session: MapSession, sendUi: SendUi, surfaceId: string,
  ask: (args: Readonly<Record<string, unknown>>) => Promise<MapResult> = (args) => session.replay(args),
): Promise<OpenedWidget> {
  const to = new Map<string, string>();
  for (const { id, args } of widget.queries) {
    try {
      to.set(id, (await ask(renamedArgs(args, to))).id);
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
  return { surfaceId, ui, messages: withFilterActions(messages, session.results), shows: boundResults(messages) };
}
