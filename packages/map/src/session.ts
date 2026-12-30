/**
 * One conversation's hold on one map: the tools a model calls, the actions a
 * click runs, and the state a turn is told about.
 *
 * The tools are where a model's call becomes a query, and they carry the rules
 * nothing else would: names are checked against the layer's real fields, and
 * a refusal lists the ones that exist, because the reader of that refusal is a
 * model about to try again; a query runs inside whatever filter the layer
 * already has, and says so; dates leave as dates, not as epoch milliseconds;
 * a feature query selects its features on the map unless asked not to. That
 * last one is Experience Builder's choice and a good one — selecting and
 * zooming to what was just found is what the user meant, and making it a
 * separate step only adds a call that can be forgotten.
 *
 * The map has one selection, whoever makes it: the user's click on the map, a
 * button, a model's tool. Each changes it here (`select`), as asked — replacing
 * it, adding to it, taking from it, clearing it — and says what it was before.
 *
 * Three of the operations are also click actions: a button in a generated
 * surface may zoom to a feature or set or clear a filter, and runs here
 * directly, with no model in between. Anything else a button names is a
 * request for the model, and is the caller's business.
 *
 * This file is the session's contract and puts it together; what it decides is in `session/`: what a call names
 * (`named.ts`), its inputs, the query, the values a layer holds and the readings a comparison may have, the map's moves,
 * its selection and the filters' words, and the pure text of arguments, where clauses, terms and replies. Each piece of
 * the session's state is one module's, which alone changes it; the others read it through that module.
 */

import { ANY_ARGUMENTS, ContractTool } from "@agentic-workspace/core/model/tool-loop.js";
import { whereWords } from "./conditions.js";
import type { DrawnShape, MapPort } from "./port.js";
import { layersDataModel, resultPath } from "./data-model.js";
import { parseHandle, resultOf } from "./handles.js";
import { picksValues, type InputValue } from "./result-inputs.js";
import {
  createResultStore, NO_FILTER, type KeptCondition, type MapResult, type ReadingQuestion, type Replacing,
  type ReplyScope, type ResultStore,
} from "./results.js";
import { OFFERED_STILL, toolContracts, type MapToolName } from "./session-tools.js";
import { optionalWhere, record, Refusal } from "./session/args.js";
import { createInputs, LEAST_SUGGESTED, MAX_SUGGESTIONS, MAX_TYPED_CHARACTERS } from "./session/inputs.js";
import { createMarks, type Mark } from "./session/marks.js";
import { createMoves } from "./session/moves.js";
import { createNamed } from "./session/named.js";
import { createQuery } from "./session/query.js";
import { createNeighbours } from "./session/readings.js";
import { createRecall, LATEST } from "./session/recall.js";
import { createSaved, type Saved } from "./session/saved.js";
import { createSelection } from "./session/selection.js";
import type { Earlier, Outcome, Referent, SessionContext } from "./session/context.js";
import { createFilters } from "./session/filters.js";
import { stoppablePort } from "./session/stoppable.js";
import { fieldNamed } from "./session/terms.js";
import { createValues } from "./session/values.js";
import { and, inputCondition } from "./session/where.js";

export { LEAST_SUGGESTED, MAX_OPTIONS, MAX_SUGGESTIONS, setOf } from "./session/inputs.js";
export { NO_VALUE } from "./session/query.js";
export { SAMPLE_CELL_CHARACTERS } from "./session/replies.js";
export type { Mark } from "./session/marks.js";
export type { LostFilter } from "./session/saved.js";

/**
 * The actions a generated button may run without asking the model. `panTo` and `showPopup` are clicks alone, never the
 * model's tools: what they leave is the user's to see for a moment, and no model is told it. Marks and sets shown apart
 * stay, so each turn is told them, as the selection.
 */
export const MAP_ACTIONS = ["zoomTo", "panTo", "showPopup", "selectFeatures", "markFeatures", "showOnMap", "setLayerFilter", "clearLayerFilter", "setLayerVisibility"] as const;
export type MapActionName = (typeof MAP_ACTIONS)[number];

export function isMapAction(name: string): name is MapActionName {
  return (MAP_ACTIONS as readonly string[]).includes(name);
}

export interface ActionOutcome {
  readonly ok: boolean;
  /** One line for whoever reads the log, and for the model if it is told. */
  readonly text: string;
}

