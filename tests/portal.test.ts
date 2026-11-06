import assert from "node:assert/strict";
import test from "node:test";
import { authorizationURL, normalizePortal, pkceChallenge, randomPKCEValue } from "@agentic-workspace/core/auth/portal.js";
import { callbackMessage, OAUTH_MESSAGE, parseOAuthMessage } from "@agentic-workspace/core/auth/oauth-message.js";
import { CALLBACK_PATH, DEFAULT_MODEL, DEFAULT_PORTAL, MODEL_PROFILES, PORTAL_CLIENT_ID } from "@agentic-workspace/core/model/connection-config.js";

test("proposed profiles are explicit HTTPS Responses targets, Astra default, no localhost discovery", () => {
  assert.deepEqual(MODEL_PROFILES.map(({ label, model, baseURL }) => [label, model, baseURL]), [
    ["GPT-6 Astra", "gpt-6-astra", "https://aimodelsdev.arcgis.com/gpt-6-astra/openai/v1"],
    ["GPT-6 Sol", "gpt-6-sol", "https://aimodelsdev.arcgis.com/gpt-6-sol/openai/v1"],
  ]);
  assert.equal(DEFAULT_MODEL, "gpt-6-astra");
  assert.equal(DEFAULT_PORTAL, "https://devext.arcgis.com");
  assert.equal(PORTAL_CLIENT_ID, "HpuiPucqx1hl0T0P");
  assert.equal(CALLBACK_PATH, "/oauth-callback.html");
  assert.ok(Object.isFrozen(MODEL_PROFILES) && MODEL_PROFILES.every(Object.isFrozen));
});

test("Portal normalization preserves Enterprise prefixes and only permits unambiguous HTTPS URLs", () => {
  for (const input of ["https://portal.example", "https://portal.example/", "https://portal.example/sharing/rest", "https://portal.example/sharing/rest/"]) {
    assert.equal(normalizePortal(input)?.root, "https://portal.example");
    assert.equal(normalizePortal(input)?.token, "https://portal.example/sharing/rest/oauth2/token");
  }
  assert.equal(normalizePortal(" https://Portal.example:8443/enterprise/portal/sharing/rest/ ")?.root, "https://portal.example:8443/enterprise/portal");
  for (const input of ["", "http://portal.example", "http://localhost:4141", "javascript:alert(1)", "https://user:secret@portal.example", "https://@portal.example",
    "https://portal.example?", "https://portal.example#", "https://portal.example?a=b", "https://portal.example/#fragment", "https://portal.example/sharing/rest/oauth2/token",
    "https://portal.example/sharing", "https://portal.example/../other", "https://portal.example/%2e%2e/other", "https://portal.example/a%2fb", "https://portal.example/a%5cb", "https://portal.example/\\other", "https://portal.example//x", "https://portal.example/x\ny", "https://portal.example/%0a", "https://portal.example/%00", "https://portal.example/%7f", "x".repeat(2049)]) assert.equal(normalizePortal(input), null, input);
});

test("PKCE uses fresh 256-bit state/verifier and the RFC7636 S256 vector", async () => {
  const generated = new Set(Array.from({ length: 50 }, () => randomPKCEValue(globalThis.crypto)));
  assert.equal(generated.size, 50);
  assert.ok([...generated].every((value) => /^[A-Za-z0-9_-]{43}$/.test(value)));
  assert.equal(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", globalThis.crypto), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  const portal = normalizePortal("https://portal.example/enterprise")!;
  const url = new URL(authorizationURL(portal, PORTAL_CLIENT_ID, "http://127.0.0.1:4174/oauth-callback.html", "state", "challenge"));
  assert.equal(url.origin + url.pathname, "https://portal.example/enterprise/sharing/rest/oauth2/authorize");
  assert.deepEqual(Object.fromEntries(url.searchParams), { client_id: PORTAL_CLIENT_ID, response_type: "code", redirect_uri: "http://127.0.0.1:4174/oauth-callback.html", state: "state", code_challenge: "challenge", code_challenge_method: "S256", expiration: "60" });
  assert.equal(url.searchParams.has("client_secret"), false);
});

const state = "s".repeat(43), code = "synthetic-code-NOT-REAL";
test("callback emits only code/state or closed errors; never remote descriptions, tokens or endpoints", () => {
  assert.deepEqual(callbackMessage(`?state=${state}&code=${code}&arbitrary=private`, ""), { type: OAUTH_MESSAGE, state, code });
  assert.deepEqual(callbackMessage(`?state=${state}&error=access_denied&error_description=private`, ""), { type: OAUTH_MESSAGE, state, error: "denied" });
  assert.deepEqual(callbackMessage(`?state=${state}&error=RAW-SECRET`, ""), { type: OAUTH_MESSAGE, state, error: "authorization_failed" });
  for (const query of [`state=${state}&code=x&code=y`, `state=${state}&code=x&error=secret`, `state=${state}&code=x&access_token=secret`, `state=${state}&code=${"x".repeat(4097)}`, `state=${state}&code=a%0Ab`, `state=${state}`]) {
    assert.deepEqual(callbackMessage(`?${query}`, ""), { type: OAUTH_MESSAGE, state, error: "invalid_callback" });
  }
  for (const query of ["code=x", `state=${state}&state=${state}&code=x`, "state=short&code=x", "s".repeat(13000)]) assert.equal(callbackMessage(`?${query}`, ""), null);
  assert.deepEqual(callbackMessage(`?state=${state}&code=x`, "#access_token=secret"), { type: OAUTH_MESSAGE, state, error: "invalid_callback" });
});

test("message protocol rejects extra fields, getters, invalid state/code and unbounded errors", () => {
  const good = { type: OAUTH_MESSAGE, state, code };
  assert.deepEqual(parseOAuthMessage(good), good);
  for (const value of [null, [], { ...good, token: "secret" }, { ...good, state: "bad" }, { ...good, code: "" }, { ...good, code: "a b" }, { ...good, code: "x".repeat(4097) }, { type: OAUTH_MESSAGE, state, error: "remote-error" }, Object.create(good)]) assert.equal(parseOAuthMessage(value), null);
  const getter = Object.defineProperty({ type: OAUTH_MESSAGE, state }, "code", { enumerable: true, get() { throw new Error("must not evaluate"); } });
  assert.equal(parseOAuthMessage(getter), null);
});
