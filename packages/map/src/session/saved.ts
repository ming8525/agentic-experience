/** The map's state kept for a saved workspace, and put back as it opens, with no model (`saved-state.ts`). */

import { whereWords } from "../conditions.js";
import type { Condition, GeometrySource, LayerInfo } from "../port.js";
import type { SavedCondition, SavedFilter, SavedMapState } from "../saved-state.js";
import { quoteList } from "./args.js";
import type { SessionContext } from "./context.js";
import type { Filters } from "./filters.js";
import type { Marks } from "./marks.js";
import type { Named } from "./named.js";
import type { Selection } from "./selection.js";

/** A filter of the workspace opened that could not be set again: kept with the workspace until its user removes it. */
export interface LostFilter {
  readonly layerId: string;
  readonly title: string;
  /** The filter in the Host's words. */
  readonly words: string;
  readonly reason: string;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createSaved(s: SessionContext, { selection, filters, named, marks }: { readonly selection: Selection; readonly filters: Filters; readonly named: Named; readonly marks: Marks }) {
  const { port } = s;
  /** What the web map shows as it opens: a session of a workspace starts on the map as it opened. */
  const opening = new Map(port.layers.map((layer) => [layer.id, port.isVisible(layer.id)]));
  const lost = new Map<string, { readonly saved: SavedFilter; readonly reason: string }>();
  /** What else was not put back as saved, in the Host's words. */
  const notes: string[] = [];
  const listeners = new Set<() => void>();
  const changed = () => { for (const listener of listeners) listener(); };
  // Whoever sets or clears the layer's filter since, the one lost is no longer what it should be.
  const unfollow = port.onFilterChange((layerId) => { if (lost.delete(layerId)) changed(); });

  function conditionSaved({ where, spatial }: Condition): SavedCondition {
    if (!spatial) return { where };
    const { source, ...rest } = spatial;
    if (!("point" in source)) return { where, spatial: { ...rest, source } };
    if (source.place === undefined) throw new Error("a filter is near a point no place found has, so it cannot be saved");
    return { where, spatial: { ...rest, source: { place: source.place } } };
  }

  function filterSaved(layer: LayerInfo): SavedFilter | undefined {
    const filter = port.filterOf(layer.id);
    if (!filter) return lost.get(layer.id)?.saved;
    const condition = conditionSaved(filter);
    const [words, place, placeWords] = [filters.wordsOf(layer.id), filters.placeOf(layer.id), filters.placeWordsOf(layer.id)];
    return { layerId: layer.id, title: layer.title, condition, ...(place ? { place } : {}), ...(placeWords ? { placeWords } : {}), ...(words ? { words } : {}) };
  }

  /** The filter in the Host's words. */
  function wordsOf(saved: SavedFilter): string {
    const layer = port.layers.find((each) => each.id === saved.layerId);
    const { where } = saved.condition;
    return [layer ? whereWords(where, layer) : where === "1=1" ? undefined : where, saved.placeWords].filter(Boolean).join(", ") || "every feature";
  }

  async function setFilter(saved: SavedFilter): Promise<void> {
    const layer = port.layers.find((each) => each.id === saved.layerId);
    if (!layer) throw new Error("the map no longer has the layer");
    const { where, spatial } = saved.condition;
    if (spatial && layer.placeFilters === false) throw new Error("the layer no longer takes a filter by place");
    let source: GeometrySource | undefined;
    if (spatial && "place" in spatial.source) {
      const place = named.placeNamed(spatial.source.place);
      source = { point: place.candidate.point, place: place.id };
    } else if (spatial) {
      source = spatial.source as GeometrySource;
    }
    const condition: Condition = { where, ...(spatial && source ? { spatial: { ...spatial, source } } : {}) };
    // Asked first: a field or a layer gone since fails here, before the map draws anything by it.
    await port.count(layer.id, condition.where, condition.spatial);
    filters.said(layer.id, saved);
    try {
      await port.setFilter(layer.id, condition);
    } catch (error) {
      filters.cleared(layer.id);
      throw error;
    }
  }

  async function putFilter(saved: SavedFilter): Promise<void> {
    try {
      await setFilter(saved);
    } catch (error) {
      lost.set(saved.layerId, { saved, reason: reasonOf(error) });
    }
  }

  function putLayers(saved: SavedMapState["layers"]): void {
    const wanted = new Map(opening);
    const gone: string[] = [];
    for (const { layerId, title, visible } of saved) {
      if (wanted.has(layerId)) wanted.set(layerId, visible);
      else gone.push(`“${title}”`);
    }
    // Shown first, as showing one shows its group, then what that showed of others is hidden again.
    for (const visible of [true, false]) {
      for (const [layerId, want] of wanted) if (want === visible && port.isVisible(layerId) !== want) port.setVisible(layerId, want);
    }
    if (gone.length > 0) notes.push(`${quoteList(gone)}: no longer in the map, so not shown or hidden as saved`);
  }

  /** Those of `ids` the layer still holds. */
  async function stillHeld(layer: LayerInfo, ids: readonly number[]): Promise<number[]> {
    const rows = await port.query(layer.id, { where: `${layer.objectIdField} IN (${ids.join(", ")})`, outFields: [], num: ids.length });
    const held = new Set(rows.map((row) => row[layer.objectIdField]));
    return ids.filter((id) => held.has(id));
  }

  async function putSelection(saved: SavedMapState["selection"]): Promise<void> {
    let first = true;
    for (const { layerId, title, objectIds } of saved) {
      const layer = port.layers.find((each) => each.id === layerId);
      if (!layer) { notes.push(`the selection of “${title}”: the map no longer has the layer`); continue; }
      try {
        const kept = await stillHeld(layer, objectIds);
        if (kept.length > 0) await selection.select(first ? "replace" : "add", layerId, kept, "selected as the workspace was saved");
        if (kept.length > 0) first = false;
        if (kept.length < objectIds.length) notes.push(`the selection of “${layer.title}”: ${objectIds.length - kept.length} of its ${objectIds.length} features are no longer there`);
      } catch (error) {
        notes.push(`the selection of “${layer.title}”: ${reasonOf(error)}`);
      }
    }
  }

  /** The features marked, those their layer still holds, in the order they were marked and under the names they had. */
  async function putMarks(saved: SavedMapState["marks"]): Promise<void> {
    const kept = new Set<SavedMapState["marks"][number]>();
    for (const layerId of new Set(saved.map((mark) => mark.layerId))) {
      const own = saved.filter((mark) => mark.layerId === layerId);
      const layer = port.layers.find((each) => each.id === layerId);
      if (!layer) { notes.push(`the ${own.length} mark(s) on “${own[0]!.title}”: the map no longer has the layer`); continue; }
      try {
        const held = await stillHeld(layer, own.map(({ objectId }) => objectId));
        const still = own.filter(({ objectId }) => held.includes(objectId));
        // A layer at a time, as the map asks for their shapes: one that fails leaves the others marked.
        if (still.length > 0) {
          await marks.putMarks(saved.filter((mark) => kept.has(mark) || still.includes(mark)).map((mark) => ({ layerId: mark.layerId, objectId: mark.objectId, name: mark.name })));
        }
        for (const mark of still) kept.add(mark);
        const gone = own.filter((mark) => !still.includes(mark));
        if (gone.length > 0) notes.push(`the mark(s) ${quoteList(gone.map(({ name }) => `“${name}”`))} on “${layer.title}”: the features are no longer there`);
      } catch (error) {
        notes.push(`the ${own.length} mark(s) on “${layer.title}”: ${reasonOf(error)}`);
      }
    }
  }

  async function putPlaceShown(id: string): Promise<void> {
    const place = named.placeNamed(id);
    try {
      await marks.putPlace(place);
    } catch (error) {
      notes.push(`the mark on “${place.candidate.name}”: ${reasonOf(error)}`);
    }
  }

  return {
    /** The map as it is now, to be saved. A filter lost is kept as it was saved. */
    capture(): SavedMapState {
      const kept = port.layers.flatMap((layer) => filterSaved(layer) ?? []);
      const gone = [...lost.values()].map(({ saved }) => saved).filter((saved) => !kept.some((each) => each.layerId === saved.layerId));
      const place = marks.placeShown();
      const titleOf = (layerId: string) => port.layers.find((layer) => layer.id === layerId)?.title ?? layerId;
      return {
        view: port.viewpoint(),
        layers: port.layers.flatMap((layer) => {
          const visible = port.isVisible(layer.id);
          return visible === opening.get(layer.id) ? [] : [{ layerId: layer.id, title: layer.title, visible }];
        }),
        filters: [...kept, ...gone],
        selection: selection.current().map(({ layerId, objectIds }) => ({ layerId, title: titleOf(layerId), objectIds: [...objectIds].sort((a, b) => a - b) }))
          .sort((a, b) => a.layerId.localeCompare(b.layerId)),
        marks: marks.marks().map(({ layerId, objectId, name }) => ({ layerId, title: titleOf(layerId), objectId, name })),
        places: named.places.map(({ id, asked, candidate }) => ({ id, asked, candidate })),
        ...(place ? { placeShown: place.id } : {}),
      };
    },
    /** Puts the map back as it was saved, with no model; what cannot be is in `lost` and `notes`. */
    async restore(saved: SavedMapState): Promise<void> {
      await port.setViewpoint(saved.view).catch((error: unknown) => { notes.push(`the view: ${reasonOf(error)}`); });
      putLayers(saved.layers);
      named.putPlaces(saved.places);
      for (const filter of saved.filters) await putFilter(filter);
      await putSelection(saved.selection);
      await putMarks(saved.marks);
      if (saved.placeShown !== undefined) await putPlaceShown(saved.placeShown);
      changed();
    },
    lost: (): LostFilter[] => [...lost.values()].map(({ saved, reason }) => ({ layerId: saved.layerId, title: saved.title, words: wordsOf(saved), reason })),
    /** What else was not put back as saved: layers, selected features and marked ones gone since. */
    notes: (): readonly string[] => notes,
    /** Tries a lost filter once more. */
    async retry(layerId: string): Promise<void> {
      const saved = lost.get(layerId)?.saved;
      if (!saved) return;
      await putFilter(saved);
      changed();
    },
    /** Lets go of a lost filter, as its user removes it: the layer has none. */
    remove(layerId: string): void {
      if (lost.delete(layerId)) changed();
    },
    /** What a turn is told of it. */
    stateLines: (): string[] => [
      ...[...lost.values()].map(({ saved, reason }) => `Layer "${saved.layerId}": the filter this workspace was saved with could not be set again (${reason}), so it has none now.`),
      ...notes.length > 0 ? [`Not put back as this workspace was saved: ${notes.join("; ")}.`] : [],
    ],
    onChange(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    unfollow(): void {
      unfollow();
      listeners.clear();
    },
  };
}

export type Saved = Omit<ReturnType<typeof createSaved>, "stateLines" | "unfollow">;