/** The features of one layer the map has selected. */
export interface LayerSelection {
  readonly layerId: string;
  readonly objectIds: readonly number[];
  /** What last changed it, as a turn is told. */
  readonly from?: string;
}


export interface MapSessionHooks {
  /** A query produced a result; the turn's surface needs it in its data model. */
  onResult?(result: MapResult): void;
  /** A successful operation targeted a result or statistics row. */
  onTarget?(handle: string): void;
  /** Any tool ran, in order. The text is what the model was told; `ok`, that it was not refused and did not fail. */
  onCalled?(name: string, text: string, ok: boolean): void;
  /** `getFieldValues` read a field's values: what it read, for a Host that draws them. */
  onValues?(read: ValuesRead): void;
  /** A filter the model set keeps conditions of earlier questions; a query's are its result's `kept`. */
  onKept?(kept: readonly KeptCondition[]): void;
  /** While a change to a surface asks a query of it, the query it replaces. */
  replacing?(): Replacing | undefined;
  /**
   * A model's query or filter was not answered: what it compared has other readings in its scope, which the Host asks the
   * user about first, and the turn ends (`neighboursOf`).
   */
  onQuestion?(questions: readonly ReadingQuestion[]): void;
}

/** One field's distinct values across a layer, most common first, as `getFieldValues` read them. */
export interface ValuesRead {
  readonly layer: { readonly id: string; readonly title: string };
  readonly field: { readonly name: string; readonly label: string };
  readonly values: readonly { readonly value: string | number | boolean | null; readonly count: number }[];
  /** It read `MAX_DISTINCT_VALUES`, so there may be more. */
  readonly more: boolean;
}

