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
 *   only the day it was made (`captureSavedSurface`): words that state a
 *   number its queries do not ask (its purpose may state a limit), a fixed
 *   date (in a condition, or as what an input starts at), features or a row
 *   chosen by id, a place found in that conversation; and what a panel, asked again
 *   with no model at the latest as it is opened again, may not (`panelProblems`): the same numbers, and a
 *   button's row or features named by handle or id, which keep the filter and
 *   place their result was asked under, or a whole result it does not show;
 * - **save a panel**: its queries with the filter each ran inside written in, as an app keeps none (`insideWritten`),
 *   checked to show the same (`showsTheSame`); its author, and no model, may keep a fixed day (`SaveOptions`), and one a
 *   surface already holds stays as it is changed (`daysHeld`), any other refused;
 * - **start**: what a surface made for the app starts from when its author
 *   refers to an answer (`surfaceStart`): what it watches, and its data and
 *   Express as a saved surface would hold them, or, where they hold what only that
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
import { filterApi } from "@agentic-workspace/a2ui/filter.js";
import { componentsOf, eventsOf } from "@agentic-workspace/a2ui/tree.js";
import type { ColumnMeasure, ProseMeasure, ResultMeasure, SurfaceFlag, SurfaceMeasure } from "@agentic-workspace/core/model/surface-measures.js";
import { AppDefinitionError, checkSavedSurface, type SavedSurface, type Surface, type SurfaceData } from "@agentic-workspace/definition/app-definition.js";
import { resultPath } from "@agentic-workspace/map/data-model.js";
import { dataId, parseHandle, renamedResultsIn, resultOf, resultsNamedIn } from "@agentic-workspace/map/handles.js";
import type { AnsweredReading, MapResult, Replacing } from "@agentic-workspace/map/results.js";
import type { Condition, LayerInfo } from "@agentic-workspace/map/port.js";
import { createMapSession, NO_VALUE, type MapSession, type UserInputs } from "@agentic-workspace/map/session.js";
import { dayKey, daysIn } from "@agentic-workspace/map/session/fixed.js";
import { and } from "@agentic-workspace/map/session/where.js";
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
  /** How each query is asked: by default, or where it gives none, as the app asks a kept one; a surface's author asks as their own calls. */
  ask?(args: Readonly<Record<string, unknown>>, replacing?: Replacing): Promise<MapResult> | undefined;
  /** Told each query's result as it is made, in order. */
  onAsked?(result: MapResult): void;
  /** What its user had set for its inputs, where a kept query is asked with it (a saved workspace's panel). */
  readonly given?: UserInputs;
  /** The id a saved workspace's panel had each of its data's results under, by the data's id, which it takes again. */
  readonly numbers?: ReadonlyMap<string, string>;
  /** Said when the surface and its `watch` do not fit, where whoever opens it cannot change `watch`. */
  watchKept?: string;
}

