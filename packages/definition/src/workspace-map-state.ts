/** A saved workspace's map state, read back strictly (`map/src/saved-state.ts`). */

import { DRAW_TOOLS, type DrawnShape, type PlaceCandidate, type PlacePoint, type ViewExtent, type Viewpoint } from "@agentic-workspace/map/port.js";
import { parseHandle } from "@agentic-workspace/map/handles.js";
import { SHOWN_COLORS } from "@agentic-workspace/map/session/marks.js";
import type { SavedCondition, SavedFilter, SavedMapState, SavedPlace, SavedSource } from "@agentic-workspace/map/saved-state.js";
import { DISTANCE_UNITS, SPATIAL_RELATIONS } from "@agentic-workspace/map/session-tools.js";
import { isRecord } from "./app-definition.js";
import { flag, list, number, oneOf, only, optional, refuse, text } from "./record-reading.js";

function reference(value: unknown, at: string): Record<string, unknown> {
  return isRecord(value) ? value : refuse(`${at} is not a spatial reference.`);
}

export function ids(value: unknown, at: string): number[] {
  return list(value, at, (id, where) => (Number.isInteger(id) ? id as number : refuse(`${where} is not an object id.`)));
}

function point(value: unknown, at: string): PlacePoint {
  const given = only(value, at, ["x", "y", "spatialReference"]);
  return { x: number(given["x"], `${at}.x`), y: number(given["y"], `${at}.y`), spatialReference: reference(given["spatialReference"], `${at}.spatialReference`) };
}

export function viewpoint(value: unknown, at: string): Viewpoint {
  const { center, scale, rotation } = only(value, at, ["center", "scale", "rotation"]);
  return { center: point(center, `${at}.center`), scale: number(scale, `${at}.scale`), rotation: number(rotation, `${at}.rotation`) };
}

export function extent(value: unknown, at: string): ViewExtent {
  const box = only(value, at, ["xmin", "ymin", "xmax", "ymax", "spatialReference"]);
  const side = (name: string) => number(box[name], `${at}.${name}`);
  return { xmin: side("xmin"), ymin: side("ymin"), xmax: side("xmax"), ymax: side("ymax"), spatialReference: reference(box["spatialReference"], `${at}.spatialReference`) };
}

export function shape(value: unknown, at: string): DrawnShape {
  const { tool, geometry, acrossKm } = only(value, at, ["tool", "geometry", "acrossKm?"]);
  return {
    tool: oneOf(tool, DRAW_TOOLS, `${at}.tool`), geometry: isRecord(geometry) ? geometry : refuse(`${at}.geometry is not a shape.`),
    ...(acrossKm === undefined ? {} : { acrossKm: number(acrossKm, `${at}.acrossKm`) }),
  };
}

function source(value: unknown, at: string): SavedSource {
  if (!isRecord(value)) refuse(`${at} is not a place's source.`);
  if ("where" in value) {
    const layer = only(value, at, ["layerId", "where"]);
    return { layerId: text(layer["layerId"], `${at}.layerId`), where: text(layer["where"], `${at}.where`) };
  }
  if ("objectIds" in value) {
    const layer = only(value, at, ["layerId", "objectIds"]);
    return { layerId: text(layer["layerId"], `${at}.layerId`), objectIds: ids(layer["objectIds"], `${at}.objectIds`) };
  }
  if ("extent" in value) return { extent: extent(only(value, at, ["extent"])["extent"], `${at}.extent`) };
  if ("drawn" in value) return { drawn: shape(only(value, at, ["drawn"])["drawn"], `${at}.drawn`) };
  return { place: placeId(only(value, at, ["place"])["place"], `${at}.place`) };
}

const PLACE_ID = /^p[1-9]\d*$/;

/** A result's id or a row's ref. */
export function handle(value: unknown, at: string): string {
  return typeof value === "string" && parseHandle(value) ? value : refuse(`${at} is not a result's id or a row's.`);
}

export function placeId(value: unknown, at: string): string {
  return typeof value === "string" && PLACE_ID.test(value) ? value : refuse(`${at} is not a place's id.`);
}