export interface MapSession {
  readonly port: MapPort;
  readonly results: ResultStore;
  /** Made `still` (`MapSessionOptions.still`): it moves nothing, and offers only what is asked again later the same way. */
  readonly still: boolean;
  /** The model's tools. Built per turn, so a turn's hooks, and the layers it described, never outlive it. */
  tools(hooks?: MapSessionHooks, scope?: ReplyScope): ContractTool[];
  /**
   * Runs a click. `stay`: a zoom or a pan selects its features and leaves the view where
   * it is, for a click from something that watches the view.
   */
  act(name: MapActionName, args: Record<string, unknown>, options?: { readonly stay?: boolean }): Promise<ActionOutcome>;
  /**
   * The map as a turn should know it: the view, the filters, what is selected, the results so far. A reply's `selected`
   * handles are the only earlier results it lists; otherwise it lists the latest and every one in `named`, the handles the
   * turn is told elsewhere, each with its columns.
   */
  describeState(selected?: readonly string[], named?: readonly string[]): Promise<string>;
  /**
   * What an answer drew, the results its surface binds: what "these" refers to next, rather than a query it asked on the
   * way, until a later query or action names another.
   */
  drew(ids: readonly string[]): void;
  /**
   * Asks a result's query again, inside its layer's filter and the view as they
   * are now, as a new result; nothing on the map moves. Only for a result that
   * ran inside the filter or the view (`MapResult.layerFilter`, `MapResult.view`);
   * a refusal or a failure is thrown.
   */
  requery(id: string): Promise<MapResult>;
  /**
   * Asks a result's query again with what a surface's user set for the inputs it follows (`UserInputs`). An input not
   * given keeps what the result ran with. A new result; nothing on the map moves. Only for a result whose query follows
   * an input; a refusal or a failure is thrown.
   */
  askWith(id: string, given: UserInputs): Promise<MapResult>;
  /**
   * The values of input `name`'s field, a text typed for it (`contains`, `startsWith`), that match `text` as it would: at
   * most `MAX_SUGGESTIONS`, most common first, within the query's own where and the layer's filter where it ran inside
   * it, its place and other inputs aside. None for a text shorter than `LEAST_SUGGESTED`. Nothing on the map moves; a
   * failure is thrown.
   */
  suggest(id: string, name: string, text: string): Promise<readonly string[]>;
  /**
   * The values input `name`'s user picks from (`is`, `isAnyOf`, or another layer's field as a place), each with how
   * many features hold it: of the query's own field within its own where and the filter it ran inside, its place and
   * other inputs aside; of another layer's, inside that layer's filter. At most `MAX_OPTIONS`, the most common, in order
   * of their words. Nothing on the map moves; a failure is thrown.
   */
  inputOptions(id: string, name: string): Promise<readonly InputOption[]>;
  /** What a query was called with, for the app to keep how a result is made (a `Surface`). */
  askedOf(id: string): Readonly<Record<string, unknown>> | undefined;
  /**
   * Runs a query the app kept, as the model would call it, as a new result;
   * nothing on the map moves; `given`: what its surface's user had set for its inputs;
   * `as`: the id a saved workspace's panel had it under, taken again unless a result is held under it. A refusal or a failure is thrown.
   */
  replay(args: Readonly<Record<string, unknown>>, given?: UserInputs, as?: string): Promise<MapResult>;
  /** Whether a result ran inside its layer's filter, and the view it followed, as they are now. */
  isCurrent(id: string): boolean;
  /**
   * The filters this conversation set, a layer at a time, in the Host's words: its where clause by field labels and
   * values, and its place; never the web map's own expression, which is the layer's scope.
   */
  filters(): readonly { readonly layerId: string; readonly title: string; readonly words: string }[];
  /** The map's selection, a layer at a time: empty when nothing is selected. */
  selection(): readonly LayerSelection[];
  /** Calls `listener` each time the selection changes, whoever changed it. */
  onSelectionChange(listener: () => void): () => void;
  /** The features marked on the map, each with the Host's name for it (`markFeatures`). */
  marks(): readonly Mark[];
  /** The sets shown on the map apart from their layers (`showOnMap`), each by the handle it was shown from, in its colour. */
  shown(): readonly { readonly handle: string; readonly title: string; readonly words: string; readonly count: number; readonly color: string }[];
  /** The map's state as a saved workspace keeps it, and put back as one opens. */
  readonly saved: Saved;
  /** Calls `listener` each time the marks, the sets shown apart or the place marked change, whoever changed them. */
  onMarksChange(listener: () => void): () => void;
  /**
   * The rows of a result the map has chosen now, by position: a feature row
   * whose feature is selected (`selection`), a statistics row
   * whose features are exactly what its layer's filter keeps.
   */
  chosenRows(id: string): number[];
  /** The map's layers as a surface binds them at `/layers`, shown or hidden as they are now; `followed`, for a panel (`layersDataModel`). */
  layersData(followed?: boolean): Record<string, unknown>;
  /**
   * Lets go of the map, at once: the session's conversation is over, and the map goes on to another. It stops
   * following the user's clicks, and whatever a tool still running would do to the map is dropped.
   */
  dispose(): void;
  /** Settles once nothing the session asked of the map is still changing it. */
  idle(): Promise<void>;
}

/**
 * What a surface's user set for an input: values of a field (one for `is` and a place, a text for `contains` and
 * `startsWith`, several for `isAnyOf`), or a shape drawn and how far from it (null: the query's own distance).
 */
export type InputSet = { readonly values: readonly InputValue[] } | { readonly shape: DrawnShape | null; readonly distance?: number | null };

/** What a surface's user set for its queries' inputs, by name, null for nothing, which asks a query without it. */
export type UserInputs = ReadonlyMap<string, InputSet | null>;

/** A value an input's user may pick, with the Host's words for it (a code by what it means) and how many features hold it. */
export interface InputOption {
  readonly value: InputValue;
  readonly label: string;
  readonly count: number;
}

// --- the session -----------------------------------------------------------

export interface MapSessionOptions {
  /** Layers the schema does not give whole (`SchemaIndex.describeFirst`): each is described before it is used. */
  readonly describeFirst?: readonly string[];
  /**
   * The map is someone else's to move, and what is asked is asked again later with nothing of this session (the builder
   * drafting a surface beside the Design view): queries neither select nor zoom, the user's clicks select nothing, actions
   * are refused, and only the tools `OFFERED_STILL` names are offered.
   */
  readonly still?: boolean;
  /**
   * A still session's own selection as it starts, which no click or tool changes and the map never draws: never given
   * to `port.select`. The Host's trial of a surface asked on the selection (`app-agent/surface-trial.ts`).
   */
  readonly selected?: readonly LayerSelection[];
  /**
   * Questions asked before this session, which its comparisons need not ask again: a still session making a surface whose
   * author chose a reading, or one an answer referenced from a conversation rests on.
   */
  readonly asked?: readonly ReadingQuestion[];
}

