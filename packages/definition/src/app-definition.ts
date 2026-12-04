/**
 * What an app is: a web map, what the app is for, which catalogs its answers
 * may draw with beyond the ones every map app has, the questions it opens
 * with, and its surfaces — what it can show without generating — with the ones
 * it opens with.
 *
 * That is all an app stores. The map's layers and fields are read from the map
 * when the app opens, and the view and filters belong to a conversation — so
 * neither is here.
 *
 * Whatever arrives here — from storage, from the address — is read as
 * untrusted: the intent goes into a system prompt, and the portal is where the
 * map, and with it the sign-in, is fetched from. `parseDefinition` refuses
 * anything it would have to guess about, and says what was wrong.
 *
 * Kept apart from the page so that editing the page hot-reloads it instead of
 * reloading the document — which would drop the sign-in, held only in memory.
 */

import type { WebMapBinding } from "@agentic-workspace/map/port.js";
import { bindsLayers, handlesOf, parseHandle, resultId, resultOf, resultsBoundIn } from "@agentic-workspace/map/results.js";

export interface MapAppDefinition {
  readonly title?: string;
  readonly map: WebMapBinding;
  /** What the app is for, addressed to the model; it goes into the system prompt. */
  readonly intent: string;
  /** Optional, the author’s own: how to answer, and what words mean in this app, apart from its purpose. */
  readonly guidance?: string;
  /** Catalogs added to what every answer may use, by name; absent means none. */
  readonly catalogs?: readonly AppCatalogName[];
  /**
   * Questions a user might ask first, shown when the app opens; clicking one
   * asks it. Written for the user, in the app's language.
   */
  readonly starters?: readonly string[];
  /** What the app can show without generating: each made again from its data, with no model, when it opens. */
  readonly surfaces?: readonly SavedSurface[];
  /** Where the surfaces the app opens with sit around its map, as the author arranged them; one not in it opens only when asked. */
  readonly layout?: LayoutNode;
}

/**
 * A workspace's arrangement, ours rather than a layout library's: the map once,
 * surfaces by key in tab groups (the first tab shown) or panes, and splits
 * between them, each part with its share of the split in percent; and, taking
 * no room, controllers on the map's corners. Outside them all, edge panes, one
 * on each side of the app at most, full height. The root is a split, or the
 * map alone with a controller or an edge pane: the map is always there and a
 * layout without a surface is no layout.
 *
 * Containers only arrange: what a surface is stays its data and Express.
 */
export type LayoutNode = LayoutMap | LayoutTabs | LayoutSplit;
export interface LayoutMap {
  readonly map: true;
  /** Rows of icon buttons on the map's corners, each corner once: a click opens that panel over the map. */
  readonly controllers?: readonly LayoutController[];
  /** The app's edge panes, each side once; held on the map as its controllers are, since the map is always there. */
  readonly edges?: readonly LayoutEdgePane[];
  readonly share?: number;
}
/**
 * Panels sharing one area. A pane draws an icon rail beside it instead of tabs, and always shows one: `shown` when
 * the app opens. Which a user shows after that is theirs.
 */
export interface LayoutTabs { readonly tabs: readonly string[]; readonly pane?: { readonly shown: string }; readonly share?: number }
/** Which of its panels is open over the map is the user's, and not kept: each opens with the app, folded to its icon. */
export interface LayoutController { readonly corner: MapCorner; readonly keys: readonly string[] }
export const MAP_CORNERS = ["top-left", "top-right", "bottom-center", "bottom-left", "bottom-right"] as const;
export type MapCorner = (typeof MAP_CORNERS)[number];
/**
 * A pane on an edge of the app, full height, outside the map and the panels around it: on the left, the app's far left;
 * on the right, between them and the app's chat. Its icon rail shows one of its panels at a time, and folds the pane
 * to the rail's width and back. It may hold one panel. `shown` and `collapsed` are how it opens; what the user's hand
 * does to them after is theirs, never kept.
 */
