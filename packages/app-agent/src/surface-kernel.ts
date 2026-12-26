/**
 * The surface kernel: what every surface is made from (`Surface`), and all
 * that is done with one. A surface is its Express and the data behind its
 * bindings, numbered d1, d2… in the order it was asked, with what it watches
 * and its mode; a saved surface (`SavedSurface`) is a live one with a key, a
 * title and a purpose, kept with the app.
 *
 * - **capture**: the surface a drawn one is made from (`captureSurface`), or
 *   the saved surface one makes (`captureSavedSurface`), as the model called
 *   its queries and sent its Express, never what it showed;
 * - **open**: a surface made again with no model, its data asked as new
 *   results and its Express compiled through `send_ui`'s checks against the
 *   map as it is then (`openSurface`); one that no longer holds throws why;
 * - **check**: what a saved surface may not hold, because it would be true
 *   only the day it was made (`savedSurfaceProblems`): words that state a
 *   number its queries do not ask (its purpose may state a limit), a fixed
 *   date, features or a row chosen by id, a place found in that
 *   conversation; and what a panel asked again
 *   with no model may not (`panelProblems`): the same numbers, and a
 *   condition or features kept by handle or id, which keep the filter and
 *   place their result was asked under;
 * - **start**: what a surface made for the app starts from when its author
 *   refers to an answer (`surfaceStart`): the answer's data and Express as a
 *   saved surface would hold them, or, where they hold what only that
 *   conversation had, why not and what it asked, in words;
 * - **measure**: how much a drawn surface's results hold (`measureSurface`):
 *   rows, distinct values, nulls, and flags for what is likely weak; and how
 *   much it says in words bound to no data (`measureProse`). Advice for
 *   whoever made it, never a refusal;
 * - **derive**: a new surface from a change to a panel's current one: new
 *   queries for some of its data, new Express, or both (`deriveSurface`),
 *   written in the surface's ids or in the handles the session holds its
 *   results under (`HeldSurface`). Nothing about it is trusted for where it
 *   came from.
 *
 * Nothing else asks a kept query again or renumbers one
 * (`tests/boundaries.test.ts`).
 */

import { ARCADE } from "@agentic-workspace/a2ui/arcade.js";
import type { SendUi, AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { componentsOf, eventsOf } from "@agentic-workspace/a2ui/tree.js";
import type { ColumnMeasure, ProseMeasure, ResultMeasure, SurfaceFlag, SurfaceMeasure } from "@agentic-workspace/core/model/surface-measures.js";
import { AppDefinitionError, checkSavedSurface, type SavedSurface, type Surface, type SurfaceData } from "@agentic-workspace/definition/app-definition.js";
import { resultPath } from "@agentic-workspace/map/data-model.js";
import { dataId, handlesOf, parseHandle, renamedHandles, renamedResultsIn, resultOf, resultsBoundIn } from "@agentic-workspace/map/handles.js";
import type { AnsweredReading, MapResult, Replacing } from "@agentic-workspace/map/results.js";
import { handleWords } from "@agentic-workspace/map/conditions.js";
import { NO_VALUE, type MapSession } from "@agentic-workspace/map/session.js";
import { watchProblem } from "./answer-checks.js";
import { boundResults } from "./result-bindings.js";

export type { Surface, SurfaceData };

/** A surface captured in a conversation, with the session's result each of its data stands for, by the surface's id. */
export interface HeldSurface {
  readonly surface: Surface;
  readonly held: ReadonlyMap<string, string>;
}

/** A surface drawn: `send_ui`'s checks accepted it, made by a model or made again, before the Host put data in. */
export interface DrawnSurface {
  /** The Express it was accepted from; made again, rewritten to the results this session minted. */
  readonly ui: string;
  readonly messages: readonly AgentToRendererMessage[];
  /** The results it binds. */
  readonly shows: readonly string[];
}

/** How a surface is opened: on which session, through which checks, under which surface id. */
export interface OpenOptions {
  readonly session: MapSession;
  readonly sendUi: SendUi;
  readonly surfaceId: string;
  /** How each query is asked: by default as the app asks a kept one; a surface's author asks as their own calls. */
  ask?(args: Readonly<Record<string, unknown>>, replacing?: Replacing): Promise<MapResult>;
  /** Said when the surface would break `watch`, where whoever opens it cannot leave `watch` out. */
  watchKept?: string;
}

/** A date written as a value: what compares a date field to one day. */
const DATE_LITERAL = /\b(?:DATE|TIMESTAMP)\s*'[^']*'|'\d{4}-\d{2}-\d{2}[^']*'/i;

/**
 * Whether a where clause compares a date field with a value written in, however it is written (`'2/23/2020'`, epoch
 * milliseconds), and not with the current date.
 */
function comparesDateField(where: string, dateFields: readonly string[]): boolean {
  return dateFields.some((name) => /^\w+$/.test(name) && new RegExp(`(?:^|[^\\w"])"?${name}"?\\s*`
    + "(?:[<>]=?|<>|!=|=|\\bNOT\\s+IN\\b|\\bIN\\b|\\bBETWEEN\\b)\\s*\\(?\\s*(?:'|-?\\d)", "i").test(where));
}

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
 * Whether a number in words is one a surface may state whatever its data: none or one ("0 incidents", a "0.0" pattern),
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

/** Where a surface holds an address or a layer's id, not words: "https://…/2024/report" states no number anyone reads. */
const ADDRESS_KEYS = new Set(["url", "layer"]);

/** The words a surface writes itself: literal strings, not names, bindings, expressions or what its buttons and filters send. */
function wordsOf(messages: readonly AgentToRendererMessage[]): string[] {
  const words: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === "string") {
      if (!/^[A-Za-z_][\w-]*$/.test(node)) words.push(node);
    } else if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === "object" && !("@path" in node) && !("event" in node)
      // An Arcade expression's threshold is the author's rule for a tone, not a number anyone sees.
      && (node as Record<string, unknown>)["@call"] !== ARCADE) {
      for (const [key, value] of Object.entries(node)) {
        if (key !== "id" && key !== "component" && key !== "action" && key !== "componentId" && key !== "path" && !EXPRESSION_KEYS.has(key) && !ADDRESS_KEYS.has(key)) walk(value);
      }
    }
  };
  componentsOf(messages).forEach(walk);
  return words;
}

