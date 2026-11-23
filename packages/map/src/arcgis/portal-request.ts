/**
 * Authorize this Portal's JSON reads, and the layer services of servers the
 * Portal owns; every other server stays anonymous.
 *
 * Portal reads: the SDK's fetch follows same-origin redirects with its
 * Authorization header intact, so these reads use fetch with redirects
 * refused, and no credential enters SDK options.
 *
 * Layer services: a layer's views fetch features in every format, so these
 * stay the SDK's requests, given the token as a header. Only a server whose
 * `rest/info` names this Portal as its owning system gets it (the Portal's
 * hosting server, a federated one), never in a URL; a server's errors leave
 * with their message and status only, since SDK errors keep their options.
 * A header makes the browser ask the server first, and hosted servers refuse
 * that preflight when the URL carries `f=pbf`; so these requests are posted,
 * their parameters in the body. An image cannot carry a header and is not
 * authorized.
 * This is not a general SDK transport or another sign-in.
 */
import esriConfig from "@arcgis/core/config.js";
import EsriError from "@arcgis/core/core/Error.js";
import type { RequestErrorDetails, RequestInterceptor, RequestOptions } from "@arcgis/core/request/types.js";

/** Both callbacks belong to the same connection generation. */
export interface PortalCredential {
  getToken(): Promise<string>;
  onCredentialRejected(token: string): Promise<boolean>;
}

function refused(status?: number): EsriError {
  const message = status === 403 ? "The account cannot access this map, or the map no longer exists."
    : status === 498 || status === 499 || status === 401 ? "The Portal did not accept the authorization. Sign in again."
      : "The Portal request failed. Check its address and connection, then try again.";
  return new EsriError("portal:request", message, { httpStatus: status });
}

/** The JSON reads used by Portal: simple query parameters, with no uploads or credentials in the URL. */
async function readJson(url: string, options: RequestOptions, credential: PortalCredential, signal: AbortSignal): Promise<object> {
  if (options.body || (options.method && options.method !== "auto" && options.method !== "post")) throw refused();
  const query = new URLSearchParams();
  const entries = options.query instanceof URLSearchParams ? options.query.entries() : Object.entries(options.query ?? {});
  for (const [name, value] of entries) {
    if (value === null || value === undefined) continue;
    if (!["string", "number", "boolean"].includes(typeof value)) throw refused();
    query.append(name, String(value));
  }
  const target = new URL(url);
  for (const [name, value] of query) target.searchParams.set(name, value);
  if ([...target.searchParams.keys()].some((name) => /^(token|access_token|refresh_token)$/i.test(name))) throw refused();
  const limit = options.maxUrlLength ?? esriConfig.request.maxUrlLength;
  const post = options.method === "post" || (limit > 0 && target.href.length > limit);
  const headers = new Headers(options.headers);
  if (post) headers.set("Content-Type", "application/x-www-form-urlencoded");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    signal.throwIfAborted();
    const token = await credential.getToken();
    signal.throwIfAborted();
    headers.set("Authorization", `Bearer ${token}`);
    const response = await fetch(post ? url : target.href, {
      method: post ? "POST" : "GET", headers, ...(post ? { body: query.toString() } : {}),
      signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
    });
    let data: { error?: { code?: number } } | null = null;
    try { data = await response.json(); } catch { /* Only a status, never the raw reply, leaves here. */ }
    signal.throwIfAborted();
    const code = data?.error?.code;
    const status = !response.ok ? response.status : data?.error ? (typeof code === "number" && Number.isFinite(code) ? code : 500) : undefined;
    if (status === 498 && attempt === 0) {
      const retry = await credential.onCredentialRejected(token);
      signal.throwIfAborted();
      if (retry) continue;
    }
    if (status !== undefined) throw refused(status);
    // A null/undefined return from a before-interceptor would send the SDK request again.
    if (!data || typeof data !== "object") throw refused();
    return data;
  }
  throw refused(498);
}

/** The REST root of a service URL: `https://host/…/rest` before `/services/`. */
function serverOf(url: string): string | null {
  let target: URL;
  try { target = new URL(url); } catch { return null; }
  if (target.protocol !== "https:" || target.username || target.password) return null;
  const match = /^(.*?\/rest)\/services\//i.exec(target.pathname);
  return match ? `${target.origin}${match[1]}` : null;
}

