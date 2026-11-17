/** The SDK contract our Portal header hook relies on, using the real SDK. */
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { PORTAL } from "../fixtures/map.js";
import { stub, STUB_TOKEN } from "../support/stubs.js";

const AUTH_MODULE = `/@fs${fileURLToPath(new URL("../../packages/map/src/arcgis/portal-request.browser-test.ts", import.meta.url))}`;

test("Portal JSON reads refuse redirects, including same-origin paths outside the REST root; credentials never enter SDK options or logs, and disposal stops authorizing", async ({ page }) => {
  await stub(page);
  const sent: { url: string; authorization?: string }[] = [];
  const logs: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/auth-contract/") && request.method() !== "OPTIONS") sent.push({ url: request.url(), authorization: request.headers()["authorization"] });
  });
  page.on("console", (message) => logs.push(message.text()));
  page.on("pageerror", (error) => logs.push(String(error)));
  await page.route(/\/auth-contract\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (url.pathname.endsWith("/same-origin-redirect")) return route.fulfill({ status: 307, headers: { ...headers, location: `${PORTAL}/outside-rest/auth-contract/redirected` } });
    if (url.pathname.endsWith("/redirect")) return route.fulfill({ status: 302, headers: { ...headers, location: "https://outside.example/auth-contract/redirected" } });
    return route.fulfill({ headers, json: url.pathname.endsWith("/denied")
      ? { error: { code: 403, message: `Refused ${STUB_TOKEN}`, details: [`Bearer ${STUB_TOKEN}`] } }
      : { ok: true } });
  });
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign in to ArcGIS" })).toBeVisible();
  const observed = await page.evaluate(async ({ authModule, portal, token }) => {
    const { authorizePortal, request } = await import(authModule);
    const controller = new AbortController();
    let current = token;
    let rejected = 0;
    const remove = authorizePortal(portal, () => ({
      getToken: async () => current,
      onCredentialRejected: async () => { rejected += 1; return false; },
    }), controller.signal);
    const read = async (url: string, signal?: AbortSignal) => {
      try { return JSON.stringify(await request(url, { signal, authMode: "anonymous", timeout: 2000 })); }
      catch (error) { return JSON.stringify(error); }
    };
    const responses = [];
    responses.push(await read(`${portal}/sharing/rest/auth-contract/ok`));
    current = `${token}-new`;
    responses.push(await read(`${portal}/sharing/rest/auth-contract/ok`));
    responses.push(await read(`${portal}/sharing/rest/auth-contract/denied`));
    responses.push(await read(`${portal}/sharing/rest/auth-contract/redirect`));
    responses.push(await read(`${portal}/sharing/rest/auth-contract/same-origin-redirect`));
    responses.push(await read(`${portal}.example/sharing/rest/auth-contract/ok`));
    responses.push(await read(`${portal}/sharing/rest-other/auth-contract/ok`));
    responses.push(await read(`${portal}/sharing/rest/%2e%2e/outside-rest/auth-contract/ok`));
    controller.abort();
    const beforeRemove = await read(`${portal}/sharing/rest/auth-contract/cancelled`, controller.signal);
    remove();
    responses.push(await read(`${portal}/sharing/rest/auth-contract/disposed`));
    return { responses, beforeRemove, rejected };
  }, { authModule: AUTH_MODULE, portal: PORTAL, token: STUB_TOKEN });

  expect(sent.slice(0, 5).map((entry) => entry.authorization)).toEqual([
    `Bearer ${STUB_TOKEN}`, `Bearer ${STUB_TOKEN}-new`, `Bearer ${STUB_TOKEN}-new`, `Bearer ${STUB_TOKEN}-new`, `Bearer ${STUB_TOKEN}-new`,
  ]);
  expect(sent.slice(5).every((entry) => !entry.authorization)).toBe(true);
  expect(sent.some((entry) => entry.url.includes("redirected")), "no redirect target was contacted, even on the same origin").toBe(false);
  expect(observed.rejected, "403 is not an expired token").toBe(0);
  expect(sent.some((entry) => entry.url.includes("cancelled"))).toBe(false);
  expect(observed.responses[2]).toContain("The account cannot access this map");
  expect(JSON.stringify([observed, logs, sent.map((entry) => entry.url)])).not.toContain(STUB_TOKEN);
});
