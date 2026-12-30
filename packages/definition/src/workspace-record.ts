/**
 * A saved workspace: what it takes to set it out again with no model, on its map: the map's state, each open panel as it
 * is made with what its user set for it, where the panels sit and how the user's hand left them. Never what a panel
 * showed, nor the credential.
 *
 * Kept apart from the apps (`app-definition.ts`): nothing in it is held to what holds on any day, as a saved surface is,
 * nor to an app's limits. It is its user's alone, on their portal (`workspace-store.ts`).
 *
 * Read back strictly: a record with anything missing, malformed or unknown is refused, saying what.
 */

import type { InputSet } from "@agentic-workspace/map/session.js";
import { DRAW_TOOLS, type DrawnShape, type PlaceCandidate, type PlacePoint, type ViewExtent, type Viewpoint, type WebMapBinding } from "@agentic-workspace/map/port.js";
import { INPUT_NAME } from "@agentic-workspace/map/result-inputs.js";
import type { SavedCondition, SavedFilter, SavedMapState, SavedPlace, SavedSource } from "@agentic-workspace/map/saved-state.js";
import { DISTANCE_UNITS, SPATIAL_RELATIONS } from "@agentic-workspace/map/session-tools.js";
import {
  AppDefinitionError, checkArrangement, checkCatalogs, checkIcon, checkMade, checkPanelKey, checkPanelTitle, checkTitle, checkWatch, isRecord, ITEM_ID, parsePortal,
  type AppCatalogName, type LayoutNode, type Surface, type SurfaceIcon,
} from "./app-definition.js";
import { layoutKeys } from "./layout.js";

/** An open panel, or one that could not be opened and is kept until its user removes it. */
export interface WorkspacePanel {
  readonly key: string;
  readonly title: string;
  readonly icon?: SurfaceIcon;
  /** How it is made. */
  readonly surface: Surface;
  /** What its queries were last asked with, by input: null for one its user cleared. */
  readonly inputs?: Readonly<Record<string, InputSet | null>>;
}

/** What a workspace holds, whoever's it is. */
export interface WorkspaceContent {
  readonly state: SavedMapState;
  readonly panels: readonly WorkspacePanel[];
  /** Where the open panels sit; one that could not be opened is in none. */
  readonly layout?: LayoutNode;
  /** How the user's hand left the open panels. */
  readonly hand: WorkspaceHand;
}

/**
 * What the user's hand did to the open panels that their layout does not say, so they are drawn as they were: like the
 * view, kept each time the workspace is saved and never itself unsaved. Panels are named by key.
 */
export interface WorkspaceHand {
  /** Put where they are by the hand, in the order they were put, as a turn is told. */
  readonly put: readonly string[];
  /** The panel last brought forward: the next new one goes beside it. */
  readonly focused?: string;
  /** Docks folded or expanded by the hand, each by its panels. */
  readonly docks: readonly { readonly panels: readonly string[]; readonly folded: boolean }[];
  /** The panel each tab group or dock of several shows. */
  readonly shown: readonly string[];
  /** The launcher's panel open over the map. */
  readonly launcher?: string;
}

/** Whose a workspace is: a portal's account. */
export interface WorkspaceOwner {
  readonly portal: string;
  readonly username: string;
}

export interface WorkspaceRecord extends WorkspaceOwner, WorkspaceContent {
  readonly version: typeof WORKSPACE_VERSION;
  readonly id: string;
  readonly title: string;
  readonly savedAt: string;
  readonly map: WebMapBinding;
  readonly catalogs?: readonly AppCatalogName[];
}

export const WORKSPACE_VERSION = 2;

const PLACE_ID = /^p[1-9]\d*$/;
const PLACE_IN_EVENT = /\bplace["']?\s*:\s*["'](p[1-9]\d*)["']/g;

/** The places found a panel names, by its queries or its buttons. */
export function placesNamed({ surface }: Pick<WorkspacePanel, "surface">): string[] {
  const queried = surface.data.flatMap(({ query }) => {
    const spatial = query["spatial"];
    return isRecord(spatial) && typeof spatial["place"] === "string" ? [spatial["place"].trim()] : [];
  });
  return [...new Set([...queried, ...[...surface.ui.matchAll(PLACE_IN_EVENT)].map((match) => match[1]!)])];
}

function refuse(message: string): never {
  throw new AppDefinitionError(message);
}

/** An object holding only `keys`, those ending in "?" left out or not. */
function only(value: unknown, at: string, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) refuse(`${at} is not an object.`);
  const known = keys.map((key) => key.replace(/\?$/, ""));
  const unknown = Object.keys(value).find((key) => !known.includes(key));
  if (unknown) refuse(`${at} has "${unknown}", which is not read.`);
  const missing = keys.find((key) => !key.endsWith("?") && value[key] === undefined);
  if (missing) refuse(`${at}.${missing} is missing.`);
  return value;
}