export interface LayoutEdgePane { readonly side: EdgeSide; readonly keys: readonly string[]; readonly shown: string; readonly collapsed?: true }
export const EDGE_SIDES = ["left", "right"] as const;
export type EdgeSide = (typeof EDGE_SIDES)[number];
/** Parts side by side (`row`) or one above another (`column`); a part is never split the same way as its parent. */
export interface LayoutSplit { readonly split: "row" | "column"; readonly parts: readonly LayoutNode[]; readonly share?: number }

/**
 * A surface: how to make what an answer, a panel or an app shows, never what it showed — the data it binds and its
 * Express, needing nothing outside itself. Its data is numbered r1…rn in the order it is asked, so that asking it in
 * order mints the same ids; a query may name an earlier one by its `base` or `spatial.result`, and the Express binds
 * them. Whether a query or the surface still holds is checked each time it is made, against the map as it is then, by
 * the checks a turn's own are held to.
 *
 * A `slice` is drawn once, in the chat; a `live` one is drawn in the workspace and made again on what it watches.
 */
export interface Surface {
  readonly data: readonly SurfaceData[];
  /** In A2UI Express, as the model sent it: what the Host adds is added again each time. */
  readonly ui: string;
  /** Asked again when its layers' filters change, or the view. */
  readonly watch?: readonly Watch[];
  readonly mode: SurfaceMode;
}

export type SurfaceMode = "slice" | "live";

/** One piece of what a surface binds, by the id its Express binds it at; a kind of data is named by its key. */
export interface SurfaceData {
  readonly id: string;
  /** What `queryFeatures` was called with. */
  readonly query: Readonly<Record<string, unknown>>;
}

/** A surface saved with the app: live, named, and held to what holds on any day (`captureSavedSurface`). */
export interface SavedSurface extends Surface {
  readonly mode: "live";
  /** What it is for, as a short slug; the key of its panel when it is open. */
  readonly key: string;
  /** Its panel's tab. */
  readonly title: string;
  /** What it answers, in a sentence: how the app's assistant and its users choose it. */
  readonly purpose: string;
  /** Where it is drawn as an icon (a pane's rail, a controller): one of `SURFACE_ICONS`; absent, the Host picks one from what it draws. */
  readonly icon?: SurfaceIcon;
}

/**
 * The icons a surface may be drawn as, the Host's own set, by what each stands for; the Host draws them.
 */
export const SURFACE_ICONS = [
  "chart", "trend", "share", "table", "list", "stat", "gauge", "dashboard", "map", "filter", "place",
  "date", "people", "category", "info", "warning", "star", "search",
] as const;
export type SurfaceIcon = (typeof SURFACE_ICONS)[number];

/** Icons near each in meaning, tried in order for a panel whose own icon another drawn with it has. */
const ICON_KIN: Record<SurfaceIcon, readonly SurfaceIcon[]> = {
  chart: ["trend", "share", "dashboard"], trend: ["chart", "dashboard"], share: ["chart", "category"], table: ["list", "category"],
  list: ["table", "category"], stat: ["gauge", "dashboard", "info", "star"], gauge: ["stat", "dashboard"], dashboard: ["stat", "chart"],
  map: ["place", "search"], filter: ["search", "category"], place: ["map", "search"], date: ["trend", "info"], people: ["category", "star"],
  category: ["list", "filter", "star"], info: ["warning", "stat"], warning: ["info", "star"], star: ["category", "info"], search: ["filter", "place"],
};

/**
 * The icons of panels drawn together — a pane's rail, a controller's row — in order, `fallback` for one with none: each
 * keeps its own unless one before it took it; that one gets the first unused icon near it in meaning, else in the set.
 * No two look alike while the set lasts.
 */
