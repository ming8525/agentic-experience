import { expect, test } from "@playwright/test";

import { FEATURES, ITEM, ITEM_DATA, ITEM_ID, LAYER_URL, OTHER_ITEM_ID, PORTAL } from "../fixtures/map.js";
import { CREDENTIAL_KEY, seedCredential, stub, STUB_TOKEN } from "../support/stubs.js";

const APP = `/workspace?webmap=${ITEM_ID}`;

test("a stored credential opens a private web map and its private layers without another sign-in, the token only in a header to the portal's own server, and a reload keeps the authorization", async ({ page }) => {
  const stubs = await stub(page, { privateMap: true, privateLayers: true });
  const logs: string[] = [];
  page.on("console", (message) => logs.push(message.text()));
  await seedCredential(page);
  await page.goto(APP);

  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  await expect(composer).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/workspace");

  await page.reload();
  await expect(composer).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/workspace");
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

test("without a stored credential, the app sends you to the sign-in and back", async ({ page }) => {
  await stub(page);
  await page.goto(APP);

  await expect(page.getByRole("button", { name: "Sign in to ArcGIS" })).toBeVisible();
  const url = new URL(page.url());
  expect(url.pathname).toBe("/login");
  expect(url.searchParams.get("next")).toBe(APP);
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
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  expect(await page.evaluate((key) => sessionStorage.getItem(key), CREDENTIAL_KEY)).not.toBeNull();

  denyItem = false;
  denyLayer = true;
  await error.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(error).toContainText("Check its service, your access to it");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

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
