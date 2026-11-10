import { CALLBACK_PATH, DEFAULT_MODEL, DEFAULT_PORTAL, MODEL_PROFILES, PORTAL_CLIENT_ID, type ModelId } from "../model/connection-config.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { authorizationURL, normalizePortal, pkceChallenge, randomPKCEValue, type PortalURLs } from "./portal.js";
import { parseOAuthMessage, type CallbackError } from "./oauth-message.js";

export const AUTH_LIMITS = Object.freeze({ timeoutMs: 120_000, pollMs: 250, responseBytes: 32 * 1024, tokenCharacters: 8192, lifetimeSeconds: 86400,
  refreshLifetimeSeconds: 90 * 86400, refreshLeadMs: 60_000 });
/** The one place a credential outlives a reload: sessionStorage, so this tab only. */
export const CREDENTIAL_KEY = "agentic-workspace/arcgis-credential";
const errors = Object.freeze({
  invalid_portal: "The Portal must be an HTTPS root address or a /sharing/rest address, with no credentials, query string or fragment.",
  popup_blocked: "The sign-in window could not be opened. Allow popups for this site and try again.",
  popup_closed: "The sign-in window was closed, and no connection was established.",
  cancelled: "This sign-in was cancelled.",
  timeout: "The sign-in or the authorization exchange timed out. Please sign in again.",
  crypto_unavailable: "PKCE values could not be generated securely. Use a secure page that supports Web Crypto.",
  denied: "The authorization was cancelled or refused. Check the target Portal and the application authorization.",
  authorization_failed: "The Portal did not complete the authorization. Check the application registration and the callback address, then try again.",
  invalid_callback: "The authorization callback does not match this application's sign-in protocol. Please sign in again.",
  exchange_failed: "The authorization exchange failed. Check the Portal, the callback registration, and CORS support on the token endpoint.",
  invalid_token_response: "The Portal did not return a valid short-lived access credential. Please sign in again.",
  credential_rejected: "The model service rejected this credential. Please sign in again. This error does not necessarily mean the credential has expired.",
});
export type AuthError = keyof typeof errors;
export function authErrorMessage(code: AuthError | null): string | null { return code ? errors[code] : null; }
export interface ConnectionSnapshot {
  readonly portalInput: string;
  readonly portal: string | null;
  readonly model: ModelId;
  readonly phase: "signed_out" | "authorizing" | "exchanging" | "connected" | "expired" | "error";
  readonly expiresAt: number | null;
  readonly error: AuthError | null;
}
export interface AuthPopup {
  readonly source: object;
  isClosed(): boolean;
  navigate(url: string): void;
  close(): void;
}
export interface AuthEnvironment {
  readonly origin: string;
  readonly crypto: Crypto;
  openPopup(): AuthPopup | null;
  listen(listener: (event: { origin: string; source: unknown; data: unknown }) => void): () => void;
  fetch: typeof globalThis.fetch;
  now(): number;
  setTimer(callback: () => void, delay: number): unknown;
  clearTimer(timer: unknown): void;
  /** Read back as untrusted: anything that does not parse is removed. */
  readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
}
const noStorage = { getItem: () => null, setItem() {}, removeItem() {} };
function browserEnvironment(): AuthEnvironment {
  return {
    origin: window.location.origin,
    crypto: window.crypto,
    openPopup() {
      // Called in the user's click stack, before any Web Crypto await.
      const popup = window.open("about:blank", "_blank", "popup=yes,width=520,height=720");
      if (!popup) return null;
      try {
        const meta = popup.document.createElement("meta");
        meta.name = "referrer"; meta.content = "no-referrer";
        popup.document.head.append(meta);
      } catch { popup.close(); return null; }
      return { source: popup, isClosed: () => popup.closed, navigate: (url) => popup.location.replace(url), close: () => popup.close() };
    },
    listen(listener) { window.addEventListener("message", listener); return () => window.removeEventListener("message", listener); },
    fetch: globalThis.fetch.bind(globalThis), now: () => Date.now(),
    setTimer: (callback, delay) => setTimeout(callback, delay),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    storage: (() => { try { return window.sessionStorage; } catch { return noStorage; } })(),
  };
}

