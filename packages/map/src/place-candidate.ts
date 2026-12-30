/**
 * A geocoder's candidate as the port gives it (`PlaceCandidate`), whatever the geocoder left empty or added, so any place
 * found can be saved with a workspace, whose record is read strictly.
 */

import type { PlaceCandidate } from "./port.js";

/** What the geocoder answered, its geometry as JSON. */
export interface GeocodedCandidate {
  readonly address?: unknown;
  readonly attributes?: unknown;
  readonly score?: unknown;
  readonly location?: unknown;
  readonly extent?: unknown;
  readonly acrossKm?: number | undefined;
}

const recordOf = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? value as Record<string, unknown> : {});
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The first of `given` that says something. */
const firstText = (given: readonly unknown[], fallback: string): string =>
  given.find((value): value is string => typeof value === "string" && value.trim() !== "") ?? fallback;

/** `names` of a geometry and its spatial reference, nothing else it holds (z, m); undefined where one is not a number. */
function numbersOf<Name extends string>(geometry: unknown, names: readonly Name[]): (Record<Name, number> & { spatialReference: Record<string, unknown> }) | undefined {
  const given = recordOf(geometry);
  if (!names.every((name) => finite(given[name]))) return undefined;
  return { ...Object.fromEntries(names.map((name) => [name, given[name]])) as Record<Name, number>, spatialReference: recordOf(given["spatialReference"]) };
}

/** The candidate for `text`, the text looked up; undefined where it has no point. */
export function placeCandidate(text: string, { address, attributes, score, location, extent, acrossKm }: GeocodedCandidate): PlaceCandidate | undefined {
  const point = numbersOf(location, ["x", "y"]);
  if (!point) return undefined;
  const box = numbersOf(extent, ["xmin", "ymin", "xmax", "ymax"]);
  const { Match_addr: name, Addr_type: kind } = recordOf(attributes);
  return {
    name: firstText([name, address], text),
    kind: firstText([kind], "unknown"),
    score: finite(score) ? score : 0,
    point,
    ...(box ? { extent: box, ...(finite(acrossKm) ? { acrossKm } : {}) } : {}),
  };
}