/** What a query is asked as, in its own words. */
const describedAs = (asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, id: string) => String(asked.get(id)?.["description"] ?? id);

/**
 * How a surface that keeps an earlier result's condition by handle is told: where it is saved, the conversation's
 * results are not there when it opens; in a panel asked again, the condition keeps the filter and place that result was
 * asked under.
 */
interface KeptWords {
  readonly row: (query: string, handle: string) => string;
  readonly features: (query: string, handle: string) => string;
  readonly ref: (query: string, handle: string) => string;
  readonly buttonRow: (button: string, handle: string) => string;
  readonly buttonIds: (button: string) => string;
}

const SAVED_KEPT: KeptWords = {
  row: (query, handle) => `"${query}" is within one row (${handle}) of an earlier answer, chosen by its position. Ask with that row's condition in the where clause.`,
  features: (query, handle) => `"${query}" is within the features ${handle} found, fixed by their ids. Ask with that condition in the where clause.`,
  ref: (query, handle) => `"${query}" is within the features one row (${handle}) of an earlier answer counted, chosen by its position.`
    + " Ask within them by spatial { layer, where } with that row's condition.",
  buttonRow: (button, handle) => `a "${button}" button names row ${handle} by its position. Bind it to the row ($ref inside the row's template).`,
  buttonIds: (button) => `a "${button}" button names features by their ids. Bind it to the row ($objectId inside the row's template).`,
};

/** Why a condition kept by handle does not follow a panel asked again. */
const keepsAsAsked = (handle: string) => `which keeps the filter and place ${resultOf(handle)} was asked under, so this panel would not follow what`
  + " it is asked again on";

const LIVE_KEPT: KeptWords = {
  row: (query, handle) => `"${query}" is within ${handle}, ${keepsAsAsked(handle)}; put that row's condition in the where clause.`,
  features: (query, handle) => `"${query}" is within the features ${handle} found, ${keepsAsAsked(handle)}; put that condition in the where clause.`,
  ref: (query, handle) => `"${query}" is within the features ${handle} counted, ${keepsAsAsked(handle)}; ask within them by spatial { layer, where }`
    + " with that row's condition.",
  buttonRow: (button, handle) => `a "${button}" button names ${handle}, ${keepsAsAsked(handle)}; bind it to the row ($ref inside the row's template).`,
  buttonIds: (button) => `a "${button}" button names features by their ids, which this panel, asked again, may no longer show; bind it to the row`
    + " ($objectId inside the row's template).",
};

