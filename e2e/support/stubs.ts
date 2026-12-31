/**
 * Everything the app reaches outside its own origin, answered in the test.
 *
 * - The sign-in: a syntactically valid credential is put where a reload finds
 *   one, the tab's sessionStorage. Its token is a made-up string; nothing here
 *   ever holds a real one.
 * - The model: `POST {baseURL}/responses` is answered from a script, in the
 *   Responses wire format the transport validates, and every request is kept
 *   for the test to read.
 * - The maps: the portal's items and data (two web maps), each layer's
 *   `?f=json` and `/query` are answered from `fixtures/map.ts`; every query
 *   is kept. The layers' server is the portal's own, as `rest/info` says.
 * - The author's web maps, for the map modal: who is signed in, both maps
 *   newest first, and the first's thumbnail, given only with the token as
 *   `X-Esri-Authorization` (`THUMBNAIL_URL`) and, as the portal does, only as
 *   of the item's `modified`, redirected there otherwise; the other's is
 *   redirected off the portal (`THUMBNAIL_ELSEWHERE`).
 * - The portal's geocoder: `findAddressCandidates` answers one landmark;
 *   every request is kept, and nothing else of the geocoder is answered.
 * - The ArcGIS SDK's assets (workers, wasm, the map components' strings),
 *   which it loads from its CDN, are served from the installed packages.
 *
 * Anything else outside the origin is aborted, so a test cannot pass by
 * reaching the network.
 */

import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page, Route } from "@playwright/test";

import {
  FEATURES, GEOCODED, GEOCODER_URL, ITEM, ITEM_DATA, ITEM_ID, LAYER, LAYER_URL, OTHER_ITEM, OTHER_ITEM_DATA, OTHER_ITEM_ID, OTHER_LAYER, OTHER_LAYER_URL,
  PORTAL, PORTAL_SELF, type Feature, type LayerJSON,
} from "../fixtures/map.js";

/** The key and shape `packages/web/src/auth/pkce-session.ts` reads back. */
export const CREDENTIAL_KEY = "agentic-workspace/arcgis-credential";
export const STUB_TOKEN = "e2e-stub-token-not-a-credential";
export const MODEL = "gpt-6-sol";
export const CLIENT_ID = "e2eClientId";
export const MODEL_URL = "https://aimodelsdev.arcgis.com/gpt-6-sol/openai/v1/responses";

/** The page's origin, with credentials allowed: the SDK sends cookies to ArcGIS hosts. */
const CORS = { "access-control-allow-origin": "http://127.0.0.1:5186", "access-control-allow-credentials": "true" };
const PREFLIGHT = {
  ...CORS,
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, x-esri-authorization, authorization",
  "access-control-max-age": "600",
};

/**
 * A credential that is there when the page first loads, once per tab: a
 * reload then finds whatever the app itself left in storage, not a new seed.
 */
export async function seedCredential(page: Page, refreshToken?: string): Promise<void> {
  await page.addInitScript(({ key, token, portal, clientId, model, refreshToken }) => {
    if (sessionStorage.getItem("e2e/seeded")) return;
    sessionStorage.setItem("e2e/seeded", "1");
    sessionStorage.setItem(key, JSON.stringify({ portal, clientId, username: "stub_user", model, accessToken: token, expiresAt: Date.now() + 3_600_000, ...(refreshToken ? { refreshToken } : {}) }));
  }, { key: CREDENTIAL_KEY, token: STUB_TOKEN, portal: PORTAL, clientId: CLIENT_ID, model: MODEL, refreshToken });
}

/** One model response: a tool call, or the final sentence. */
export type Step =
  | { readonly call: string; readonly args: Record<string, unknown> }
  | { readonly say: string };

export interface ModelRequest {
  /** Which model's endpoint it went to. */
  readonly url: string;
  readonly body: {
    readonly input: readonly Record<string, unknown>[];
    readonly tools?: readonly { name: string }[];
    readonly [key: string]: unknown;
  };
  readonly headers: Record<string, string>;
}

