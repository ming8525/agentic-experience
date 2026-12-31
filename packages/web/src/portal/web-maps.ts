/**
 * The signed-in user's web maps, to choose from, and any by id, to say which map something is on.
 *
 * Two portal REST calls: who the token belongs to, then their web maps, newest
 * first; by id, the second alone. The token travels the way the model transport sends it — in the
 * `X-Esri-Authorization` header — and never in a URL, where it would land in
 * history, logs and referrers. A thumbnail is fetched the same way and drawn
 * from the image it returned (`fetchThumbnail`), never from its portal address,
 * as an `<img>` cannot send a header and a private item's would need the token
 * in its URL.
 */

import { normalizePortal } from "../auth/portal.js";

export interface WebMapSummary {
  readonly id: string;
  readonly title: string;
  readonly owner: string;
  /** Epoch milliseconds. */
  readonly modified: number;
  /** "private", "shared", "org" or "public". The web map uses the sign-in; its layer services are loaded anonymously. */
  readonly access: string;
  /** The item's thumbnail, as the portal names it under the item's `info/`: e.g. `thumbnail/map.png`. */
  readonly thumbnail?: string;
}

export interface WebMapSearch {
  readonly portal: string;
  readonly token: string;
  readonly keyword?: string;
  readonly num?: number;
  readonly fetch?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
}

export const WEB_MAP_SEARCH_LIMIT = 20;

export class PortalSearchError extends Error {}

/** A phrase for the portal's search syntax: quoted, with quotes and backslashes escaped. */
export function searchPhrase(text: string): string {
  return `"${text.replace(/[\\"]/g, (match) => `\\${match}`)}"`;
}

