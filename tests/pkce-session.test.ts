import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { AUTH_LIMITS, authErrorMessage, createPKCESession, type AuthEnvironment, type AuthPopup } from "../src/auth/pkce-session.js";
import { OAUTH_MESSAGE } from "../src/auth/oauth-message.js";
import { pkceChallenge } from "../src/auth/portal.js";
import { DEFAULT_PORTAL, MODEL_PROFILES, PORTAL_CLIENT_ID } from "../src/connection-config.js";
import { createDefinitionDialogue } from "../src/agent/definition-dialogue.js";
import { createRecordDialogue } from "../src/agent/record-dialogue.js";
import { createDemoSession } from "../src/ui-bridge.js";
import { specimenDefinition } from "./fixtures/definition-fixtures.js";

const origin = "http://127.0.0.1:4174";
const TOKEN = "SYNTHETIC-access-token-NOT-REAL";
const REFRESH = "SYNTHETIC-refresh-token-NEVER-RETAIN";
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
const tokenResponse = (token = TOKEN, seconds = 3600) => new Response(JSON.stringify({ access_token: token, expires_in: seconds, token_type: "bearer", refresh_token: REFRESH }));
type Message = Parameters<Parameters<AuthEnvironment["listen"]>[0]>[0];
function harness(t: TestContext, overrides: Partial<AuthEnvironment> = {}, onChange?: (notice: string) => void) {
  let now = 1000, serial = 0;
  const timers = new Map<number, { when: number; callback: () => void }>();
  const listeners = new Set<(event: Message) => void>();
  const popups: (AuthPopup & { closed: boolean; url: string; closes: number })[] = [];
  const requests: { url: string; init: RequestInit; response: ReturnType<typeof deferred<Response>> }[] = [];
  const notices: string[] = [];
  const env: AuthEnvironment = {
    origin, crypto: globalThis.crypto, now: () => now,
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
  const connect = async (token = TOKEN, seconds = 3600) => {
    const popup = await start(); emit(popup);
    requests.at(-1)!.response.resolve(tokenResponse(token, seconds));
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
  return { auth, env, notices, popups, requests, timers, listeners, start, emit, connect, advance, jump(ms: number) { now += ms; } };
}

test("popup opens synchronously before crypto; exact S256 authorize and browser-direct token request", async (t) => {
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
  assert.equal(h.auth.readConnection()?.baseURL, MODEL_PROFILES[0].baseURL);
  assert.equal(h.timers.size, 1, "only expiry timer survives success");
  const publicJSON = JSON.stringify([h.auth, publicSnapshots, h.notices]);
  for (const secret of [TOKEN, REFRESH, CODE, body.get("code_verifier")!, url.searchParams.get("state")!]) assert.equal(publicJSON.includes(secret), false);
  assert.ok(publicSnapshots.every(Object.isFrozen));
});

test("exact origin/source/state and single use are mandatory, including callback errors", async (t) => {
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
});

for (const action of ["cancel", "disconnect", "model", "portal-ABA", "dispose", "timeout", "closed"] as const) {
  test(`${action} invalidates a pending popup and late callback without retaining resources`, async (t) => {
    const h = harness(t), popup = await h.start();
    const listener = [...h.listeners][0], state = new URL(popup.url).searchParams.get("state");
    if (action === "cancel") h.auth.cancel();
    if (action === "disconnect") h.auth.disconnect();
    if (action === "model") h.auth.changeModel("gpt-6-sol");
    if (action === "portal-ABA") { h.auth.changePortal("https://enterprise.example/portal"); h.auth.changePortal(DEFAULT_PORTAL); }
    if (action === "dispose") h.auth.dispose();
    if (action === "timeout") h.advance(AUTH_LIMITS.timeoutMs);
    if (action === "closed") { popup.closed = true; h.advance(AUTH_LIMITS.pollMs); }
    listener({ origin, source: popup.source, data: { type: OAUTH_MESSAGE, state, code: CODE } });
    assert.equal(h.requests.length, 0);
    assert.equal(h.auth.readConnection(), null);
    assert.equal(h.listeners.size, 0);
    assert.equal(h.timers.size, 0);
    assert.equal(popup.closed, true);
  });
}

test("popup blocked, crypto failure and closed remote errors have safe, nonsecret statuses", async (t) => {
  const blocked = harness(t, { openPopup: () => null });
  blocked.auth.login();
  assert.equal(blocked.auth.getSnapshot().error, "popup_blocked");
  assert.equal(blocked.listeners.size + blocked.timers.size + blocked.requests.length, 0);
  const crypto = { getRandomValues() { throw new Error(TOKEN); } } as unknown as Crypto;
  const broken = harness(t, { crypto });
  broken.auth.login();
  assert.equal(broken.popups.length, 1);
  assert.equal(broken.auth.getSnapshot().error, "crypto_unavailable");
  assert.equal(broken.listeners.size + broken.timers.size + broken.requests.length, 0);
  for (const error of ["denied", "authorization_failed", "invalid_callback"] as const) {
    const h = harness(t), popup = await h.start();
    h.emit(popup, { data: { type: OAUTH_MESSAGE, state: new URL(popup.url).searchParams.get("state"), error } });
    assert.equal(h.auth.getSnapshot().error, error);
    assert.ok(!authErrorMessage(error)?.includes(TOKEN));
    assert.equal(h.listeners.size + h.timers.size + h.requests.length, 0);
  }
});

test("late crypto cannot navigate or clear a newer login", async (t) => {
  const oldDigest = deferred<ArrayBuffer>();
  let calls = 0;
  const crypto = { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto), subtle: {
    digest(algorithm: AlgorithmIdentifier, data: BufferSource) { return ++calls === 1 ? oldDigest.promise : globalThis.crypto.subtle.digest(algorithm, data); },
  } } as unknown as Crypto;
  const h = harness(t, { crypto });
  h.auth.login();
  h.auth.cancel();
  const next = await h.start();
  oldDigest.resolve(new ArrayBuffer(32));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(h.popups[0].url, "");
  assert.ok(next.url);
  assert.equal(next.closed, false);
  assert.equal(h.auth.getSnapshot().phase, "authorizing");
  h.emit(next); h.requests[0].response.resolve(tokenResponse());
  await until(() => h.auth.getSnapshot().phase === "connected");
});

for (const late of ["success", "failure"] as const) {
  test(`cancelled exchange late ${late} cannot override or clean up a newer login`, async (t) => {
    const h = harness(t);
    await h.start(); h.emit(); const old = h.requests[0];
    h.auth.cancel();
    assert.equal(old.init.signal?.aborted, true);
    const next = await h.start();
    const before = h.auth.getSnapshot();
    if (late === "success") old.response.resolve(tokenResponse("SYNTHETIC-OLD")); else old.response.reject(new Error(TOKEN));
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(h.auth.getSnapshot(), before);
    assert.equal(next.closed, false);
    assert.equal(h.listeners.size, 1);
    h.emit(next); h.requests[1].response.resolve(tokenResponse("SYNTHETIC-NEW"));
    await until(() => h.auth.getSnapshot().phase === "connected");
    assert.equal(h.auth.readConnection()?.token, "SYNTHETIC-NEW");
  });
}

test("exchange timeout aborts fetch; disposal or cancellation cancels an active body reader", async (t) => {
  const h = harness(t);
  await h.start(); h.emit();
  h.advance(AUTH_LIMITS.timeoutMs);
  assert.equal(h.auth.getSnapshot().error, "timeout");
  assert.equal(h.requests[0].init.signal?.aborted, true);
  assert.equal(h.timers.size + h.listeners.size, 0);
  for (const action of ["cancel", "dispose"] as const) {
    let reading = false, cancelled = 0;
    const stream = new ReadableStream<Uint8Array>({ pull() { reading = true; }, cancel() { cancelled++; } }, { highWaterMark: 0 });
    const running = harness(t);
    await running.start(); running.emit(); running.requests[0].response.resolve(new Response(stream));
    await until(() => reading);
    running.auth[action]();
    await until(() => cancelled === 1);
    assert.equal(running.auth.readConnection(), null);
    assert.equal(running.timers.size + running.listeners.size, 0);
  }
});

test("token response parsing is strict, bounded and discards remote errors/refresh tokens", async (t) => {
  const bad = [null, [], {}, { access_token: "x" }, { access_token: " x", expires_in: 60 }, { access_token: "x\n", expires_in: 60 },
    { access_token: "界", expires_in: 60 }, { access_token: "x".repeat(AUTH_LIMITS.tokenCharacters + 1), expires_in: 60 },
    ...[0, -1, 1.5, "60", null, AUTH_LIMITS.lifetimeSeconds + 1].map((expires_in) => ({ access_token: TOKEN, expires_in })),
    { access_token: TOKEN, expires_in: 60, token_type: "mac" }, { access_token: TOKEN, expires_in: 60, error: { code: 498, message: TOKEN } },
    { error: { message: TOKEN, details: [REFRESH] } },
  ];
  for (const data of bad) {
    const h = harness(t); await h.start(); h.emit(); h.requests[0].response.resolve(new Response(JSON.stringify(data)));
    await until(() => h.auth.getSnapshot().phase === "error");
    assert.equal(h.auth.getSnapshot().error, "invalid_token_response");
    assert.equal(h.auth.readConnection(), null);
    assert.equal(h.timers.size + h.listeners.size, 0);
    assert.equal(JSON.stringify([h.auth.getSnapshot(), h.notices]).includes(TOKEN), false);
  }
  for (const response of [new Response("not-json"), new Response(new Uint8Array([255])), new Response("x".repeat(AUTH_LIMITS.responseBytes + 1), { headers: { "content-length": "1" } })]) {
    const h = harness(t); await h.start(); h.emit(); h.requests[0].response.resolve(response);
    await until(() => h.auth.getSnapshot().phase === "error");
    assert.equal(h.auth.getSnapshot().error, "invalid_token_response");
  }
  for (const status of [400, 401, 403, 500, 302]) {
    const h = harness(t); await h.start(); h.emit(); h.requests[0].response.resolve(new Response(TOKEN, { status }));
    await until(() => h.auth.getSnapshot().phase === "error");
    assert.equal(h.auth.getSnapshot().error, "exchange_failed");
  }
});

test("model changes preserve valid same-Portal credential, invalidate rejection snapshots, and never fetch", async (t) => {
  const h = harness(t); await h.connect();
  const previous = h.auth.readConnection()!;
  h.auth.changeModel("gpt-6-sol");
  assert.equal(h.auth.readConnection()?.token, TOKEN);
  assert.equal(h.auth.readConnection()?.baseURL, MODEL_PROFILES[1].baseURL);
  previous.onCredentialRejected?.();
  assert.equal(h.auth.getSnapshot().phase, "connected");
  assert.equal(h.requests.length, 1);
  assert.equal(h.popups.length, 1);
  h.auth.changePortal("https://enterprise.example/portal/sharing/rest");
  assert.equal(h.auth.readConnection(), null);
  const popup = await h.start();
  assert.equal(new URL(popup.url).pathname, "/portal/sharing/rest/oauth2/authorize");
  h.emit(popup);
  assert.equal(h.requests[1].url, "https://enterprise.example/portal/sharing/rest/oauth2/token");
  h.requests[1].response.resolve(tokenResponse());
  await until(() => h.auth.getSnapshot().phase === "connected");
  assert.equal(h.auth.readConnection()?.baseURL, MODEL_PROFILES[1].baseURL);
});

test("expiry uses timer and send-time check; replacement, ABA and old rejection cannot revoke new auth", async (t) => {
  const h = harness(t); await h.connect(TOKEN, 60);
  const original = h.auth.readConnection()!;
  h.advance(60_000);
  assert.equal(h.auth.getSnapshot().phase, "expired");
  assert.equal(h.auth.readConnection(), null);
  assert.equal(h.timers.size, 0);
  await h.connect(TOKEN, 60);
  original.onCredentialRejected?.();
  assert.equal(h.auth.getSnapshot().phase, "connected");
  h.jump(60_000); // Background throttling: timer has not run, but send must not use expired auth.
  assert.equal(h.auth.readConnection(), null);
  assert.equal(h.auth.getSnapshot().phase, "expired");
  assert.equal(h.timers.size, 0);
  await h.connect();
  const beforeABA = h.auth.readConnection()!;
  h.auth.changePortal("https://other.example"); h.auth.changePortal(DEFAULT_PORTAL);
  await h.connect(); // Same synthetic token deliberately reused to prove generation, not string equality.
  beforeABA.onCredentialRejected?.();
  assert.equal(h.auth.getSnapshot().phase, "connected");
  h.auth.readConnection()!.onCredentialRejected?.();
  assert.equal(h.auth.getSnapshot().error, "credential_rejected");
  assert.equal(h.auth.readConnection(), null);
  assert.equal(h.timers.size, 0);
});

test("post-confirm expiry read invalidates both dialogues during activation without changing the original Host or draft", async (t) => {
  const session = createDemoSession(specimenDefinition());
  const definition = createDefinitionDialogue(async (_config, input) => ({ text: "Synthetic proposal", candidate: specimenDefinition(input.identity), modelCalls: 2, proposalAttempts: 1 }));
  const record = createRecordDialogue(session, async () => ({ text: "Synthetic draft", candidate: { specimenCode: "SYNTHETIC-proposal", custodian: "", storageMode: "chilled" }, modelCalls: 2, proposalAttempts: 1 }));
  t.after(() => { definition.dispose(); record.dispose(); session.dispose(); });
  let revision = 0;
  const h = harness(t, {}, (notice) => { revision++; definition.reset(notice); record.reset(notice); });
  await h.connect(TOKEN, 60);
  assert.equal(session.handleAction({ name: "record.create", surfaceId: "specimen-form", sourceComponentId: "save", context: {
    submissionId: session.host.getSnapshot().submissionId,
    field_specimenCode: "SYNTHETIC-saved", field_custodian: "", field_storageMode: "ambient",
  } }).ok, true);
  const model = session.runtime.getState().surfaces.find((surface) => surface.id === "specimen-form")!.dataModel;
  model.set("/draft/specimenCode", "SYNTHETIC-manual-draft");
  const host = session.host.getSnapshot(), draft = structuredClone(model.get("/draft"));
  assert.equal(await definition.send("definition", h.auth.readConnection()), true);
  assert.equal(await record.send("record", h.auth.readConnection()), true);
  assert.ok(record.getSnapshot().pending);
  const candidate = definition.getSnapshot().pending!, before = revision;
  assert.equal(definition.activate(candidate.candidateId, (input) => {
    const prepared = createDemoSession(input);
    try {
      h.jump(60_000); // Native confirm held the event loop: wall time advances, timers cannot run.
      assert.equal(h.auth.getSnapshot().phase, "connected");
      if (!h.auth.readConnection() || revision !== before || definition.getSnapshot().pending !== candidate) return false;
      assert.fail("expired authorization must never reach the session swap");
    } finally { prepared.dispose(); }
  }), false);
  assert.equal(h.auth.getSnapshot().phase, "expired");
  assert.equal(h.timers.size, 0);
  for (const dialogue of [definition, record]) {
    assert.equal(dialogue.getSnapshot().phase, "idle");
    assert.equal(dialogue.getSnapshot().pending, null);
    assert.equal(dialogue.getSnapshot().messages.length, 0);
    assert.equal(dialogue.getSnapshot().error, null);
    assert.match(dialogue.getSnapshot().notice, /凭据已过期/);
  }
  assert.deepEqual(session.host.getSnapshot(), host);
  assert.deepEqual(model.get("/draft"), draft);
  assert.equal(definition.activate(candidate.candidateId, () => { throw new Error("stale activation"); }), false);
  h.advance(1);
  assert.match(definition.getSnapshot().notice, /凭据已过期/);
});

test("late exchange after Portal A-B-A cannot publish or replace a fresh authorization", async (t) => {
  const h = harness(t); await h.start(); h.emit();
  const old = h.requests[0];
  h.auth.changePortal("https://other.example/portal"); h.auth.changePortal(DEFAULT_PORTAL);
  await h.connect("SYNTHETIC-new-ABA-token");
  old.response.resolve(tokenResponse("SYNTHETIC-stale-ABA-token"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(h.auth.readConnection()?.token, "SYNTHETIC-new-ABA-token");
  assert.equal(old.init.signal?.aborted, true);
  assert.equal(h.timers.size, 1);
});

test("token lifetime is measured conservatively from exchange start, not late response arrival", async (t) => {
  const h = harness(t); await h.start(); h.emit(); h.jump(2000);
  h.requests[0].response.resolve(tokenResponse(TOKEN, 1));
  await until(() => h.auth.getSnapshot().phase === "error");
  assert.equal(h.auth.getSnapshot().error, "invalid_token_response");
  assert.equal(h.auth.readConnection(), null);
  assert.equal(h.timers.size, 0);
});

test("oversized declared token body cancels without reading and never enters public state", async (t) => {
  let reads = 0, cancelled = 0;
  const stream = new ReadableStream<Uint8Array>({ pull() { reads++; }, cancel() { cancelled++; } }, { highWaterMark: 0 });
  const h = harness(t); await h.start(); h.emit();
  h.requests[0].response.resolve(new Response(stream, { headers: { "content-length": String(AUTH_LIMITS.responseBytes + 1) } }));
  await until(() => h.auth.getSnapshot().phase === "error");
  assert.equal(h.auth.getSnapshot().error, "invalid_token_response");
  assert.equal(reads, 0); assert.equal(cancelled, 1);
});

test("invalid Portal input cannot open a popup; disconnect and dispose clear private credential", async (t) => {
  const h = harness(t); await h.connect();
  h.auth.changePortal("http://localhost:4141");
  h.auth.login();
  assert.equal(h.auth.getSnapshot().portal, null);
  assert.equal(h.auth.getSnapshot().error, "invalid_portal");
  assert.equal(h.auth.readConnection(), null);
  assert.equal(h.popups.length, 1);
  h.auth.changePortal(DEFAULT_PORTAL); await h.connect();
  h.auth.disconnect();
  assert.equal(h.auth.readConnection(), null);
  assert.equal(h.timers.size, 0);
  await h.connect(); h.auth.dispose(); h.auth.login();
  assert.equal(h.auth.readConnection(), null);
  assert.equal(h.timers.size + h.listeners.size, 0);
});
