/**
 * The live tier: the real sign-in, model and services, over the product's main line. Runs only with
 * `E2E_LIVE=1`, headed, against the dev server on :5175 (the callback the
 * Portal has registered). You sign in yourself in the popup, or name a file to sign in from
 * (`E2E_SIGN_IN`, `support/live-builds.ts`); the token stays
 * in the browser's memory and session storage for the run and is written
 * nowhere — no stub, no storage state, no trace, video or screenshot.
 */

import { expect, test } from "@playwright/test";
import { SIGN_IN_MS, signIn } from "../support/live-builds.js";

const SAMPLE = "6ff29945e7264bb8a07bf2f6668a0588";

test.use({ headless: false });

test("live: after signing in, a map is chosen on New workspace, a question about it is answered from a query, a panel's button zooms to all it shows, the workspace is saved and opened again with no model, its button on what the panel shows then, and it is kept until its user agrees to leave it", async ({ page }) => {
  // Each question the page asks, refused until said otherwise.
  const asked: string[] = [];
  let leave = false;
  page.on("dialog", (dialog) => { asked.push(dialog.type()); void (leave ? dialog.accept() : dialog.dismiss()); });
  // Where the map was asked for the extent of features: what a zoom goes to.
  const extents: string[] = [];
  page.on("request", (request) => {
    const params = new URLSearchParams(request.postData() ?? new URL(request.url()).search);
    if (/\/query(\/|$|\?)/.test(request.url()) && params.get("returnExtentOnly") === "true") extents.push(params.get("where") ?? "");
  });
  let modelRequests = 0;
  page.on("request", (request) => { if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/responses")) modelRequests += 1; });

  await page.goto("/");
  await signIn(page);
  const choose = page.getByRole("heading", { name: "Choose a web map" });
  await expect(choose).toBeVisible({ timeout: SIGN_IN_MS });
  // The portal answers the search: the account's own maps, or that it has none.
  await expect(page.locator(".map-card").first().or(page.getByText("You have no web maps on this portal."))).toBeVisible({ timeout: 60_000 });
  // By its id, as the account need not own it.
  await page.getByLabel("Web map item id").fill(SAMPLE);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  await expect(composer).toBeEnabled({ timeout: 120_000 });
  await expect(page.getByRole("button", { name: "Map: ChicagoCr", exact: true })).toBeVisible();
  expect(modelRequests, "choosing a map asks no model").toBe(0);

  await composer.fill("How many features does the layer have in total?");
  await page.getByRole("button", { name: "Send" }).click();
  const log = page.getByTestId("chat-log");
  // The answer, not the opening the Host drew before anyone asked.
  const answer = log.locator(".chat-assistant").filter({ hasNot: page.locator('[data-surface="turn-0"]') }).first();
  await expect(answer).toBeVisible({ timeout: 120_000 });
  await expect(log.locator(".chat-steps li", { hasText: /^queryFeatures: Result r\d+/ }).first()).toBeAttached();
  await expect(log.getByRole("alert")).toHaveCount(0);
  // The sample map's one layer has 134 features (README, checked against the service).
  await expect(answer).toContainText("134", { timeout: 120_000 });

  // A panel with a button on its whole result: written right at once, or refused with what to fix and then right.
  await composer.fill("Put a list of the 2015 robberies in a panel beside the map, showing each one's case number, with one button that zooms the map to all of them.");
  await page.getByRole("button", { name: "Send" }).click();
  const panel = page.locator(".workspace-panel");
  const zoom = panel.getByRole("button", { name: /zoom/i }).first();
  await expect(zoom).toBeVisible({ timeout: 240_000 });
  await expect(page.getByTestId("chat-pending")).toBeHidden({ timeout: 120_000 });
  await expect(log.getByRole("alert")).toHaveCount(0);
  const steps = await log.locator(".chat-steps li", { hasText: /^send_ui/ }).allTextContents();
  test.info().annotations.push({ type: "send_ui", description: steps.join("\n") || "accepted at once" });
  console.log(`send_ui steps: ${JSON.stringify(steps)}`);
  const shown = (await panel.innerText()).replace(/\s+/g, " ");
  const pressed = async () => {
    const before = extents.length;
    await zoom.click();
    await expect.poll(() => extents.length, { timeout: 60_000 }).toBeGreaterThan(before);
    return extents.at(-1);
  };
  const target = await pressed();
  expect(target, "it zooms to what the panel asked").toMatch(/2015/);

  const save = page.locator(".workspace-save > button");
  await expect(save).toBeEnabled({ timeout: 60_000 });
  await save.click();
  await page.getByRole("dialog").getByLabel("Title").fill("Live smoke run");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/workspace\?id=\w+$/);
  const saved = page.url();
  const answered = modelRequests;
  leave = true;
  await page.reload();
  await expect(zoom).toBeVisible({ timeout: 120_000 });
  await expect(save).toBeEnabled({ timeout: 60_000 });
  await expect(page.locator(".workspace-lost")).toHaveCount(0);
  expect((await panel.innerText()).replace(/\s+/g, " "), "asked again, the same map answers the same").toBe(shown);
  expect(await pressed(), "its button is on what the panel shows now").toBe(target);
  await expect(log.getByRole("alert")).toHaveCount(0);
  expect(modelRequests, "opening asks no model").toBe(answered);

  // Refused, each way out leaves the workspace and its address as they were.
  leave = false;
  asked.length = 0;
  await composer.fill("Which year has the most robberies?");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(log.locator(".chat-user")).toHaveCount(1);
  await expect(page.getByTestId("chat-pending")).toBeHidden({ timeout: 240_000 });
  const leaving = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "New workspace" });
  const finished = modelRequests;
  const ways: [string, () => Promise<unknown>][] = [
    ["confirm", () => leaving.click()],
    ["confirm", () => page.evaluate(() => history.back())],
    ["beforeunload", () => page.evaluate(() => location.reload())],
  ];
  for (const [index, [kind, go]] of ways.entries()) {
    await go();
    await expect.poll(() => asked.length).toBe(index + 1);
    expect(asked.at(-1)).toBe(kind);
    await expect(page).toHaveURL(saved);
    await expect(log.locator(".chat-user")).toHaveCount(1);
  }
  leave = true;
  await leaving.click();
  await expect(choose).toBeVisible();
  // What the run saved goes with it.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Workspaces" }).click();
  const own = page.locator(".apps-list li", { hasText: "Live smoke run" });
  await own.getByRole("button", { name: "Delete" }).click();
  await expect(own).toHaveCount(0);
  expect(modelRequests, "leaving asks no model").toBe(finished);
});