class TokenResponseError extends Error {}
function invalidToken(): never { throw new TokenResponseError(); }
const validToken = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= AUTH_LIMITS.tokenCharacters && !/[^\x21-\x7e]/.test(value);
const validSeconds = (value: unknown, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;
interface TokenGrant { value: string; lifetime: number; refresh?: { value: string; lifetime?: number }; }
/** Read a bounded body, including error envelopes; never keep remote errors. */
async function readToken(response: Response, signal: AbortSignal): Promise<TokenGrant> {
  if (!response.ok) { void response.body?.cancel().catch(() => {}); throw new Error(); }
  if (Number(response.headers.get("content-length")) > AUTH_LIMITS.responseBytes) {
    void response.body?.cancel().catch(() => {}); invalidToken();
  }
  if (!response.body || signal.aborted) invalidToken();
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  let complete = false;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0, text = "";
    for (;;) {
      if (signal.aborted) invalidToken();
      const { value, done } = await reader.read();
      if (signal.aborted) invalidToken();
      if (done) { complete = true; break; }
      bytes += value.byteLength;
      if (bytes > AUTH_LIMITS.responseBytes) invalidToken();
      text += decoder.decode(value, { stream: true });
    }
    const data: unknown = JSON.parse(text + decoder.decode());
    if (!data || typeof data !== "object" || Array.isArray(data)) invalidToken();
    const raw = data as Record<string, unknown>;
    if (Object.hasOwn(raw, "error") || !validToken(raw.access_token) || !validSeconds(raw.expires_in, AUTH_LIMITS.lifetimeSeconds)
      || (raw.token_type !== undefined && (typeof raw.token_type !== "string" || raw.token_type.toLowerCase() !== "bearer"))) invalidToken();
    // A refresh token whose lifetime cannot be read is dropped, not guessed at; signing in still works without one.
    const expires = raw.refresh_token_expires_in;
    const refresh = validToken(raw.refresh_token) && (expires === undefined || validSeconds(expires, AUTH_LIMITS.refreshLifetimeSeconds))
      ? { value: raw.refresh_token, lifetime: expires === undefined ? undefined : expires * 1000 } : undefined;
    return { value: raw.access_token, lifetime: raw.expires_in * 1000, refresh };
  } catch { return invalidToken(); }
  finally { signal.removeEventListener("abort", cancel); if (!complete) cancel(); reader.releaseLock(); }
}