function list<T>(value: unknown, at: string, read: (entry: unknown, at: string) => T): T[] {
  if (!Array.isArray(value)) refuse(`${at} is not a list.`);
  return value.map((entry, index) => read(entry, `${at}[${index}]`));
}

function text(value: unknown, at: string): string {
  return typeof value === "string" && value.trim() ? value : refuse(`${at} is not text.`);
}

function number(value: unknown, at: string): number {
  return typeof value === "number" && Number.isFinite(value) ? value : refuse(`${at} is not a number.`);
}

function flag(value: unknown, at: string): boolean {
  return typeof value === "boolean" ? value : refuse(`${at} is not true or false.`);
}

function oneOf<T extends string>(value: unknown, of: readonly T[], at: string): T {
  return (of as readonly unknown[]).includes(value) ? value as T : refuse(`${at} is not one of ${of.join(", ")}.`);
}

const optional = <T>(name: string, value: unknown, at: string, read: (value: unknown, at: string) => T): Record<string, T> =>
  (value === undefined ? {} : { [name]: read(value, `${at}.${name}`) });

function reference(value: unknown, at: string): Record<string, unknown> {
  return isRecord(value) ? value : refuse(`${at} is not a spatial reference.`);
}

function ids(value: unknown, at: string): number[] {
  return list(value, at, (id, where) => (Number.isInteger(id) ? id as number : refuse(`${where} is not an object id.`)));
}

function point(value: unknown, at: string): PlacePoint {
  const given = only(value, at, ["x", "y", "spatialReference"]);
  return { x: number(given["x"], `${at}.x`), y: number(given["y"], `${at}.y`), spatialReference: reference(given["spatialReference"], `${at}.spatialReference`) };
}

function viewpoint(value: unknown, at: string): Viewpoint {
  const { center, scale, rotation } = only(value, at, ["center", "scale", "rotation"]);
  return { center: point(center, `${at}.center`), scale: number(scale, `${at}.scale`), rotation: number(rotation, `${at}.rotation`) };
}

function extent(value: unknown, at: string): ViewExtent {
  const box = only(value, at, ["xmin", "ymin", "xmax", "ymax", "spatialReference"]);
  const side = (name: string) => number(box[name], `${at}.${name}`);
  return { xmin: side("xmin"), ymin: side("ymin"), xmax: side("xmax"), ymax: side("ymax"), spatialReference: reference(box["spatialReference"], `${at}.spatialReference`) };
}