export interface StubOptions {
  /** Item and data refuse requests without the current Portal header. */
  readonly privateMap?: boolean;
  /** Layers and their queries refuse requests without the token as `X-Esri-Authorization`. */
  readonly privateLayers?: boolean;
  /** The model's responses, in order. A request past the end is answered 500. */
  readonly model?: readonly Step[];
  /** Changes the layer's `?f=json`, e.g. to take a capability away. */
  readonly layer?: (layer: LayerJSON) => unknown;
  /** Rows for a statistics query, from its parameters. */
  readonly statistics?: (params: URLSearchParams) => readonly Record<string, unknown>[];
  /** A definition expression the web map gives its layer. */
  readonly scope?: string;
  /** The web map's pop-up for its layer. */
  readonly popupInfo?: unknown;
  /** How long the model takes to answer, so a running turn can be seen. */
  readonly modelDelayMs?: number;
  /** Files attached to the layer's features, by object id: the layer then holds attachments, and each is a small PNG. */
  readonly attachments?: Readonly<Record<number, readonly { readonly id: number; readonly name: string; readonly contentType: string }[]>>;
}

export interface Stubs {
  /** Outgoing HTTPS requests, including redirects: only synthetic credentials in this tier. */
  readonly requests: { readonly url: string; readonly method: string; readonly headers: Record<string, string> }[];
  /** Every request to the model, in order. */
  readonly modelRequests: ModelRequest[];
  /** Every `/query` to the layer, as its parameters, in order. */
  readonly queries: URLSearchParams[];
  /** Every request to the geocoder, as its parameters, in order. */
  readonly geocodes: URLSearchParams[];
  /** Hosts asked for that nothing here answers. */
  readonly aborted: string[];
}

/** Where an installed package keeps its assets, and the CDN address the SDK asks them at. */
async function installedAssets(from: string, name: string, assets: string): Promise<{ dir: string; prefix: string }> {
  const root = await realpath(fileURLToPath(new URL(`${from}/node_modules/@arcgis/${name}`, import.meta.url)));
  const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { version: string };
  return { dir: path.join(root, assets), prefix: `https://js.arcgis.com/${version}/${name === "core" ? "@arcgis/core" : name}/assets/` };
}

/** The SDK's assets and its map components' (their strings), each served from its package. */
function sdkAssets(): Promise<{ dir: string; prefix: string }[]> {
  return Promise.all([
    installedAssets("../../apps/app", "core", "assets"),
    installedAssets("../../packages/map", "map-components", "dist/cdn/assets"),
  ]);
}

/** The first map's thumbnail, as the portal serves it. */
export const THUMBNAIL_URL = `${PORTAL}/sharing/rest/content/items/${ITEM_ID}/info/thumbnail/map.png`;
/** When the first map was modified, which its thumbnail is asked with. */
export const THUMBNAIL_MODIFIED = Date.UTC(2026, 10, 20);
/** Where the other map's thumbnail is redirected, which nothing may ask. */
export const THUMBNAIL_ELSEWHERE = "https://outside.example/thumbnail/other.png";
/** A 1×1 PNG. */
const THUMBNAIL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** The REST root of the layers' server. */
const LAYER_SERVER = LAYER_URL.slice(0, LAYER_URL.indexOf("/services/"));

const TYPES: Record<string, string> = { ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };

function json(route: Route, body: unknown): Promise<void> {
  return route.fulfill({ status: 200, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(body) });
}

function paramsOf(url: URL, postData: string | null): URLSearchParams {
  const params = new URLSearchParams(url.search);
  if (postData) for (const [key, value] of new URLSearchParams(postData)) params.append(key, value);
  return params;
}

function objectIdsOf(params: URLSearchParams): number[] | null {
  const ids = params.get("objectIds");
  return ids ? ids.split(",").map(Number) : null;
}

