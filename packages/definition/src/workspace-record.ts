/**
 * A saved workspace: what it takes to set it out again with no model, on its map: the map's state, each panel as it is
 * made, an open one with what its user set for it, where the panels sit and how the user's hand left them, and the
 * conversation as it was, its answers with what they showed (`workspace-conversation.ts`). Never what a panel showed, nor
 * the credential.
 *
 * Kept apart from the apps (`app-definition.ts`): nothing in it is held to what holds on any day, as a saved surface is,
 * nor to an app's limits. It is its user's alone, on their portal (`workspace-store.ts`).
 *
 * How it was last left, where it was only looked at since it was saved, is kept beside it (`workspace-looks.ts`) and put in as
 * it is opened (`withLook`).
 *
 * Read back strictly: a record with anything missing, malformed or unknown is refused, saying what.
 */

import type { InputSet } from "@agentic-workspace/map/session.js";
import { INPUT_NAME } from "@agentic-workspace/map/result-inputs.js";
import { resultOf } from "@agentic-workspace/map/handles.js";
import type { WebMapBinding } from "@agentic-workspace/map/port.js";
import type { SavedMapState } from "@agentic-workspace/map/saved-state.js";
import {
  checkArrangement, checkCatalogs, checkIcon, checkMade, checkPanelKey, checkPanelTitle, checkTitle, checkWatch, isRecord, ITEM_ID, parsePortal,
  type AppCatalogName, type LayoutNode, type Surface, type SurfaceIcon,
} from "./app-definition.js";
import { flag, list, number, once, only, optional, refuse, text } from "./record-reading.js";
import { namedByEntries, savedConversation, type SavedConversation } from "./workspace-conversation.js";
import { mapState, shape, viewpoint } from "./workspace-map-state.js";
import { namedByResults, resultId } from "./workspace-results.js";
import { layoutKeys } from "./layout.js";

/** A panel: open, one that could not be opened and is kept until its user removes it, or one its user closed. */
export interface WorkspacePanel {
  readonly key: string;
  readonly title: string;
  readonly icon?: SurfaceIcon;
  /** How it is made. */
  readonly surface: Surface;
  /** What its queries were last asked with, by input: null for one its user cleared. */
  readonly inputs?: Readonly<Record<string, InputSet | null>>;
  /** The id of the result each of its data showed, in order, which it takes again as it is asked again: never what it held. */
  readonly results: readonly string[];
  /** The answer that placed it, by the id of its surface in the conversation: what a click in the panel replies to. */
  readonly from?: string;
}

/** What a workspace holds, whoever's it is. */
export interface WorkspaceContent {
  readonly state: SavedMapState;
  readonly panels: readonly WorkspacePanel[];
  /** Closed by the user, latest first: asked again only once opened again. */
  readonly closed: readonly WorkspacePanel[];
  /** Where the open panels sit; one that could not be opened is in none. */
  readonly layout?: LayoutNode;
  /** How the user's hand left the open panels. */
  readonly hand: WorkspaceHand;
  readonly conversation: SavedConversation;
}

/**
 * What the user's hand did to the open panels that their layout does not say, so they are drawn as they were: like the
 * view, kept with the workspace as it is saved or left, and never itself unsaved. Panels are named by key.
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

/** How a workspace is left: where the map looks and how the hand left the panels. Never a change of it. */
export interface WorkspaceLook {
  readonly view: SavedMapState["view"];
  readonly hand: WorkspaceHand;
}

