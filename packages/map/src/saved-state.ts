/**
 * The map's state as a saved workspace keeps it, apart from what the web map already says: the view, the layers shown or
 * hidden otherwise, the filters, the selection, the features marked, and the places found. Of its features, only their
 * ids and the names of those marked: no row and no count.
 *
 * A place found by name is kept as the geocoder gave it, so it is the same place when the workspace opens, never looked
 * up again. The geocoder is asked unstored (`port.ts`), which does not allow keeping its answer: this is a demo's, to be
 * settled before a release (`HANDOFF.md`).
 */

import type { GeometrySource, PlaceCandidate, SpatialCondition, Viewpoint } from "./port.js";

export interface SavedPlace {
  /** The id panels, filters and turns name it by, kept. */
  readonly id: string;
  /** The text that was looked up. */
  readonly asked: string;
  /** What the geocoder gave for it. */
  readonly candidate: PlaceCandidate;
}

export type SavedSource = Exclude<GeometrySource, { readonly point: unknown }> | { readonly place: string };

/** A filter's condition (`port.ts` `Condition`), a place found named by its id. */
export interface SavedCondition {
  readonly where: string;
  readonly spatial?: Omit<SpatialCondition, "source"> & { readonly source: SavedSource };
}

export interface SavedFilter {
  readonly layerId: string;
  /** The layer's title, to say which it is once the map no longer has it. */
  readonly title: string;
  readonly condition: SavedCondition;
  /** How it is said (`session/filters.ts`). */
  readonly place?: string;
  readonly placeWords?: string;
  readonly words?: string;
}

export interface SavedMapState {
  readonly view: Viewpoint;
  /** Layers shown or hidden otherwise than the web map opens them. */
  readonly layers: readonly { readonly layerId: string; readonly title: string; readonly visible: boolean }[];
  readonly filters: readonly SavedFilter[];
  readonly selection: readonly { readonly layerId: string; readonly title: string; readonly objectIds: readonly number[] }[];
  /** The features marked, each under the name it was marked with. */
  readonly marks: readonly { readonly layerId: string; readonly title: string; readonly objectId: number; readonly name: string }[];
  /** Every place found, in order. */
  readonly places: readonly SavedPlace[];
  /** The id of the place marked on the map (`zoomTo` a place), if one is. */
  readonly placeShown?: string;
}