/** A date written as a value: what compares a date field to one day. */
const DATE_LITERAL = /\b(?:DATE|TIMESTAMP)\s*'[^']*'|'\d{4}-\d{2}-\d{2}[^']*'/i;

/**
 * Whether a where clause compares one of `fields` with a value written in, however it is written (a date as
 * `'2/23/2020'` or epoch milliseconds), and not with what the service works out, such as the current date.
 */
export function comparesWithLiteral(where: string, fields: readonly string[]): boolean {
  return fields.some((name) => /^\w+$/.test(name) && new RegExp(`(?:^|[^\\w"])"?${name}"?\\s*`
    + "(?:[<>]=?|<>|!=|=|\\bNOT\\s+IN\\b|\\bIN\\b|\\bBETWEEN\\b)\\s*\\(?\\s*(?:'|-?\\d)", "i").test(where));
}

/** The numbers a text states, as digits: "1,250" and "1250" are one. */
export function numbersIn(text: string): string[] {
  return numbersAt(text).map(({ number }) => number);
}

/** Each number a text states, with what is just before it, and the words around it to quote. */
function numbersAt(text: string): { readonly number: string; readonly before: string; readonly phrase: string }[] {
  // What a template works out is not its words, a call's own arguments among it: `${formatNumber(value:${n}, decimals:2)}`.
  let plain = text;
  for (let inner = ""; inner !== plain;) {
    inner = plain;
    plain = inner.replace(/\$\{[^{}]*\}/g, "…");
  }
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

/** Where a surface holds an address, a layer's id or a glyph's path, not words: "https://…/2024/report" states no number anyone reads. */
const UNREAD_KEYS = new Set(["url", "layer", "svgPath", "$schema"]);

/** A colour as a chart's spec writes it, whose digits are no number. */
const HEX_COLOUR = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;

/** The words a surface writes itself: literal strings, not names, bindings, expressions or what its buttons and filters send. */
export function wordsOf(messages: readonly AgentToRendererMessage[]): string[] {
  const words: string[] = [];
  const walk = (node: unknown, charted = false): void => {
    if (typeof node === "string") {
      if (!/^[A-Za-z_][\w-]*$/.test(node) && !(charted && HEX_COLOUR.test(node))) words.push(node);
    } else if (Array.isArray(node)) {
      node.forEach((each) => walk(each, charted));
    } else if (node && typeof node === "object" && !("@path" in node) && !("event" in node)
      // An Arcade expression's threshold is the author's rule for a tone, not a number anyone sees.
      && (node as Record<string, unknown>)["@call"] !== ARCADE) {
      for (const [key, value] of Object.entries(node)) {
        if (key !== "id" && key !== "component" && key !== "action" && key !== "componentId" && key !== "path" && !EXPRESSION_KEYS.has(key) && !UNREAD_KEYS.has(key)) walk(value, charted || key === "spec");
      }
    }
  };
  componentsOf(messages).forEach((component) => walk(component));
  return words;
}

/**
 * Something that keeps a surface from being saved: `what` it is, for whoever reads it; `instead`, what a model is told to
 * do, following on from it. `kind`: what holds it, where changing the surface may put it right: a query's fixed day (the
 * one an author saving their own panel may keep, by its `days`), found place or features by id, or its ui alone.
 */
export interface Problem {
  readonly what: string;
  readonly instead?: string;
  readonly kind?: "date" | "place" | "ids" | "ui";
  readonly days?: readonly string[];
  /** A button holds it, not a query. */
  readonly button?: true;
}
const told = ({ what, instead = "" }: Problem): string => what + instead;

/** What a query is asked as, in its own words. */
const describedAs = (asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, id: string) => String(asked.get(id)?.["description"] ?? id);

/**
 * How a surface whose button names an earlier result's row or features is told: where it is saved, the conversation's
 * results are not there when it opens; in a panel asked again, the row keeps the filter and place that result was
 * asked under.
 */
interface KeptWords {
  readonly buttonRow: (button: string, handle: string) => Problem;
  readonly buttonIds: (button: string) => Problem;
}

/**
 * Why a button may not name a whole result its surface does not show: only what it shows is asked again with it, so the
 * button would act on what was asked before, or, opened later, on another result.
 */
const buttonUnshown = (button: string, result: string, shows: readonly string[]): Problem => ({
  what: `a "${button}" button names result ${JSON.stringify(result)}, which this surface does not show, so it is not asked again with it`,
  kind: "ui",
  instead: shows.length > 0 ? `: name one it shows (${shows.join(", ")}), or bind what the button acts on in the surface too.`
    : ": it shows no result, so leave the button out, or bind that result in the surface.",
});

const SAVED_KEPT: KeptWords = {
  buttonRow: (button, handle) => ({ what: `a "${button}" button names row ${handle} by its position.`, kind: "ui", instead: " Bind it to the row ($ref inside the row's template)." }),
  buttonIds: (button) => ({ what: `a "${button}" button names features by their ids.`, kind: "ui", instead: " Bind it to the row ($objectId inside the row's template)." }),
};

/** Why a condition kept by handle does not follow a panel asked again. */
const keepsAsAsked = (handle: string) => `which keeps the filter and place ${resultOf(handle)} was asked under, so it would not follow this`
  + " panel once that is asked again";

const LIVE_KEPT: KeptWords = {
  buttonRow: (button, handle) => ({ what: `a "${button}" button names ${handle}, ${keepsAsAsked(handle)}`, instead: "; bind it to the row ($ref inside the row's template)." }),
  buttonIds: (button) => ({
    what: `a "${button}" button names features by their ids, which this panel, asked again, may no longer show`, instead: "; bind it to the row ($objectId inside the row's template).",
  }),
};

/** A where clause as a surface sends it, with the layer it is asked of where that is written beside or around it. */
export interface WrittenWhere {
  readonly where: string;
  readonly layer?: string;
}

/** A clause's text: as written, or a formatString's template, each value it binds, quoted or not, standing as no literal. */
function whereText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  const template = (value as { args?: { value?: unknown } } | null | undefined)?.args?.value;
  if (typeof template !== "string") return undefined;
  return template.replace(/\$\{[^}]*\}/g, "$$bound").replace(/(?:\b(?:DATE|TIMESTAMP)\s*)?'[^']*\$bound[^']*'/gi, "$$bound");
}

