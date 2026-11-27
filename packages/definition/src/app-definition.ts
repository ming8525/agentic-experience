/**
 * What an app is: a web map, what the app is for, which catalogs its answers
 * may draw with beyond the ones every map app has, the questions it opens
 * with, and its widgets — what it can show without generating — with the ones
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
import { handlesOf, parseHandle, resultId, resultsBoundIn } from "@agentic-workspace/map/results.js";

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
  /** What the app can show without generating: each made again from its queries, with no model, when it opens. */
  readonly widgets?: readonly Widget[];
  /** Where the widgets the app opens with sit around its map, as the author arranged them; one not in it opens only when asked. */
  readonly layout?: LayoutNode;
}

/**
 * A workspace's arrangement, ours rather than a layout library's: the map once,
 * widgets by key in tab groups (the first tab shown), and splits between them,
 * each part with its share of the split in percent. The root is a split, since
 * the map is always there and a layout without a widget is no layout.
 */
export type LayoutNode = LayoutMap | LayoutTabs | LayoutSplit;
export interface LayoutMap { readonly map: true; readonly share?: number }
export interface LayoutTabs { readonly tabs: readonly string[]; readonly share?: number }
/** Parts side by side (`row`) or one above another (`column`); a part is never split the same way as its parent. */
export interface LayoutSplit { readonly split: "row" | "column"; readonly parts: readonly LayoutNode[]; readonly share?: number }

/**
 * A widget: how to make a surface, never what it showed — its queries and its
 * Express, needing nothing outside itself. Its queries are numbered r1…rn in
 * the order they run, so that running them in order mints the same ids; one
 * may name an earlier one by its `base` or `spatial.result`, and the Express
 * binds them. Whether a query or the surface still holds is checked each time
 * it opens, against the map as it is then, by the checks a turn's own are held to.
 */
export interface Widget {
  /** What it is for, as a short slug; the key of its panel when it is open. */
  readonly key: string;
  /** Its panel's tab. */
  readonly title: string;
  /** What it answers, in a sentence: how the app's assistant and its users choose it. */
  readonly purpose: string;
  readonly queries: readonly WidgetQuery[];
  /** The surface in A2UI Express, as the model sent it: what the Host adds is added again each time. */
  readonly ui: string;
  /** Asked again when its layers' filters change, or the view. */
  readonly follows?: readonly RefreshOn[];
}

export interface WidgetQuery {
  readonly id: string;
  /** What `queryFeatures` was called with. */
  readonly args: Readonly<Record<string, unknown>>;
}

/** What a panel may be asked again on: its layers' filters, the map's view. */
export type RefreshOn = "filter" | "view";
export const REFRESH_ON: readonly RefreshOn[] = ["filter", "view"];
/** A panel's key: what it is for, as a short slug. */
export const PANEL_KEY = /^[a-z][a-z0-9-]{0,31}$/;
export const MAX_PANEL_TITLE = 60;
export const MAX_WIDGETS = 12;
export const MAX_WIDGET_QUERIES = 8;
export const MAX_WIDGET_PURPOSE = 240;
export const MAX_WIDGET_UI = 16000;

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
export const MAX_STARTERS = 4;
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
  const starters = value["starters"] === undefined ? [] : checkStarters(value["starters"]);
  const widgets = value["widgets"] === undefined ? [] : checkWidgets(value["widgets"]);
  const layout = value["layout"] === undefined ? undefined : checkLayout(value["layout"], widgets);
  return {
    ...(title ? { title } : {}),
    map: { portal: parsePortal(map["portal"]), itemId: itemId.toLowerCase() },
    intent,
    ...(guidance ? { guidance } : {}),
    ...(catalogs.length > 0 ? { catalogs } : {}),
    ...(starters.length > 0 ? { starters } : {}),
    ...(widgets.length > 0 ? { widgets } : {}),
    ...(layout ? { layout } : {}),
  };
}

/**
 * Widgets as they will be saved: each its own key, within the limits. Their
 * shape is checked here; whether their queries and surfaces hold is the map's
 * to say when they open.
 */
export function checkWidgets(value: unknown): Widget[] {
  if (!Array.isArray(value) || value.length > MAX_WIDGETS) throw new AppDefinitionError(`widgets must be a list of at most ${MAX_WIDGETS}.`);
  const widgets = value.map((widget, index) => checkWidget(widget, `widgets[${index}]`));
  const repeated = widgets.find((widget, index) => widgets.findIndex((other) => other.key === widget.key) !== index);
  if (repeated) throw new AppDefinitionError(`widgets has the key "${repeated.key}" more than once.`);
  return widgets;
}

