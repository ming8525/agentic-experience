/**
 * The Host trying a saved surface's inputs once it is made, as its users would set them: a value its AttributeInput
 * offers, the most common value of the field it types in, a rectangle drawn around a feature, a feature selected. Each
 * sample is the Host's, picked from the map with no model, and goes only into a session of its own, made for the trial
 * and let go after: never into the brief, the draft or what is saved. What came of it is the author's, on the surface's
 * row of the build card, and development's record; no model is told it, it refuses nothing and adds no round.
 *
 * Only where the sample is one the query should match is matching nothing a problem: a value offered of the query's own
 * field, or the most common one typed, within its own where and filter, for a query naming no other place; a rectangle
 * around a feature the drawn query's own where and filter match; a feature they match, for a query on the selection.
 * Anything else matching nothing, and how much what matched holds, is only recorded. The trial asks at most
 * `MAX_TRIAL_QUERIES` queries beside opening the surface, all at once, for at most `TRIAL_MS`; one past either is not tried.
 */

import { attributeInputApi, drawApi } from "@agentic-workspace/a2ui/inputs.js";
import { componentsOf, type SurfaceComponent } from "@agentic-workspace/a2ui/tree.js";
import type { InputTried } from "@agentic-workspace/core/model/surface-measures.js";
import type { SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import type { DrawTool, LayerInfo, MapPort } from "@agentic-workspace/map/port.js";
import { dataId } from "@agentic-workspace/map/handles.js";
import { picksValues, type ResultInput } from "@agentic-workspace/map/result-inputs.js";
import type { MapResult } from "@agentic-workspace/map/results.js";
import { createMapSession, LEAST_SUGGESTED, type LayerSelection, type UserInputs } from "@agentic-workspace/map/session.js";

import { componentsDrawn, type AnswerCatalog } from "./answer-catalog.js";
import { answerSendUi } from "./answer-checks.js";
import { asksWith } from "./surface-inputs.js";
import { measureSurface, openSurface } from "./surface-kernel.js";

/** Queries a trial asks at most beside opening the surface: samples read, queries asked again, values suggested. */
export const MAX_TRIAL_QUERIES = 8;
/** How long a trial takes at most; what has not answered by then is not tried. */
export const TRIAL_MS = 20_000;
/** Characters of the sample value typed for the values suggested, as a user starts to type. */
const TYPED_START = 3;

/** What a trial found: each input tried, and a line for the author for each problem. */
export interface SurfaceTrial {
  readonly tried: readonly InputTried[];
  readonly lines: readonly string[];
}

export interface TrialOptions {
  readonly port: MapPort;
  readonly describeFirst?: readonly string[];
  readonly catalog: AnswerCatalog;
}

type Query = Readonly<Record<string, unknown>>;

const textOf = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
const and = (...parts: readonly (string | undefined)[]): string => {
  const held = parts.flatMap((part) => (part && part.trim() !== "" && part.trim() !== "1=1" ? [`(${part.trim()})`] : []));
  return held.length > 0 ? held.join(" AND ") : "1=1";
};
const spatialOf = (query: Query) => (query["spatial"] ?? undefined) as Record<string, unknown> | undefined;
/** The place input a query follows, if any. */
const placeInputOf = (query: Query) => Object.values((query["inputs"] ?? {}) as Record<string, Record<string, unknown>>).map((input) => input["spatial"] as Record<string, unknown> | undefined).find(Boolean);
/** A query naming nothing but its layer, its own where and the input tried: what the sample is sure to match. */
const plain = (query: Query, input: "drawn" | "none") => spatialOf(query) === undefined
  && (input === "drawn" ? ["intersects", "inside", undefined].includes(placeInputOf(query)?.["relation"] as string | undefined) : placeInputOf(query) === undefined);
const failure = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Whether a surface has anything to try: an AttributeInput or a Draw, or a query on the selection. */
function hasInputs(saved: SavedSurface): boolean {
  const inputs: readonly string[] = [attributeInputApi.name, drawApi.name];
  return componentsDrawn(saved.ui).components.some((component) => inputs.includes(component.component))
    || saved.data.some(({ query }) => query["selection"] === true || textOf(spatialOf(query)?.["selection"]) !== undefined);
}

export async function trySurface(saved: SavedSurface, { port, describeFirst, catalog }: TrialOptions): Promise<SurfaceTrial> {
  // One with nothing to try is not opened again.
  if (!hasInputs(saved)) return { tried: [], lines: [] };
  const tried: (InputTried & { readonly line?: string })[] = [];
  const layerOf = (named: unknown): LayerInfo | undefined => port.layers.find((layer) => layer.id === named || layer.title === named);
  const described = (data: string) => textOf(saved.data.find((each) => each.id === data)?.query["description"]) ?? data;
  /** The scope a sample is read in: the query's own where, inside its layer's filter unless it ignores it. */
  const scopeOf = (query: Query, layer: LayerInfo, { place = true } = {}) => {
    const filter = query["ignoreFilter"] === true ? null : port.filterOf(layer.id);
    return { where: and(filter?.where, textOf(query["where"])), ...(place && filter?.spatial ? { spatial: filter.spatial } : {}), placed: !!filter?.spatial };
  };

  let spent = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((done) => { timer = setTimeout(() => done("late"), TRIAL_MS); });
  /** One trial query within the limits, or why it was not asked. */
  async function within<T>(ask: () => Promise<T>): Promise<{ readonly value: T } | { readonly not: string }> {
    if (spent >= MAX_TRIAL_QUERIES) return { not: `past ${MAX_TRIAL_QUERIES} queries` };
    spent += 1;
    const answer = await Promise.race([ask().then((value) => ({ value })), late]);
    return answer === "late" ? { not: `past ${TRIAL_MS / 1000} s` } : answer;
  }
  /** One feature `query` matches on `layer`, or why there is none. */
  async function featureOf(query: Query, layer: LayerInfo) {
    const { where, spatial } = scopeOf(query, layer);
    const read = await within(() => port.query(layer.id, { where, outFields: [layer.objectIdField], num: 1, ...(spatial ? { spatial } : {}) }));
    if ("not" in read) return read;
    const id = read.value[0]?.[layer.objectIdField];
    return typeof id === "number" ? { id } : { not: "no feature matches its own where" };
  }

  // A query on the selection is asked as the surface opens: its sample is the session's selection from the start.
  const selected: LayerSelection[] = [];
  const onSelection: { readonly data: string; readonly layer: LayerInfo; readonly sure: boolean }[] = [];
  for (const { id, query } of saved.data) {
    const other = textOf(spatialOf(query)?.["selection"]);
    const layer = query["selection"] === true ? layerOf(query["layer"]) : other ? layerOf(other) : undefined;
    if (!layer) continue;
    if (selected.some((entry) => entry.layerId === layer.id)) { onSelection.push({ data: id, layer, sure: false }); continue; }
    const found = await featureOf(other ? {} : query, layer).catch((error: unknown) => ({ not: failure(error) }));
    if ("not" in found) {
      tried.push({ input: "selection", sample: "a feature", data: id, outcome: "notTried", reason: found.not, problem: false });
      continue;
    }
    selected.push({ layerId: layer.id, objectIds: [found.id] });
    onSelection.push({ data: id, layer, sure: !other && plain(query, "none") });
  }

  const session = createMapSession(port, { ...(describeFirst ? { describeFirst } : {}), still: true, ...(selected.length > 0 ? { selected } : {}) });
  try {
    let opened: string[];
    let components: SurfaceComponent[];
    try {
      const drawn = await openSurface(saved, { session, sendUi: answerSendUi(catalog, session), surfaceId: "trial" });
      components = componentsOf(drawn.messages);
      // A session of its own, so its results are the surface's data, a result each, in order.
      opened = session.results.list().map((result) => result.id);
      if (opened.length !== saved.data.length) throw new Error(`its ${saved.data.length} data made ${opened.length} results`);
    } catch (error) {
      const reason = failure(error);
      const layers = [...new Set(onSelection.map(({ layer }) => layer.title))];
      tried.push({
        input: selected.length > 0 ? "selection" : "open", sample: selected.length > 0 ? "a feature" : "none", outcome: "failed", reason, problem: true,
        line: selected.length > 0 ? `Tried selecting one of ${layers.join(" and ")}: it failed to open: ${reason}` : `Tried opening it as the app does: it failed: ${reason}`,
      });
      return done();
    }
    const dataOf = (result: string) => dataId(opened.indexOf(result) + 1);
    const queryOf = (result: string) => saved.data[opened.indexOf(result)]?.query ?? {};
    /** What came of asking the data opened as `asked`: what it matched, and whether matching nothing is a problem. */
    const outcome = (result: MapResult, asked: string, sure: boolean) => {
      const flags = measureSurface([{ result, asked: queryOf(asked) }]).results[0]?.flags.filter((flag) => flag !== "empty") ?? [];
      return { outcome: result.total > 0 ? "matched" as const : "nothing" as const, total: result.total, ...(flags.length > 0 ? { flags } : {}), problem: sure && result.total === 0 };
    };

    for (const { data, layer, sure } of onSelection) {
      const result = session.results.get(opened[Number(data.slice(1)) - 1] ?? "");
      if (!result) continue;
      const made = outcome(result, result.id, sure);
      tried.push({ input: "selection", sample: "a feature", data, ...made, ...(made.problem ? { line: `Tried selecting one of ${layer.title}: ${described(data)} matched nothing` } : {}) });
    }

    /** Each opened result `given` asks again, asked with it; `sure` says which should match, `words` how a line starts. */
    async function askAgain(input: InputTried["input"], sample: string, given: UserInputs, sure: (result: MapResult) => boolean, words: string): Promise<void> {
      const asked = opened.filter((id) => asksWith(session.results.get(id), given));
      await Promise.all(asked.map(async (id) => {
        const data = dataOf(id);
        const again = await within(() => session.askWith(id, given)).catch((error: unknown) => ({ failed: failure(error) }));
        if ("not" in again) { tried.push({ input, sample, data, outcome: "notTried", reason: again.not, problem: false }); return; }
        if ("failed" in again) {
          tried.push({ input, sample, data, outcome: "failed", reason: again.failed, problem: true, line: `${words}: ${described(data)} failed: ${again.failed}` });
          return;
        }
        const made = outcome(again.value, id, sure(session.results.get(id)!));
        tried.push({ input, sample, data, ...made, ...(made.problem ? { line: `${words}: ${described(data)} matched nothing` } : {}) });
      }));
    }

    const trials: Promise<void>[] = [];
    // Each input the surface sets, by the first result following it, as its control sets it.
    const named = new Map<string, { readonly input: ResultInput; readonly result: MapResult }>();
    for (const id of opened) {
      const result = session.results.get(id)!;
      for (const input of result.inputs ?? []) if (!named.has(input.name)) named.set(input.name, { input, result });
    }
    const controlled = (name: string, kind: string) => components.some((component) => component.component === kind && component["name"] === name);
    for (const [name, { input, result }] of named) {
      if (input.form === "drawn") {
        const draw = components.find((component) => component.component === drawApi.name && component["name"] === name);
        if (draw) trials.push(tryDrawn(name, draw, result));
      } else if (controlled(name, attributeInputApi.name)) {
        trials.push(input.form !== "field" || picksValues(input) ? tryPicked(name, input, result)
          : input.editor === "text" ? tryTyped(name, input.field, result) : tryRanged(name, input, result));
      }
    }

    async function tryPicked(name: string, input: ResultInput, result: MapResult): Promise<void> {
      const options = await within(() => session.inputOptions(result.id, name)).catch((error: unknown) => ({ not: failure(error) }));
      const values = "value" in options ? options.value : [];
      if (values.length === 0) {
        tried.push({ input: "picked", sample: "a value offered", data: dataOf(result.id), outcome: "notTried", reason: "not" in options ? options.not : "it offers none", problem: false });
        return;
      }
      const picked = [...new Set([values[0], values.at(-1)])].filter((value) => value !== undefined);
      // Sure to match: a value of the query's own field, offered within its own where and filter, where it names no other place.
      const sure = (each: MapResult) => input.form === "field" && plain(queryOf(each.id), "none");
      await Promise.all(picked.map((option) => askAgain("picked", `value ${values.indexOf(option) + 1} of ${values.length}`, new Map([[name, { values: [option.value] }]]), sure,
        `Tried picking "${option.label}"`)));
    }

    async function tryTyped(name: string, field: string, result: MapResult): Promise<void> {
      const layer = layerOf(result.layerId)!;
      const query = queryOf(result.id);
      const scope = scopeOf(query, layer, { place: false });
      const read = await within(() => port.query(layer.id, {
        where: and(scope.where, `${field} IS NOT NULL`), outFields: [field], groupByFieldsForStatistics: [field],
        outStatistics: [{ statisticType: "count", onStatisticField: layer.objectIdField, outStatisticFieldName: "count" }], orderByFields: ["count DESC"], num: 1,
      })).catch((error: unknown) => ({ not: failure(error) }));
      const value = "value" in read ? textOf(read.value[0]?.[field]) : undefined;
      if (value === undefined) {
        tried.push({ input: "typed", sample: "the most common value", data: dataOf(result.id), outcome: "notTried", reason: "not" in read ? read.not : "the field holds no text", problem: false });
        return;
      }
      const sure = (each: MapResult) => each.id === result.id && plain(query, "none") && !scope.placed;
      await Promise.all([
        askAgain("typed", "the most common value", new Map([[name, { values: [value] }]]), sure, `Tried typing "${value}"`),
        value.length < LEAST_SUGGESTED ? Promise.resolve() : trySuggested(name, result, value, !scope.placed),
      ]);
    }
    async function trySuggested(name: string, result: MapResult, value: string, sure: boolean): Promise<void> {
      const start = value.slice(0, TYPED_START);
      const sample = `its first ${start.length} characters`;
      const words = `Tried typing "${start}"`;
      const suggested = await within(() => session.suggest(result.id, name, start)).catch((error: unknown) => ({ failed: failure(error) }));
      if ("not" in suggested) { tried.push({ input: "suggested", sample, data: dataOf(result.id), outcome: "notTried", reason: suggested.not, problem: false }); return; }
      if ("failed" in suggested) {
        tried.push({ input: "suggested", sample, data: dataOf(result.id), outcome: "failed", reason: suggested.failed, problem: true, line: `${words}: suggesting failed: ${suggested.failed}` });
        return;
      }
      const held = suggested.value.includes(value);
      tried.push({
        input: "suggested", sample, data: dataOf(result.id), outcome: held ? "matched" : "nothing", total: suggested.value.length, problem: sure && !held,
        ...(sure && !held ? { line: suggested.value.length === 0 ? `${words}: suggested nothing` : `${words}: did not suggest "${value}"` } : {}),
      });
    }

    /**
     * A number or a day compared, or a span back from now: set from the field's least and greatest in the query's scope, so
     * each should match (at least the least, at most the greatest, between them, before the day after the greatest, after
     * the day before the least, back as far as the least).
     */
    async function tryRanged(name: string, input: Extract<ResultInput, { form: "field" }>, result: MapResult): Promise<void> {
      const layer = layerOf(result.layerId)!;
      const query = queryOf(result.id);
      const scope = scopeOf(query, layer, { place: false });
      const read = await within(() => port.query(layer.id, {
        where: and(scope.where, `${input.field} IS NOT NULL`), outFields: [],
        outStatistics: [{ statisticType: "min", onStatisticField: input.field, outStatisticFieldName: "least" }, { statisticType: "max", onStatisticField: input.field, outStatisticFieldName: "most" }],
      })).catch((error: unknown) => ({ not: failure(error) }));
      const [least, most] = "value" in read ? [read.value[0]?.["least"], read.value[0]?.["most"]] : [];
      const sample = "the field's least and greatest";
      if (least === undefined || least === null || most === undefined || most === null) {
        tried.push({ input: "ranged", sample, data: dataOf(result.id), outcome: "notTried", reason: "not" in read ? read.not : "the field holds no value", problem: false });
        return;
      }
      const day = (value: unknown, by = 0) => new Date((typeof value === "number" ? value : Date.parse(`${String(value).slice(0, 10)}T00:00:00Z`)) + by * 86_400_000).toISOString().slice(0, 10);
      const DAY_COUNTS: Record<string, number> = { days: 1, weeks: 7, months: 31, years: 366 };
      const back = Math.ceil((Date.now() - Date.parse(`${day(least)}T00:00:00Z`)) / 86_400_000 / (DAY_COUNTS[input.unit ?? "days"] ?? 1)) + 1;
      const values = input.editor === "count" ? [Math.max(back, 1)]
        : input.editor === "dates" ? [day(least), day(most)] : input.editor === "date" ? [input.operator === "isBefore" ? day(most, 1) : day(least, -1)]
        : input.operator === "isBetween" ? [Number(least), Number(most)] : [input.operator === "isAtMost" ? Number(most) : Number(least)];
      const sure = (each: MapResult) => each.id === result.id && plain(query, "none") && !scope.placed;
      await askAgain("ranged", sample, new Map([[name, { values }]]), sure, `Tried ${input.field} ${input.operator} ${values.join(" and ")}${input.unit ? ` ${input.unit}` : ""}`);
    }

    async function tryDrawn(name: string, component: SurfaceComponent, result: MapResult): Promise<void> {
      const tools = (Array.isArray(component["tools"]) ? component["tools"] : ["rectangle", "polygon"]) as DrawTool[];
      const tool = tools.find((each) => each === "rectangle" || each === "polygon");
      const layer = layerOf(result.layerId)!;
      const query = queryOf(result.id);
      const sample = `a ${tool ?? "shape"} around a feature`;
      const skip = (reason: string) => tried.push({ input: "drawn", sample, data: dataOf(result.id), outcome: "notTried", reason, problem: false });
      if (!tool) { skip(`the Draw offers only ${tools.join(" and ")}`); return; }
      const found = await featureOf(query, layer).catch((error: unknown) => ({ not: failure(error) }));
      if ("not" in found) { skip(found.not); return; }
      const shape = await within(() => port.shapeAround(layer.id, found.id)).catch((error: unknown) => ({ not: failure(error) }));
      if ("not" in shape || !shape.value) { skip("not" in shape ? shape.not : "the feature has no shape"); return; }
      const sure = (each: MapResult) => each.id === result.id && plain(query, "drawn");
      await askAgain("drawn", sample, new Map([[name, { shape: { ...shape.value, tool } }]]), sure, `Tried drawing a ${tool} around one of ${layer.title}`);
    }

    await Promise.all(trials);
    return done();
  } finally {
    clearTimeout(timer);
    session.dispose();
  }

  function done(): SurfaceTrial {
    return { tried: tried.map(({ line: _, ...each }) => each), lines: tried.flatMap((each) => (each.line ? [each.line] : [])) };
  }
}
