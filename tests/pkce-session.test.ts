import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { AUTH_LIMITS, CLIENT_ID_KEY, createPKCESession, CREDENTIAL_KEY, type AuthEnvironment, type AuthPopup } from "@agentic-workspace/web/auth/pkce-session.js";
import { callbackMessage, OAUTH_MESSAGE, parseOAuthMessage } from "@agentic-workspace/web/auth/oauth-message.js";
import { normalizePortal, pkceChallenge } from "@agentic-workspace/web/auth/portal.js";
import { withBase, withoutBase } from "@agentic-workspace/web/base-path.js";
import { DEFAULT_MODEL, DEFAULT_PORTAL, MODEL_PROFILES } from "@agentic-workspace/web/model/connection-config.js";

const origin = "http://127.0.0.1:4174";
const PORTAL_CLIENT_ID = "SyntheticClientId";
const TOKEN = "SYNTHETIC-access-token-NOT-REAL";
const REFRESH = "SYNTHETIC-refresh-token-NOT-REAL";
const CODE = "SYNTHETIC-authorization-code";
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function until(check: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    assert.ok(Date.now() < deadline, "synthetic async completion timed out");
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
const tokenResponse = (token = TOKEN, seconds = 3600, refresh: string | null = REFRESH, extra: object = {}) =>
  new Response(JSON.stringify({ access_token: token, expires_in: seconds, token_type: "bearer", username: "stub_user", ...(refresh ? { refresh_token: refresh } : {}), ...extra }));
/** sessionStorage across a reload: pass the same one to the next harness. */
function memoryStorage() {
  const items = new Map<string, string>();
  return { items, getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, String(value)); }, removeItem: (key: string) => { items.delete(key); } };
}
function rememberedClientId(clientId?: string) {
  const remembered = memoryStorage();
  if (clientId !== undefined) remembered.setItem(CLIENT_ID_KEY, clientId);
  return remembered;
}
type Message = Parameters<Parameters<AuthEnvironment["listen"]>[0]>[0];
function harness(t: TestContext, overrides: Partial<AuthEnvironment> = {}, onChange?: (notice: string) => void, startAt = 1000) {
  let now = startAt, serial = 0;
  const timers = new Map<number, { when: number; callback: () => void }>();
  const listeners = new Set<(event: Message) => void>();
  const popups: (AuthPopup & { closed: boolean; url: string; closes: number })[] = [];
  const requests: { url: string; init: RequestInit; response: ReturnType<typeof deferred<Response>> }[] = [];
  const notices: string[] = [];
  const env: AuthEnvironment = {
    origin, crypto: globalThis.crypto, now: () => now, storage: memoryStorage(), remembered: rememberedClientId(PORTAL_CLIENT_ID),
    setTimer(callback, delay) { const id = ++serial; timers.set(id, { when: now + delay, callback }); return id; },
    clearTimer(id) { timers.delete(id as number); },
    listen(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    openPopup() {
      const popup = { source: {}, closed: false, url: "", closes: 0,
        isClosed() { return this.closed; }, navigate(url: string) { this.url = url; }, close() { this.closed = true; this.closes++; } };
      popups.push(popup); return popup;
    },
    fetch: async (url, init) => { const response = deferred<Response>(); requests.push({ url: String(url), init: init!, response }); return response.promise; },
    ...overrides,
  };
  const auth = createPKCESession((notice) => { notices.push(notice); onChange?.(notice); }, env);
  t.after(() => auth.dispose());
  const emit = (popup = popups.at(-1)!, extras: Partial<Message> = {}) => {
    const state = new URL(popup.url).searchParams.get("state");
    const event = { origin, source: popup.source, data: { type: OAUTH_MESSAGE, state, code: CODE }, ...extras };
    for (const listener of [...listeners]) listener(event);
  };
  const start = async () => { auth.login(); const popup = popups.at(-1)!; await until(() => !!popup.url); return popup; };
  const connect = async (token = TOKEN, seconds = 3600, refresh: string | null = REFRESH) => {
    const popup = await start(); emit(popup);
    requests.at(-1)!.response.resolve(tokenResponse(token, seconds, refresh));
    await until(() => auth.getSnapshot().phase === "connected");
    return popup;
  };
  function advance(ms: number) {
    const end = now + ms;
    for (;;) {
      const next = [...timers.entries()].filter(([, timer]) => timer.when <= end).sort((a, b) => a[1].when - b[1].when)[0];
      if (!next) break;
      now = next[1].when; timers.delete(next[0]); next[1].callback();
    }
    now = end;
  }
  return { auth, env, storage: env.storage as ReturnType<typeof memoryStorage>, notices, popups, requests, timers, listeners, start, emit, connect, advance, jump(ms: number) { now += ms; } };
}

test("the authorize URL is exact S256 PKCE, the token request is browser-direct, and no secret or refresh token is kept in public state", async (t) => {
  const h = harness(t);
  assert.equal(h.auth.readConnection(), null);
  assert.equal(h.requests.length, 0);
  h.auth.login();
  assert.equal(h.popups.length, 1);
  assert.equal(h.popups[0].url, "");
  assert.equal(h.auth.getSnapshot().phase, "authorizing");
  await until(() => !!h.popups[0].url);
  const url = new URL(h.popups[0].url);
  assert.equal(url.origin + url.pathname, `${DEFAULT_PORTAL}/sharing/rest/oauth2/authorize`);
  assert.equal(url.searchParams.get("redirect_uri"), `${origin}/oauth-callback.html`);
  assert.equal(url.searchParams.get("client_id"), PORTAL_CLIENT_ID);
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.has("client_secret"), false);
  // RFC 7636's own S256 vector.
  assert.equal(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", globalThis.crypto), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  const publicSnapshots = [h.auth.getSnapshot()];
  h.emit();
  publicSnapshots.push(h.auth.getSnapshot());
  assert.equal(h.requests.length, 1);
  assert.equal(h.listeners.size, 0);
  assert.equal(h.popups[0].closed, true);
  const { url: endpoint, init, response } = h.requests[0];
  assert.equal(endpoint, `${DEFAULT_PORTAL}/sharing/rest/oauth2/token`);
  assert.equal(init.method, "POST");
  assert.equal(init.credentials, "omit");
  assert.equal(init.redirect, "error");
  assert.equal(init.referrerPolicy, "no-referrer");
  assert.equal(init.cache, "no-store");
  const body = new URLSearchParams(init.body as URLSearchParams);
  assert.deepEqual([...body.keys()].sort(), ["f", "grant_type", "client_id", "redirect_uri", "code", "code_verifier"].sort());
  assert.equal(body.get("code"), CODE);
  assert.equal(body.get("grant_type"), "authorization_code");
  assert.equal(body.get("client_id"), PORTAL_CLIENT_ID);
  assert.equal(await pkceChallenge(body.get("code_verifier")!, globalThis.crypto), url.searchParams.get("code_challenge"));
  assert.notEqual(body.get("code_verifier"), url.searchParams.get("state"));
  response.resolve(tokenResponse());
  await until(() => h.auth.getSnapshot().phase === "connected");
  publicSnapshots.push(h.auth.getSnapshot());
  assert.equal(h.auth.readConnection()?.token, TOKEN);
  assert.equal(h.auth.readConnection()?.baseURL, MODEL_PROFILES.find((profile) => profile.model === DEFAULT_MODEL)!.baseURL);
  assert.equal(h.timers.size, 1, "only expiry timer survives success");
  const publicJSON = JSON.stringify([h.auth, publicSnapshots, h.notices]);
  for (const secret of [TOKEN, REFRESH, CODE, body.get("code_verifier")!, url.searchParams.get("state")!]) assert.equal(publicJSON.includes(secret), false);
  assert.ok(publicSnapshots.every(Object.isFrozen));

  // Served under a sub-path, the callback and every app path carry it; at the root, nothing changes.
  assert.equal(withBase("/oauth-callback.html", "/agentic-experience/"), "/agentic-experience/oauth-callback.html");
  assert.equal(withBase("/?app=x", "/agentic-experience/"), "/agentic-experience/?app=x");
  assert.equal(withBase("/build", "/"), "/build");
  for (const [address, path] of [["/agentic-experience/build", "/build"], ["/agentic-experience/", "/"], ["/agentic-experience", "/"], ["/agentic-experiencex", "/agentic-experiencex"]]) {
    assert.equal(withoutBase(address, "/agentic-experience/"), path, address);
  }
  assert.equal(withoutBase("/build", "/"), "/build");
});

test("a callback is taken only from the exact origin, popup and state, once, carrying only a code or a closed error", async (t) => {
  const h = harness(t), popup = await h.start();
  const saved = [...h.listeners][0];
  const state = new URL(popup.url).searchParams.get("state");
  for (const event of [
    { origin: "https://devext.arcgis.com" }, { origin: `${origin}.evil` }, { source: {} },
    { data: { type: OAUTH_MESSAGE, state: "x".repeat(43), code: CODE } },
    { data: { type: OAUTH_MESSAGE, state, code: CODE, token_endpoint: "https://evil.invalid" } },
    { data: { type: OAUTH_MESSAGE, state: "x".repeat(43), error: "denied" } },
  ]) h.emit(popup, event);
  assert.equal(h.requests.length, 0);
  h.emit(popup);
  saved({ origin, source: popup.source, data: { type: OAUTH_MESSAGE, state, code: CODE } });
  saved({ origin, source: popup.source, data: { type: OAUTH_MESSAGE, state, error: "denied" } });
  assert.equal(h.requests.length, 1);
  h.requests[0].response.resolve(tokenResponse());
  await until(() => h.auth.getSnapshot().phase === "connected");
  saved({ origin, source: popup.source, data: { type: OAUTH_MESSAGE, state, code: CODE } });
  assert.equal(h.requests.length, 1);

  // The callback page posts only code and state, or a closed error; never a remote description or a token.
  const s = "s".repeat(43);
  assert.deepEqual(callbackMessage(`?state=${s}&code=${CODE}&arbitrary=private`, ""), { type: OAUTH_MESSAGE, state: s, code: CODE });
  assert.deepEqual(callbackMessage(`?state=${s}&error=RAW-SECRET&error_description=private`, ""), { type: OAUTH_MESSAGE, state: s, error: "authorization_failed" });
  assert.deepEqual(callbackMessage(`?state=${s}&code=x&access_token=secret`, ""), { type: OAUTH_MESSAGE, state: s, error: "invalid_callback" });
  assert.equal(parseOAuthMessage({ type: OAUTH_MESSAGE, state: s, code: CODE, token: "secret" }), null);
});

test("a token response is parsed strictly and bounded, its lifetime counted from the exchange start", async (t) => {
  const bad = [null, {}, { access_token: "x" }, { access_token: "x\n", expires_in: 60 },
    { access_token: "x".repeat(AUTH_LIMITS.tokenCharacters + 1), expires_in: 60 },
    ...[0, "60", AUTH_LIMITS.lifetimeSeconds + 1].map((expires_in) => ({ access_token: TOKEN, expires_in })),
    { access_token: TOKEN, expires_in: 60, token_type: "mac" }, { access_token: TOKEN, expires_in: 60, error: { code: 498, message: TOKEN } },
    { error: { message: TOKEN, details: [REFRESH] } },
    // Whose it is: a sign-in that does not say keeps no one's workspaces apart.
    { access_token: TOKEN, expires_in: 60 }, { access_token: TOKEN, expires_in: 60, username: " " },
  ];
  for (const data of bad) {
    const h = harness(t); await h.start(); h.emit(); h.requests[0].response.resolve(new Response(JSON.stringify(data)));
    await until(() => h.auth.getSnapshot().phase === "error");
    assert.equal(h.auth.getSnapshot().error, "invalid_token_response");
    assert.equal(h.auth.readConnection(), null);
    assert.equal(h.timers.size + h.listeners.size, 0);
    assert.equal(JSON.stringify([h.auth.getSnapshot(), h.notices]).includes(TOKEN), false);
  }
  for (const response of [new Response("not-json"), new Response("x".repeat(AUTH_LIMITS.responseBytes + 1), { headers: { "content-length": "1" } })]) {
    const h = harness(t); await h.start(); h.emit(); h.requests[0].response.resolve(response);
    await until(() => h.auth.getSnapshot().phase === "error");
    assert.equal(h.auth.getSnapshot().error, "invalid_token_response");
  }
  for (const status of [401, 500]) {
    const h = harness(t); await h.start(); h.emit(); h.requests[0].response.resolve(new Response(TOKEN, { status }));
    await until(() => h.auth.getSnapshot().phase === "error");
    assert.equal(h.auth.getSnapshot().error, "exchange_failed");
  }
  // A one-second token that arrives two seconds after the exchange began is already spent.
  const late = harness(t); await late.start(); late.emit(); late.jump(2000);
  late.requests[0].response.resolve(tokenResponse(TOKEN, 1));
  await until(() => late.auth.getSnapshot().phase === "error");
  assert.equal(late.auth.readConnection(), null);
});

test("a credential without a refresh token expires by its timer and at send time; disconnect and dispose clear it; an invalid portal opens nothing", async (t) => {
  const h = harness(t); await h.connect(TOKEN, 60, null);
  h.advance(60_000);
  assert.equal(h.auth.getSnapshot().phase, "expired");
  assert.equal(h.auth.readConnection(), null);
  assert.equal(h.timers.size, 0);
  await h.connect(TOKEN, 60, null);
  h.jump(60_000); // Background throttling: the timer has not run, but a send must not use expired auth.
  assert.equal(h.auth.readConnection(), null);
  assert.equal(h.auth.getSnapshot().phase, "expired");

  await h.connect();
  h.auth.disconnect();
  assert.equal(h.auth.readConnection(), null);
  assert.equal(h.timers.size + h.storage.items.size, 0);
  await h.connect(); h.auth.dispose(); h.auth.login();
  assert.equal(h.storage.items.size, 1, "disposing a page is not signing out");
  assert.equal(h.auth.readConnection(), null);
  assert.equal(h.timers.size + h.listeners.size, 0);

  const fresh = harness(t);
  fresh.auth.changePortal("http://localhost:4141");
  fresh.auth.login();
  assert.equal(fresh.auth.getSnapshot().error, "invalid_portal");
  assert.equal(fresh.popups.length, 0);
  // HTTPS only, and nothing a URL could smuggle; an Enterprise prefix is kept.
  for (const input of ["http://portal.example", "https://user:secret@portal.example", "https://portal.example?a=b", "https://portal.example/../other"]) assert.equal(normalizePortal(input), null, input);
  assert.equal(normalizePortal("https://Portal.example:8443/enterprise/portal/sharing/rest/")?.root, "https://portal.example:8443/enterprise/portal");

  // No client ID is built in: a first visit starts with an empty field, which is not yet an error, and signs in to nothing.
  const storage = memoryStorage(), remembered = rememberedClientId();
  const own = harness(t, { storage, remembered });
  assert.equal(own.auth.getSnapshot().clientIdInput, "");
  assert.equal(own.auth.getSnapshot().error, null);
  own.auth.login();
  assert.equal(own.popups.length, 0);
  // An invalid one opens nothing; a typed one signs in, refreshes, survives a reload and is remembered for the next tab.
  own.auth.changeClientId("not an id");
  own.auth.login();
  assert.equal(own.auth.getSnapshot().error, "invalid_client_id");
  assert.equal(own.popups.length, 0);
  own.auth.changeClientId(" OwnDeployment_1 ");
  assert.equal(own.auth.getSnapshot().clientId, "OwnDeployment_1");
  const popup = await own.connect(TOKEN, 120);
  assert.equal(new URL(popup.url).searchParams.get("client_id"), "OwnDeployment_1");
  assert.equal(new URLSearchParams(own.requests[0].init.body as URLSearchParams).get("client_id"), "OwnDeployment_1");
  assert.equal(remembered.getItem(CLIENT_ID_KEY), "OwnDeployment_1");
  assert.equal(harness(t, { remembered }).auth.getSnapshot().clientIdInput, "OwnDeployment_1");
  assert.equal(harness(t, { remembered: rememberedClientId("not an id") }).auth.getSnapshot().clientIdInput, "", "a stored value is untrusted");
  const reloaded = harness(t, { storage });
  assert.equal(reloaded.auth.getSnapshot().clientId, "OwnDeployment_1");
  reloaded.advance(120_000);
  assert.equal(new URLSearchParams(reloaded.requests[0].init.body as URLSearchParams).get("client_id"), "OwnDeployment_1");
  own.auth.changeClientId(PORTAL_CLIENT_ID);
  assert.equal(storage.items.size, 0, "changing the client ID forgets the credential");

  // A deployment built with a client ID uses only that one, on its Portal: neither is offered for change, the ID
  // is not remembered, and a credential kept from another client ID is dropped on reload.
  const built = harness(t, { storage, remembered: rememberedClientId("OwnDeployment_1"), builtInClientId: "BuiltInClient" });
  assert.deepEqual([built.auth.getSnapshot().clientId, built.auth.getSnapshot().fixedSignIn], ["BuiltInClient", true]);
  built.auth.changeClientId("Other");
  built.auth.changePortal("https://other.example");
  assert.deepEqual([built.auth.getSnapshot().clientId, built.auth.getSnapshot().portal], ["BuiltInClient", DEFAULT_PORTAL]);
  const builtPopup = await built.connect();
  assert.equal(new URL(builtPopup.url).searchParams.get("client_id"), "BuiltInClient");
  assert.equal(built.env.remembered.getItem(CLIENT_ID_KEY), "OwnDeployment_1");
  assert.equal(harness(t, { storage, builtInClientId: "BuiltInClient" }).auth.getSnapshot().phase, "connected");
  assert.equal(harness(t, { storage, builtInClientId: "AnotherBuild" }).auth.getSnapshot().phase, "signed_out");
});

test("a reload restores the stored credential; it is refreshed before expiry and once on a refusal, shared, and anything wrong is dropped", async (t) => {
  const storage = memoryStorage();
  const first = harness(t, { storage });
  await first.connect();
  assert.deepEqual([...storage.items.keys()], [CREDENTIAL_KEY]);
  assert.deepEqual(Object.keys(JSON.parse(storage.items.get(CREDENTIAL_KEY)!)).sort(), ["accessToken", "clientId", "expiresAt", "model", "portal", "refreshToken", "username"]);

  // The reload: connected before any request, so nothing sends the page to the sign-in.
  const h = harness(t, { storage }, undefined, 2000);
  assert.equal(h.auth.getSnapshot().phase, "connected");
  assert.equal(h.requests.length, 0);
  const settings = h.auth.readConnection()!;
  assert.equal(settings.token, TOKEN);

  // A minute before expiry, one refresh; a rotated refresh token replaces the stored one.
  h.advance(3600_000 - 60_000 - 1000 - 1);
  assert.equal(h.requests.length, 0);
  h.advance(1);
  assert.equal(h.requests.length, 1);
  const body = new URLSearchParams(h.requests[0].init.body as URLSearchParams);
  assert.equal(h.requests[0].url, `${DEFAULT_PORTAL}/sharing/rest/oauth2/token`);
  assert.deepEqual(Object.fromEntries(body), { f: "json", grant_type: "refresh_token", client_id: PORTAL_CLIENT_ID, refresh_token: REFRESH });
  h.requests[0].response.resolve(tokenResponse("TOKEN-2", 3600, "REFRESH-2", { refresh_token_expires_in: 7200 }));
  await until(() => settings.token === "TOKEN-2");
  assert.equal(JSON.parse(storage.items.get(CREDENTIAL_KEY)!).refreshToken, "REFRESH-2");
  assert.equal(h.auth.readConnection(), settings, "the same connection, refreshed: nothing made with it is made again");
  assert.equal(h.auth.getSnapshot().phase, "connected");

  // Refused: concurrent callers share one refresh and retry; a refusal of the refreshed token is final.
  const both = Promise.all([settings.onCredentialRejected!("TOKEN-2"), settings.onCredentialRejected!("TOKEN-2")]);
  await until(() => h.requests.length === 2);
  assert.equal(new URLSearchParams(h.requests[1].init.body as URLSearchParams).get("refresh_token"), "REFRESH-2");
  // A refresh may name no one: it is still the account that signed in.
  h.requests[1].response.resolve(tokenResponse("TOKEN-3", 3600, null, { username: undefined }));
  assert.deepEqual(await both, [true, true]);
  assert.equal(await settings.getToken!(), "TOKEN-3");
  assert.equal(h.auth.getSnapshot().username, "stub_user");
  assert.equal(await settings.onCredentialRejected!("TOKEN-2"), true, "an older token's refusal retries with the newer one");
  assert.equal(await settings.onCredentialRejected!("TOKEN-3"), false);
  assert.equal(h.requests.length, 2);
  assert.equal(h.auth.getSnapshot().error, "credential_rejected");
  assert.equal(storage.items.size, 0);
  assert.equal(JSON.stringify([h.auth.getSnapshot(), h.notices, first.notices]).match(/TOKEN-|REFRESH|SYNTHETIC/), null);

  // Expired at reload, with a refresh token: restoring, then a failed refresh signs out and forgets it.
  const now = 1000;
  const record = { portal: DEFAULT_PORTAL, clientId: PORTAL_CLIENT_ID, username: "stub_user", model: MODEL_PROFILES[0].model, accessToken: TOKEN, expiresAt: now - 1, refreshToken: REFRESH };
  storage.setItem(CREDENTIAL_KEY, JSON.stringify(record));
  const late = harness(t, { storage });
  assert.equal(late.auth.getSnapshot().phase, "exchanging");
  late.requests[0].response.resolve(new Response(JSON.stringify({ error: { code: 498 } })));
  await until(() => late.auth.getSnapshot().phase === "expired");
  assert.equal(storage.items.size, 0);

  // Storage is untrusted: another shape, a non-canonical portal, an unknown model, a spent credential.
  for (const bad of ["{", "[]", JSON.stringify({ ...record, expiresAt: now + 60_000, extra: 1 }),
    JSON.stringify({ ...record, portal: `${DEFAULT_PORTAL}/sharing/rest` }), JSON.stringify({ ...record, portal: "http://portal.example" }),
    JSON.stringify({ ...record, model: "other" }), JSON.stringify({ ...record, username: undefined }), JSON.stringify({ ...record, clientId: undefined }), JSON.stringify({ ...record, clientId: "a b" }), JSON.stringify({ ...record, refreshToken: undefined }),
    JSON.stringify({ ...record, refreshExpiresAt: now - 1 }), JSON.stringify({ ...record, accessToken: "x\n" })]) {
    storage.setItem(CREDENTIAL_KEY, bad);
    const r = harness(t, { storage });
    assert.equal(r.auth.getSnapshot().phase, "signed_out", bad);
    assert.equal(r.requests.length + storage.items.size, 0, bad);
  }

  // Changing the portal forgets it too.
  const c = harness(t, { storage }); await c.connect();
  c.auth.changePortal("https://other.example");
  assert.equal(storage.items.size, 0);
});