function answerQuery(params: URLSearchParams, options: StubOptions): unknown {
  // A capped feature result is located by a WHERE on exactly its retained object IDs.
  const kept = /^FID IN \(([\d, ]+)\)$/.exec(params.get("where") ?? "");
  // A query on a selection that holds nothing matches nothing.
  const ids = params.get("where") === "1=0" ? [] : objectIdsOf(params) ?? (kept ? kept[1]!.split(",").map(Number) : null);
  const rows: readonly Feature[] = ids ? FEATURES.filter((feature) => ids.includes(feature.attributes["FID"] as number)) : FEATURES;
  // Asked with returnCountOnly too: the extent is what decides.
  if (params.get("returnExtentOnly") === "true") {
    const xs = rows.map((row) => row.geometry.x), ys = rows.map((row) => row.geometry.y);
    return {
      count: rows.length,
      extent: rows.length === 0 ? null : {
        xmin: Math.min(...xs), ymin: Math.min(...ys), xmax: Math.max(...xs), ymax: Math.max(...ys),
        spatialReference: { wkid: 102100, latestWkid: 3857 },
      },
    };
  }
  if (params.get("returnCountOnly") === "true") return { count: rows.length };
  if (params.get("returnIdsOnly") === "true") return { objectIdFieldName: "FID", objectIds: rows.map((row) => row.attributes["FID"]) };
  if (params.get("outStatistics")) {
    return { features: (options.statistics?.(params) ?? []).map((attributes) => ({ attributes })) };
  }
  const offset = Number(params.get("resultOffset") ?? 0);
  const count = Number(params.get("resultRecordCount") ?? rows.length);
  const outFields = (params.get("outFields") ?? "*").split(",").map((entry) => entry.trim());
  const geometry = params.get("returnGeometry") !== "false";
  return {
    objectIdFieldName: "FID",
    geometryType: "esriGeometryPoint",
    spatialReference: { wkid: 102100, latestWkid: 3857 },
    fields: LAYER.fields,
    exceededTransferLimit: false,
    features: rows.slice(offset, offset + count).map((row) => {
      const attributes: Record<string, unknown> = {};
      for (const field of outFields) {
        if (field === "*") Object.assign(attributes, row.attributes);
        // Named after its last AS: the expression may hold its own, as a CAST(… AS FLOAT) does.
        else if (/\s+AS\s+/i.test(field)) attributes[field.split(/\s+AS\s+/i).at(-1)!] = (row.attributes["FID"] as number) / 10;
        else if (field in row.attributes) attributes[field] = row.attributes[field];
      }
      return geometry ? { attributes, geometry: row.geometry } : { attributes };
    }),
  };
}