interface Attempt {
  generation: number;
  portal: PortalURLs;
  popup: AuthPopup;
  abort: AbortController;
  state: string;
  verifier: string;
  consumed: boolean;
  unlisten?: () => void;
  timeout?: unknown;
  poll?: unknown;
}
interface Credential {
  readonly portal: PortalURLs;
  readonly value: string;
  readonly expiresAt: number;
  readonly refresh?: string;
  readonly refreshExpiresAt?: number;
  /** Issued because the service refused the previous one: a second refusal is final. */
  readonly retried?: boolean;
}
const refreshable = (c: Credential, now: number) => !!c.refresh && (c.refreshExpiresAt === undefined || now < c.refreshExpiresAt);
const usable = (c: Credential, now: number) => Number.isFinite(now) && (now < c.expiresAt || refreshable(c, now));
function credentialFrom(portal: PortalURLs, token: TokenGrant, started: number, previous?: Credential, retried = false): Credential {
  // A public client's refresh token may rotate: keep the newest one.
  return { portal, value: token.value, expiresAt: started + token.lifetime, retried, refresh: token.refresh?.value ?? previous?.refresh,
    refreshExpiresAt: token.refresh ? (token.refresh.lifetime === undefined ? undefined : started + token.refresh.lifetime) : previous?.refreshExpiresAt };
}
const storedKeys = ["portal", "model", "accessToken", "expiresAt", "refreshToken", "refreshExpiresAt"];
/** Storage is untrusted: the exact shape, a canonical portal, bounded times, and something still usable, or nothing. */
function parseStored(text: string | null, now: number): { credential: Credential; model: ModelId } | undefined {
  if (text === null || text.length > AUTH_LIMITS.responseBytes || !Number.isFinite(now)) return undefined;
  try {
    const data: unknown = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !storedKeys.includes(key))) return undefined;
    const raw = data as Record<string, unknown>;
    const portal = typeof raw.portal === "string" ? normalizePortal(raw.portal) : null;
    const model = MODEL_PROFILES.find((profile) => profile.model === raw.model)?.model;
    const before = (value: unknown, seconds: number): value is number => typeof value === "number" && Number.isFinite(value) && value <= now + seconds * 1000;
    if (!portal || portal.root !== raw.portal || !model || !validToken(raw.accessToken) || !before(raw.expiresAt, AUTH_LIMITS.lifetimeSeconds)
      || (raw.refreshToken !== undefined && !validToken(raw.refreshToken))
      || (raw.refreshExpiresAt !== undefined && (raw.refreshToken === undefined || !before(raw.refreshExpiresAt, AUTH_LIMITS.refreshLifetimeSeconds)))) return undefined;
    const credential: Credential = { portal, value: raw.accessToken, expiresAt: raw.expiresAt,
      refresh: raw.refreshToken as string | undefined, refreshExpiresAt: raw.refreshExpiresAt as number | undefined };
    return usable(credential, now) ? { credential, model } : undefined;
  } catch { return undefined; }
}
const tokenRequest = (body: URLSearchParams, signal: AbortSignal): RequestInit => ({
  method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body,
  signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
});
const preserved = "Both dialogues and their candidates have been cleared; the current form, drafts and records are unchanged.";


