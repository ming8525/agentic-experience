/**
 * The signed-in user's web maps, for the builder's map picker.
 *
 * Two portal REST calls: who the token belongs to, then their web maps, newest
 * first. The token travels the way the model transport sends it — in the
 * `X-Esri-Authorization` header — and never in a URL, where it would land in
 * history, logs and referrers. Thumbnails are left out for the same reason: a
 * private item's thumbnail is only reachable with the token in its URL.
 */

import { normalizePortal } from "../auth/portal.js";

export interface WebMapSummary {
  readonly id: string;
  readonly title: string;
  readonly owner: string;
  /** Epoch milliseconds. */
  readonly modified: number;
  /** "private", "shared", "org" or "public". The main map loads without the sign-in, so only public maps are sure to open. */
  readonly access: string;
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

async function call(search: WebMapSearch, url: URL, what: string): Promise<Record<string, unknown>> {
  const fetch = search.fetch ?? globalThis.fetch.bind(globalThis);
  let response: Response;
  try {
    response = await fetch(url.href, {
      headers: { "X-Esri-Authorization": `Bearer ${search.token}` },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      ...(search.signal ? { signal: search.signal } : {}),
    });
  } catch (error) {
    if (search.signal?.aborted) throw error;
    throw new PortalSearchError(`The portal could not be reached for ${what}.`);
  }
  if (!response.ok) throw new PortalSearchError(`The portal answered ${what} with HTTP ${response.status}.`);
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

  const url = new URL(`${portal.rest}/search`);
  url.search = new URLSearchParams({
    f: "json",
    q: webMapQuery(username, search.keyword),
    sortField: "modified",
    sortOrder: "desc",
    num: String(Math.min(search.num ?? WEB_MAP_SEARCH_LIMIT, 100)),
  }).toString();
  const found = await call(search, url, "the web map search");
  const results = Array.isArray(found["results"]) ? found["results"] : [];
  return results.flatMap((entry): WebMapSummary[] => {
    const item = record(entry);
    if (!item || typeof item["id"] !== "string" || !/^[0-9a-f]{32}$/i.test(item["id"])) return [];
    return [{
      id: item["id"],
      title: typeof item["title"] === "string" ? item["title"] : item["id"],
      owner: typeof item["owner"] === "string" ? item["owner"] : username,
      modified: typeof item["modified"] === "number" ? item["modified"] : 0,
      access: typeof item["access"] === "string" ? item["access"] : "unknown",
    }];
  });
}