/** How the hand left the panels `open`: what it did to one that is not is left out, and a dock is known by the panels it has. */
export function handOn({ put, focused, docks, shown, launcher }: WorkspaceHand, open: readonly string[]): WorkspaceHand {
  const kept = (keys: readonly string[]) => keys.filter((key) => open.includes(key));
  return {
    put: kept(put), shown: kept(shown), docks: docks.map(({ panels, folded }) => ({ panels: kept(panels), folded })),
    ...(focused !== undefined && open.includes(focused) ? { focused } : {}), ...(launcher !== undefined && open.includes(launcher) ? { launcher } : {}),
  };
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

export const WORKSPACE_VERSION = 3;

/** The places found a panel's queries are near. A button's is not looked for: one there never was is refused as it is pressed. */
function placesAsked({ surface }: Pick<WorkspacePanel, "surface">): string[] {
  return surface.data.flatMap(({ query }) => {
    const spatial = query["spatial"];
    return isRecord(spatial) && typeof spatial["place"] === "string" ? [spatial["place"].trim()] : [];
  });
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
  const given = only(value, at, ["key", "title", "icon?", "surface", "inputs?", "results", "from?"]);
  const made = only(given["surface"], `${at}.surface`, ["data", "ui", "watch?", "mode"]);
  if (made["mode"] !== "live") refuse(`${at}.surface.mode must be "live": a panel is made again from its data.`);
  const watch = checkWatch(made["watch"], `${at}.surface.watch`);
  const icon = checkIcon(given["icon"], `${at}.icon`);
  const inputs = given["inputs"];
  if (inputs !== undefined && !isRecord(inputs)) refuse(`${at}.inputs is not an object.`);
  const results = list(given["results"], `${at}.results`, resultId);
  const makes = checkMade(made["data"], made["ui"], `${at}.surface`);
  if (results.length !== makes.data.length) refuse(`${at}.results has ${results.length} ids for ${makes.data.length} data.`);
  return {
    key: checkPanelKey(given["key"], at), title: checkPanelTitle(given["title"], at), ...(icon ? { icon } : {}),
    results, ...optional("from", given["from"], at, text),
    surface: { ...makes, ...(watch ? { watch } : {}), mode: "live" },
    ...(inputs ? { inputs: Object.fromEntries(Object.entries(inputs).map(([name, set]) => (INPUT_NAME.test(name) ? [name, input(set, `${at}.inputs.${name}`)] : refuse(`${at}.inputs has "${name}", which is no input's name.`)))) } : {}),
  };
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
  const given = only(value, at, ["version", "id", "title", "savedAt", "portal", "username", "map", "catalogs?", "state", "panels", "closed", "layout?", "hand", "conversation"]);
  const savedAt = given["savedAt"];
  if (typeof savedAt !== "string" || Number.isNaN(Date.parse(savedAt))) refuse(`${at}.savedAt is not a time.`);
  const map = only(given["map"], `${at}.map`, ["portal", "itemId"]);
  const itemId = map["itemId"];
  if (typeof itemId !== "string" || !ITEM_ID.test(itemId)) refuse(`${at}.map.itemId is not a portal item id.`);
  const catalogs = given["catalogs"] === undefined ? undefined : checkCatalogs(given["catalogs"]);
  const panels = list(given["panels"], `${at}.panels`, panel);
  const closed = list(given["closed"], `${at}.closed`, panel);
  const state = mapState(given["state"], `${at}.state`);
  const conversation = savedConversation(given["conversation"], `${at}.conversation`);
  once([...panels, ...closed].map(({ key }) => key), `${at}.panels`);
  once(state.places.map(({ id }) => id), `${at}.state.places`);
  once(state.filters.map(({ layerId }) => layerId), `${at}.state.filters`);
  once(state.marks.map(({ layerId, objectId }) => `${layerId} ${objectId}`), `${at}.state.marks`);
  const near = state.filters.flatMap(({ condition: { spatial } }) => (spatial && "place" in spatial.source ? [spatial.source.place] : []));
  const [byEntries, byResults] = [namedByEntries(conversation), namedByResults(conversation.results)];
  const lacking = [...[...panels, ...closed].flatMap(placesAsked), ...near, ...(state.placeShown ? [state.placeShown] : []), ...byResults.places]
    .find((id) => !state.places.some((each) => each.id === id));
  if (lacking) refuse(`${at} names the place ${lacking}, which it does not hold.`);
  const held = new Set([...conversation.results.results, ...conversation.results.lapsed].map(({ id }) => id));
  const unheld = [...byEntries, ...byResults.handles, ...state.shown.map(({ handle }) => handle), ...[...panels, ...closed].flatMap(({ results }) => results)].find((handle) => !held.has(resultOf(handle)));
  if (unheld) refuse(`${at} names ${unheld}, which its conversation neither holds nor says how it was asked.`);
  once(state.shown.map(({ handle }) => handle), `${at}.state.shown`);
  const answers = conversation.entries.flatMap((entry) => (entry.kind === "assistant" && entry.surface ? [entry.surface.id] : []));
  const from = [...panels, ...closed].find((each) => each.from !== undefined && !answers.includes(each.from))?.from;
  if (from) refuse(`${at} has a panel placed by ${from}, which is no answer of its conversation.`);
  const layout = given["layout"] === undefined ? undefined : checkArrangement(given["layout"], panels.map(({ key }) => key), "the workspace's panels");
  const hand = byHand(given["hand"], `${at}.hand`, layoutKeys(layout));
  return {
    version: WORKSPACE_VERSION, id: text(given["id"], `${at}.id`), title: checkWorkspaceTitle(given["title"]), savedAt,
    portal: parsePortal(given["portal"]), username: text(given["username"], `${at}.username`),
    map: { portal: parsePortal(map["portal"]), itemId: itemId.toLowerCase() }, ...(catalogs?.length ? { catalogs } : {}), state, panels, closed, ...(layout ? { layout } : {}), hand, conversation,
  };
}

/** `record` as it was last left, `look` as it was stored: as it is where that cannot be read, which is worth no more than that. */
export function withLook(record: WorkspaceRecord, look: unknown): WorkspaceRecord {
  try {
    const { view, hand } = only(look, "look", ["view", "hand"]);
    const open = layoutKeys(record.layout);
    return { ...record, state: { ...record.state, view: viewpoint(view, "look.view") }, hand: byHand(handOn(hand as WorkspaceHand, open), "look.hand", open) };
  } catch {
    return record;
  }
}
