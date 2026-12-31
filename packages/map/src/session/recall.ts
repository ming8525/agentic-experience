/**
 * A session's results kept for a saved workspace, and taken back as it opens (`SavedResults`): which are still needed, which
 * are a panel's and so lapse, and what a turn is told of both.
 *
 * A panel's result is never kept, open or closed: the panel is asked again and its result takes the id it had, so what the
 * conversation names stays named, with the data of now. Where an answer in the chat draws the same result, the answer keeps
 * it as it was, and the panel's gets an id of its own.
 */

import { parseHandle, resultOf } from "../handles.js";
import type { Condition, GeometrySource } from "../port.js";
import type { LapsedResult, MapResult, ReadingQuestion } from "../results.js";
import type { SavedCondition, SavedResult, SavedResults } from "../saved-state.js";
import { placed } from "./named.js";
import type { FoundPlace, Referent, SessionContext } from "./context.js";
import type { Queries } from "./query.js";
import type { Neighbours } from "./readings.js";

/** The latest results a turn lists whether or not anything names them. */
export const LATEST = 8;

/** What of a conversation needs its results, by their ids or handles. */
export interface ResultsNeeded {
  /** Drawn by an answer in the chat, or named by its buttons: kept with what they held, whatever else shows them. */
  readonly drawn: readonly string[];
  /** Named by anything else: an answer's words, a reply, a panel. */
  readonly named: readonly string[];
  /** Shown by a panel, open, closed or replaced: kept only where an answer in the chat draws them. */
  readonly panels: readonly string[];
}

/** A condition as it is kept: the place found it is near by its id. */
export function savedCondition({ where, spatial }: Condition): SavedCondition {
  if (!spatial) return { where };
  const { source, ...rest } = spatial;
  if (!("point" in source)) return { where, spatial: { ...rest, source } };
  if (source.place === undefined) throw new Error("a condition is near a point no place found has, so it cannot be saved");
  return { where, spatial: { ...rest, source: { place: source.place } } };
}

/** A condition kept, as the map asks it: its place taken from those found. */
export function conditionOf({ where, spatial }: SavedCondition, placeNamed: (id: string) => FoundPlace): Condition {
  if (!spatial) return { where };
  const near = "place" in spatial.source ? placeNamed(spatial.source.place) : undefined;
  return { where, spatial: { source: near ? { point: near.candidate.point, place: near.id } : spatial.source as GeometrySource, relation: spatial.relation, ...(spatial.distance ? { distance: spatial.distance } : {}) } };
}