/** Every where clause in what a query or a button sends, a place's own among them. */
export function wheresIn(node: unknown, around?: string): WrittenWhere[] {
  if (!node || typeof node !== "object") return [];
  const { where, ...rest } = node as Record<string, unknown>;
  const layer = typeof rest["layer"] === "string" ? rest["layer"].trim() : around;
  const text = whereText(where);
  return [...text === undefined ? [] : [{ where: text, ...(layer === undefined ? {} : { layer }) }], ...Object.values(rest).flatMap((value) => wheresIn(value, layer))];
}

/** What in a surface's queries and buttons names features by their object ids in a where clause; other fields' ids are its author's. */
function idProblems(surface: Pick<DrawnSurface, "messages">, asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, session: MapSession): Problem[] {
  const byIds = (sent: unknown) => wheresIn(sent).find(({ where, layer }) => {
    const named = session.port.layers.find((each) => each.id === layer);
    return named !== undefined && comparesWithLiteral(where, [named.objectIdField]);
  })?.where;
  return [
    ...[...asked].flatMap(([id, args]) => {
      const where = byIds(args);
      return where === undefined ? [] : [{ what: `"${describedAs(asked, id)}" names features by their object ids (${where}).`, kind: "ids" as const, instead: " Ask on the selection, watching it, or by a condition on a field." }];
    }),
    ...eventsOf(componentsOf(surface.messages)).flatMap(({ name, context }) => {
      const where = byIds(context);
      return where === undefined ? [] : [{ what: `a "${name}" button names features by their object ids (${where}).`, kind: "ui" as const, instead: " Give it a condition on a field, or a result it shows." }];
    }),
  ];
}

/** What in a surface's buttons keeps an earlier result's row, or features, by handle or id rather than its own row's, or a result it does not show. */
function keptProblems(surface: Pick<DrawnSurface, "messages" | "shows">, words: KeptWords): Problem[] {
  const problems: Problem[] = [];
  for (const { name, context } of eventsOf(componentsOf(surface.messages))) {
    for (const [key, value] of Object.entries(context ?? {})) {
      if (typeof value === "string" && parseHandle(value)?.row !== undefined) problems.push(words.buttonRow(name, value.trim()));
      else if (key === "result" && typeof value === "string" && !surface.shows.includes(value)) problems.push(buttonUnshown(name, value, surface.shows));
      // Written as text, an id is read as one all the same (`objectIdsOf`).
      else if ((key === "objectId" || key === "objectIds") && (typeof value === "number" || typeof value === "string" || Array.isArray(value))) problems.push(words.buttonIds(name));
    }
  }
  return problems;
}

