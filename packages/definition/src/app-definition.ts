/**
 * What an app is: a web map, what the app is for, which catalogs its answers
 * may draw with beyond the ones every map app has, and the questions it opens
 * with.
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

export interface MapAppDefinition {
  readonly title?: string;
  readonly map: WebMapBinding;
  /** What the app is for, addressed to the model; it goes into the system prompt. */
  readonly intent: string;
  /** An optional lasting answer preference, separate from the app’s purpose. */
  readonly guidance?: string;
  /** Catalogs added to what every answer may use, by name; absent means none. */
  readonly catalogs?: readonly AppCatalogName[];
  /**
   * Questions a user might ask first, shown when the app opens; clicking one
   * asks it. Written for the user, in the app's language.
   */
  readonly starters?: readonly string[];
}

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
  return {
    ...(title ? { title } : {}),
    map: { portal: parsePortal(map["portal"]), itemId: itemId.toLowerCase() },
    intent,
    ...(guidance ? { guidance } : {}),
    ...(catalogs.length > 0 ? { catalogs } : {}),
    ...(starters.length > 0 ? { starters } : {}),
  };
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
