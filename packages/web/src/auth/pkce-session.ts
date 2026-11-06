import { CALLBACK_PATH, DEFAULT_MODEL, DEFAULT_PORTAL, MODEL_PROFILES, PORTAL_CLIENT_ID, type ModelId } from "../model/connection-config.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { authorizationURL, normalizePortal, pkceChallenge, randomPKCEValue, type PortalURLs } from "./portal.js";
import { parseOAuthMessage, type CallbackError } from "./oauth-message.js";

export const AUTH_LIMITS = Object.freeze({ timeoutMs: 120_000, pollMs: 250, responseBytes: 32 * 1024, tokenCharacters: 8192, lifetimeSeconds: 86400 });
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
}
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
  };
}

class TokenResponseError extends Error {}
function invalidToken(): never { throw new TokenResponseError(); }
/** Read a bounded body, including error envelopes; never keep refresh tokens or remote errors. */
async function readToken(response: Response, signal: AbortSignal): Promise<{ value: string; lifetime: number }> {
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
    if (Object.hasOwn(raw, "error") || typeof raw.access_token !== "string" || !raw.access_token.length
      || raw.access_token.length > AUTH_LIMITS.tokenCharacters || /[^\x21-\x7e]/.test(raw.access_token)
      || typeof raw.expires_in !== "number" || !Number.isInteger(raw.expires_in) || raw.expires_in < 1 || raw.expires_in > AUTH_LIMITS.lifetimeSeconds
      || (raw.token_type !== undefined && (typeof raw.token_type !== "string" || raw.token_type.toLowerCase() !== "bearer"))) invalidToken();
    return { value: raw.access_token, lifetime: raw.expires_in * 1000 };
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
interface Credential { value: string; expiresAt: number; }
const preserved = "Both dialogues and their candidates have been cleared; the current form, drafts and records are unchanged.";

/** One closure owns all secrets. Snapshots are public, immutable and credential-free. */
export function createPKCESession(onChange: (notice: string) => void, env: AuthEnvironment = browserEnvironment()) {
  const listeners = new Set<() => void>();
  const redirectUri = new URL(CALLBACK_PATH, env.origin).href;
  let generation = 0, disposed = false;
  let attempt: Attempt | undefined;
  let credential: Credential | undefined;
  let expiryTimer: unknown;
  let state: ConnectionSnapshot = Object.freeze({ portalInput: DEFAULT_PORTAL, portal: DEFAULT_PORTAL, model: DEFAULT_MODEL, phase: "signed_out", expiresAt: null, error: null });

  function publish(patch: Partial<ConnectionSnapshot>, notice: string) {
    state = Object.freeze({ ...state, ...patch });
    // The caller resets both dialogues before a view can use the new connection.
    onChange(`${notice}${preserved}`);
    for (const listener of [...listeners]) { try { listener(); } catch { /* Observers do not own auth. */ } }
  }
  function clearTimer(timer: unknown) { if (timer !== undefined) env.clearTimer(timer); }
  function clearCredential() { clearTimer(expiryTimer); expiryTimer = undefined; credential = undefined; }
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
    generation++; clearCredential();
    publish({ phase: "expired", expiresAt: null, error: null }, "This application's credential has expired; please sign in again. ");
  }
  function scheduleExpiry(c: Credential) {
    expiryTimer = env.setTimer(() => {
      if (disposed || credential !== c) return;
      if (!Number.isFinite(env.now()) || env.now() >= c.expiresAt) expire(c);
      else scheduleExpiry(c);
    }, Math.max(1, c.expiresAt - env.now()));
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
      const response = await env.fetch(a.portal.token, {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body,
        signal: a.abort.signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
      });
      if (!current(a)) { void response.body?.cancel().catch(() => {}); return; }
      const token = await readToken(response, a.abort.signal);
      if (!current(a)) return;
      const expiresAt = started + token.lifetime;
      if (!Number.isFinite(expiresAt) || !Number.isFinite(env.now()) || expiresAt <= env.now()) { fail(a, "invalid_token_response"); return; }
      generation++; stopAttempt();
      const c = { value: token.value, expiresAt };
      credential = c; scheduleExpiry(c);
      publish({ phase: "connected", expiresAt, error: null }, "This application now holds a short-lived authorization. ");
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

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { if (!disposed) listeners.add(listener); return () => { listeners.delete(listener); }; },
    changePortal(value: string) {
      if (disposed || value === state.portalInput) return;
      generation++; stopAttempt(); clearCredential();
      const portal = normalizePortal(value);
      publish({ portalInput: value, portal: portal?.root ?? null, phase: "signed_out", expiresAt: null, error: portal ? null : "invalid_portal" }, "The Portal changed, so this application's authorization has been cleared. ");
    },
    changeModel(model: string) {
      if (disposed || model === state.model || !MODEL_PROFILES.some((profile) => profile.model === model)) return;
      generation++; stopAttempt();
      if (credential && (!Number.isFinite(env.now()) || env.now() >= credential.expiresAt)) clearCredential();
      publish({ model: model as ModelId, phase: credential ? "connected" : "signed_out", expiresAt: credential?.expiresAt ?? null, error: state.portal ? null : "invalid_portal" }, "The model changed; an unexpired authorization for the same Portal remains usable. ");
    },
    login() {
      if (disposed || attempt) return;
      const portal = normalizePortal(state.portalInput);
      if (!portal) return;
      generation++; clearCredential();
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
      if (disposed || !attempt) return;
      generation++; stopAttempt();
      publish({ phase: "signed_out", expiresAt: null, error: "cancelled" }, "The sign-in was cancelled. ");
    },
    disconnect() {
      if (disposed) return;
      generation++; stopAttempt(); clearCredential();
      publish({ phase: "signed_out", expiresAt: null, error: null }, "This application's connection has been closed (this does not sign you out of Portal SSO or revoke the server-side authorization). ");
    },
    readConnection(): ConnectionSettings | null {
      const c = credential;
      if (disposed || !c) return null;
      if (!Number.isFinite(env.now()) || env.now() >= c.expiresAt) { expire(c); return null; }
      const profile = MODEL_PROFILES.find((profile) => profile.model === state.model)!;
      const version = generation;
      return Object.freeze({ baseURL: profile.baseURL, model: profile.model, token: c.value,
        onCredentialRejected() {
          if (disposed || version !== generation || credential !== c) return;
          generation++; stopAttempt(); clearCredential();
          publish({ phase: "error", expiresAt: null, error: "credential_rejected" }, "The credential for this model request was rejected. ");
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