/** The tools that read a layer's fields through a where clause, a statistic or a column, and the layers they name. */
const USES_FIELDS: Partial<Record<MapToolName, (args: Record<string, unknown>) => unknown[]>> = {
  queryFeatures: (args) => [args["layer"], record(args["spatial"])["layer"]],
  setLayerFilter: (args) => [args["layer"], record(args["spatial"])["layer"]],
};

/** Whether two lists hold the same ids, in any order. */
function sameIds(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((id) => right.includes(id));
}

export function createMapSession(given: MapPort, options: MapSessionOptions = {}): MapSession {
  let disposed = false;
  const moving = new Set<Promise<unknown>>();
  const port = stoppablePort(given, () => disposed, moving);
  const results = createResultStore();
  const describeFirst = new Set(options.describeFirst ?? []);
  if (options.selected && !options.still) throw new Error("Only a still session starts with a selection of its own: another's is the map's.");
  const s: SessionContext = { port, results, options };
  let referent: Referent | null = null;
  /** The results the latest answer drew, when it drew more than one: "these" is them, until a later query or action names another. */
  let drawn: readonly Referent[] = [];

  // Each piece of the session's state is one module's, which alone changes it.
  const selection = createSelection(s);
  const filters = createFilters();
  const names = createNamed(s, selection, filters);
  const values = createValues(s, given, names);
  const neighbours = createNeighbours(s, values);
  const inputs = createInputs(s, names);
  const recall = createRecall(s);
  const queries = createQuery(s, { selection, filters, named: names, values, neighbours, inputs, recall });
  const { query, askedOf, definitionOf, cutNote } = queries;
  const { setFilter, clearFilter, setVisibility, zoomTo, panTo, showPopup, selectFeatures, featuresOf } = createMoves(s, { selection, filters, named: names, values, neighbours, referent: () => referent, showPlace: (place) => marks.showPlace(place) });
  const marks = createMarks(s, { named: names, featuresOf });
  /** What "these" refers to: one, or one of what the latest answer drew. */
  const theseNow = (): readonly Referent[] => (referent ? [referent] : drawn);
  const pointAt = (these: readonly Referent[]) => {
    referent = these.length === 1 ? these[0]! : null;
    drawn = these.length === 1 ? [] : these;
  };
  const saved = createSaved(s, { selection, filters, named: names, marks, queries, neighbours, recall, these: { get: theseNow, set: pointAt } });
  const { markFeatures, showOnMap } = marks;
  const { select, selectedOf } = selection;
  const { layerNamed, filterText, findPlace, describe, places } = names;
  const { fieldValues } = values;
  const { optionsIn } = inputs;

  // A feature the user clicks on the map becomes the selection, as a row's zoom would make it; a click on nothing clears
  // it. A still session selects nothing: the map and its clicks are someone else's.
  const unfollowClicks = options.still ? () => undefined : port.onFeatureClick((hit) => {
    if (hit) void select("replace", hit.layerId, [hit.objectId], `clicked on the map: objectId ${hit.objectId}`).catch(() => undefined);
    else if (selection.current().length > 0) void select("clear").catch(() => undefined);
  });

  /** Runs an operation and turns a refusal into text, which is how a model and a log both receive it. */
  async function guarded(name: string, run: () => Promise<Outcome>, onTarget?: (handle: string) => void): Promise<{ ok: boolean; text: string }> {
    try {
      const outcome = await run();
      if (outcome.referent !== undefined) {
        referent = outcome.referent;
        drawn = [];
      }
      if (outcome.referent) onTarget?.(outcome.referent.id);
      return { ok: true, text: outcome.text };
    } catch (error) {
      if (error instanceof Refusal) return { ok: false, text: `${name} was refused: ${error.message}` };
      return { ok: false, text: `${name} failed: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  const ACTIONS: Record<MapActionName, (args: Record<string, unknown>) => Promise<Outcome>> = {
    zoomTo,
    panTo,
    showPopup,
    selectFeatures,
    markFeatures,
    showOnMap,
    setLayerFilter: setFilter,
    clearLayerFilter: clearFilter,
    setLayerVisibility: setVisibility,
  };

  return {
    still: !!options.still,
    port,
    results,
    tools(hooks = {}, scope) {
      const described = new Set<string>();
      const earlier: Earlier = { results: new Set([...results.list(), ...results.lapses()].map((result) => result.id)), places: new Set(places.map((place) => place.id)) };
      const tool = (
        name: MapToolName,
        description: string,
        schema: Record<string, unknown>,
        run: (args: Record<string, unknown>) => Promise<Outcome>,
      ) => new ContractTool({
        name,
        description,
        schema: schema as unknown as typeof ANY_ARGUMENTS,
        func: async (args: unknown) => {
          const input = record(args);
          const { ok, text } = await guarded(name, () => {
            const named = USES_FIELDS[name]?.(input) ?? [];
            const undescribed = [...new Set(named.flatMap((id) => typeof id === "string" ? [id.trim()] : []))]
              .filter((id) => !described.has(id) && describeFirst.has(id));
            if (undescribed.length > 0) {
              throw new Refusal(`describe ${undescribed.map((id) => `layer "${id}"`).join(" and ")} first with describeLayer: the schema`
                + ` gives only field names, and a where clause, statistic or column needs their types and values. Then call ${name} again.`);
            }
            if (scope) {
              for (const handle of [input.result, input.ref]) {
                if (typeof handle === "string" && !scope.allows(handle.trim())) throw new Refusal(scope.refusal(handle));
              }
            }
            return run(input).then((outcome) => {
              if (outcome.kept) hooks.onKept?.(outcome.kept);
              return outcome;
            });
          }, hooks.onTarget);
          hooks.onCalled?.(name, text, ok);
          return text;
        },
      });
      const action = (name: MapActionName) => (args: Record<string, unknown>) => ACTIONS[name](args);

      const run: Record<MapToolName, (args: Record<string, unknown>) => Promise<Outcome>> = {
        describeLayer: (args) => describe(args, described),
        queryFeatures: (args) => query(args, hooks, earlier),
        getFieldValues: async (args) => ({ text: await fieldValues(args, hooks) }),
        setLayerFilter: (args) => setFilter(args, earlier, hooks),
        clearLayerFilter: action("clearLayerFilter"),
        zoomTo: action("zoomTo"),
        selectFeatures: action("selectFeatures"),
        markFeatures: action("markFeatures"),
        showOnMap: action("showOnMap"),
        setLayerVisibility: action("setLayerVisibility"),
        findPlace,
      };
      return toolContracts(port.geocode !== undefined, describeFirst.size > 0)
        .filter(({ name }) => !options.still || OFFERED_STILL[name])
        .map(({ name, description, schema }) => tool(name, description, schema, run[name]));
    },
    async act(name, args, actOptions) {
      return guarded(name, async () => {
        if (options.still) throw new Refusal("the map is someone else's to move here");
        return name === "zoomTo" ? zoomTo(args, actOptions?.stay) : name === "panTo" ? panTo(args, actOptions?.stay) : ACTIONS[name](args);
      });
    },
    async requery(id) {
      const before = results.get(id);
      const args = askedOf(id);
      if (!before || !args || (before.layerFilter === undefined && !before.view && !before.selection)) {
        throw new Error(`${id} ran inside neither its layer's filter, the view nor the selection, so nothing new would change it`);
      }
      let found: MapResult | undefined;
      await query(args, { onResult: (result) => { found = result; } }, { results: new Set(), places: new Set() }, before);
      return found!;
    },
    async askWith(id, given) {
      const before = results.get(id);
      const args = askedOf(id);
      if (!before?.inputs || !args) throw new Error(`${id} follows no input a user sets, so setting one would not change it`);
      let found: MapResult | undefined;
      await query(args, { onResult: (result) => { found = result; } }, { results: new Set(), places: new Set() }, before, true, given);
      return found!;
    },
    async suggest(id, name, text) {
      const result = results.get(id);
      const args = askedOf(id);
      const input = result?.inputs?.find((each) => each.name === name);
      if (!result || !args || input?.form !== "field" || input.editor !== "text") throw new Error(`${id} follows no input "${name}" a user types, so nothing is suggested for it`);
      const words = text.replace(/\s+/g, " ").trim().slice(0, MAX_TYPED_CHARACTERS);
      if (words.length < LEAST_SUGGESTED) return [];
      const filter = result.layerFilter !== undefined ? port.filterOf(result.layerId) : null;
      const own = optionalWhere(args)?.trim() || "1=1";
      const layer = layerNamed(result.layerId);
      const where = [filter?.where ?? "1=1", own, inputCondition(fieldNamed(layer, input.field), input.operator, [words])].reduce(and);
      const rows = await port.query(layer.id, {
        where,
        outFields: [input.field],
        groupByFieldsForStatistics: [input.field],
        outStatistics: [{ statisticType: "count", onStatisticField: layer.objectIdField, outStatisticFieldName: "count" }],
        orderByFields: ["count DESC", `${input.field} ASC`],
        num: MAX_SUGGESTIONS,
      });
      return rows.map((row) => row[input.field]).filter((value): value is string => typeof value === "string" && value !== "");
    },
    async inputOptions(id, name) {
      const result = results.get(id);
      const args = askedOf(id);
      const input = result?.inputs?.find((each) => each.name === name);
      if (!result || !args || !input || input.form === "drawn" || !picksValues(input)) {
        throw new Error(`${id} follows no input "${name}" whose values a user picks`);
      }
      // Its own layer's within its own where and the filter it ran inside; another layer's inside that layer's filter.
      const layer = layerNamed(input.form === "place" ? input.layerId : result.layerId);
      const field = fieldNamed(layer, input.field);
      const filter = input.form === "place" || result.layerFilter !== undefined ? port.filterOf(layer.id) : null;
      const own = input.form === "place" ? "1=1" : optionalWhere(args)?.trim() || "1=1";
      return await optionsIn(layer, field, [filter?.where ?? "1=1", own].reduce(and), filter?.spatial);
    },
    askedOf,
    async replay(args, given, as) {
      let found: MapResult | undefined;
      await query({ ...args }, { onResult: (result) => { found = result; } }, { results: new Set(), places: new Set() }, undefined, true, given, as);
      return found!;
    },
    isCurrent(id) {
      const result = results.get(id);
      if (!result) return false;
      const filter = port.filterOf(result.layerId);
      return (result.layerFilter === undefined || result.layerFilter === (filter ? filterText(result.layerId, filter) : NO_FILTER))
        && (!result.view || JSON.stringify(result.view) === JSON.stringify(port.viewExtent()))
        && (!result.selection || sameIds(result.selection.objectIds, selectedOf(result.selection.layerId)));
    },
    filters: () => port.layers.flatMap((layer) => {
      const filter = port.filterOf(layer.id);
      if (!filter) return [];
      const place = filter.spatial ? filters.placeWordsOf(layer.id) ?? "in a place" : undefined;
      return [{ layerId: layer.id, title: layer.title, words: [whereWords(filter.where, layer), place].filter(Boolean).join(", ") || "every feature" }];
    }),
    selection: () => selection.current(),
    chosenRows(id) {
      const result = results.get(id);
      if (!result) return [];
      if (result.kind === "statistics") {
        const filter = JSON.stringify(port.filterOf(result.layerId));
        return result.rows.flatMap((row, at) => {
          const n = /\/(\d+)$/.exec(String(row["ref"] ?? ""))?.[1];
          const condition = n === undefined ? undefined : result.rowConditions?.[Number(n) - 1]?.condition;
          return condition && JSON.stringify(condition) === filter ? [at] : [];
        });
      }
      const ids = new Set(selection.current().find((entry) => entry.layerId === result.layerId)?.objectIds ?? []);
      return result.rows.flatMap((row, at) => (ids.has(row["objectId"] as number) ? [at] : []));
    },
    layersData: (followed) => layersDataModel(port.layers, port, followed),
    onSelectionChange: (listener) => selection.onChange(listener),
    marks: () => marks.marks(),
    shown: () => marks.shown().map(({ handle, layerId, words, objectIds, color }) => ({ handle, title: layerNamed(layerId).title, words, count: objectIds.length, color })),
    saved,
    onMarksChange: (listener) => marks.onChange(listener),
    dispose() {
      disposed = true;
      unfollowClicks();
      selection.unfollow();
      marks.unfollow();
      saved.unfollow();
    },
    async idle() {
      while (moving.size > 0) await Promise.allSettled([...moving]);
    },
    drew(ids) {
      const held = ids.flatMap((id) => {
        const result = results.get(id);
        return result ? [{ id: result.id, text: result.description, layerId: result.layerId }] : [];
      });
      if (held.length === 0) return;
      pointAt(held);
    },
    async describeState(selected, named = []) {
      const view = port.viewState();
      const lines = [
        `Map view: extent [${view.extent.map((value) => value.toFixed(3)).join(", ")}] (WGS84 xmin, ymin, xmax, ymax), scale 1:${Math.round(view.scale)}.`,
      ];
      // Each layer's line, counted at once: a subtype group's sublayers are a scope each.
      lines.push(...await Promise.all(port.layers.map(async (layer) => {
        const filter = port.filterOf(layer.id);
        if (!filter) {
          // A scope can keep few features or none, which the model cannot tell from the schema.
          return layer.scope
            ? `Layer "${layer.id}": no filter; the ${await port.count(layer.id, "1=1")} features the map keeps are drawn.`
            : `Layer "${layer.id}": no filter, every feature drawn.`;
        }
        const [matched, all] = await Promise.all([port.count(layer.id, filter.where, filter.spatial), port.count(layer.id, "1=1")]);
        return `Layer "${layer.id}": filtered to ${filterText(layer.id, filter)} — ${matched} of ${all} features drawn.`;
      })));
      const hidden = port.layers.filter((layer) => !port.isVisible(layer.id));
      if (hidden.length > 0) {
        lines.push(`Hidden, so nothing of them is drawn; they are still queried and filtered: ${hidden.map((layer) => `"${layer.id}"`).join(", ")}.`);
      }
      for (const { layerId, objectIds, from } of selection.current()) {
        lines.push(`Selected: ${objectIds.length} feature(s) of layer "${layerId}"${from ? ` (${from})` : ""}.`);
      }
      lines.push(...marks.stateLines(), ...saved.stateLines());
      if (places.length > 0) {
        lines.push(`Places found (spatial.place with a distance, zoomTo place): ${places.slice(-6).map((place) => `${place.id} — ${place.candidate.name}`).join("; ")}.`);
      }
      const these = selected ? [] : theseNow();
      if (these.length === 1) {
        const [only] = these as [Referent];
        const row = parseHandle(only.id)?.row !== undefined;
        lines.push(`What "these" and "of them" refer to: ${only.id} — ${only.text}. A query about them copies`
          + ` ${row ? `${resultOf(only.id)}'s definition below, with the row's group values in its where clause` : "its definition below"}.`);
      } else if (these.length > 1) {
        lines.push(`What "these" and "of them" refer to: one of what the last answer drew, ${these.map((each) => `${each.id} — ${each.text}`).join("; ")}.`
          + " A query about them copies its definition below.");
      }
      const latest = new Set(selected ? [] : results.list().filter(({ id }) => recall.isLatest(id)).slice(-LATEST).map((result) => result.id));
      const meant = new Set((selected ?? [...named, ...these.map((each) => each.id)]).map(resultOf));
      const earlier = results.list().filter(({ id }) => latest.has(id) || meant.has(id));
      const lapsed = results.lapses().filter(({ id }) => meant.has(id));
      if (earlier.length > 0) {
        lines.push(`Results earlier in this conversation (a surface may bind them at ${resultPath("<id>")}; each holds what it matched when it ran;`
          + " a query about one copies its definition, asked as, and adds its own condition, never naming the result):");
        for (const result of earlier) {
          const definition = definitionOf(result.id);
          lines.push(`  ${result.id} — ${result.description}: ${result.total} ${result.kind === "features" ? "features" : "groups"}`
            + `${selected ? `; kept ${result.rows.length} rows` : ""}; columns: ${result.columns.join(", ")}`
            + `${definition ? `; asked as ${JSON.stringify(definition)}` : `; layer "${result.layerId}", where ${result.condition.where}`}${result.cut ? `. ${cutNote(result)}` : ""}`);
        }
        lines.push(...recall.stateLine(earlier.map(({ id }) => id)));
      }
      if (lapsed.length > 0) lines.push("Named in this conversation with no result now:", ...lapsed.map(recall.lapsedLine));
      return lines.join("\n");
    },
  };
}