/** One closure owns all secrets. Snapshots are public, immutable and credential-free. */
export function createPKCESession(onChange: (notice: string) => void, env: AuthEnvironment = browserEnvironment()) {
  const listeners = new Set<() => void>();
  const redirectUri = new URL(CALLBACK_PATH, env.origin).href;
  let generation = 0, disposed = false;
  let attempt: Attempt | undefined;
  let credential: Credential | undefined;
  let credentialTimer: unknown;
  let refreshing: { from: Credential; abort: AbortController; promise: Promise<Credential | undefined> } | undefined;
  let state: ConnectionSnapshot = Object.freeze({ portalInput: DEFAULT_PORTAL, portal: DEFAULT_PORTAL, model: DEFAULT_MODEL, phase: "signed_out", expiresAt: null, error: null });

  function emit(patch: Partial<ConnectionSnapshot>) {
    state = Object.freeze({ ...state, ...patch });
    for (const listener of [...listeners]) { try { listener(); } catch { /* Observers do not own auth. */ } }
  }
  function publish(patch: Partial<ConnectionSnapshot>, notice: string) {
    state = Object.freeze({ ...state, ...patch });
    // The caller resets both dialogues before a view can use the new connection.
    onChange(`${notice}${preserved}`);
    emit({});
  }
  function clearTimer(timer: unknown) { if (timer !== undefined) env.clearTimer(timer); }
  /** Memory only: disposing a page is not signing out. */
  function clearCredential() {
    clearTimer(credentialTimer); credentialTimer = undefined;
    refreshing?.abort.abort(); refreshing = undefined; credential = undefined;
  }
  function forget() { try { env.storage.removeItem(CREDENTIAL_KEY); } catch { /* Nothing was kept. */ } }
  function signOut() { clearCredential(); forget(); }
  function persist(c: Credential) {
    try {
      env.storage.setItem(CREDENTIAL_KEY, JSON.stringify({ portal: c.portal.root, model: state.model, accessToken: c.value,
        expiresAt: c.expiresAt, refreshToken: c.refresh, refreshExpiresAt: c.refreshExpiresAt }));
    } catch { forget(); /* Without room, a reload signs in again. */ }
  }
  function adopt(c: Credential) { credential = c; persist(c); schedule(c); }
  function closePopup(a: Attempt) { try { a.popup.close(); } catch { /* Closed/cross-origin windows are disposable. */ } }
  function stopAttempt() {
    const a = attempt;
    attempt = undefined;
    if (!a) return;
    a.abort.abort(); a.unlisten?.(); a.unlisten = undefined;
    clearTimer(a.timeout); clearTimer(a.poll);
    a.state = ""; a.verifier = ""; closePopup(a);
  }
  const current = (a: Attempt) => !disposed && attempt === a && generation === a.generation && !a.abort.signal.aborted;
  function fail(a: Attempt, error: AuthError | CallbackError) {
    if (!current(a)) return;
    generation++; stopAttempt();
    publish({ phase: "error", expiresAt: null, error }, "The sign-in did not complete. ");
  }
  function expire(c: Credential) {
    if (disposed || credential !== c) return;
    generation++; signOut();
    publish({ phase: "expired", expiresAt: null, error: null }, "This application's credential has expired; please sign in again. ");
  }
  function reject(c: Credential) {
    if (disposed || credential !== c) return;
    generation++; stopAttempt(); signOut();
    publish({ phase: "error", expiresAt: null, error: "credential_rejected" }, "The credential for this model request was rejected. ");
  }
  /** Without a refresh, the access token is used until it expires and is no longer kept for a reload. */
  function fallBack(c: Credential) {
    if (disposed || credential !== c) return;
    if (!Number.isFinite(env.now()) || env.now() >= c.expiresAt) { expire(c); return; }
    const plain = { portal: c.portal, value: c.value, expiresAt: c.expiresAt };
    credential = plain; forget(); schedule(plain);
  }
  function schedule(c: Credential) {
    clearTimer(credentialTimer);
    // Refresh a minute early, or a fifth of the remaining lifetime when that is shorter.
    const at = refreshable(c, env.now()) ? c.expiresAt - Math.min(AUTH_LIMITS.refreshLeadMs, Math.max(0, c.expiresAt - env.now()) / 5) : c.expiresAt;
    const wait = () => {
      credentialTimer = env.setTimer(() => {
        credentialTimer = undefined;
        if (disposed || credential !== c) return;
        if (Number.isFinite(env.now()) && env.now() < at) { wait(); return; }
        if (refreshable(c, env.now())) void refresh(c).then((next) => { if (!next) fallBack(c); });
        else fallBack(c);
      }, Math.max(1, at - env.now()));
    };
    wait();
  }
  /** One refresh at a time, shared by every caller that needs it. */
  function refresh(c: Credential, retried = false): Promise<Credential | undefined> {
    if (refreshing?.from === c) return refreshing.promise;
    if (disposed || credential !== c || !c.refresh || !refreshable(c, env.now())) return Promise.resolve(undefined);
    const abort = new AbortController();
    const flight = { from: c, abort, promise: Promise.resolve<Credential | undefined>(undefined) };
    refreshing = flight;
    flight.promise = (async () => {
      const limit = env.setTimer(() => abort.abort(), AUTH_LIMITS.timeoutMs);
      try {
        const started = env.now();
        const body = new URLSearchParams({ f: "json", grant_type: "refresh_token", client_id: PORTAL_CLIENT_ID, refresh_token: c.refresh! });
        const response = await env.fetch(c.portal.token, tokenRequest(body, abort.signal));
        if (credential !== c || abort.signal.aborted) { void response.body?.cancel().catch(() => {}); return undefined; }
        const next = credentialFrom(c.portal, await readToken(response, abort.signal), started, c, retried);
        if (disposed || credential !== c || !Number.isFinite(next.expiresAt) || !Number.isFinite(env.now()) || next.expiresAt <= env.now()) return undefined;
        adopt(next);
        emit({ phase: "connected", expiresAt: next.expiresAt, error: null });
        return next;
      } catch { return undefined; }
      finally { env.clearTimer(limit); if (refreshing === flight) refreshing = undefined; }
    })();
    return flight.promise;
  }
  function poll(a: Attempt) {
    a.poll = env.setTimer(() => {
      if (!current(a) || a.consumed) return;
      try { if (a.popup.isClosed()) { fail(a, "popup_closed"); return; } }
      catch { fail(a, "popup_closed"); return; }
      poll(a);
    }, AUTH_LIMITS.pollMs);
  }
  async function exchange(a: Attempt, code: string) {
    try {
      const started = env.now();
      const body = new URLSearchParams({ f: "json", grant_type: "authorization_code", client_id: PORTAL_CLIENT_ID,
        redirect_uri: redirectUri, code, code_verifier: a.verifier });
      a.verifier = "";
      const response = await env.fetch(a.portal.token, tokenRequest(body, a.abort.signal));
      if (!current(a)) { void response.body?.cancel().catch(() => {}); return; }
      const token = await readToken(response, a.abort.signal);
      if (!current(a)) return;
      const c = credentialFrom(a.portal, token, started);
      if (!Number.isFinite(c.expiresAt) || !Number.isFinite(env.now()) || c.expiresAt <= env.now()) { fail(a, "invalid_token_response"); return; }
      generation++; stopAttempt();
      adopt(c);
      publish({ phase: "connected", expiresAt: c.expiresAt, error: null }, "This application now holds a short-lived authorization. ");
    } catch (error) { fail(a, error instanceof TokenResponseError ? "invalid_token_response" : "exchange_failed"); }
    // No shared finally: an old request must never close or clear a later attempt.
  }
  async function prepare(a: Attempt) {
    try {
      a.state = randomPKCEValue(env.crypto);
      a.verifier = randomPKCEValue(env.crypto);
      const challenge = await pkceChallenge(a.verifier, env.crypto);
      if (!current(a)) return;
      a.popup.navigate(authorizationURL(a.portal, PORTAL_CLIENT_ID, redirectUri, a.state, challenge));
    } catch { fail(a, "crypto_unavailable"); }
  }

  // A reload: take the stored credential back before anyone decides this page is signed out.
  let stored: string | null = null;
  try { stored = env.storage.getItem(CREDENTIAL_KEY); } catch { /* No storage, no restore. */ }
  const restored = parseStored(stored, env.now());
  if (!restored && stored !== null) forget();
  if (restored) {
    const c = restored.credential, live = env.now() < c.expiresAt;
    credential = c;
    state = Object.freeze({ ...state, portalInput: c.portal.root, portal: c.portal.root, model: restored.model,
      phase: live ? "connected" : "exchanging", expiresAt: live ? c.expiresAt : null });
    if (live) schedule(c);
    else void refresh(c).then((next) => { if (!next) expire(c); });
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { if (!disposed) listeners.add(listener); return () => { listeners.delete(listener); }; },
    changePortal(value: string) {
      if (disposed || value === state.portalInput) return;
      generation++; stopAttempt(); signOut();
      const portal = normalizePortal(value);
      publish({ portalInput: value, portal: portal?.root ?? null, phase: "signed_out", expiresAt: null, error: portal ? null : "invalid_portal" }, "The Portal changed, so this application's authorization has been cleared. ");
    },
    changeModel(model: string) {
      if (disposed || model === state.model || !MODEL_PROFILES.some((profile) => profile.model === model)) return;
      generation++; stopAttempt();
      if (credential && !usable(credential, env.now())) signOut();
      const c = credential;
      publish({ model: model as ModelId, phase: c ? (env.now() < c.expiresAt ? "connected" : state.phase) : "signed_out",
        expiresAt: c && env.now() < c.expiresAt ? c.expiresAt : null, error: state.portal ? null : "invalid_portal" }, "The model changed; an unexpired authorization for the same Portal remains usable. ");
      // Only a credential still kept for a reload is rewritten with the new model.
      try { if (c && env.storage.getItem(CREDENTIAL_KEY) !== null) persist(c); } catch { /* Kept as it was. */ }
    },
    login() {
      if (disposed || attempt) return;
      const portal = normalizePortal(state.portalInput);
      if (!portal) return;
      generation++; signOut();
      let popup: AuthPopup | null = null;
      try { popup = env.openPopup(); } catch { /* Fixed blocked-window status below. */ }
      if (!popup) { publish({ phase: "error", expiresAt: null, error: "popup_blocked" }, "The sign-in window did not open. "); return; }
      const a: Attempt = { generation, portal, popup, abort: new AbortController(), state: "", verifier: "", consumed: false };
      attempt = a;
      a.unlisten = env.listen((event) => {
        if (!current(a) || a.consumed || event.origin !== env.origin || event.source !== a.popup.source || !a.state) return;
        const message = parseOAuthMessage(event.data);
        if (!message || message.state !== a.state) return;
        a.consumed = true;
        if ("error" in message) { fail(a, message.error); return; }
        a.unlisten?.(); a.unlisten = undefined; clearTimer(a.poll); a.poll = undefined;
        a.state = ""; closePopup(a);
        publish({ phase: "exchanging", error: null }, "Exchanging this authorization. ");
        if (current(a)) void exchange(a, message.code);
      });
      a.timeout = env.setTimer(() => fail(a, "timeout"), AUTH_LIMITS.timeoutMs);
      poll(a);
      publish({ phase: "authorizing", expiresAt: null, error: null }, "A new sign-in has started, and this application's previous authorization has been cleared. ");
      if (current(a)) void prepare(a);
    },
    cancel() {
      // A sign-in, or restoring one after a reload.
      if (disposed || (!attempt && state.phase !== "exchanging")) return;
      generation++; stopAttempt(); signOut();
      publish({ phase: "signed_out", expiresAt: null, error: "cancelled" }, "The sign-in was cancelled. ");
    },
    disconnect() {
      if (disposed) return;
      generation++; stopAttempt(); signOut();
      publish({ phase: "signed_out", expiresAt: null, error: null }, "This application's connection has been closed (this does not sign you out of Portal SSO or revoke the server-side authorization). ");
    },
    readConnection(): ConnectionSettings | null {
      const c = credential;
      if (disposed || !c) return null;
      if (!usable(c, env.now())) { expire(c); return null; }
      const profile = MODEL_PROFILES.find((profile) => profile.model === state.model)!;
      const version = generation;
      // Refreshes keep the generation, so these settings follow the newest token until sign-out.
      const live = () => (!disposed && version === generation ? credential : undefined);
      return Object.freeze({ baseURL: profile.baseURL, model: profile.model,
        get token() { return live()?.value ?? c.value; },
        async getToken() {
          const now = live();
          if (!now) throw new Error();
          if (Number.isFinite(env.now()) && env.now() < now.expiresAt) return now.value;
          const next = await refresh(now);
          if (next) return next.value;
          expire(now); throw new Error();
        },
        async onCredentialRejected(token: string) {
          const now = live();
          if (!now) return false;
          if (token !== now.value) return true; // Already replaced: retry with the newer one.
          if (!now.retried && await refresh(now, true)) return true;
          reject(now); return false;
        },
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true; generation++; stopAttempt(); clearCredential(); listeners.clear();
      state = Object.freeze({ ...state, phase: "signed_out", expiresAt: null, error: null });
    },
  };
}
export type PKCESession = ReturnType<typeof createPKCESession>;