export function distinctIcons(icons: readonly (SurfaceIcon | undefined)[], fallback: SurfaceIcon = "stat"): SurfaceIcon[] {
  const used = new Set<SurfaceIcon>();
  const own = icons.map((icon) => icon ?? fallback).map((icon) => (used.has(icon) ? undefined : (used.add(icon), icon)));
  return own.map((icon, index) => {
    if (icon) return icon;
    const asked = icons[index] ?? fallback;
    const other = [...ICON_KIN[asked], ...SURFACE_ICONS].find((each) => !used.has(each)) ?? asked;
    used.add(other);
    return other;
  });
}

/** How a dock (a pane in the grid) is made, as a schema and a refusal say it: a dock holds two panels or more. */
export const NEW_PANE = "a dock holds two panels or more. To start one, give the same {side, of, share?, pane: true} at to two or more"
  + " panels in one call; or give one {tabWith: an open panel, pane: true}, making that panel's group a dock with it.";

/** What a surface may be asked again on: its layers' filters, the map's view, the map's selection. */
export type Watch = "layerFilter" | "view" | "selection";
export const WATCH: readonly Watch[] = ["layerFilter", "view", "selection"];
/** A panel's key: what it is for, as a short slug. */
export const PANEL_KEY = /^[a-z][a-z0-9-]{0,31}$/;
export const MAX_PANEL_TITLE = 60;
export const MAX_SURFACES = 12;
/**
 * The most surfaces an app opens with, on demand ones apart. Each is made by its own run of the author agent (about 1.3
 * requests and 12k input tokens, side by side) and asks the map again whenever the app opens; at 1440×900 the map keeps
 * half the workspace with two or three panels in sight beside it and a pane and a controller of a few each.
 */
export const MAX_OPEN_SURFACES = 8;

/** Why an app may not open with `count` surfaces, naming the limit and the way out. */
export const tooManyOpen = (count: number) => `the app would open with ${count} surfaces; it opens with at most ${MAX_OPEN_SURFACES}.`
  + " Ask for fewer, or take some out of the opening layout to on demand, where the app's assistant still opens one when a user asks for it.";
export const MAX_SURFACE_DATA = 8;
export const MAX_SURFACE_PURPOSE = 240;
export const MAX_SURFACE_UI = 16000;

/**
 * Catalogs an app may add. Each is a set of components and functions the
 * runtime has under that name; every map app already has the basic layout
 * and the map's own buttons.
 */
export const APP_CATALOGS = ["chart", "format"] as const;
export type AppCatalogName = (typeof APP_CATALOGS)[number];

/** What each catalog lets an app's answers do, said to whoever chooses them. */
export const APP_CATALOG_USES: Readonly<Record<AppCatalogName, string>> = {
  chart: "charts of query results — bars comparing groups, lines over periods of time",
  format: "dates, money and plurals written for the reader",
};

/** A saved app: its definition, and what storage needs to find and read it. */
export interface StoredApp {
  readonly id: string;
  /** The format of this record, so a later format can recognise an earlier one. */
  readonly version: typeof STORED_APP_VERSION;
  readonly savedAt: string;
  readonly definition: MapAppDefinition;
}

export const STORED_APP_VERSION = 1;
export const MAX_INTENT_CHARACTERS = 2000;
export const MAX_TITLE_CHARACTERS = 120;
/** An app opens with one to three starters: one, so its chat never opens with nothing to click; three, so they stay a way in. */
export const MIN_STARTERS = 1;
export const MAX_STARTERS = 3;
export const MAX_STARTER_CHARACTERS = 160;
export const DEFAULT_INTENT = "Answer questions about this map's data, and show the answers on the map.";

/** A portal item id: 32 hexadecimal characters. */
const ITEM_ID = /^[0-9a-f]{32}$/i;

export class AppDefinitionError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An https origin with nothing after it, which is what `esriConfig.portalUrl` is given. */
function parsePortal(value: unknown): string {
  if (typeof value !== "string") throw new AppDefinitionError("map.portal is missing.");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppDefinitionError(`map.portal "${value}" is not an address.`);
  }
  if (url.protocol !== "https:") throw new AppDefinitionError(`map.portal "${value}" is not https.`);
  return url.origin + url.pathname.replace(/\/+$/, "");
}