export function webMapQuery(owner: string, keyword?: string): string {
  const base = `type:${searchPhrase("Web Map")} AND owner:${searchPhrase(owner)}`;
  return keyword?.trim() ? `${base} AND ${searchPhrase(keyword.trim())}` : base;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** One portal request, the token in its header; a redirect is refused, so the header never follows one elsewhere. */
async function request(search: Pick<WebMapSearch, "token" | "fetch" | "signal">, url: URL, what: string): Promise<Response> {
  const fetch = search.fetch ?? globalThis.fetch.bind(globalThis);
  let response: Response;
  try {
    response = await fetch(url.href, {
      headers: { "X-Esri-Authorization": `Bearer ${search.token}` },
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      ...(search.signal ? { signal: search.signal } : {}),
    });
  } catch (error) {
    if (search.signal?.aborted) throw error;
    throw new PortalSearchError(`The portal could not be reached for ${what}.`);
  }
  if (!response.ok) throw new PortalSearchError(`The portal answered ${what} with HTTP ${response.status}.`);
  return response;
}

async function call(search: WebMapSearch, url: URL, what: string): Promise<Record<string, unknown>> {
  const response = await request(search, url, what);
  let body: Record<string, unknown> | null;
  try {
    body = record(await response.json());
  } catch {
    body = null;
  }
  if (!body) throw new PortalSearchError(`The portal's answer to ${what} was not JSON.`);
  // Portal REST reports most failures as HTTP 200 with an error envelope.
  const error = record(body["error"]);
  if (error) {
    const message = typeof error["message"] === "string" ? error["message"].slice(0, 200) : "no message";
    throw new PortalSearchError(`The portal refused ${what}: ${message}${typeof error["code"] === "number" ? ` (${error["code"]})` : ""}.`);
  }
  return body;
}

export async function searchMyWebMaps(search: WebMapSearch): Promise<WebMapSummary[]> {
  const portal = normalizePortal(search.portal);
  if (!portal) throw new PortalSearchError(`"${search.portal}" is not a portal address.`);

  const self = new URL(`${portal.rest}/community/self`);
  self.search = new URLSearchParams({ f: "json" }).toString();
  const user = await call(search, self, "who is signed in");
  const username = user["username"];
  if (typeof username !== "string" || !username) throw new PortalSearchError("The portal did not say who is signed in.");

  return await found(search, portal.rest, webMapQuery(username, search.keyword), search.num ?? WEB_MAP_SEARCH_LIMIT, username);
}

const MAX_ASKED = 100;

/** The web maps with these ids, whoever's, that the sign-in may see: one gone or not shared with it is not among them. */
export async function webMapsById(search: Omit<WebMapSearch, "keyword" | "num">, ids: readonly string[]): Promise<WebMapSummary[]> {
  const portal = normalizePortal(search.portal);
  if (!portal) throw new PortalSearchError(`"${search.portal}" is not a portal address.`);
  const asked = [...new Set(ids)].filter((id) => /^[0-9a-f]{32}$/i.test(id)).slice(0, MAX_ASKED);
  if (asked.length === 0) return [];
  return await found(search, portal.rest, asked.map((id) => `id:${id}`).join(" OR "), asked.length, "");
}

async function found(search: WebMapSearch, rest: string, q: string, num: number, owner: string): Promise<WebMapSummary[]> {
  const url = new URL(`${rest}/search`);
  url.search = new URLSearchParams({ f: "json", q, sortField: "modified", sortOrder: "desc", num: String(Math.min(num, MAX_ASKED)) }).toString();
  const answer = await call(search, url, "the web map search");
  const results = Array.isArray(answer["results"]) ? answer["results"] : [];
  return results.flatMap((entry): WebMapSummary[] => {
    const item = record(entry);
    if (!item || typeof item["id"] !== "string" || !/^[0-9a-f]{32}$/i.test(item["id"])) return [];
    return [{
      id: item["id"],
      title: typeof item["title"] === "string" ? item["title"] : item["id"],
      owner: typeof item["owner"] === "string" ? item["owner"] : owner,
      modified: typeof item["modified"] === "number" ? item["modified"] : 0,
      access: typeof item["access"] === "string" ? item["access"] : "unknown",
      ...(typeof item["thumbnail"] === "string" && THUMBNAIL.test(item["thumbnail"]) ? { thumbnail: item["thumbnail"] } : {}),
    }];
  });
}

/** A thumbnail's name under the item's `info/`: one file in `thumbnail/`, nothing that climbs out or adds a query. */
const THUMBNAIL = /^thumbnail\/[\w.\- ]+$/;

export interface ThumbnailRequest extends Pick<WebMapSearch, "portal" | "token" | "fetch" | "signal"> {
  readonly map: ThumbnailOf;
}

/** The map a thumbnail is of; without `modified`, or with 0, when it was modified is not known. */
export type ThumbnailOf = Pick<WebMapSummary, "id"> & Partial<Pick<WebMapSummary, "thumbnail" | "modified">>;

/**
 * A web map's thumbnail as an image, fetched with the token in its header, for an object URL to draw; null if it has none.
 * Asked for as of the item's `modified` (`v`): the portal redirects a public item's to that address from any other, and a redirect is refused.
 */
export async function fetchThumbnail(thumbnail: ThumbnailRequest): Promise<Blob | null> {
  const { map } = thumbnail;
  if (!map.thumbnail || !THUMBNAIL.test(map.thumbnail) || !/^[0-9a-f]{32}$/i.test(map.id)) return null;
  const portal = normalizePortal(thumbnail.portal);
  if (!portal) throw new PortalSearchError(`"${thumbnail.portal}" is not a portal address.`);
  const url = new URL(`${portal.rest}/content/items/${map.id}/info/${map.thumbnail.split("/").map(encodeURIComponent).join("/")}`);
  if (map.modified) url.searchParams.set("v", String(map.modified));
  const response = await request(thumbnail, url, "a thumbnail");
  const image = await response.blob();
  // Portal REST reports a refusal as JSON with HTTP 200; only an image is drawn.
  return image.type.startsWith("image/") ? image : null;
}
