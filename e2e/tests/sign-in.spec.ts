import type { BrowserContext } from "@playwright/test";

import { FEATURES, ITEM, ITEM_DATA, ITEM_ID, LAYER_ID, LAYER_URL, OTHER_ITEM_ID, PORTAL } from "../fixtures/map.js";
import { expect, test } from "../support/test.js";
import { CLIENT_ID, CREDENTIAL_KEY, seedCredential, stub, STUB_TOKEN } from "../support/stubs.js";

const APP = `/chat?webmap=${ITEM_ID}`;

/** The Portal's own page, which sends its user back with a code. */
const authorize = (context: BrowserContext) => context.route(`${PORTAL}/sharing/rest/oauth2/authorize?*`, (route) => {
  const asked = new URL(route.request().url()).searchParams;
  const back = `${asked.get("redirect_uri")}?${new URLSearchParams({ code: "e2e-code", state: asked.get("state")! })}`;
  return route.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(back)})</script>` });
});

test("a stored credential opens a private web map and its private layers without another sign-in, the token only in a header to the portal's own server, and a reload keeps the authorization", async ({ page }) => {
  const stubs = await stub(page, { privateMap: true, privateLayers: true });
  const logs: string[] = [];
  page.on("console", (message) => logs.push(message.text()));
  await seedCredential(page);
  await page.goto(APP);

  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  await expect(composer).toBeVisible();
  await expect(page.getByRole("button", { name: /^Account: / })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/chat");

  await page.reload();
  await expect(composer).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/chat");
  expect(await page.evaluate((key) => sessionStorage.getItem(key), CREDENTIAL_KEY)).not.toBeNull();
  expect(stubs.modelRequests).toHaveLength(0);
  const itemRequests = stubs.requests.filter((request) => request.url.includes(`/content/items/${ITEM_ID}`));
  expect(itemRequests.some((request) => request.url.includes("/data"))).toBe(true);
  expect(itemRequests.every((request) => request.headers["authorization"] === `Bearer ${STUB_TOKEN}`)).toBe(true);
  const layerRequests = () => stubs.requests.filter((request) => request.url.startsWith(LAYER_URL));
  await expect.poll(() => layerRequests().some((request) => request.url.startsWith(`${LAYER_URL}/query`)), "the map drew its features").toBe(true);
  // Development's REST query asks only a layer of the open map, by its title or id, through the map's own requests: so the
  // credential goes only as their header, checked below, and an address that is not one of the map's is never asked.
  type RestQuery = (layer: string, parameters: Record<string, string | number | boolean>) => Promise<unknown>;
  const restQuery = (layer: string, parameters: Record<string, string | number | boolean>) =>
    page.evaluate(([layer, parameters]) => (window as unknown as { restQuery: RestQuery }).restQuery(layer, parameters), [layer, parameters] as const);
  const elsewhere = "https://elsewhere.invalid/arcgis/rest/services/Other/FeatureServer/0";
  await expect(restQuery(elsewhere, { where: "1=1", returnCountOnly: true })).rejects.toThrow(/is not one of this map's layers: "ChicagoCr"/);
  await expect(restQuery("ChicagoCr", { where: "1=1", token: "x" })).rejects.toThrow(/may not set token/);
  expect(await restQuery("ChicagoCr", { where: "1=1", returnCountOnly: true })).toEqual({ count: FEATURES.length });
  expect(stubs.requests.some((request) => request.url.includes("elsewhere.invalid"))).toBe(false);
  for (const request of layerRequests()) {
    expect(request.headers["x-esri-authorization"], request.url).toBe(`Bearer ${STUB_TOKEN}`);
    // A preflight with a query is refused by hosted servers for f=pbf: posted, the URL has none.
    expect([request.method, new URL(request.url).search], request.url).toEqual(["POST", ""]);
    expect(request.headers["authorization"]).toBeUndefined();
  }
  expect(stubs.requests.filter((request) => request.url.includes("/rest/info")).every((request) => !request.headers["x-esri-authorization"])).toBe(true);
  expect(stubs.aborted).toEqual([]);
  expect([...stubs.requests.map((request) => request.url), ...logs].join("\n")).not.toContain(STUB_TOKEN);
});

test("without a stored credential, the app sends you to the sign-in and back: to a new chat's map, and to a saved chat", async ({ page }) => {
  await stub(page, { model: [{ say: "Theft." }] });
  await authorize(page.context());
  await page.context().route(`${PORTAL}/sharing/rest/oauth2/token`, (route) => route.fulfill({
    headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type" },
    json: { access_token: STUB_TOKEN, expires_in: 7200, token_type: "bearer", username: "stub_user", refresh_token: "e2e-refresh-not-a-credential" },
  }));
  const signInAndBack = async (address: string) => {
    const button = page.getByRole("button", { name: "Sign in to ArcGIS" });
    await expect(button).toBeVisible();
    const url = new URL(page.url());
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("next")).toBe(address);
    await button.click();
    await expect(page).toHaveURL(new URL(address, url).href);
  };
  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  await page.goto(APP);
  await page.getByRole("textbox", { name: "Portal URL" }).fill(PORTAL);
  await page.getByRole("textbox", { name: "Client ID" }).fill(CLIENT_ID);
  await signInAndBack(APP);
  await expect(composer).toBeEnabled();
  await composer.fill("Which type is most common?");
  await composer.press("Enter");
  await expect(page).toHaveURL(/\/chat\?id=\w+$/);
  const saved = new URL(page.url());
  await expect(page.getByText("Theft.", { exact: true })).toBeVisible();

  // Its address opened with no sign-in in the tab.
  await page.evaluate((key) => sessionStorage.removeItem(key), CREDENTIAL_KEY);
  await page.goto(saved.pathname + saved.search);
  await signInAndBack(saved.pathname + saved.search);
  await expect(page.getByText("Theft.", { exact: true })).toBeVisible();
  await expect(composer).toBeEnabled();
});

test("a failed private map or layer ends loading without signing out; retry works, and unfinished loads time out or are cancelled on map changes and sign-out", async ({ page }) => {
  let denyLayer = false;
  const stubs = await stub(page, { privateMap: true, layer: (layer) => denyLayer ? { error: { code: 499, message: "This layer requires its own authorization." } } : layer });
  await seedCredential(page);
  let denyItem = true;
  let holdItem = false;
  let release!: () => void;
  let held = new Promise<void>((resolve) => { release = resolve; });
  const itemURL = `${PORTAL}/sharing/rest/content/items/${ITEM_ID}`;
  const logs: string[] = [];
  page.on("console", (message) => logs.push(message.text()));
  page.on("pageerror", (error) => logs.push(String(error)));
  await page.route(`${itemURL}?*`, async (route) => {
    if (holdItem) await held;
    if (denyItem) return route.fulfill({ json: { error: { code: 403, message: `Access denied: ${STUB_TOKEN}` } }, headers: { "access-control-allow-origin": "*" } });
    return route.fallback();
  });
  await page.addInitScript(({ portal, itemId }) => {
    localStorage.setItem("agentic-workspace/app/private-map", JSON.stringify({
      id: "private-map", version: 1, savedAt: "2026-11-16T00:00:00Z",
      definition: { title: "Feature finder", map: { portal, itemId }, intent: "Help users find features." },
    }));
  }, { portal: PORTAL, itemId: ITEM_ID });
  await page.clock.install();
  await page.goto("/build?app=private-map");
  const choose = async (itemId: string) => {
    await page.getByRole("button", { name: /^Map: / }).click();
    await page.getByRole("textbox", { name: "Web map item id" }).fill(itemId);
    await page.getByRole("button", { name: "Open", exact: true }).click();
  };
  // The workspace keeps an empty alert region of its own for layout announcements.
  const error = page.getByRole("alert").filter({ hasText: "The map did not load" });
  await expect(error).toContainText("cannot access this map");
  await page.getByRole("textbox", { name: "App title" }).fill("Changed before the map loaded");
  await expect(page.getByRole("button", { name: /^Map: Could not load/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Save \(/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: /^Account: / })).toBeVisible();
  expect(await page.evaluate((key) => sessionStorage.getItem(key), CREDENTIAL_KEY)).not.toBeNull();

  denyItem = false;
  denyLayer = true;
  await error.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(error).toContainText("Check its service, your access to it");
  await expect(page.getByRole("button", { name: /^Account: / })).toBeVisible();

  denyLayer = false;
  await error.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Map: / })).toHaveAccessibleName(/^Map: (?!Loading|Could not load)/);
  await expect(error).toHaveCount(0);

  await expect(page.getByRole("button", { name: /^Save \(/ })).toBeEnabled();

  // An unanswered item has a deadline too: the SDK Portal request otherwise uses timeout: 0.
  await page.goto("/build");
  holdItem = true;
  const timedItem = page.waitForRequest((request) => request.url().startsWith(`${itemURL}?`));
  await choose(ITEM_ID);
  await timedItem;
  await page.clock.fastForward(62_001);
  await expect(error).toContainText("took too long to load");
  release();
  holdItem = false;
  await error.getByRole("button", { name: "Retry", exact: true }).click();
  const ideas = page.getByRole("button", { name: "Explore app ideas" });
  await expect(ideas).toBeEnabled();
  await expect(page.getByRole("region", { name: "Live", exact: true })).toHaveCount(0);

  // Start another load with an unanswered item, then change away while it is pending.
  await page.reload();
  holdItem = true;
  held = new Promise<void>((resolve) => { release = resolve; });
  const pendingItem = page.waitForRequest((request) => request.url().startsWith(`${itemURL}?`));
  await choose(ITEM_ID);
  const pending = await pendingItem;
  const cancelled = page.waitForEvent("requestfailed", (request) => request === pending);
  await choose(OTHER_ITEM_ID);
  await cancelled;
  await expect(page.getByRole("button", { name: /^Map: ChicagoCr without arrests/ })).toBeVisible();
  release();
  await expect(ideas).toBeEnabled();

  held = new Promise<void>((resolve) => { release = resolve; });
  const signingOutItem = page.waitForRequest((request) => request.url().startsWith(`${itemURL}?`));
  await choose(ITEM_ID);
  const signingOut = await signingOutItem;
  const stopped = page.waitForEvent("requestfailed", (request) => request === signingOut);
  await page.getByRole("button", { name: /^Account: / }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await stopped;
  release();
  await expect(page.getByRole("button", { name: "Sign in to ArcGIS" })).toBeVisible();
  expect(await page.evaluate((key) => sessionStorage.getItem(key), CREDENTIAL_KEY)).toBeNull();
  expect(logs.join("\n")).not.toContain(STUB_TOKEN);
  expect(stubs.requests.map((request) => request.url).join("\n")).not.toContain(STUB_TOKEN);
});


test("a Portal 498 refreshes a locally unexpired credential once; a second rejection stops, and sign-out during refresh cannot retry an old map", async ({ page }) => {
  const stubs = await stub(page);
  const refreshToken = "e2e-refresh-not-a-credential";
  await seedCredential(page, refreshToken);
  const itemURL = `${PORTAL}/sharing/rest/content/items/${ITEM_ID}`;
  const tokenURL = `${PORTAL}/sharing/rest/oauth2/token`;
  const itemTokens: (string | undefined)[] = [];
  let accepted = `${STUB_TOKEN}-2`;
  let alwaysReject = false;
  let refreshes = 0;
  let holdRefresh = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type" };
  const logs: string[] = [];
  page.on("console", (message) => logs.push(message.text()));
  page.on("pageerror", (error) => logs.push(String(error)));
  await page.route(`${itemURL}**`, async (route) => {
    const request = route.request();
    const token = request.headers()["authorization"];
    itemTokens.push(token);
    if (alwaysReject || token !== `Bearer ${accepted}`) return route.fulfill({ headers, json: { error: { code: 498, message: `Rejected ${token}` } } });
    return route.fulfill({ headers, json: new URL(request.url()).pathname.endsWith("/data") ? ITEM_DATA : { ...ITEM, access: "private" } });
  });
  await page.route(tokenURL, async (route) => {
    expect(route.request().method()).toBe("POST");
    const params = new URLSearchParams(route.request().postData()!);
    expect(params.get("grant_type")).toBe("refresh_token");
    expect(params.get("refresh_token")).toBe(refreshToken);
    refreshes += 1;
    accepted = `${STUB_TOKEN}-${refreshes + 1}`;
    if (holdRefresh) await held;
    return route.fulfill({ headers, json: { access_token: accepted, expires_in: 3600, token_type: "bearer", username: "stub_user" } });
  });

  await page.goto(APP);
  await expect(page.getByRole("textbox", { name: "Ask about this map" })).toBeEnabled();
  expect(refreshes).toBe(1);
  expect(itemTokens).toEqual([`Bearer ${STUB_TOKEN}`, `Bearer ${STUB_TOKEN}-2`, `Bearer ${STUB_TOKEN}-2`]);

  alwaysReject = true;
  const before = itemTokens.length;
  await page.reload();
  await expect(page.locator(".map-app-status[role=alert]")).toContainText("did not accept the authorization");
  expect(refreshes).toBe(2);
  expect(itemTokens.slice(before)).toEqual([`Bearer ${STUB_TOKEN}-2`, `Bearer ${STUB_TOKEN}-3`]);

  holdRefresh = true;
  const beforeCancel = itemTokens.length;
  const pendingRefresh = page.waitForRequest(tokenURL);
  await page.reload();
  const pending = await pendingRefresh;
  const stopped = page.waitForEvent("requestfailed", (request) => request === pending);
  await page.getByRole("button", { name: /^Account: / }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await stopped;
  release();
  await expect(page.getByRole("button", { name: "Sign in to ArcGIS" })).toBeVisible();
  expect(itemTokens.slice(beforeCancel)).toEqual([`Bearer ${STUB_TOKEN}-3`]);
  expect(refreshes).toBe(3);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), CREDENTIAL_KEY)).toBeNull();
  expect(JSON.stringify([logs, stubs.requests.map((request) => request.url)])).not.toContain(STUB_TOKEN);
  expect(stubs.requests.map((request) => request.url).join("\n")).not.toContain(refreshToken);
});

test("a tab a page of ours opens as its own is signed in, each tab then refreshing by itself; where the Portal takes back the refresh token as one uses it, the other alone is asked to sign in again, over its workspace, which stays as it was", async ({ page }) => {
  const stubs = await stub(page, {
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases", outFields: ["Case_Numbe"], zoom: false, select: "none" } },
      { call: "send_ui", args: { ui: "row = Text($Case_Numbe)\nroot = List(_template($/results/r1/rows, row))", say: "Beside the map.", place: { key: "cases", title: "Cases" } } },
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Their types", outFields: ["Primary_Ty"], zoom: false, select: "none" } },
      { call: "send_ui", args: { ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/r2/rows, row))", say: "Still here." } },
    ],
  });
  const refreshToken = "e2e-refresh-not-a-credential";
  await seedCredential(page, refreshToken);
  await page.clock.install();
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type" };
  const SIGNED_IN_AGAIN = `${STUB_TOKEN}-again`;
  const grants: [tab: string, grant: string | null, refresh: string | null][] = [];
  const context = page.context();
  await context.route(`${PORTAL}/sharing/rest/oauth2/token`, async (route) => {
    const params = new URLSearchParams(route.request().postData()!);
    const own = route.request().frame().page() === page;
    grants.push([own ? "workspace" : "other", params.get("grant_type"), params.get("refresh_token")]);
    // The other tab's refresh came first, and the one they shared is no longer good.
    if (own && params.get("grant_type") === "refresh_token") return route.fulfill({ headers, json: { error: { code: 498, error: "invalid_grant" } } });
    return route.fulfill({ headers, json: { access_token: own ? SIGNED_IN_AGAIN : `${STUB_TOKEN}-other`, expires_in: 7200, token_type: "bearer", username: "stub_user", refresh_token: "e2e-refresh-rotated" } });
  });
  await authorize(context);

  await page.goto(APP);
  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  await composer.fill("List the cases.");
  await page.getByRole("button", { name: "Send" }).click();
  const panel = page.locator('.workspace-panel[data-panel="cases"]');
  await expect(panel.getByText("HY290547")).toBeVisible();
  // Saved, it has an address of its own.
  await expect(page).toHaveURL(/\/chat\?id=\w+$/);
  const address = page.url();

  const opened = context.waitForEvent("page");
  await page.evaluate(() => {
    const link = Object.assign(document.createElement("a"), { href: "/apps", target: "_blank", rel: "opener" });
    document.body.append(link);
    link.click();
    link.remove();
  });
  const other = await opened;
  await expect(other.getByRole("button", { name: /^Account: / })).toBeVisible();
  expect(new URL(other.url()).pathname).toBe("/apps");

  await context.clock.fastForward(3_545_000);
  await expect.poll(() => grants.length).toBe(2);
  expect(grants.map(([tab, grant, refresh]) => [tab, grant, refresh]).sort()).toEqual([["other", "refresh_token", refreshToken], ["workspace", "refresh_token", refreshToken]]);
  const again = page.getByRole("dialog", { name: "Sign in again" });
  await expect(again, "its access token still holds").toHaveCount(0);
  await context.clock.fastForward(60_000);
  await expect(again).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(again, "there is no going on without it").toBeVisible();
  await expect(other.getByRole("button", { name: /^Account: / })).toBeVisible();
  expect(page.url()).toBe(address);

  await again.getByRole("button", { name: "Sign in to ArcGIS" }).click();
  await context.clock.runFor(1_000);
  await expect(again).toHaveCount(0);
  await expect(panel.getByText("HY290547")).toBeVisible();
  await expect(page.locator(".chat-user")).toHaveText("List the cases.");
  // Asked again, the model and the map are both asked with the sign-in made just now.
  const before = { requests: stubs.requests.length, model: stubs.modelRequests.length };
  await composer.fill("And their types?");
  await page.getByRole("button", { name: "Send" }).click();
  const answer = page.locator(".chat-assistant", { hasText: "Still here." });
  await expect(answer.getByText("ASSAULT")).toBeVisible();
  await expect(page.getByTestId("chat-log").getByRole("alert")).toHaveCount(0);
  const since = stubs.requests.slice(before.requests).filter(({ method }) => method !== "OPTIONS");
  const queried = since.filter(({ url }) => url.startsWith(`${LAYER_URL}/query`));
  expect(queried.length, "the map was asked").toBeGreaterThan(0);
  expect([...new Set(queried.map((request) => request.headers["x-esri-authorization"]))]).toEqual([`Bearer ${SIGNED_IN_AGAIN}`]);
  expect([...new Set(stubs.modelRequests.slice(before.model).map((request) => request.headers["x-esri-authorization"]))]).toEqual([`Bearer ${SIGNED_IN_AGAIN}`]);

  // Signing out of one leaves the other.
  await other.getByRole("button", { name: /^Account: / }).click();
  await other.getByRole("button", { name: "Sign out" }).click();
  await expect(other.getByRole("button", { name: "Sign in to ArcGIS" })).toBeVisible();
  await expect(composer).toBeEnabled();
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, location.href]));
  for (const secret of [STUB_TOKEN, refreshToken, "e2e-refresh-rotated"]) {
    expect(kept).not.toContain(secret);
    expect(stubs.requests.map((request) => request.url).join("\n")).not.toContain(secret);
  }
});