export function parseDefinition(value: unknown): MapAppDefinition {
  if (!isRecord(value)) throw new AppDefinitionError("The definition is not an object.");
  const map = value["map"];
  if (!isRecord(map)) throw new AppDefinitionError("map is missing.");
  const itemId = map["itemId"];
  if (typeof itemId !== "string" || !ITEM_ID.test(itemId)) {
    throw new AppDefinitionError(`map.itemId ${JSON.stringify(itemId)} is not a portal item id (32 hexadecimal characters).`);
  }
  const intent = checkIntent(value["intent"]);
  const guidance = checkGuidance(value["guidance"]);
  const title = value["title"] === undefined ? "" : checkTitle(value["title"]);
  const catalogs = value["catalogs"] === undefined ? [] : checkCatalogs(value["catalogs"]);
  // None named is a map tried by address, or an app saved before every app had one; a list given holds one to three.
  const starters = value["starters"] === undefined ? [] : checkStarters(value["starters"]);
  // Saved before surfaces, and not read: dropping them would be a guess.
  if (value["widgets"] !== undefined) {
    throw new AppDefinitionError("widgets is not read: an app's surfaces are under surfaces, each {key, title, purpose, mode: \"live\", data, ui, watch?, icon?}.");
  }
  const surfaces = value["surfaces"] === undefined ? [] : checkSurfaces(value["surfaces"]);
  const layout = value["layout"] === undefined ? undefined : checkLayout(value["layout"], surfaces);
  return {
    ...(title ? { title } : {}),
    map: { portal: parsePortal(map["portal"]), itemId: itemId.toLowerCase() },
    intent,
    ...(guidance ? { guidance } : {}),
    ...(catalogs.length > 0 ? { catalogs } : {}),
    ...(starters.length > 0 ? { starters } : {}),
    ...(surfaces.length > 0 ? { surfaces } : {}),
    ...(layout ? { layout } : {}),
  };
}

/**
 * Surfaces as they will be saved: each its own key, within the limits. Their
 * shape is checked here; whether their data and Express hold is the map's
 * to say when they open.
 */
export function checkSurfaces(value: unknown): SavedSurface[] {
  if (!Array.isArray(value) || value.length > MAX_SURFACES) throw new AppDefinitionError(`surfaces must be a list of at most ${MAX_SURFACES}.`);
  const surfaces = value.map((surface, index) => checkSavedSurface(surface, `surfaces[${index}]`));
  const repeated = surfaces.find((surface, index) => surfaces.findIndex((other) => other.key === surface.key) !== index);
  if (repeated) throw new AppDefinitionError(`surfaces has the key "${repeated.key}" more than once.`);
  return surfaces;
}

/** One surface as it will be saved; `at` says where it is, in what a refusal says. */
export function checkSavedSurface(value: unknown, at = "surface"): SavedSurface {
  if (!isRecord(value)) throw new AppDefinitionError(`${at} is not a surface.`);
  const { data, ui, mode } = value;
  const key = checkPanelKey(value["key"], at);
  const title = checkPanelTitle(value["title"], at);
  const purpose = checkPurpose(value["purpose"], at);
  if (mode !== "live") throw new AppDefinitionError(`${at}.mode must be "live": a saved surface is made again from its data each time it opens.`);
  const watch = checkWatch(value["watch"], `${at}.watch`);
  const icon = checkIcon(value["icon"], `${at}.icon`);
  // A surface shows what it asks, or the map's layers, which are never asked.
  if (!Array.isArray(data) || data.length < (typeof ui === "string" && bindsLayers(ui) ? 0 : 1) || data.length > MAX_SURFACE_DATA) {
    throw new AppDefinitionError(`${at}.data must be a list of 1 to ${MAX_SURFACE_DATA} queries: a surface shows what it asks, or the map's layers.`);
  }
  const checkedData = data.map((entry, index): SurfaceData => {
    const id = resultId(index + 1);
    if (!isRecord(entry) || entry["id"] !== id) throw new AppDefinitionError(`${at}.data[${index}] must have id "${id}": data is numbered in order.`);
    if (!isRecord(entry["query"])) throw new AppDefinitionError(`${at}.data[${index}].query must be the query's arguments.`);
    // By the result each names: a row's ref, or the group a user chooses of a breakdown (`r1/chosen`).
    const later = handlesOf(entry["query"]).find((handle) => (parseHandle(resultOf(handle))?.n ?? 0) > index);
    if (later) throw new AppDefinitionError(`${at}.data[${index}] names ${later}, which is not an earlier query.`);
    return { id, query: entry["query"] };
  });
  if (typeof ui !== "string" || !ui.trim() || ui.length > MAX_SURFACE_UI) throw new AppDefinitionError(`${at}.ui must be A2UI Express of at most ${MAX_SURFACE_UI} characters.`);
  const unknown = resultsBoundIn(ui).find((id) => (parseHandle(id)?.n ?? Infinity) > checkedData.length);
  if (unknown) throw new AppDefinitionError(`${at}.ui binds ${unknown}, which its data does not make.`);
  return { key, title, purpose, mode: "live", data: checkedData, ui, ...(watch ? { watch } : {}), ...(icon ? { icon } : {}) };
}