/** What in a surface is a place found in its conversation, which is not found again when the surface opens. */
function placeProblems(surface: Pick<DrawnSurface, "messages">, asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>): Problem[] {
  const problems: Problem[] = [];
  for (const [id, args] of asked) {
    if ((args["spatial"] as { place?: unknown } | undefined)?.place !== undefined) {
      problems.push({ what: `"${describedAs(asked, id)}" is near a place found in this conversation, which is not found again when the surface opens.`, kind: "place", instead: " Ask about an area of a layer instead, or let its user set the place with an input: a shape they draw, such as a point with a"
        + " distance ({ spatial: { drawn: true, distance, units } }), or a feature of a layer, picked by a value ({ spatial: { layer, field } })." });
    }
  }
  for (const { name, context } of eventsOf(componentsOf(surface.messages))) {
    // Its own place, or the one its filter is near.
    if (typeof context?.["place"] === "string" || (context?.["spatial"] as { place?: unknown } | undefined)?.place !== undefined) {
      problems.push({ what: `a "${name}" button names a place found in this conversation, which is not found again when the surface opens.`, kind: "ui" });
    }
  }
  return problems;
}

/** What in a surface only its conversation had, a place it found, features or rows by id or position, each with what to do instead. */
function conversationProblems(surface: Pick<DrawnSurface, "messages" | "shows">, asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, session: MapSession): Problem[] {
  return [...placeProblems(surface, asked), ...keptProblems(surface, SAVED_KEPT), ...idProblems(surface, asked, session)];
}

/** Each day a query's or a button's conditions hold fixed, by the clause it is in (`daysIn`); one held as nothing read is the clause itself. */
function datedClauses(sent: unknown, layers: readonly LayerInfo[]): { readonly where: string; readonly days: readonly string[] }[] {
  const dateFields = layers.flatMap((layer) => layer.fields.filter((field) => field.type === "date").map((field) => field.name));
  return wheresIn(sent).filter(({ where }) => DATE_LITERAL.test(where) || comparesWithLiteral(where, dateFields)).map(({ where, layer: named }) => {
    const layer = layers.find((each) => each.id === named);
    const days = (layer ? [layer] : layers).flatMap((each) => daysIn(where, each));
    return { where, days: days.length > 0 ? days : [dayKey(named ?? "", "", where.trim())] };
  });
}

/** The days a surface holds fixed, by layer, field and day: what may stay in it as it is changed (`SaveOptions.days`). */
export function daysHeld({ data, ui }: Pick<Surface, "data" | "ui">, layers: readonly LayerInfo[]): Set<string> {
  const starting = (query: Readonly<Record<string, unknown>>) => Object.values((query["inputs"] ?? {}) as Record<string, { field?: unknown; initial?: unknown }>)
    .flatMap(({ field, initial }) => (typeof field === "string" && initial !== undefined ? [initial].flat().map((day) => dayKey(String(query["layer"]), field, String(day))) : []));
  return new Set([
    ...data.flatMap(({ query }) => [...datedClauses(query, layers).flatMap(({ days }) => days), ...starting(query)]),
    // Its buttons' are text here: each day beside a date field written there.
    ...layers.filter(({ id }) => ui.includes(JSON.stringify(id))).flatMap((layer) => daysIn(ui, layer, true)),
  ]);
}

/** What in a surface holds a fixed day not among those its author keeps (`kept`): a condition of its queries or buttons, or what an input starts at. */
function dateProblems(
  surface: Pick<DrawnSurface, "messages">, asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, session: MapSession, kept: ReadonlySet<string>,
): Problem[] {
  const problems: Problem[] = [];
  const date = (what: string, instead: string, days: readonly string[], button?: true) => problems.push({ kind: "date", what: `${what}, which grows stale.`, instead, days, ...(button ? { button } : {}) });
  const dated = (sent: unknown) => datedClauses(sent, session.port.layers).filter(({ days }) => days.some((day) => !kept.has(day)));
  const instead = " Ask relative to the current date, or let a Filter control choose.";
  for (const [id, args] of asked) {
    for (const { where, days } of dated(args)) date(`"${describedAs(asked, id)}" compares a date to a fixed day (${where})`, instead, days);
    const result = session.results.get(id);
    for (const input of result?.inputs ?? []) {
      if (input.form !== "field" || (input.editor !== "date" && input.editor !== "dates") || !input.initial) continue;
      const days = input.initial.map((day) => dayKey(result!.layerId, input.field, String(day)));
      if (days.some((day) => !kept.has(day))) {
        date(`"${describedAs(asked, id)}" starts inputs.${input.name} at a fixed day (${input.initial.join(", ")})`,
          " Start it relative to the current date (isInTheLast), or with no initial.", days);
      }
    }
  }
  for (const { name, context } of eventsOf(componentsOf(surface.messages))) {
    for (const { where, days } of dated(context)) date(`a "${name}" button compares a date to a fixed day (${where})`, instead, days, true);
  }
  return problems;
}

