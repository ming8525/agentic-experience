/**
 * The map's state as a saved workspace keeps it, apart from what the web map already says: the view, the layers shown or
 * hidden otherwise, the filters, the selection, and the places those and the panels name. What it was asked by, never
 * what it found: no row and no count.
 *
 * A place found by name is kept as the text looked up and a hash of the name taken, and found again when the workspace
 * opens: a geocode is asked unstored (`port.ts`), so neither its point nor its name is kept. Coordinates the user made
 * are kept: the view, a shape drawn, a view a filter was set by.
 */

import type { GeometrySource, SpatialCondition, Viewpoint } from "./port.js";

export interface SavedPlace {
  /** The id panels and filters name it by, kept. */
  readonly id: string;
  /** The text that was looked up. */
  readonly asked: string;
  /** Which candidate was taken, by its name (`placeNameHash`). */
  readonly nameHash: string;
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
  /** How it is said (`session/filters.ts`); of a place found, said anew once it is found again. */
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
  readonly places: readonly SavedPlace[];
}

/** A place's name as a workspace keeps it: enough to know it again, not to read it. */
export async function placeNameHash(name: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(name)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