// What names a panel and what it watches, checked alike for a surface saved, a surface drafted and a turn's placement;
// `at` says where, in what a refusal says.

export function checkPanelKey(key: unknown, at: string): string {
  if (typeof key !== "string" || !PANEL_KEY.test(key)) {
    throw new AppDefinitionError(`${at}.key ${JSON.stringify(key)} is not a short lowercase slug of letters, digits and hyphens, starting with a letter.`);
  }
  return key;
}

export function checkPanelTitle(title: unknown, at: string): string {
  if (typeof title !== "string" || !title.trim() || title.trim().length > MAX_PANEL_TITLE) throw new AppDefinitionError(`${at}.title must be 1 to ${MAX_PANEL_TITLE} characters.`);
  return title.trim();
}

export function checkPurpose(purpose: unknown, at: string): string {
  if (typeof purpose !== "string" || !purpose.trim() || purpose.trim().length > MAX_SURFACE_PURPOSE) {
    throw new AppDefinitionError(`${at}.purpose must say in one sentence of at most ${MAX_SURFACE_PURPOSE} characters what the surface answers.`);
  }
  return purpose.trim();
}

/** An icon from the Host's set, or undefined when left out; `at` is the field itself. */
export function checkIcon(value: unknown, at: string): SurfaceIcon | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !(SURFACE_ICONS as readonly string[]).includes(value)) {
    throw new AppDefinitionError(`${at} ${JSON.stringify(value)} is not one of the icons: ${SURFACE_ICONS.join(", ")}; or leave it out.`);
  }
  return value as SurfaceIcon;
}

/** What a panel is asked again on, in `WATCH`'s order; undefined for nothing. `at` is the field itself. */
export function checkWatch(value: unknown, at: string): Watch[] | undefined {
  if (value !== undefined && !(Array.isArray(value) && value.every((each) => (WATCH as readonly unknown[]).includes(each)))) {
    throw new AppDefinitionError(`${at} takes some of ${JSON.stringify(WATCH)}, or is left out.`);
  }
  const on = WATCH.filter((each) => Array.isArray(value) && value.includes(each));
  return on.length > 0 ? on : undefined;
}

/**
 * A layout as it will be saved: the map once, each key one of the app's
 * surfaces and in it once, every split of two parts or more whose shares are
 * whole percents adding up to 100; a pane showing one of its own keys,
 * controllers of at least one key, each on a corner of its own, and edge panes
 * of at least one key, one a side, each showing one of its own.
 */