/**
 * The numbers a surface's words state that its queries do not ask, each with the words it is in: numbers seen in what
 * it showed (`seen`), and a query's `num`, the most rows it asks for, stated as if it were how many it shows
 * (`capped`). `said` is its own words beside its Express; `purpose`, a saved surface's, describes it as made, to whoever
 * chooses it, so it may state a limit ("ranks the 15 largest"), which is saved with it, but never a number seen.
 */
function statedNumbers(
  surface: Pick<DrawnSurface, "messages">, said: readonly string[], asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, session: MapSession,
  purpose?: string, allowed: ReadonlySet<string> = new Set(),
): { readonly seen?: string; readonly capped?: string } {
  // A number in words is something the answer saw, unless the question asked it: its arguments, or its description,
  // which is written before the query runs ("the last 30 days" asked as 29 days before today). A limit is a cap, not a
  // count ("up to 10 of 6"): asked only where another argument asks it too, never by its description alone.
  const limits = new Map<string, string>();
  const held = new Set([...asked].flatMap(([id, args]) => {
    const { num, description, ...rest } = args;
    const layers = session.port.layers.filter((layer) => JSON.stringify(args).includes(JSON.stringify(layer.id))).map((layer) => layer.title);
    const own = numbersIn(JSON.stringify(rest) + " " + layers.join(" "));
    const cap = typeof num === "number" && !own.includes(String(num)) ? String(num) : undefined;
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
      if (held.has(number) || allowed.has(number) || statedFreely(number, before, held) || stated.has(number) || capped.has(number)) continue;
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
        return `its words state ${quoted(number, phrase)}, the most rows its query asks for (num), not how many it shows:`
          + ` bind ${resultPath(id, "shown")} for how many it shows, and ${resultPath(id, "total")} for how many matched`;
      }).join("; "),
    } : {},
  };
}

/** What in a surface would be true only when it was made, each with what to do instead. */
function frozenProblems(
  surface: DrawnSurface, said: readonly string[], asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, session: MapSession, purpose: string, { days = new Set(), stated }: SaveOptions,
): Problem[] {
  const { seen, capped } = statedNumbers(surface, said, asked, session, purpose, stated);
  return [
    ...conversationProblems(surface, asked, session), ...dateProblems(surface, asked, session, days),
    ...seen ? [{ what: `${seen}: a number seen when it was made.`, kind: "ui" as const, instead: " Bind the value from a result, or leave it out." }] : [],
    ...capped ? [{ what: `${capped}.`, kind: "ui" as const }] : [],
  ];
}

/** The queries behind what a surface binds, by the session's ids, each standing alone; and those that cannot be asked again. */
function askedBehind(shows: readonly string[], session: MapSession): { readonly asked: Map<string, Readonly<Record<string, unknown>>>; readonly problems: string[] } {
  const problems: string[] = [];
  const asked = new Map<string, Readonly<Record<string, unknown>>>();
  for (const id of shows) {
    const args = session.askedOf(id);
    if (args) asked.set(id, args);
    else problems.push(`${id} was not made by a query, so it cannot be made again.`);
  }
  return { asked, problems };
}