/** The same address, whatever its case of host or trailing slash. */
function sameRoot(a: string, b: string): boolean {
  try {
    const [x, y] = [new URL(a), new URL(b)];
    return x.origin === y.origin && x.pathname.replace(/\/+$/, "").toLowerCase() === y.pathname.replace(/\/+$/, "").toLowerCase();
  } catch { return false; }
}

/** Asked anonymously, once per server for a map's lifetime; a server that does not answer is not trusted. */
async function ownedBy(server: string, portal: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(`${server}/info?f=json`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(esriConfig.request.timeout || 62_000)]),
      credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
    });
    const info = await response.json() as { owningSystemUrl?: unknown };
    return response.ok && typeof info.owningSystemUrl === "string" && sameRoot(info.owningSystemUrl, portal);
  } catch {
    return false;
  }
}

function serviceRefused(error: EsriError): EsriError {
  const details = error.details as Partial<RequestErrorDetails> | undefined;
  return new EsriError(error.name, error.message, { httpStatus: details?.httpStatus });
}

/** Installs for one map's lifetime and stops authorizing as soon as that lifetime ends. */
export function authorizePortal(portal: string, readCredential: () => PortalCredential, signal: AbortSignal): () => void {
  const root = new URL(`${portal.replace(/\/$/, "")}/sharing/rest`);
  if (root.protocol !== "https:" || root.username || root.password || root.search || root.hash) throw new Error("The Portal must be an HTTPS root address.");
  const pattern = new RegExp(`^${root.href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:/|\\?|$)`);
  // An anonymous layer's refusal must fail, not wait for another sign-in.
  esriConfig.request.useIdentity = false;
  const interceptor: RequestInterceptor = {
    urls: pattern,
    async before({ url, requestOptions }) {
      signal.throwIfAborted();
      requestOptions.signal = requestOptions.signal ? AbortSignal.any([signal, requestOptions.signal]) : signal;
      requestOptions.authMode = "anonymous";
      requestOptions.withCredentials = false;
      requestOptions.timeout ||= esriConfig.request.timeout || 62_000;
      if (requestOptions.responseType && requestOptions.responseType !== "json") return;
      if (!pattern.test(new URL(url).href)) throw refused();
      const requestSignal = AbortSignal.any([requestOptions.signal, AbortSignal.timeout(requestOptions.timeout)]);
      requestSignal.throwIfAborted();
      return readJson(url, requestOptions, readCredential(), requestSignal);
    },
    error(error) {
      // SDK wrappers retain raw exceptions and options. Expose only a code, even
      // when fetching, decoding, or getting/refreshing a credential failed.
      if (error.name === "AbortError") return;
      const details = error.details as Partial<RequestErrorDetails> | undefined;
      throw refused(details?.httpStatus);
    },
  };
  const servers = new Map<string, Promise<boolean>>();
  const services: RequestInterceptor = {
    urls: /^https:\/\/[^/?#]+\/[^?#]*\/rest\/services\//i,
    async before({ url, requestOptions }) {
      signal.throwIfAborted();
      const server = serverOf(url);
      if (!server || requestOptions.responseType === "image") return;
      if (!servers.has(server)) servers.set(server, ownedBy(server, portal, signal));
      if (!await servers.get(server)) return;
      const token = await readCredential().getToken();
      signal.throwIfAborted();
      requestOptions.authMode = "anonymous";
      requestOptions.withCredentials = false;
      requestOptions.method = "post";
      requestOptions.headers = { ...requestOptions.headers, "X-Esri-Authorization": `Bearer ${token}` };
    },
    error(error) {
      if (error.name === "AbortError") return;
      throw serviceRefused(error);
    },
  };
  function remove() {
    for (const installed of [interceptor, services]) {
      const index = esriConfig.request.interceptors.indexOf(installed);
      if (index !== -1) esriConfig.request.interceptors.splice(index, 1);
    }
    signal.removeEventListener("abort", remove);
  }
  signal.throwIfAborted();
  esriConfig.request.interceptors.push(interceptor, services);
  signal.addEventListener("abort", remove, { once: true });
  return remove;
}