/** What in a surface keeps an earlier result's condition, or features, by handle or id rather than asking it: a row, a features result, ids. */
function keptProblems(
  surface: Pick<DrawnSurface, "messages">, asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, session: MapSession, words: KeptWords,
): string[] {
  const problems: string[] = [];
  for (const [id, args] of asked) {
    const description = describedAs(asked, id);
    const base = typeof args["base"] === "string" ? args["base"].trim() : undefined;
    if (base && parseHandle(base)?.row !== undefined) problems.push(words.row(description, base));
    else if (base && session.results.get(base)?.kind === "features") problems.push(words.features(description, base));
    const ref = (args["spatial"] as { ref?: unknown } | undefined)?.ref;
    if (typeof ref === "string" && parseHandle(ref)?.row !== undefined) problems.push(words.ref(description, ref.trim()));
  }
  for (const { name, context } of eventsOf(componentsOf(surface.messages))) {
    for (const [key, value] of Object.entries(context ?? {})) {
      if (typeof value === "string" && parseHandle(value)?.row !== undefined) problems.push(words.buttonRow(name, value.trim()));
      else if ((key === "objectId" || key === "objectIds") && (typeof value === "number" || Array.isArray(value))) problems.push(words.buttonIds(name));
    }
  }
  return problems;
}

/** What in a surface is a place found in its conversation, which is not found again when the surface opens. */
function placeProblems(surface: Pick<DrawnSurface, "messages">, asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>): string[] {
  const problems: string[] = [];
  for (const [id, args] of asked) {
    if ((args["spatial"] as { place?: unknown } | undefined)?.place !== undefined) {
      problems.push(`"${describedAs(asked, id)}" is near a place found in this conversation, which is not found again when the surface opens.`
        + " Ask about an area of a layer instead.");
    }
  }
  for (const { name, context } of eventsOf(componentsOf(surface.messages))) {
    if (typeof context?.["place"] === "string") {
      problems.push(`a "${name}" button names a place found in this conversation, which is not found again when the surface opens.`);
    }
  }
  return problems;
}

/** What in a surface only its conversation had, a place it found, its results' features or rows by id or position, each with what to do instead. */
function conversationProblems(
  surface: Pick<DrawnSurface, "messages">, asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, session: MapSession,
): string[] {
  return [...placeProblems(surface, asked), ...keptProblems(surface, asked, session, SAVED_KEPT)];
}

/** What in a surface compares a date to a fixed day. */
function dateProblems(asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, session: MapSession): string[] {
  const problems: string[] = [];
  const dateFields = session.port.layers.flatMap((layer) => layer.fields.filter((field) => field.type === "date").map((field) => field.name));
  for (const [id, args] of asked) {
    const wheres: string[] = [];
    JSON.stringify(args, (key, value: unknown) => {
      if (key === "where" && typeof value === "string") wheres.push(value);
      return value;
    });
    const dated = wheres.find((where) => DATE_LITERAL.test(where) || comparesDateField(where, dateFields));
    if (dated) {
      problems.push(`"${describedAs(asked, id)}" compares a date to a fixed day (${dated}), which grows stale.`
        + " Ask relative to the current date, or let a Filter control choose.");
    }
  }
  return problems;
}

/**
 * The numbers a surface's words state that its queries do not ask, each with the words it is in: numbers seen in what
 * it showed (`seen`), and a query's `limit`, the most rows it asks for, stated as if it were how many it shows
 * (`capped`). `said` is its own words beside its Express; `purpose`, a saved surface's, describes it as made, to whoever
 * chooses it, so it may state a limit ("ranks the 15 largest"), which is saved with it, but never a number seen.
 */