/** A place is kept as the text looked up and a hash of the name taken: only the real geocoder says whether that finds it again. */
test("live: a panel of what is within 1 km of a place, saved and opened again, has its place found by the same text, and opens showing the same with no model", async ({ page }) => {
  // What the geocoder was asked, and the names it gave.
  const looked: { readonly asked: string; readonly names: readonly string[] }[] = [];
  let modelRequests = 0;
  page.on("request", (request) => { if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/responses")) modelRequests += 1; });
  page.on("response", async (response) => {
    if (!/findAddressCandidates/.test(response.url()) || response.request().method() === "OPTIONS") return;
    const params = new URLSearchParams(response.request().postData() ?? new URL(response.url()).search);
    const body = await response.json().catch(() => ({})) as { candidates?: { address: string }[] };
    looked.push({ asked: params.get("SingleLine") ?? params.get("singleLine") ?? "", names: (body.candidates ?? []).map(({ address }) => address) });
  });
  page.on("dialog", (dialog) => void dialog.accept());

  await page.goto(`/workspace?webmap=${SAMPLE}`);
  await signIn(page);
  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  await expect(composer).toBeEnabled({ timeout: SIGN_IN_MS });
  const place = process.env["LIVE_PLACE"] ?? "Union Station, Chicago";
  await composer.fill(`Put a list of the crimes within 1 km of ${place} in a panel beside the map, showing each one's case number and type.`);
  await page.getByRole("button", { name: "Send" }).click();
  const log = page.getByTestId("chat-log");
  const panel = page.locator(".workspace-panel");
  await expect(panel).toBeVisible({ timeout: 240_000 });
  await expect(page.getByTestId("chat-pending")).toBeHidden({ timeout: 120_000 });
  await expect(log.getByRole("alert")).toHaveCount(0);
  const words = async () => (await panel.innerText()).replace(/\s+/g, " ");
  const shown = await words();
  console.log(`steps: ${JSON.stringify(await log.locator(".chat-steps li").allTextContents())}`);
  console.log(`looked up: ${JSON.stringify(looked)}\nshown: ${shown}`);
  expect(looked.length, "the place was looked up").toBeGreaterThan(0);
  await expect(panel.getByText("No results.")).toHaveCount(0);

  const save = page.locator(".workspace-save > button");
  await expect(save).toBeEnabled({ timeout: 60_000 });
  await save.click();
  await page.getByRole("dialog").getByLabel("Title").fill("Live place run");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/workspace\?id=\w+$/);
  const before = { model: modelRequests, looked: looked.length };
  await page.reload();
  await expect(save).toBeEnabled({ timeout: 120_000 });
  console.log(`looked up again: ${JSON.stringify(looked.slice(before.looked))}\nnot put back: ${JSON.stringify(await page.locator(".workspace-lost").allTextContents())}`);
  await expect(page.locator(".workspace-lost")).toHaveCount(0);
  expect(looked.length, "its place is looked up again").toBeGreaterThan(before.looked);
  await expect(panel).toBeVisible();
  await expect.poll(words, { message: "asked again near the same place, the map answers the same" }).toBe(shown);
  await expect(log.getByRole("alert")).toHaveCount(0);
  expect(modelRequests, "opening asks no model").toBe(before.model);

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Workspaces" }).click();
  const own = page.locator(".apps-list li", { hasText: "Live place run" });
  await own.getByRole("button", { name: "Delete" }).click();
  await expect(own).toHaveCount(0);
});

/** The words a model writes for an app are only as good as what they let its assistant do: read here, and tried. */
test("live: a workspace's panels, one asked inside a map filter, are saved as a new app whose purposes say what they answer; it opens in a tab of its own, signed in, with the same numbers and no model, and a question about a panel closed there brings it back", async ({ page }) => {
  let modelRequests = 0;
  page.context().on("request", (request) => { if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/responses")) modelRequests += 1; });
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(`/workspace?webmap=${SAMPLE}`);
  await signIn(page);
  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  await expect(composer).toBeEnabled({ timeout: SIGN_IN_MS });
  const log = page.getByTestId("chat-log");
  const saveAs = page.getByRole("button", { name: "Save as app" });
  const send = async (text: string) => {
    await composer.fill(text);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByTestId("chat-pending")).toBeHidden({ timeout: 240_000 });
    await expect(log.getByRole("alert")).toHaveCount(0);
  };
  await send("Filter the map to 2015.");
  await expect(page.locator(".map-held")).toContainText("2015");
  await send("Put a panel beside the map counting the crimes by type, following the map's filter.");
  await send("In another panel, list the robberies whatever the map's filter, with each one's case number and year.");
  const panels = (of: typeof page) => of.locator(".workspace-panel");
  await expect(panels(page)).toHaveCount(2);
  await expect(saveAs).toBeEnabled({ timeout: 60_000 });
  const wordsOf = async (of: typeof page) => (await panels(of).allInnerTexts()).map((text) => text.replace(/\s+/g, " ")).sort();
  const shown = await wordsOf(page);

  await saveAs.click();
  const dialog = page.getByRole("dialog", { name: "Save as app" });
  await expect(dialog.getByText(/were written from how the panels are made/)).toBeVisible({ timeout: 120_000 });
  const cards = dialog.locator(".app-panel");
  for (const card of await cards.all()) {
    console.log(`${await card.locator("h3").innerText()} [${await card.locator(".app-panel-head .subtle").innerText()}]`);
    console.log(`  fixed: ${JSON.stringify(await card.getByRole("list", { name: "Conditions" }).getByRole("listitem").allInnerTexts())}`);
    console.log(`  purpose: ${await card.getByRole("textbox", { name: "What it answers" }).inputValue()}`);
    console.log(`  filter: ${JSON.stringify(await card.locator("fieldset").allInnerTexts())}`);
  }
  console.log(`intent: ${await dialog.getByRole("textbox", { name: /^What the app is for/ }).inputValue()}`);
  for (const n of [1, 2, 3]) console.log(`starter ${n}: ${await dialog.getByRole("textbox", { name: `Starter question ${n}` }).inputValue()}`);
  await dialog.getByRole("textbox", { name: "Title" }).fill("Live app run");
  await dialog.getByRole("button", { name: "Save app" }).click();
  await expect(dialog).toHaveCount(0);
  const before = modelRequests;
  const opening = page.context().waitForEvent("page");
  await page.getByRole("link", { name: "Open app" }).click();
  const app = await opening;
  await expect(panels(app)).toHaveCount(2, { timeout: 120_000 });
  await expect.poll(() => wordsOf(app), { timeout: 60_000, message: "the same numbers" }).toEqual(shown);
  expect(modelRequests, "opening asks no model").toBe(before);

  // One closed in the app, a question it answers brings it back.
  const keys = () => panels(app).evaluateAll((each) => each.map((panel) => panel.getAttribute("data-panel")));
  const open = await keys();
  // By its tab, or by its header in a dock.
  await app.locator(".dv-tab").first().hover({ timeout: 5_000 }).catch(() => undefined);
  await app.getByRole("button", { name: /^Close (?!the app)/ }).first().click({ timeout: 15_000 });
  await expect(panels(app)).toHaveCount(1);
  const left = await keys();
  const closed = open.find((key) => !left.includes(key));
  await app.getByRole("textbox", { name: "Ask about this map" }).fill(process.env["LIVE_REOPEN"] ?? "Show me how many crimes of each type there were in 2015, and the list of robberies.");
  await app.getByRole("button", { name: "Send" }).click();
  await expect(app.getByTestId("chat-pending")).toBeHidden({ timeout: 240_000 });
  console.log(`closed: ${closed}; steps: ${JSON.stringify(await app.getByTestId("chat-log").locator(".chat-steps li").allTextContents())}`);
  await expect(panels(app)).toHaveCount(2, { timeout: 60_000 });
  await app.close();

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Apps" }).click();
  const own = page.locator(".apps-list li", { hasText: "Live app run" });
  await own.getByRole("button", { name: "Delete" }).click();
  await expect(own).toHaveCount(0);
});