function shape(value: unknown, at: string): DrawnShape {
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

function placeId(value: unknown, at: string): string {
  return typeof value === "string" && PLACE_ID.test(value) ? value : refuse(`${at} is not a place's id.`);
}

function condition(value: unknown, at: string): SavedCondition {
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

function mapState(value: unknown, at: string): SavedMapState {
  const given = only(value, at, ["view", "layers", "filters", "selection", "marks", "places", "placeShown?"]);
  const layered = (entry: Record<string, unknown>, where: string) => ({ layerId: text(entry["layerId"], `${where}.layerId`), title: text(entry["title"], `${where}.title`) });
  return {
    view: viewpoint(given["view"], `${at}.view`),
    layers: list(given["layers"], `${at}.layers`, (entry, where) => {
      const layer = only(entry, where, ["layerId", "title", "visible"]);
      return { ...layered(layer, where), visible: flag(layer["visible"], `${where}.visible`) };
    }),
    filters: list(given["filters"], `${at}.filters`, filter),
    selection: list(given["selection"], `${at}.selection`, (entry, where) => {
      const layer = only(entry, where, ["layerId", "title", "objectIds"]);
      return { ...layered(layer, where), objectIds: ids(layer["objectIds"], `${where}.objectIds`) };
    }),
    marks: list(given["marks"], `${at}.marks`, (entry, where) => {
      const mark = only(entry, where, ["layerId", "title", "objectId", "name"]);
      return { ...layered(mark, where), objectId: ids([mark["objectId"]], `${where}.objectId`)[0]!, name: text(mark["name"], `${where}.name`) };
    }),
    places: list(given["places"], `${at}.places`, place),
    ...optional("placeShown", given["placeShown"], at, placeId),
  };
}

/** How the hand left `open`, the panels the layout holds. */
function byHand(value: unknown, at: string, open: readonly string[]): WorkspaceHand {
  const given = only(value, at, ["put", "focused?", "docks", "shown", "launcher?"]);
  const key = (entry: unknown, where: string) => (open.includes(entry as string) ? entry as string : refuse(`${where} is ${JSON.stringify(entry)}, which is no open panel's key.`));
  const keys = (entry: unknown, where: string) => { const read = list(entry, where, key); once(read, where); return read; };
  return {
    put: keys(given["put"], `${at}.put`), ...optional("focused", given["focused"], at, key),
    docks: list(given["docks"], `${at}.docks`, (entry, where) => {
      const dock = only(entry, where, ["panels", "folded"]);
      return { panels: keys(dock["panels"], `${where}.panels`), folded: flag(dock["folded"], `${where}.folded`) };
    }),
    shown: keys(given["shown"], `${at}.shown`), ...optional("launcher", given["launcher"], at, key),
  };
}

function input(value: unknown, at: string): InputSet | null {
  if (value === null) return null;
  if (isRecord(value) && "values" in value) {
    return { values: list(only(value, at, ["values"])["values"], `${at}.values`, (each, where) => (typeof each === "string" || typeof each === "number" ? each : refuse(`${where} is not a value.`))) };
  }
  const drawn = only(value, at, ["shape", "distance?"]);
  const far = drawn["distance"];
  return { shape: drawn["shape"] === null ? null : shape(drawn["shape"], `${at}.shape`), distance: far === undefined || far === null ? null : number(far, `${at}.distance`) };
}

function panel(value: unknown, at: string): WorkspacePanel {
  const given = only(value, at, ["key", "title", "icon?", "surface", "inputs?"]);
  const made = only(given["surface"], `${at}.surface`, ["data", "ui", "watch?", "mode"]);
  if (made["mode"] !== "live") refuse(`${at}.surface.mode must be "live": a panel is made again from its data.`);
  const watch = checkWatch(made["watch"], `${at}.surface.watch`);
  const icon = checkIcon(given["icon"], `${at}.icon`);
  const inputs = given["inputs"];
  if (inputs !== undefined && !isRecord(inputs)) refuse(`${at}.inputs is not an object.`);
  return {
    key: checkPanelKey(given["key"], at), title: checkPanelTitle(given["title"], at), ...(icon ? { icon } : {}),
    surface: { ...checkMade(made["data"], made["ui"], `${at}.surface`), ...(watch ? { watch } : {}), mode: "live" },
    ...(inputs ? { inputs: Object.fromEntries(Object.entries(inputs).map(([name, set]) => (INPUT_NAME.test(name) ? [name, input(set, `${at}.inputs.${name}`)] : refuse(`${at}.inputs has "${name}", which is no input's name.`)))) } : {}),
  };
}

function once(keys: readonly string[], what: string): void {
  const repeated = keys.find((key, index) => keys.indexOf(key) !== index);
  if (repeated !== undefined) refuse(`${what} has "${repeated}" more than once.`);
}

/** A workspace's title, which it always has. */
export function checkWorkspaceTitle(value: unknown): string {
  return checkTitle(value) || refuse("title is empty.");
}

/** A record as it is saved and read back; refused with what is wrong with it. */
export function parseWorkspaceRecord(value: unknown): WorkspaceRecord {
  if (!isRecord(value)) refuse("The saved workspace is not an object.");
  if (value["version"] !== WORKSPACE_VERSION) refuse(`The saved workspace has format version ${JSON.stringify(value["version"])}; this page reads version ${WORKSPACE_VERSION}.`);
  const at = "workspace";
  const given = only(value, at, ["version", "id", "title", "savedAt", "portal", "username", "map", "catalogs?", "state", "panels", "layout?", "hand"]);
  const savedAt = given["savedAt"];
  if (typeof savedAt !== "string" || Number.isNaN(Date.parse(savedAt))) refuse(`${at}.savedAt is not a time.`);
  const map = only(given["map"], `${at}.map`, ["portal", "itemId"]);
  const itemId = map["itemId"];
  if (typeof itemId !== "string" || !ITEM_ID.test(itemId)) refuse(`${at}.map.itemId is not a portal item id.`);
  const catalogs = given["catalogs"] === undefined ? undefined : checkCatalogs(given["catalogs"]);
  const panels = list(given["panels"], `${at}.panels`, panel);
  const state = mapState(given["state"], `${at}.state`);
  once(panels.map(({ key }) => key), `${at}.panels`);
  once(state.places.map(({ id }) => id), `${at}.state.places`);
  once(state.filters.map(({ layerId }) => layerId), `${at}.state.filters`);
  once(state.marks.map(({ layerId, objectId }) => `${layerId} ${objectId}`), `${at}.state.marks`);
  const near = state.filters.flatMap(({ condition: { spatial } }) => (spatial && "place" in spatial.source ? [spatial.source.place] : []));
  const lacking = [...panels.flatMap(placesNamed), ...near, ...(state.placeShown ? [state.placeShown] : [])].find((id) => !state.places.some((each) => each.id === id));
  if (lacking) refuse(`${at} names the place ${lacking}, which it does not hold.`);
  const layout = given["layout"] === undefined ? undefined : checkArrangement(given["layout"], panels.map(({ key }) => key), "the workspace's panels");
  const hand = byHand(given["hand"], `${at}.hand`, layoutKeys(layout));
  return {
    version: WORKSPACE_VERSION, id: text(given["id"], `${at}.id`), title: checkWorkspaceTitle(given["title"]), savedAt,
    portal: parsePortal(given["portal"]), username: text(given["username"], `${at}.username`),
    map: { portal: parsePortal(map["portal"]), itemId: itemId.toLowerCase() }, ...(catalogs?.length ? { catalogs } : {}), state, panels, ...(layout ? { layout } : {}), hand,
  };
}