export function checkLayout(value: unknown, surfaces: readonly SavedSurface[]): LayoutNode {
  let maps = 0;
  const seen = new Set<string>();
  const keysAt = (keys: unknown, at: string): string[] => {
    if (!Array.isArray(keys) || keys.length === 0) throw new AppDefinitionError(`${at} must list at least one surface's key.`);
    for (const key of keys) {
      if (typeof key !== "string" || !surfaces.some((surface) => surface.key === key)) {
        throw new AppDefinitionError(`layout names ${JSON.stringify(key)}, which is not one of the app's surfaces.`);
      }
      if (seen.has(key)) throw new AppDefinitionError(`layout names "${key}" more than once.`);
      seen.add(key);
    }
    return keys as string[];
  };
  const controllersAt = (value: unknown, at: string): LayoutController[] => {
    if (!Array.isArray(value) || value.length === 0) throw new AppDefinitionError(`${at} must be a list of {corner, keys}, one a corner.`);
    const corners = new Set<string>();
    return value.map((controller, index) => {
      const where = `${at}[${index}]`;
      if (!isRecord(controller) || Object.keys(controller).some((name) => name !== "corner" && name !== "keys")) throw new AppDefinitionError(`${where} is not {corner, keys}.`);
      const { corner } = controller;
      if (typeof corner !== "string" || !(MAP_CORNERS as readonly string[]).includes(corner)) throw new AppDefinitionError(`${where}.corner must be one of ${MAP_CORNERS.join(", ")}.`);
      if (corners.has(corner)) throw new AppDefinitionError(`${at} has the corner ${corner} more than once.`);
      corners.add(corner);
      return { corner: corner as MapCorner, keys: keysAt(controller["keys"], `${where}.keys`) };
    });
  };
  const edgesAt = (value: unknown, at: string): LayoutEdgePane[] => {
    if (!Array.isArray(value) || value.length === 0) throw new AppDefinitionError(`${at} must be a list of {side, keys, shown, collapsed?}, one a side.`);
    const sides = new Set<string>();
    return value.map((pane, index) => {
      const where = `${at}[${index}]`;
      if (!isRecord(pane) || Object.keys(pane).some((name) => !["side", "keys", "shown", "collapsed"].includes(name))) throw new AppDefinitionError(`${where} is not {side, keys, shown, collapsed?}.`);
      const { side, shown, collapsed } = pane;
      if (typeof side !== "string" || !(EDGE_SIDES as readonly string[]).includes(side)) throw new AppDefinitionError(`${where}.side must be one of ${EDGE_SIDES.join(", ")}.`);
      if (sides.has(side)) throw new AppDefinitionError(`${at} has a sidebar on the ${side} more than once: one sidebar a side.`);
      sides.add(side);
      const keys = keysAt(pane["keys"], `${where}.keys`);
      if (typeof shown !== "string" || !keys.includes(shown)) throw new AppDefinitionError(`${where}.shown must be one of its keys: ${keys.map((key) => `"${key}"`).join(", ")}.`);
      if (collapsed !== undefined && collapsed !== true) throw new AppDefinitionError(`${where}.collapsed must be true, or left out for a sidebar that opens expanded.`);
      return { side: side as EdgeSide, keys, shown, ...(collapsed ? { collapsed: true as const } : {}) };
    });
  };
  const check = (node: unknown, at: string, share: boolean): LayoutNode => {
    if (!isRecord(node)) throw new AppDefinitionError(`${at} is not a map, a tab group, a dock or a split.`);
    const { share: given, ...rest } = node;
    if (share !== (given !== undefined) || (share && !(Number.isInteger(given) && (given as number) > 0 && (given as number) < 100))) {
      throw new AppDefinitionError(share ? `${at}.share must be a whole percent of its split, from 1 to 99.` : `${at} is not in a split, so it has no share.`);
    }
    const shared = share ? { share: given as number } : {};
    const { controllers, edges, ...mapRest } = rest;
    if (mapRest["map"] === true && Object.keys(mapRest).length === 1) {
      maps++;
      return {
        map: true, ...(controllers === undefined ? {} : { controllers: controllersAt(controllers, `${at}.controllers`) }),
        ...(edges === undefined ? {} : { edges: edgesAt(edges, `${at}.edges`) }), ...shared,
      };
    }
    const { pane, ...tabsRest } = rest;
    if (Array.isArray(tabsRest["tabs"]) && Object.keys(tabsRest).length === 1) {
      if (tabsRest["tabs"].length === 0) throw new AppDefinitionError(`${at}.tabs is empty.`);
      const tabs = keysAt(tabsRest["tabs"], `${at}.tabs`);
      if (pane === undefined) return { tabs, ...shared };
      const shown = isRecord(pane) && Object.keys(pane).length === 1 ? pane["shown"] : undefined;
      if (typeof shown !== "string" || !tabs.includes(shown)) {
        throw new AppDefinitionError(`${at}.pane must be {shown}, one of its tabs: ${tabs.map((key) => `"${key}"`).join(", ")}.`);
      }
      return { tabs, pane: { shown }, ...shared };
    }
    const { split, parts } = rest;
    if ((split !== "row" && split !== "column") || !Array.isArray(parts) || Object.keys(rest).length !== 2) {
      throw new AppDefinitionError(`${at} is not a map, a tab group, a dock or a split.`);
    }
    if (parts.length < 2) throw new AppDefinitionError(`${at} splits fewer than two parts.`);
    const checked = parts.map((part, index) => check(part, `${at}.parts[${index}]`, true));
    if (checked.some((part) => "split" in part && part.split === split)) throw new AppDefinitionError(`${at} has a ${split} inside a ${split}.`);
    const total = checked.reduce((sum, part) => sum + part.share!, 0);
    if (total !== 100) throw new AppDefinitionError(`${at}'s shares add up to ${total}, not 100.`);
    return { split, parts: checked, ...shared };
  };
  const layout = check(value, "layout", false);
  if (maps !== 1) throw new AppDefinitionError(`layout must have the map once; it has it ${maps} times.`);
  if (seen.size > MAX_OPEN_SURFACES) throw new AppDefinitionError(`layout: ${tooManyOpen(seen.size)}`);
  const lone = paneOfOne(layout);
  if (lone) throw new AppDefinitionError(`layout has "${lone}" alone in a dock: ${NEW_PANE} Or put an open one with it ({tabWith: "${lone}"}), or leave pane out.`);
  if (!("split" in layout) && !("map" in layout && (layout.controllers || layout.edges))) {
    throw new AppDefinitionError("layout must set out at least one surface: split from the map, in a launcher on it, or in a sidebar.");
  }
  return layout;
}