/** One widget as it will be saved; `at` says where it is, in what a refusal says. */
export function checkWidget(value: unknown, at = "widget"): Widget {
  if (!isRecord(value)) throw new AppDefinitionError(`${at} is not a widget.`);
  const { queries, ui } = value;
  const key = checkPanelKey(value["key"], at);
  const title = checkPanelTitle(value["title"], at);
  const purpose = checkPurpose(value["purpose"], at);
  const follows = checkRefreshOn(value["follows"], `${at}.follows`);
  if (!Array.isArray(queries) || queries.length === 0 || queries.length > MAX_WIDGET_QUERIES) {
    throw new AppDefinitionError(`${at}.queries must be a list of 1 to ${MAX_WIDGET_QUERIES} queries: a widget shows what it asks.`);
  }
  const checkedQueries = queries.map((query, index): WidgetQuery => {
    const id = resultId(index + 1);
    if (!isRecord(query) || query["id"] !== id) throw new AppDefinitionError(`${at}.queries[${index}] must have id "${id}": queries are numbered in order.`);
    if (!isRecord(query["args"])) throw new AppDefinitionError(`${at}.queries[${index}].args must be the query's arguments.`);
    const later = handlesOf(query["args"]).find((handle) => (parseHandle(handle)?.n ?? 0) > index);
    if (later) throw new AppDefinitionError(`${at}.queries[${index}] names ${later}, which is not an earlier query.`);
    return { id, args: query["args"] };
  });
  if (typeof ui !== "string" || !ui.trim() || ui.length > MAX_WIDGET_UI) throw new AppDefinitionError(`${at}.ui must be A2UI Express of at most ${MAX_WIDGET_UI} characters.`);
  const unknown = resultsBoundIn(ui).find((id) => (parseHandle(id)?.n ?? Infinity) > checkedQueries.length);
  if (unknown) throw new AppDefinitionError(`${at}.ui binds ${unknown}, which its queries do not make.`);
  return { key, title, purpose, queries: checkedQueries, ui, ...(follows ? { follows } : {}) };
}

// What names a panel and what it follows, checked alike for a widget saved, a widget drafted and a turn's placement;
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
  if (typeof purpose !== "string" || !purpose.trim() || purpose.trim().length > MAX_WIDGET_PURPOSE) {
    throw new AppDefinitionError(`${at}.purpose must say in one sentence of at most ${MAX_WIDGET_PURPOSE} characters what the widget answers.`);
  }
  return purpose.trim();
}

/** What a panel is asked again on, in `REFRESH_ON`'s order; undefined for nothing. `at` is the field itself. */
export function checkRefreshOn(value: unknown, at: string): RefreshOn[] | undefined {
  if (value !== undefined && !(Array.isArray(value) && value.every((each) => (REFRESH_ON as readonly unknown[]).includes(each)))) {
    throw new AppDefinitionError(`${at} takes some of ${JSON.stringify(REFRESH_ON)}, or is left out.`);
  }
  const on = REFRESH_ON.filter((each) => Array.isArray(value) && value.includes(each));
  return on.length > 0 ? on : undefined;
}

/**
 * A layout as it will be saved: the map once, each key one of the app's
 * widgets and in it once, every split of two parts or more whose shares are
 * whole percents adding up to 100.
 */
export function checkLayout(value: unknown, widgets: readonly Widget[]): LayoutNode {
  let maps = 0;
  const seen = new Set<string>();
  const check = (node: unknown, at: string, share: boolean): LayoutNode => {
    if (!isRecord(node)) throw new AppDefinitionError(`${at} is not a map, a tab group or a split.`);
    const { share: given, ...rest } = node;
    if (share !== (given !== undefined) || (share && !(Number.isInteger(given) && (given as number) > 0 && (given as number) < 100))) {
      throw new AppDefinitionError(share ? `${at}.share must be a whole percent of its split, from 1 to 99.` : `${at} is not in a split, so it has no share.`);
    }
    const shared = share ? { share: given as number } : {};
    if (rest["map"] === true && Object.keys(rest).length === 1) {
      maps++;
      return { map: true, ...shared };
    }
    if (Array.isArray(rest["tabs"]) && Object.keys(rest).length === 1) {
      const tabs = rest["tabs"];
      if (tabs.length === 0) throw new AppDefinitionError(`${at}.tabs is empty.`);
      for (const key of tabs) {
        if (typeof key !== "string" || !widgets.some((widget) => widget.key === key)) {
          throw new AppDefinitionError(`layout names ${JSON.stringify(key)}, which is not one of the app's widgets.`);
        }
        if (seen.has(key)) throw new AppDefinitionError(`layout names "${key}" more than once.`);
        seen.add(key);
      }
      return { tabs: tabs as string[], ...shared };
    }
    const { split, parts } = rest;
    if ((split !== "row" && split !== "column") || !Array.isArray(parts) || Object.keys(rest).length !== 2) {
      throw new AppDefinitionError(`${at} is not a map, a tab group or a split.`);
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
  if (!("split" in layout)) throw new AppDefinitionError("layout must split the map from at least one widget.");
  return layout;
}

/** Starters as they will be saved: trimmed, non-empty, each once, within the limits. */
export function checkStarters(value: unknown): string[] {
  if (!Array.isArray(value)) throw new AppDefinitionError("starters must be a list of questions.");
  if (value.length > MAX_STARTERS) throw new AppDefinitionError(`starters has ${value.length} questions; at most ${MAX_STARTERS}.`);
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
