/**
 * What a saved workspace keeps of its map session. The map's state, apart from what the web map already says: the view, the
 * layers shown or hidden otherwise, the filters, the selection, the features marked and shown apart, and the places found.
 * Of its features, only their ids and the names of those marked. And its results (`SavedResults`): those the conversation
 * still needs, with what they held then; of a panel's, which are asked again, only how each was asked.
 *
 * A place found by name is kept as the geocoder gave it, so it is the same place when the workspace opens, never looked
 * up again. The geocoder is asked unstored (`port.ts`), which does not allow keeping its answer: this is a demo's, to be
 * settled before a release (`HANDOFF.md`).
 */

import type { GeometrySource, PlaceCandidate, SpatialCondition, Viewpoint } from "./port.js";
import type { LapsedResult, MapResult, ReadingQuestion } from "./results.js";
import type { Referent } from "./session/context.js";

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
  /** `from`: what last changed it, as a turn is told. */
  readonly selection: readonly { readonly layerId: string; readonly title: string; readonly objectIds: readonly number[]; readonly from?: string }[];
  /** The features marked, each under the name it was marked with. */
  readonly marks: readonly { readonly layerId: string; readonly title: string; readonly objectId: number; readonly name: string }[];
  /** The sets shown apart: the features found when each was shown, under the result or row it was shown from and in its words. */
  readonly shown: readonly { readonly handle: string; readonly layerId: string; readonly title: string; readonly words: string; readonly objectIds: readonly number[]; readonly color: string }[];
  /** Every place found, in order. */
  readonly places: readonly SavedPlace[];
  /** The id of the place marked on the map (`zoomTo` a place), if one is. */
  readonly placeShown?: string;
}

/**
 * A result with what it held, as it was asked. What its rows' conditions share, the place, is its own condition's, so it is
 * not repeated. The questions its comparisons rest on (`answered`) are for making a surface for an app, which a workspace's
 * conversation is not asked for.
 */
export interface SavedResult extends Omit<MapResult, "condition" | "rowConditions" | "ranInside" | "answered" | "unasked"> {
  readonly condition: SavedCondition;
  readonly rowConditions?: readonly { readonly where: string; readonly label?: string }[];
  readonly ranInside?: { readonly condition: SavedCondition; readonly placeWords?: string };
  /** Its query, as it was called. */
  readonly asked: Readonly<Record<string, unknown>>;
  /** How it was asked, for a model to copy. */
  readonly definition: Readonly<Record<string, unknown>>;
}

export interface SavedResults {
  /** The number the next result gets: none given is given again. */
  readonly next: number;
  readonly results: readonly SavedResult[];
  readonly lapsed: readonly LapsedResult[];
  /** The titles of the layers they are on, to say which one is gone. */
  readonly layers: readonly { readonly layerId: string; readonly title: string }[];
  /** What "these" refers to next. */
  readonly these: readonly Referent[];
  /** The questions the user was asked which reading they meant, each with every value its comparison found. */
  readonly questions: readonly { readonly question: ReadingQuestion; readonly values: readonly string[] }[];
}