function statedNumbers(
  surface: Pick<DrawnSurface, "messages">, said: readonly string[], asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, session: MapSession,
  purpose?: string,
): { readonly seen?: string; readonly capped?: string } {
  // A number in words is something the answer saw, unless the question asked it: its arguments, or its description,
  // which is written before the query runs ("the last 30 days" asked as 29 days before today). A limit is a cap, not a
  // count ("up to 10 of 6"): asked only where another argument asks it too, never by its description alone.
  const limits = new Map<string, string>();
  const held = new Set([...asked].flatMap(([id, args]) => {
    const { limit, description, ...rest } = args;
    const layers = session.port.layers.filter((layer) => JSON.stringify(args).includes(JSON.stringify(layer.id))).map((layer) => layer.title);
    const own = numbersIn(JSON.stringify(rest) + " " + layers.join(" "));
    const cap = typeof limit === "number" && !own.includes(String(limit)) ? String(limit) : undefined;
    if (cap && !limits.has(cap)) limits.set(cap, id);
    return [...own, ...numbersIn(typeof description === "string" ? description : "").filter((number) => number !== cap)];
  }));
  const stated = new Map<string, string>();
  const capped = new Map<string, string>();
  const texts: { readonly text: string; readonly describes?: true }[] = [
    ...said.map((text) => ({ text })), ...purpose === undefined ? [] : [{ text: purpose, describes: true as const }], ...wordsOf(surface.messages).map((text) => ({ text })),
  ];
  for (const { text, describes } of texts) {
    for (const { number, before, phrase } of numbersAt(text)) {
      if (held.has(number) || statedFreely(number, before, held) || stated.has(number) || capped.has(number)) continue;
      if (describes && limits.has(number)) continue;
      (limits.has(number) ? capped : stated).set(number, phrase);
    }
  }
  const quoted = (number: string, phrase: string) => `${number} (in “${phrase}”)`;
  return {
    ...stated.size > 0 ? { seen: `its words state ${[...stated].map(([number, phrase]) => quoted(number, phrase)).join(", ")}, which its queries do not ask for` } : {},
    ...capped.size > 0 ? {
      capped: [...capped].map(([number, phrase]) => {
        const id = limits.get(number)!;
        return `its words state ${quoted(number, phrase)}, the most rows its query asks for (limit), not how many it shows:`
          + ` bind ${resultPath(id, "shown")} for how many it shows, and ${resultPath(id, "total")} for how many matched`;
      }).join("; "),
    } : {},
  };
}

