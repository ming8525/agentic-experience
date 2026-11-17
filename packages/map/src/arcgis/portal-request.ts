/**
 * Authorize this Portal's JSON reads, not layer services. The SDK's fetch
 * follows same-origin redirects with its Authorization header intact, so these
 * reads use fetch with redirects refused. No credential enters SDK options.
 * Other response types stay with the SDK, anonymously; this is not a general
 * SDK transport or another sign-in.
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
  function remove() {
    const index = esriConfig.request.interceptors.indexOf(interceptor);
    if (index !== -1) esriConfig.request.interceptors.splice(index, 1);
    signal.removeEventListener("abort", remove);
  }
  signal.throwIfAborted();
  esriConfig.request.interceptors.push(interceptor);
  signal.addEventListener("abort", remove, { once: true });
  return remove;
}