export function condition(value: unknown, at: string): SavedCondition {
  const { where, spatial } = only(value, at, ["where", "spatial?"]);
  const clause = { where: text(where, `${at}.where`) };
  if (spatial === undefined) return clause;
  const place = only(spatial, `${at}.spatial`, ["source", "relation", "distance?"]);
  const far = place["distance"] === undefined ? undefined : only(place["distance"], `${at}.spatial.distance`, ["value", "units"]);
  const from = source(place["source"], `${at}.spatial.source`);
  if ("place" in from && !far) refuse(`${at}.spatial is near a place, with no distance.`);
  return {
    ...clause,
    spatial: {
      source: from, relation: oneOf(place["relation"], SPATIAL_RELATIONS, `${at}.spatial.relation`),
      ...(far ? { distance: { value: number(far["value"], `${at}.spatial.distance.value`), units: oneOf(far["units"], DISTANCE_UNITS, `${at}.spatial.distance.units`) } } : {}),
    },
  };
}

function filter(value: unknown, at: string): SavedFilter {
  const given = only(value, at, ["layerId", "title", "condition", "place?", "placeWords?", "words?"]);
  return {
    layerId: text(given["layerId"], `${at}.layerId`), title: text(given["title"], `${at}.title`), condition: condition(given["condition"], `${at}.condition`),
    ...optional("place", given["place"], at, text), ...optional("placeWords", given["placeWords"], at, text), ...optional("words", given["words"], at, text),
  };
}

function place(value: unknown, at: string): SavedPlace {
  const { id, asked, candidate } = only(value, at, ["id", "asked", "candidate"]);
  return { id: placeId(id, `${at}.id`), asked: text(asked, `${at}.asked`), candidate: found(candidate, `${at}.candidate`) };
}

function found(value: unknown, at: string): PlaceCandidate {
  const given = only(value, at, ["name", "kind", "score", "point", "extent?", "acrossKm?"]);
  return {
    name: text(given["name"], `${at}.name`), kind: text(given["kind"], `${at}.kind`), score: number(given["score"], `${at}.score`), point: point(given["point"], `${at}.point`),
    ...optional("extent", given["extent"], at, extent), ...optional("acrossKm", given["acrossKm"], at, number),
  };
}

export function mapState(value: unknown, at: string): SavedMapState {
  const given = only(value, at, ["view", "layers", "filters", "selection", "marks", "shown", "places", "placeShown?"]);
  const layered = (entry: Record<string, unknown>, where: string) => ({ layerId: text(entry["layerId"], `${where}.layerId`), title: text(entry["title"], `${where}.title`) });
  return {
    view: viewpoint(given["view"], `${at}.view`),
    layers: list(given["layers"], `${at}.layers`, (entry, where) => {
      const layer = only(entry, where, ["layerId", "title", "visible"]);
      return { ...layered(layer, where), visible: flag(layer["visible"], `${where}.visible`) };
    }),
    filters: list(given["filters"], `${at}.filters`, filter),
    selection: list(given["selection"], `${at}.selection`, (entry, where) => {
      const layer = only(entry, where, ["layerId", "title", "objectIds", "from?"]);
      return { ...layered(layer, where), objectIds: ids(layer["objectIds"], `${where}.objectIds`), ...optional("from", layer["from"], where, text) };
    }),
    marks: list(given["marks"], `${at}.marks`, (entry, where) => {
      const mark = only(entry, where, ["layerId", "title", "objectId", "name"]);
      return { ...layered(mark, where), objectId: ids([mark["objectId"]], `${where}.objectId`)[0]!, name: text(mark["name"], `${where}.name`) };
    }),
    shown: list(given["shown"], `${at}.shown`, (entry, where) => {
      const set = only(entry, where, ["handle", "layerId", "title", "words", "objectIds", "color"]);
      return {
        ...layered(set, where), handle: handle(set["handle"], `${where}.handle`), words: text(set["words"], `${where}.words`),
        objectIds: ids(set["objectIds"], `${where}.objectIds`), color: oneOf(set["color"], SHOWN_COLORS, `${where}.color`),
      };
    }),
    places: list(given["places"], `${at}.places`, place),
    ...optional("placeShown", given["placeShown"], at, placeId),
  };
}