/** The key alone in a pane, if a pane holds only one. */
function paneOfOne(node: LayoutNode): string | undefined {
  if ("tabs" in node) return node.pane && node.tabs.length < 2 ? node.tabs[0] : undefined;
  return "split" in node ? node.parts.map(paneOfOne).find(Boolean) : undefined;
}

/** Starters as they will be saved: trimmed, non-empty, each once, within the limits. */
export function checkStarters(value: unknown): string[] {
  if (!Array.isArray(value)) throw new AppDefinitionError("starters must be a list of questions.");
  if (value.length < MIN_STARTERS || value.length > MAX_STARTERS) {
    throw new AppDefinitionError(`starters has ${value.length} questions; an app opens with ${MIN_STARTERS} to ${MAX_STARTERS}.`);
  }
  const starters = value.map((starter, index) => {
    if (typeof starter !== "string" || !starter.trim()) throw new AppDefinitionError(`starters[${index}] is not a question.`);
    const text = starter.trim();
    if (text.length > MAX_STARTER_CHARACTERS) {
      throw new AppDefinitionError(`starters[${index}] is ${text.length} characters; at most ${MAX_STARTER_CHARACTERS}.`);
    }
    return text;
  });
  const repeated = starters.filter((text, index) => starters.indexOf(text) !== index);
  if (repeated.length > 0) throw new AppDefinitionError(`starters has ${JSON.stringify(repeated[0])} more than once.`);
  return starters;
}