export function createRecall({ results, port }: SessionContext) {
  /** Results asked with no model, which only a panel is. */
  const panels = new Set<string>();
  /** The result asked in place of one, as its panel was asked again. */
  const after = new Map<string, string>();
  /** Those of the workspace opened that its panels asked again, which each panel says it shows. */
  const reasked = new Set<string>();
  /** Those of the workspace opened, held as they were, and when it was saved. */
  let recalled: { readonly ids: ReadonlySet<string>; readonly savedAt: string } | undefined;
  /** The titles of the layers its results were on, for one the map no longer has. */
  const titles = new Map<string, string>();

  /** What the panel that showed `id` shows now, asked again since. */
  function nowOf(id: string): string | undefined {
    let now = after.get(id);
    for (let next = now; next !== undefined; next = after.get(next)) now = next;
    return now;
  }

  function saved(result: MapResult, { askedOf, definitionOf }: Queries): SavedResult {
    const { condition, rowConditions, ranInside, answered: _, unasked: __, ...held } = result;
    return {
      ...held, condition: savedCondition(condition),
      ...(rowConditions ? { rowConditions: rowConditions.map((row) => ({ where: row.condition.where, ...(row.label !== undefined ? { label: row.label } : {}) })) } : {}),
      ...(ranInside ? { ranInside: { ...ranInside, condition: savedCondition(ranInside.condition) } } : {}),
      asked: askedOf(result.id)!, definition: definitionOf(result.id)!,
    };
  }

  function lapse(id: string, { definitionOf }: Queries): LapsedResult {
    const result = results.get(id);
    const now = nowOf(id);
    const was = result ? { id, layerId: result.layerId, description: result.description, ...(result.kept ? { kept: result.kept } : {}), ...(result.opened ? { opened: true as const } : {}), definition: definitionOf(id)! } : results.lapsed(id)!;
    return { ...was, ...(now ? { now } : {}) };
  }

  return {
    /** A result was asked with no model: `again`, the one it was asked in place of; `as`, the id its panel had it under when saved. */
    askedForPanel(id: string, { again, as }: { readonly again?: string; readonly as?: string }): void {
      panels.add(id);
      if (again !== undefined) after.set(again, id);
      if (as !== undefined) reasked.add(id);
    },
    /** The results `needed`, and those `these`, the sets shown apart and what is kept of earlier questions name, and the latest. */
    capture(needed: ResultsNeeded, these: readonly Referent[], shown: readonly string[], queries: Queries, neighbours: Neighbours): SavedResults {
      const drawn = new Set(needed.drawn.map(resultOf));
      const ofPanels = new Set([...panels, ...needed.panels]);
      const kept = new Set<string>(), lapsed = new Set<string>();
      const lapses = (id: string) => !drawn.has(id) && ofPanels.has(id);
      const need = (handle: string): void => {
        const id = resultOf(handle);
        const was = results.get(id) ?? results.lapsed(id);
        if (!was || kept.has(id) || lapsed.has(id)) return;
        (results.get(id) && !lapses(id) ? kept : lapsed).add(id);
        const now = lapsed.has(id) ? nowOf(id) : undefined;
        if (now !== undefined) need(now);
        for (const { from } of was.kept ?? []) if (parseHandle(from)) need(from);
      };
      [...drawn, ...needed.named, ...these.map(({ id }) => id), ...shown].forEach(need);
      results.list().filter(({ id }) => !lapses(id)).slice(-LATEST).forEach(({ id }) => need(id));
      const own = results.list().filter(({ id }) => kept.has(id));
      const gone = [...lapsed].sort((a, b) => parseHandle(a)!.n - parseHandle(b)!.n).map((id) => lapse(id, queries));
      const layers = [...new Set([...own, ...gone].map(({ layerId }) => layerId))];
      return {
        next: parseHandle(results.nextId())!.n, results: own.map((result) => saved(result, queries)), lapsed: gone,
        layers: layers.map((layerId) => ({ layerId, title: port.layers.find((layer) => layer.id === layerId)?.title ?? titles.get(layerId) ?? layerId })),
        these, questions: [...neighbours.questions].map(([question, values]) => ({ question, values: [...values] })),
      };
    },
    /** Takes back a workspace's results, saved at `savedAt`: the titles of the layers the map no longer has. */
    restore(from: SavedResults, savedAt: string, queries: Queries, neighbours: Neighbours, placeNamed: (id: string) => FoundPlace): string[] {
      results.recall({
        next: from.next, lapsed: from.lapsed,
        results: from.results.map(({ asked, definition, condition: kept, rowConditions, ranInside, ...held }): MapResult => {
          queries.recallAsked(held.id, asked, definition);
          const condition = conditionOf(kept, placeNamed);
          const place = condition.spatial && { condition: condition.spatial };
          return {
            ...held, condition,
            ...(rowConditions ? { rowConditions: rowConditions.map(({ where, label }) => ({ condition: placed(where, place), ...(label !== undefined ? { label } : {}), ...(held.spatial !== undefined ? { place: held.spatial } : {}) })) } : {}),
            ...(ranInside ? { ranInside: { ...ranInside, condition: conditionOf(ranInside.condition, placeNamed) } } : {}),
          };
        }),
      });
      for (const { id, now } of from.lapsed) if (now !== undefined) after.set(id, now);
      for (const { layerId, title } of from.layers) titles.set(layerId, title);
      neighbours.recall(new Map(from.questions.map(({ question, values }): [ReadingQuestion, ReadonlySet<string>] => [question, new Set(values)])));
      recalled = { ids: new Set(from.results.map(({ id }) => id)), savedAt };
      return from.layers.filter(({ layerId }) => !port.layers.some((layer) => layer.id === layerId)).map(({ title }) => title);
    },
    /** Whether a turn lists it among the latest: not a panel's, asked again as the workspace opened, which its panel's line names. */
    isLatest: (id: string): boolean => !reasked.has(id),
    /** The results a turn is told of that are held as they were before the workspace was opened, in a line. */
    stateLine(told: readonly string[]): string[] {
      const before = told.filter((id) => recalled?.ids.has(id));
      return before.length > 0 ? [`Of these, ${before.join(", ")} ran before this conversation was opened again (saved ${recalled!.savedAt}) and hold what they matched then; asked again, their definitions may answer otherwise.`] : [];
    },
    /** What a turn is told of a panel's result that is not held. */
    lapsedLine({ id, description, definition }: LapsedResult): string {
      const now = nowOf(id);
      return `  ${id} — ${description}: a panel's, not kept when this conversation was saved, and the panel is closed, replaced or did not open: there is no result for it now, so bind it nowhere and state nothing it held`
        + `${now !== undefined && results.get(now) ? `; its panel was asked again since, and shows ${now} in its place` : ""}; asked as ${JSON.stringify(definition)}`;
    },
  };
}

export type Recall = ReturnType<typeof createRecall>;