/** What in a surface would be true only when it was made, each with what to do instead. */
function frozenProblems(
  surface: DrawnSurface, said: readonly string[], asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, session: MapSession, purpose?: string,
): string[] {
  const { seen, capped } = statedNumbers(surface, said, asked, session, purpose);
  return [
    ...conversationProblems(surface, asked, session), ...dateProblems(asked, session),
    ...seen ? [`${seen}: a number seen when it was made. Bind the value from a result, or leave it out.`] : [],
    ...capped ? [`${capped}.`] : [],
  ];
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

/** The queries renumbered d1, d2… in the order they ran, so one names only those before it, and the Express with them; and the session's id of each. */
function renumbered(asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, ui: string): Pick<Surface, "data" | "ui"> & Pick<HeldSurface, "held"> {
  const order = [...asked.keys()].sort((a, b) => parseHandle(a)!.n - parseHandle(b)!.n);
  const to = new Map(order.map((id, index) => [id, dataId(index + 1)]));
  return {
    data: order.map((id) => ({ id: to.get(id)!, query: renamedHandles(asked.get(id)!, to) })), ui: renamedResultsIn(ui, to),
    held: new Map(order.map((id) => [to.get(id)!, id])),
  };
}

/** The surface a drawn one, any panel's, is made from, `as` it is drawn: how it is made, and the results it stands for; or why it cannot be made again. */
export function captureSurface(
  drawn: Pick<DrawnSurface, "ui" | "shows">, session: MapSession, as: Pick<Surface, "mode" | "watch">,
): HeldSurface | { readonly problems: readonly string[] } {
  const { asked, problems } = askedBehind(drawn.shows, session);
  if (problems.length > 0) return { problems };
  const { held, ...made } = renumbered(asked, drawn.ui);
  return { surface: { ...made, mode: as.mode, ...(as.watch ? { watch: as.watch } : {}) }, held };
}

/**
 * The surface of what a panel shows now, live: the answer it shows, held as it
 * was drawn and binding `shows`, the results it was answered with; and `now`,
 * the results in their place since the panel was asked again on the map, in
 * the same order.
 */
export function capturePanel(
  answer: HeldSurface, shows: readonly string[], now: readonly string[], session: MapSession,
): HeldSurface | { readonly problems: readonly string[] } {
  const ui = renamedResultsIn(surfaceAsHeld(answer).ui, new Map(shows.map((id, index) => [id, now[index] ?? id])));
  const { watch } = answer.surface;
  return captureSurface({ ui, shows: now }, session, { mode: "live", ...(watch ? { watch } : {}) });
}

/**
 * The earlier results the queries behind `shows` keep a condition of by handle, as a base or a spatial source, in the
 * Host's words, under a heading saying whose, the app's or an earlier answer's: what each stands for now, a row by its
 * group as it is now. Undefined when they keep none.
 */
export function keptByHandle(shows: readonly string[], session: MapSession): { readonly heading: string; readonly lines: readonly string[] } | undefined {
  const kept = new Map<string, { readonly from: string; readonly words: string }>();
  for (const handle of shows.flatMap((id) => handlesOf(session.askedOf(id) ?? {}))) {
    const result = session.results.get(resultOf(handle));
    const words = handleWords(handle, session.results, session.port.layers);
    const from = result?.opened ? "what the app showed" : "an earlier answer";
    if (result && words) kept.set(`${from}\n${words}`, { from, words });
  }
  const all = [...kept.values()];
  if (all.length === 0) return undefined;
  const froms = new Set(all.map((each) => each.from));
  return froms.size === 1
    ? { heading: `Kept from ${all[0]!.from}`, lines: all.map((each) => each.words) }
    : { heading: "Kept", lines: all.map(({ from, words }) => `From ${from}: ${words}`) };
}

/** A held surface's data and Express as the session calls its results: the handles a turn sees. */
export function surfaceAsHeld({ surface, held }: HeldSurface): Pick<Surface, "data" | "ui"> {
  return {
    data: surface.data.map(({ id, query }) => ({ id: held.get(id) ?? id, query: renamedHandles(query, held) })),
    ui: renamedResultsIn(surface.ui, held),
  };
}

/**
 * What in a drawn surface would not hold as a saved one: what cannot be asked again, or is true only today. `said` is its
 * own words, `purpose` what it answers.
 */
export function savedSurfaceProblems(surface: DrawnSurface, said: readonly string[], session: MapSession, purpose?: string): string[] {
  const { asked, problems } = askedBehind(surface.shows, session);
  return [...new Set([...problems, ...frozenProblems(surface, said, asked, session, purpose)])];
}

/**
 * A panel's words stating a number its queries do not ask, or a query's limit as if it were how many it shows, which go
 * stale once it is asked again; `title` is its own words beside its Express. A panel opened again as it was made is held to it, as it was placed with none (`panelProblems`).
 */
export function staleWords(drawn: Pick<DrawnSurface, "messages" | "shows">, title: string, session: MapSession): string | undefined {
  const { seen, capped } = statedNumbers(drawn, [title], askedBehind(drawn.shows, session).asked, session);
  return [seen, capped].filter(Boolean).join("; ") || undefined;
}

/**
 * What in a panel would be wrong once it is asked again, on what it watches or at its Run, with no model to write it
 * again: words stating a number it showed, and, unless `wordsOnly`, a condition or features kept by handle or id from
 * an earlier result. A fixed date and a found place hold for the conversation, and are refused only where it is saved.
 * `title` is its own words beside its Express.
 */
export function panelProblems(
  drawn: Pick<DrawnSurface, "messages" | "shows">, title: string, session: MapSession, { wordsOnly = false } = {},
): string[] {
  const { asked } = askedBehind(drawn.shows, session);
  // Only the queries it shows are asked again; what they name is kept as it is.
  const own = new Map([...asked].filter(([id]) => drawn.shows.includes(id)));
  const { seen: stated, capped } = statedNumbers(drawn, [title], asked, session);
  return [
    ...wordsOnly ? [] : keptProblems(drawn, own, session, LIVE_KEPT),
    ...capped ? [`${capped}.`] : [],
    ...stated ? [`${stated}: a number seen now, which goes stale when this panel is asked again.`
      + " If the words should follow the results, bind the value from a result."
      + " If they record what was seen now, say it in your reply in the chat, which never changes. Otherwise leave it out."
      + " Do not add a condition the user did not ask for to make the number asked."] : [],
  ];
}

/**
 * What a surface made for the app starts from when its author refers to a drawn answer: its data and Express,
 * renumbered as a saved surface's; or, where they hold what only its conversation had, why, and what each query asked,
 * in its own words. What is true only today (a fixed date, a number in its words) is left for the persistence gate.
 */
export type SurfaceStart = (
  | Pick<Surface, "data" | "ui">
  | { readonly asked: readonly string[]; readonly problems: readonly string[] }
) & {
  /** What its conversation asked its user before it was answered, and the reply: its choice of reading stands. */
  readonly readings?: readonly AnsweredReading[];
};

export function surfaceStart(drawn: Pick<DrawnSurface, "ui" | "shows" | "messages">, session: MapSession): SurfaceStart {
  const { asked, problems } = askedBehind(drawn.shows, session);
  const held = [...new Set([...problems, ...conversationProblems(drawn, asked, session)])];
  if (held.length > 0) return { asked: [...asked.keys()].map((id) => describedAs(asked, id)), problems: held };
  const { data, ui } = renumbered(asked, drawn.ui);
  return { data, ui };
}

/**
 * The saved surface a drawn one makes, named by `meta`, or what in it would
 * be true only today, or would not open again.
 */
export function captureSavedSurface(
  drawn: DrawnSurface, meta: Pick<SavedSurface, "key" | "title" | "purpose" | "watch" | "icon">, session: MapSession,
): { readonly saved: SavedSurface } | { readonly problems: readonly string[] } {
  const problems = savedSurfaceProblems(drawn, [meta.title], session, meta.purpose);
  if (problems.length > 0) return { problems };
  const { watch, ...named } = meta;
  try {
    const { data, ui } = renumbered(askedBehind(drawn.shows, session).asked, drawn.ui);
    return { saved: checkSavedSurface({ ...named, mode: "live", data, ui, ...(watch ? { watch } : {}) }) };
  } catch (error) {
    if (error instanceof AppDefinitionError) return { problems: [error.message] };
    throw error;
  }
}

/**
 * Makes a surface again: each of its queries asked as a new result, the surface through
 * `sendUi`, as a turn's would be. Throws why, when a query or the surface no
 * longer holds.
 */
export async function openSurface(surface: Surface, { session, sendUi, surfaceId, ask = (args) => session.replay(args), watchKept }: OpenOptions): Promise<DrawnSurface> {
  const ids = surface.data.map(({ id }) => id);
  // Before any is asked, while an id it binds cannot yet be one just made.
  const unasked = resultsBoundIn(surface.ui).find((id) => !ids.includes(id));
  if (unasked) throw new Error(`the surface binds ${unasked}, which none of its data makes: bind ${ids.join(", ")}, its data in order`);
  const to = new Map<string, string>();
  for (const { id, query } of surface.data) {
    try {
      to.set(id, (await ask(renamedHandles(query, to))).id);
    } catch (error) {
      throw new Error(`"${String(query["description"] ?? id)}" could not be asked: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const ui = renamedResultsIn(surface.ui, to);
  await sendUi.prepare({ ui });
  const messages = sendUi.parse({ ui }, surfaceId);
  const stray = boundResults(messages).find((id) => ![...to.values()].includes(id));
  if (stray) throw new Error(`the surface binds ${stray}, which none of its data makes: bind ${ids.join(", ")}, its data in order`);
  const unrefreshable = watchProblem(surface.watch, messages, session.results, "watch", watchKept);
  if (unrefreshable) throw new Error(unrefreshable);
  return { ui, messages, shows: boundResults(messages) };
}

/** A change to a surface: new queries for some of its data, new Express, or both; naming its data by their ids, or by the handles it is held under. */
export interface SurfaceChange {
  readonly data?: readonly SurfaceData[];
  readonly ui?: string;
}

/** How a derived surface is opened: as any surface is, and, for one held in a conversation, by the handles a turn sees. */
export interface DeriveOptions extends OpenOptions {
  /**
   * The results the surface stands for (`HeldSurface.held`). The change and its
   * refusals name the surface's data by them, and a query the change leaves
   * alone, naming none it changes, keeps its result rather than being asked again.
   */
  readonly held?: ReadonlyMap<string, string>;
}

/**
 * The surface `change` makes of `current`, opened as any surface is: the
 * queries it changes asked by `open.ask`, the ones naming them asked again as
 * a kept query is, its Express through every check. Refused with why, named as
 * the change names the data: one the surface has not, or changed twice, a
 * changed query naming another result than the surface's own before it,
 * Express binding a result neither makes, or a surface that no longer holds,
 * such as columns the Express binds that a changed query no longer gives.
 */
export async function deriveSurface(
  current: Surface, change: SurfaceChange, open: DeriveOptions,
): Promise<{ readonly surface: Surface; readonly drawn: DrawnSurface } | { readonly problems: readonly string[] }> {
  const ids = current.data.map(({ id }) => id);
  const named = ids.map((id) => open.held?.get(id) ?? id);
  /** The surface's data each name stands for. */
  const idOf = new Map(named.map((name, index) => [name, ids[index]!]));
  const changes = change.data ?? [];
  const unknown = changes.map(({ id }) => id).filter((name) => !idOf.has(name));
  if (unknown.length > 0) return { problems: [`it changes ${unknown.join(", ")}, which the surface has no data for: its data is ${named.join(", ")}`] };
  const twice = changes.find(({ id }, index) => changes.findIndex((other) => other.id === id) !== index);
  if (twice) return { problems: [`it changes ${twice.id} more than once: give each of its data one new query`] };
  if (changes.length === 0 && change.ui === undefined) return { problems: ["it changes nothing: give a new query for its data, new ui, or both"] };
  const problems: string[] = [];
  for (const { id: name, query } of changes) {
    const before = named.slice(0, named.indexOf(name));
    const outside = handlesOf(query).find((handle) => !before.includes(resultOf(handle)));
    if (outside) {
      problems.push(`the query for ${name} names ${outside}, which is not one of the surface's data before it (${before.join(", ") || "none"}):`
        + " a change stays within the surface's own data");
    }
  }
  // Checked as the change names them, before any is asked: an id it binds is never taken for one just made.
  const unbound = change.ui === undefined ? undefined : resultsBoundIn(change.ui).find((id) => !idOf.has(id));
  if (unbound) problems.push(`the ui binds ${unbound}, which neither the change nor the surface makes: bind ${named.join(", ")}`);
  if (problems.length > 0) return { problems };

  const changed = new Map(changes.map(({ id: name, query }) => [idOf.get(name)!, renamedHandles(query, idOf)]));
  const surface: Surface = {
    data: current.data.map((entry) => ({ id: entry.id, query: changed.get(entry.id) ?? entry.query })),
    ui: change.ui === undefined ? current.ui : renamedResultsIn(change.ui, idOf),
    ...(current.watch ? { watch: current.watch } : {}),
    mode: current.mode,
  };
  // Asked again: what the change gives a new query, and what names one asked again.
  const again = new Set<string>();
  for (const { id, query } of surface.data) {
    if (changed.has(id) || handlesOf(query).some((handle) => again.has(resultOf(handle)))) again.add(id);
  }
  const replay = (args: Readonly<Record<string, unknown>>) => open.session.replay(args);
  /** The session's results, as the change names the data they are of. */
  const to = new Map<string, string>();
  let next = 0;
  try {
    const drawn = await openSurface(surface, {
      ...open,
      // A derived surface keeps what its surface watches, so a change cannot leave it out.
      watchKept: "A change keeps what the surface watches; to show this without it, draw a new surface.",
      ask: async (args) => {
        const { id } = surface.data[next++]!;
        const held = open.held?.get(id);
        const same = held !== undefined && !again.has(id) ? open.session.results.get(held) : undefined;
        // A changed query is asked with the one it replaces: what they share is the surface's own, not kept from another question.
        const where = current.data.find((entry) => entry.id === id)?.query["where"];
        const result = same ?? await (changed.has(id) && open.ask
          ? open.ask(args, { ...(typeof where === "string" ? { where } : {}), ...(held !== undefined ? { result: held } : {}) })
          : replay(args));
        to.set(result.id, held ?? id);
        return result;
      },
    });
    return { surface, drawn };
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
 * How much each result a surface shows holds, with the query it was asked by (`MapSession.askedOf`): numbers and
 * flags, never a value, and nothing refused. Columns are measured on the rows kept, which `whole` says are all.
 */
export function measureSurface(shown: readonly { readonly result: MapResult; readonly asked?: Readonly<Record<string, unknown>> }[]): SurfaceMeasure {
  const results = shown.map(({ result, asked }): ResultMeasure => {
    const { rows } = result;
    const groupBy = asked?.["groupBy"];
    const grouped = result.kind === "statistics" && (Array.isArray(groupBy) ? groupBy.length > 0 : Boolean(groupBy));
    const columns = result.columns.filter((name) => name !== "objectId" && name !== "ref").map((name): ColumnMeasure => {
      const values = rows.map((row) => row[name]);
      const held = values.filter((value) => !blank(value));
      return {
        name,
        distinct: new Set(held.map((value) => JSON.stringify(value))).size,
        nullShare: rows.length === 0 ? 0 : Math.round((100 * (values.length - held.length)) / rows.length) / 100,
      };
    });
    const flags: SurfaceFlag[] = [];
    // What runs on the selection is empty while nothing is selected, which says nothing of the surface.
    if ((result.total === 0 || rows.length === 0) && !result.selection) flags.push("empty");
    if ((grouped && result.total === 1) || (rows.length >= 2 && columns.some((column) => column.distinct === 1 && column.nullShare === 0))) flags.push("single");
    if (rows.length > 0 && columns.some((column) => column.nullShare > MOSTLY_NULL_SHARE)) flags.push("mostlyNull");
    return { id: result.id, kind: result.kind, total: result.total, rows: rows.length, whole: rows.length >= result.total, grouped, columns, flags };
  });
  return { results, flags: [...new Set(results.flatMap((result) => result.flags))] };
}

/** Words a surface may say bound to no data, its Text and captions together: about one short sentence. A preference, told the surface agent before it sends and measured after; tuned from live runs. */
export const PROSE_WORDS = 12;
/** A Text of at most this many words is a label, not prose. */
const LABEL_WORDS = 3;
/** Words in a row two surfaces both say, read as one saying what the other does. */
export const SHARED_WORDS = 4;

const WORDS = new Intl.Segmenter(undefined, { granularity: "word" });

/** `text`'s words, in any script, those written without spaces too, each where it stands in `text`. */
function segmentsOf(text: string): { readonly word: string; readonly at: number; readonly end: number }[] {
  return [...WORDS.segment(text)].filter((segment) => segment.isWordLike)
    .map((segment) => ({ word: segment.segment.toLowerCase(), at: segment.index, end: segment.index + segment.segment.length }));
}

/** `text`'s words, lower-cased, in any script: those written without spaces, too. */
export function wordList(text: string): string[] {
  return segmentsOf(text).map((segment) => segment.word);
}

/** A string literal as Express writes it, its escapes read. */
const LITERAL = String.raw`"((?:[^"\\]|\\.)*)"`;
/** A Text's own words, and a caption a Section takes (`note`): not a heading, a label, a column's name or a bound value. */
const PROSE = new RegExp(String.raw`\bText\(\s*(?:text\s*=\s*)?${LITERAL}|\bnote\s*[=:]\s*${LITERAL}`, "g");

/** What `ui` says in words bound to no data, each Text or caption longer than a label. */
export function proseOf(ui: string): string[] {
  return [...ui.matchAll(PROSE)].flatMap((match) => {
    const raw = match[1] ?? match[2] ?? "";
    const text = (() => { try { return JSON.parse(`"${raw}"`) as string; } catch { return raw; } })();
    return wordList(text).length > LABEL_WORDS ? [text] : [];
  });
}

/** How much `ui` says in words bound to no data. */
export function measureProse(ui: string): ProseMeasure {
  const said = proseOf(ui);
  return { words: said.reduce((sum, text) => sum + wordList(text).length, 0), said };
}

/** The first `SHARED_WORDS` words in a row that `said` shares with `other`, as `said` writes them; undefined when none. */
export function sharedWords(said: readonly string[], other: readonly string[]): string | undefined {
  const runs = (texts: readonly string[]) => texts.flatMap((text) => {
    const words = segmentsOf(text);
    return words.slice(0, Math.max(0, words.length - SHARED_WORDS + 1)).map((first, at) => {
      const run = words.slice(at, at + SHARED_WORDS);
      return { key: run.map((each) => each.word).join(" "), written: text.slice(first.at, run.at(-1)!.end) };
    });
  });
  const theirs = new Set(runs(other).map((run) => run.key));
  return runs(said).find((run) => theirs.has(run.key))?.written;
}

/** `measure` with what its surface says in words, flagged `wordy` past `PROSE_WORDS`. */
export function withProse(measure: SurfaceMeasure, prose: ProseMeasure): SurfaceMeasure {
  const flags: SurfaceFlag[] = [...measure.flags, ...(prose.words > PROSE_WORDS ? ["wordy" as const] : []), ...(prose.repeated?.length ? ["repeated" as const] : [])];
  return { ...measure, prose, flags: [...new Set(flags)] };
}

/** How much each result a drawn surface shows holds, with the query it was asked by. */
export function measureDrawn(drawn: Pick<DrawnSurface, "shows">, session: MapSession): SurfaceMeasure {
  return measureSurface(drawn.shows.flatMap((id) => {
    const result = session.results.get(id);
    const asked = session.askedOf(id);
    return result ? [{ result, ...(asked ? { asked } : {}) }] : [];
  }));
}