/** Catalog names as they will be saved: known, each once. */
export function checkCatalogs(value: unknown): AppCatalogName[] {
  if (!Array.isArray(value)) throw new AppDefinitionError("catalogs must be a list of names.");
  const known: readonly string[] = APP_CATALOGS;
  const unknown = value.filter((name) => typeof name !== "string" || !known.includes(name));
  if (unknown.length > 0) {
    throw new AppDefinitionError(`catalogs names ${unknown.map((name) => JSON.stringify(name)).join(", ")}, which there is no catalog for; there are: ${APP_CATALOGS.join(", ")}.`);
  }
  const repeated = value.filter((name, index) => value.indexOf(name) !== index);
  if (repeated.length > 0) throw new AppDefinitionError(`catalogs names ${[...new Set(repeated)].join(", ")} more than once.`);
  return value as AppCatalogName[];
}

/** Absent or empty means no preference. A malformed present value is refused. */
export function checkGuidance(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > MAX_INTENT_CHARACTERS) throw new AppDefinitionError(`guidance must be text of at most ${MAX_INTENT_CHARACTERS} characters.`);
  return value.trim();
}

export function checkIntent(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new AppDefinitionError("intent is missing or empty.");
  const intent = value.trim();
  if (intent.length > MAX_INTENT_CHARACTERS) {
    throw new AppDefinitionError(`intent is ${intent.length} characters; at most ${MAX_INTENT_CHARACTERS}.`);
  }
  return intent;
}

/** A title as it will be saved; empty means untitled. */
export function checkTitle(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_TITLE_CHARACTERS) {
    throw new AppDefinitionError(`title must be text of at most ${MAX_TITLE_CHARACTERS} characters.`);
  }
  return value.trim();
}

/**
 * Why an app cannot open under this sign-in, or null when it can. The sign-in
 * belongs to one portal, and an app records the portal its map is on.
 */
export function portalMismatch(appPortal: string, signedIn: string | null): string | null {
  if (signedIn === null) return `This app's map is on ${appPortal}, and there is no sign-in.`;
  let same = false;
  try {
    same = parsePortal(appPortal).toLowerCase() === parsePortal(signedIn).toLowerCase();
  } catch {
    same = false;
  }
  return same
    ? null
    : `This app's map is on ${appPortal}, and you are signed in to ${signedIn}. Sign out, and sign in to ${appPortal} to open it.`;
}

export function parseStoredApp(value: unknown): StoredApp {
  if (!isRecord(value)) throw new AppDefinitionError("The saved app is not an object.");
  if (value["version"] !== STORED_APP_VERSION) {
    throw new AppDefinitionError(`The saved app has format version ${JSON.stringify(value["version"])}; this page reads version ${STORED_APP_VERSION}.`);
  }
  const id = value["id"];
  if (typeof id !== "string" || !id) throw new AppDefinitionError("The saved app has no id.");
  const savedAt = value["savedAt"];
  if (typeof savedAt !== "string" || Number.isNaN(Date.parse(savedAt))) throw new AppDefinitionError("The saved app has no valid savedAt.");
  return { id, version: STORED_APP_VERSION, savedAt, definition: parseDefinition(value["definition"]) };
}

/**
 * An app bound in the address — `?webmap=<item id>&intent=…&portal=…&title=…&catalogs=a,b` —
 * for trying a map without saving an app. Without a portal, the map is on
 * `portal`, the one signed in to. Null when the address binds nothing.
 */
export function definitionFromAddress(search: string, portal: string): MapAppDefinition | null {
  const params = new URLSearchParams(search);
  const itemId = params.get("webmap");
  if (itemId === null) return null;
  return parseDefinition({
    map: { portal: params.get("portal") ?? portal, itemId },
    intent: params.get("intent") ?? DEFAULT_INTENT,
    ...(params.get("title") ? { title: params.get("title") } : {}),
    ...(params.get("catalogs") ? { catalogs: params.get("catalogs")!.split(",").map((name) => name.trim()) } : {}),
  });
}