function responseFor(step: Step, n: number): unknown {
  // Every response carries a reasoning item, as the service's do: the app must not replay it.
  const reasoning = { type: "reasoning", id: `rs_${n}`, summary: [{ type: "summary_text", text: "stub" }] };
  const item = "call" in step
    ? { type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: step.call, arguments: JSON.stringify(step.args), status: "completed" }
    : { type: "message", id: `msg_${n}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: step.say, annotations: [] }] };
  return { object: "response", id: `resp_${n}`, model: MODEL, status: "completed", error: null, incomplete_details: null, output: [reasoning, item] };
}

/** Installs every stub on the page's context. Call before the first navigation. */
export async function stub(page: Page, options: StubOptions = {}): Promise<Stubs> {
  const assets = await sdkAssets();
  const script = [...(options.model ?? [])];
  const stubs: Stubs = { requests: [], modelRequests: [], queries: [], geocodes: [], aborted: [] };
  page.context().on("request", (request) => {
    if (request.url().startsWith("https://")) stubs.requests.push({ url: request.url(), method: request.method(), headers: request.headers() });
  });
  const portal = `${PORTAL}/sharing/rest`;

  await page.context().route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const address = `${url.origin}${url.pathname}`;
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: PREFLIGHT });

    const served = assets.find((each) => request.url().startsWith(each.prefix));
    if (served) {
      const file = path.join(served.dir, decodeURIComponent(url.pathname.slice(new URL(served.prefix).pathname.length)));
      if (!file.startsWith(served.dir)) return route.abort();
      try {
        return await route.fulfill({ status: 200, headers: { ...CORS, "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }, body: await readFile(file) });
      } catch {
        return route.fulfill({ status: 404, headers: CORS });
      }
    }

    // Every model profile's endpoint; the default's is MODEL_URL.
    if (/^https:\/\/aimodelsdev\.arcgis\.com\/[^/]+\/openai\/v1\/responses$/.test(address)) {
      stubs.modelRequests.push({ url: address, body: request.postDataJSON(), headers: request.headers() });
      const step = script.shift();
      if (!step) return route.fulfill({ status: 500, headers: CORS });
      const index = stubs.modelRequests.length;
      if (options.modelDelayMs) await new Promise((resolve) => setTimeout(resolve, options.modelDelayMs));
      return json(route, responseFor(step, index));
    }

    if (address === `${portal}/portals/self`) return json(route, PORTAL_SELF);
    if (address === `${portal}/community/self`) return json(route, { username: ITEM.owner });
    if (address === `${portal}/search`) {
      return json(route, { results: [
        { ...ITEM, modified: THUMBNAIL_MODIFIED, thumbnail: "thumbnail/map.png" },
        { ...OTHER_ITEM, modified: Date.UTC(2026, 9, 2), access: "private", thumbnail: "thumbnail/other.png" },
      ] });
    }
    if (address === `${portal}/content/items/${OTHER_ITEM.id}/info/thumbnail/other.png`) return route.fulfill({ status: 302, headers: { ...CORS, location: THUMBNAIL_ELSEWHERE } });
    if (address === THUMBNAIL_URL) {
      if (url.searchParams.get("v") !== String(THUMBNAIL_MODIFIED)) return route.fulfill({ status: 302, headers: { ...CORS, location: `${THUMBNAIL_URL}?v=${THUMBNAIL_MODIFIED}` } });
      return request.headers()["x-esri-authorization"] === `Bearer ${STUB_TOKEN}`
        ? route.fulfill({ status: 200, headers: { ...CORS, "content-type": "image/png" }, body: THUMBNAIL })
        : json(route, { error: { code: 403, message: "You do not have permissions to access this resource or perform this operation." } });
    }
    if (options.privateMap && address.startsWith(`${portal}/content/items/`) && request.headers()["authorization"] !== `Bearer ${STUB_TOKEN}`) {
      return json(route, { error: { code: 499, message: "A Portal credential is required." } });
    }
    if (address === `${portal}/content/items/${ITEM_ID}`) return json(route, { ...ITEM, ...(options.privateMap ? { access: "private" } : {}) });
    if (address === `${portal}/content/items/${ITEM_ID}/data`) {
      return json(route, { ...ITEM_DATA, operationalLayers: ITEM_DATA.operationalLayers.map((layer) => ({
        ...layer,
        ...(options.scope ? { layerDefinition: { definitionExpression: options.scope } } : {}),
        ...(options.popupInfo ? { popupInfo: options.popupInfo } : {}),
      })) });
    }
    if (address === `${LAYER_SERVER}/info`) return json(route, { currentVersion: 12, owningSystemUrl: PORTAL });
    if (options.privateLayers && (address.startsWith(LAYER_URL) || address.startsWith(OTHER_LAYER_URL))
      && request.headers()["x-esri-authorization"] !== `Bearer ${STUB_TOKEN}`) {
      return json(route, { error: { code: 499, message: "Token Required" } });
    }
    if (address === LAYER_URL) {
      const layer = options.attachments ? { ...structuredClone(LAYER), hasAttachments: true } : structuredClone(LAYER);
      return json(route, options.layer ? options.layer(layer) : layer);
    }
    const attachments = options.attachments ?? {};
    if (address === `${LAYER_URL}/queryAttachments`) {
      const ids = (paramsOf(url, request.postData()).get("objectIds") ?? "").split(",").map(Number);
      return json(route, { attachmentGroups: ids.filter((id) => attachments[id]?.length).map((id) => ({ parentObjectId: id, attachmentInfos: attachments[id] })) });
    }
    const listed = /^\/(\d+)\/attachments$/.exec(address.slice(LAYER_URL.length));
    if (address.startsWith(LAYER_URL) && listed) return json(route, { attachmentInfos: attachments[Number(listed[1])] ?? [] });
    const file = /^\/(\d+)\/attachments\/(\d+)$/.exec(address.slice(LAYER_URL.length));
    if (address.startsWith(LAYER_URL) && file) {
      const info = attachments[Number(file[1])]?.find((each) => each.id === Number(file[2]));
      return info ? route.fulfill({ status: 200, headers: { ...CORS, "content-type": info.contentType }, body: THUMBNAIL }) : route.fulfill({ status: 404, headers: CORS });
    }
    if (address === `${portal}/content/items/${OTHER_ITEM_ID}`) return json(route, OTHER_ITEM);
    if (address === `${portal}/content/items/${OTHER_ITEM_ID}/data`) return json(route, OTHER_ITEM_DATA);
    if (address === OTHER_LAYER_URL) return json(route, OTHER_LAYER);
    if (address === `${LAYER_URL}/query` || address === `${OTHER_LAYER_URL}/query`) {
      const params = paramsOf(url, request.postData());
      stubs.queries.push(params);
      return json(route, answerQuery(params, options));
    }

    // Answered as a server the portal does not own (the real one is), so a test sees one given nothing.
    if (address === `${GEOCODER_URL.slice(0, GEOCODER_URL.indexOf("/services/"))}/info`) return json(route, { currentVersion: 12 });
    if (address === `${GEOCODER_URL}/findAddressCandidates`) {
      stubs.geocodes.push(paramsOf(url, request.postData()));
      return json(route, GEOCODED);
    }

    stubs.aborted.push(address);
    return route.abort();
  });
  return stubs;
}

/** What the app told the model each tool call returned, in order. */
export function toolOutputs(request: ModelRequest): string[] {
  return request.body.input
    .filter((item) => item["type"] === "function_call_output")
    .map((item) => typeof item["output"] === "string" ? item["output"] : JSON.stringify(item["output"]));
}