/** The queries renumbered d1, d2… in the order they ran, and the Express with them; and the session's id of each. */
function renumbered(asked: ReadonlyMap<string, Readonly<Record<string, unknown>>>, ui: string): Pick<Surface, "data" | "ui"> & Pick<HeldSurface, "held"> {
  const order = [...asked.keys()].sort((a, b) => parseHandle(a)!.n - parseHandle(b)!.n);
  const to = new Map(order.map((id, index) => [id, dataId(index + 1)]));
  return {
    data: order.map((id) => ({ id: to.get(id)!, query: structuredClone(asked.get(id)!) as Record<string, unknown> })), ui: renamedResultsIn(ui, to),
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

/** A held surface's data and Express as the session calls its results: the handles a turn sees. */
export function surfaceAsHeld({ surface, held }: HeldSurface): Pick<Surface, "data" | "ui"> {
  return {
    data: surface.data.map(({ id, query }) => ({ id: held.get(id) ?? id, query })),
    ui: renamedResultsIn(surface.ui, held),
  };
}

/**
 * What in a panel would be wrong once it is asked again, on what it watches, at its Run or, any panel, as it is closed
 * and opened again, with no model to write it again: words stating a number it showed, or a query's num as if it were
 * how many it shows, a condition or features kept by handle or id from an earlier result, and a button on a result it does not show. A fixed date, a found
 * place and object ids in a where clause hold for the conversation, and are refused only where it is saved.
 * `title` is its own words beside its Express.
 */
export function panelProblems(
  drawn: Pick<DrawnSurface, "messages" | "shows">, title: string, session: MapSession,
): string[] {
  const { asked } = askedBehind(drawn.shows, session);
  const { seen: stated, capped } = statedNumbers(drawn, [title], asked, session);
  return [
    ...keptProblems(drawn, LIVE_KEPT).map(told),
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
  /** What the answer was asked again on. */
  readonly watch?: Surface["watch"];
  /** What its conversation asked its user before it was answered, and the reply: its choice of reading stands. */
  readonly readings?: readonly AnsweredReading[];
};

export function surfaceStart(drawn: Pick<DrawnSurface, "ui" | "shows" | "messages">, session: MapSession, watch?: Surface["watch"]): SurfaceStart {
  const { asked, problems } = askedBehind(drawn.shows, session);
  const watched = watch ? { watch } : {};
  const held = [...new Set([...problems, ...conversationProblems(drawn, asked, session).map(told)])];
  if (held.length > 0) return { asked: [...asked.keys()].map((id) => describedAs(asked, id)), problems: held, ...watched };
  const { data, ui } = renumbered(asked, drawn.ui);
  return { data, ui, ...watched };
}

/** What the Host lets through as a surface is saved or changed: nothing of it is a model's to ask for. */
export interface SaveOptions {
  /** Queries saved in place of those behind its results, by the result: with the filter each ran inside written in (`insideWritten`). */
  readonly queries?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  /** The fixed days it may hold (`dayKey`): those its author confirmed, or the surface being changed held already. */
  readonly days?: ReadonlySet<string>;
  /** Numbers its words may state though its queries ask them no more: what a condition taken out compared, for its author to reword. */
  readonly stated?: ReadonlySet<string>;
}

/**
 * The saved surface a drawn one makes, named by `meta`, or what in it would be true only today, or would not open again:
 * `problems` as a model is told them, `dates` and `others` as an author reads them, a fixed day apart from the rest; `found`, each as it is.
 */
export function captureSavedSurface(
  drawn: DrawnSurface, meta: Pick<SavedSurface, "key" | "title" | "purpose" | "watch" | "icon">, session: MapSession, options: SaveOptions = {},
): { readonly saved: SavedSurface } | { readonly problems: readonly string[]; readonly dates: readonly string[]; readonly others: readonly string[]; readonly found: readonly Problem[] } {
  const { queries } = options;
  const behind = askedBehind(drawn.shows, session);
  const asked = new Map([...behind.asked].map(([id, query]) => [id, queries?.get(id) ?? query]));
  const refused = (problems: readonly Problem[]) => {
    const read = (kept: boolean) => [...new Set(problems.filter(({ kind }) => (kind === "date") === kept).map(({ what }) => what))];
    return { problems: [...new Set(problems.map(told))], dates: read(true), others: read(false), found: problems };
  };
  const problems = [...behind.problems.map((what): Problem => ({ what })), ...frozenProblems(drawn, [meta.title], asked, session, meta.purpose, options)];
  if (problems.length > 0) return refused(problems);
  const { watch, ...named } = meta;
  try {
    const { data, ui } = renumbered(asked, drawn.ui);
    return { saved: checkSavedSurface({ ...named, mode: "live", data, ui, ...(watch ? { watch } : {}) }) };
  } catch (error) {
    if (error instanceof AppDefinitionError) return refused([{ what: error.message }]);
    throw error;
  }
}

/**
 * `query` asking by itself what it asked inside `filter`, its layer's, as a session merges the two (`within`): for an app,
 * which keeps no filter. Only what a query can say exactly is written; why not, for the rest.
 */
export function insideWritten(query: Readonly<Record<string, unknown>>, filter: Condition): { readonly query: Readonly<Record<string, unknown>> } | { readonly why: string } {
  const own = typeof query["where"] === "string" && query["where"].trim() ? query["where"].trim() : "1=1";
  const where = and(filter.where, own);
  const written = where === "1=1" ? query : { ...query, where };
  if (!filter.spatial) return { query: written };
  const { source, relation, distance } = filter.spatial;
  const placed = (query["spatial"] !== undefined && query["spatial"] !== null)
    || Object.values((query["inputs"] ?? {}) as Record<string, { spatial?: unknown }>).some((input) => input.spatial !== undefined);
  if (placed) return { why: "the filter keeps features by a place, and the panel asks within a place of its own: a query has one" };
  if ("point" in source) return { why: "the filter is near a place looked up in this workspace, which an app does not look up again" };
  if ("extent" in source) return { why: "the filter keeps what was in the map's view when it was set, which an app does not have" };
  if ("drawn" in source) return { why: "the filter keeps what is in a shape drawn in this workspace, which an app does not have" };
  if (!("where" in source)) return { why: "the filter is near features selected in this workspace, which an app does not have" };
  return { query: { ...written, spatial: { layer: source.layerId, where: source.where, relation, ...(distance ? { distance: distance.value, units: distance.units } : {}) } } };
}

/** The map as an app opens on it, with no filter on any layer: for a session of its own, beside a workspace that has some. */
export function withoutFilters(port: MapSession["port"]): MapSession["port"] {
  return Object.create(port, { filterOf: { value: () => null } }) as MapSession["port"];
}

/** What a result holds, however its session numbered it and in whatever order a service gave rows that tie. */
const heldBy = ({ total, rows }: MapResult): string => JSON.stringify([total, rows.map(({ ref: _, ...row }) => JSON.stringify(row)).sort()]);

/**
 * Whether a surface saved from a panel shows what the panel does: its queries asked again as an app asks them, with no
 * filter on any layer, on the view and the selection as they are, and with `given`, what the panel's user set. On a session
 * of its own, which moves nothing. `shown`: the panel's results, by the surface's data. Throws why it does not open.
 */
export async function showsTheSame(
  surface: Surface, shown: ReadonlyMap<string, MapResult>, given: UserInputs, { session, sendUiOn }: { readonly session: MapSession; readonly sendUiOn: (session: MapSession) => SendUi },
): Promise<boolean> {
  const port = withoutFilters(session.port);
  const selected = session.selection();
  const own = createMapSession(port, { still: true, ...(selected.length > 0 ? { selected } : {}) });
  try {
    await openSurface(surface, { session: own, sendUi: sendUiOn(own), surfaceId: "saved", given });
    const made = own.results.list();
    return surface.data.every(({ id }, index) => heldBy(made[index]!) === heldBy(shown.get(id)!));
  } finally {
    own.dispose();
  }
}

/** The layers whose filter a surface's buttons and Filter controls set, by id: one bound to a row may set any its results count. */
export function filtersSet({ messages, shows }: Pick<DrawnSurface, "messages" | "shows">, session: MapSession): string[] {
  const layerOf = (id: string) => session.results.get(id)?.layerId;
  // A Filter's clicks are the Host's, its clear naming the layer (`withFilterActions`).
  const controls = componentsOf(messages).filter((component) => component.component === filterApi.name).flatMap((component) => {
    const layer = (component["clear"] as { event?: { context?: { layer?: unknown } } } | undefined)?.event?.context?.layer;
    return typeof layer === "string" ? [layer] : [];
  });
  const buttons = eventsOf(componentsOf(messages)).filter(({ name }) => name === "setLayerFilter").flatMap(({ context }) => {
    const handle = context?.["ref"] ?? context?.["result"];
    if (typeof context?.["layer"] === "string") return [context["layer"].trim()];
    if (typeof handle === "string") return layerOf(resultOf(handle)) ?? [];
    return shows.flatMap((id) => (session.results.get(id)?.kind === "statistics" ? layerOf(id)! : []));
  });
  return [...new Set([...controls, ...buttons])];
}

/**
 * Makes a surface again: each of its queries asked as a new result, the surface through
 * `sendUi`, as a turn's would be. Throws why, when a query or the surface no
 * longer holds.
 */
export async function openSurface(surface: Surface, { session, sendUi, surfaceId, given, numbers, ask, onAsked, watchKept }: OpenOptions): Promise<DrawnSurface> {
  const ids = surface.data.map(({ id }) => id);
  // Before any is asked, while an id it binds cannot yet be one just made.
  const unasked = resultsNamedIn(surface.ui).find((id) => !ids.includes(id));
  if (unasked) throw new Error(`the surface names ${unasked}, which none of its data makes: bind ${ids.join(", ")}, its data in order`);
  const to = new Map<string, string>();
  for (const { id, query } of surface.data) {
    try {
      const result = await (ask?.(query) ?? session.replay(query, given, numbers?.get(id)));
      to.set(id, result.id);
      onAsked?.(result);
    } catch (error) {
      throw new Error(`"${String(query["description"] ?? id)}" could not be asked: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const ui = renamedResultsIn(surface.ui, to);
  await sendUi.prepare({ ui });
  const messages = sendUi.parse({ ui }, surfaceId);
  const stray = boundResults(messages).find((id) => ![...to.values()].includes(id));
  if (stray) throw new Error(`the surface binds ${stray}, which none of its data makes: bind ${ids.join(", ")}, its data in order`);
  const unrefreshable = watchProblem(surface.watch, messages, session.results, { live: surface.mode === "live", field: "watch", kept: watchKept });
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
   * alone keeps its result rather than being asked again.
   */
  readonly held?: ReadonlyMap<string, string>;
}

/**
 * The surface `change` makes of `current`, opened as any surface is: the
 * queries it changes asked by `open.ask`, its Express through every check.
 * Refused with why, named as the change names the data: one the surface has
 * not, or changed twice, Express binding a result neither makes, or a surface that no longer holds,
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
  // Checked as the change names them, before any is asked: an id it binds is never taken for one just made.
  const unbound = change.ui === undefined ? undefined : resultsNamedIn(change.ui).find((id) => !idOf.has(id));
  if (unbound) problems.push(`the ui names ${unbound}, bound or in a button, which neither the change nor the surface makes: name ${named.join(", ")}`);
  if (problems.length > 0) return { problems };

  const changed = new Map(changes.map(({ id: name, query }) => [idOf.get(name)!, query]));
  const surface: Surface = {
    data: current.data.map((entry) => ({ id: entry.id, query: changed.get(entry.id) ?? entry.query })),
    ui: change.ui === undefined ? current.ui : renamedResultsIn(change.ui, idOf),
    ...(current.watch ? { watch: current.watch } : {}),
    mode: current.mode,
  };
  const replay = (args: Readonly<Record<string, unknown>>) => open.session.replay(args);
  /** The session's results, as the change names the data they are of. */
  const to = new Map<string, string>();
  let next = 0;
  try {
    const drawn = await openSurface(surface, {
      ...open,
      // A derived surface keeps what its surface watches, so a change cannot leave it out or add to it.
      watchKept: "A change keeps what the surface watches; to watch something else, or nothing, draw a new surface.",
      ask: async (args) => {
        const { id } = surface.data[next++]!;
        const held = open.held?.get(id);
        const same = held !== undefined && !changed.has(id) ? open.session.results.get(held) : undefined;
        // A changed query is asked with the one it replaces: what they share is the surface's own, not kept from another question.
        const where = current.data.find((entry) => entry.id === id)?.query["where"];
        const asked = changed.has(id) ? open.ask?.(args, { ...(typeof where === "string" ? { where } : {}), ...(held !== undefined ? { result: held } : {}) }) : undefined;
        const result = same ?? await (asked ?? replay(args));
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
    const groupBy = asked?.["groupByFieldsForStatistics"];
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
