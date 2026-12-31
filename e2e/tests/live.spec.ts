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

test("live: after signing in, a map is chosen on New workspace, a question about it is answered from a query, a panel's button zooms to all it shows, the workspace is saved and opened again with no model, its conversation as it was, its button on what the panel shows then, a question about an earlier answer goes on from it, and it is kept until its user agrees to leave it", async ({ page }) => {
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
  const choose = page.getByRole("heading", { name: "Start from a map" });
  await expect(choose).toBeVisible({ timeout: SIGN_IN_MS });
  // The portal answers the search: the account's own maps, or that it has none.
  await expect(page.locator("button.map-card").first().or(page.getByText("You have no web maps on this portal."))).toBeVisible({ timeout: 60_000 });
  // By its id, as the account need not own it.
  await page.getByRole("button", { name: "Browse all maps" }).click();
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

  // An answer drawn in the chat, which keeps its data.
  await composer.fill("Here in the chat, not in a panel, chart the number of cases per type, and list the three most common types under it.");
  await page.getByRole("button", { name: "Send" }).click();
  const drawn = log.locator('.chat-surface:not([data-surface="turn-0"])').first();
  await expect(drawn).toBeVisible({ timeout: 240_000 });
  await expect(page.getByTestId("chat-pending")).toBeHidden({ timeout: 120_000 });
  await expect(log.getByRole("alert")).toHaveCount(0);
  const chat = async () => (await log.locator(".chat-user, .chat-assistant p, .chat-placed").allInnerTexts()).join("\n") + "\n" + (await drawn.innerText()).replace(/\s+/g, " ");
  await expect(drawn.locator("canvas, svg").first()).toBeVisible({ timeout: 60_000 });
  const conversation = await chat();

  const save = page.locator(".workspace-save > button");
  await expect(save).toBeEnabled({ timeout: 60_000 });
  await save.click();
  await page.getByRole("dialog").getByLabel("Title").fill("Live smoke run");
  let from = Date.now();
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/workspace\?id=\w+$/);
  const saving = Date.now() - from;
  const saved = page.url();
  const answered = modelRequests;
  leave = true;
  from = Date.now();
  await page.reload();
  await expect(log.getByRole("separator")).toHaveText(/^Saved .*Earlier answers keep their original data; panels show current data\.$/, { timeout: 120_000 });
  const talked = Date.now() - from;
  await expect(zoom).toBeVisible({ timeout: 120_000 });
  await expect(save).toBeEnabled({ timeout: 60_000 });
  const opened = Date.now() - from;
  await expect.poll(chat, { message: "the conversation is as it was", timeout: 30_000 }).toBe(conversation);
  // What it takes: the record's size, by part, and reading it back alone, past the page's load and the map's.
  const measured = await page.evaluate(async () => {
    const records = await new Promise<Record<string, unknown>[]>((resolve) => {
      const open = indexedDB.open("agentic-workspace");
      open.onsuccess = () => { const all = open.result.transaction("workspaces").objectStore("workspaces").getAll(); all.onsuccess = () => { open.result.close(); resolve(all.result as Record<string, unknown>[]); }; };
    });
    const record = records.find(({ title }) => title === "Live smoke run") as { portal: string; username: string; id: string; conversation: { entries: unknown[]; results: Record<string, unknown> } };
    const size = (value: unknown) => new Blob([JSON.stringify(value)]).size;
    const { workspaces } = await import(/* @vite-ignore */ "/src/workspaces.ts" as string) as { workspaces: { get(owner: object, id: string): Promise<unknown> } };
    const start = performance.now();
    await workspaces.get({ portal: record.portal, username: record.username }, record.id);
    return { bytes: size(record), conversation: size(record.conversation), entries: size(record.conversation.entries), results: size(record.conversation.results), readMs: Math.round(performance.now() - start) };
  });
  console.log(`record: ${JSON.stringify({ ...measured, savingMs: saving, conversationShownMs: talked, openedMs: opened })}`);
  await expect(page.locator(".workspace-lost")).toHaveCount(0);
  expect((await panel.innerText()).replace(/\s+/g, " "), "asked again, the same map answers the same").toBe(shown);
  expect(await pressed(), "its button is on what the panel shows now").toBe(target);
  await expect(log.getByRole("alert")).toHaveCount(0);
  expect(modelRequests, "opening asks no model").toBe(answered);

  // Refused, each way out leaves the workspace and its address as they were.
  leave = false;
  asked.length = 0;
  await composer.fill("In that chart of cases per type, which type was the most common? Answer in one sentence.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(log.locator(".chat-user")).toHaveCount(4);
  await expect(page.getByTestId("chat-pending")).toBeHidden({ timeout: 240_000 });
  await expect(log.getByRole("alert")).toHaveCount(0);
  console.log(`asked again: ${JSON.stringify((await log.locator(".chat-assistant").last().innerText()).slice(0, 400))}`);
  const leaving = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" });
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
    await expect(log.locator(".chat-user")).toHaveCount(4);
  }
  leave = true;
  await leaving.click();
  await expect(choose).toBeVisible();
  // What the run saved goes with it.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Workspaces" }).click();
  const own = page.locator(".workspace-cards > li", { hasText: "Live smoke run" });
  await own.getByRole("button", { name: "Delete" }).click();
  await expect(own).toHaveCount(0);
  expect(modelRequests, "leaving asks no model").toBe(finished);
});

test("live: a panel of what is within 1 km of a place, saved and opened again, shows the same with no model and its place not looked up again", async ({ page }, testInfo) => {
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
  await composer.fill(`Put a list of the crimes within 1 km of ${place} in a panel beside the map, showing each one's case number and type, and zoom the map to ${place} itself.`);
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
  // The place's marker is drawn by the map, so it is looked at rather than checked.
  await page.waitForTimeout(8_000);
  await page.screenshot({ path: testInfo.outputPath("place-saved.png") });
  await page.reload();
  await expect(save).toBeEnabled({ timeout: 120_000 });
  await page.waitForTimeout(8_000);
  await page.screenshot({ path: testInfo.outputPath("place-reopened.png") });
  console.log(`not put back: ${JSON.stringify(await page.locator(".workspace-lost").allTextContents())}`);
  await expect(page.locator(".workspace-lost")).toHaveCount(0);
  expect(looked.length, "its place is not looked up again").toBe(before.looked);
  await expect(panel).toBeVisible();
  await expect.poll(words, { message: "asked again near the same place, the map answers the same" }).toBe(shown);
  await expect(log.getByRole("alert")).toHaveCount(0);
  expect(modelRequests, "opening asks no model").toBe(before.model);

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Workspaces" }).click();
  const own = page.locator(".workspace-cards > li", { hasText: "Live place run" });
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

/** What a real model makes of a panel changed for its app: how long, what it changed, and whether the app holds it. */
test("live: a panel near a place is fixed for the app, its users drawing the place, and another's year given to them, each looked at before it is used; the app opens on the same numbers, another year shows others, and a point drawn lists what is within 1 km of it, with no model", async ({ page }) => {
  let modelRequests = 0;
  page.context().on("request", (request) => { if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/responses")) modelRequests += 1; });
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(`/workspace?webmap=${SAMPLE}`);
  await signIn(page);
  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  await expect(composer).toBeEnabled({ timeout: SIGN_IN_MS });
  const send = async (text: string) => {
    await composer.fill(text);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByTestId("chat-pending")).toBeHidden({ timeout: 240_000 });
    await expect(page.getByTestId("chat-log").getByRole("alert")).toHaveCount(0);
  };
  await send(`Put a list of the crimes within 1 km of ${process.env["LIVE_PLACE"] ?? "Union Station, Chicago"} in a panel beside the map, showing each one's case number and type.`);
  await send("In another panel, count the crimes by type where the field Year is 2015, titled “Crimes in 2015”.");
  const panels = (of: typeof page) => of.locator(".workspace-panel");
  await expect(panels(page)).toHaveCount(2);
  const wordsOf = async (of: ReturnType<typeof page.locator>) => (await of.innerText()).replace(/\s+/g, " ");
  const keys = await panels(page).evaluateAll((each) => each.map((panel) => panel.getAttribute("data-panel")!));
  const before = await Promise.all(keys.map((key) => wordsOf(page.locator(`[data-panel="${key}"].workspace-panel`))));

  await page.getByRole("button", { name: "Save as app" }).click();
  const dialog = page.getByRole("dialog", { name: "Save as app" });
  await expect(dialog.getByText(/were written from how the panels are made/)).toBeVisible({ timeout: 120_000 });
  const cards = dialog.locator(".app-panel");
  const near = cards.filter({ hasText: "near a place found" }), counted = cards.filter({ hasNotText: "near a place found" });
  await expect(near).toHaveCount(1);
  // The place's card says otherwise once it is changed: each is held by where it stands.
  const at = await cards.evaluateAll((each) => each.findIndex((card) => card.textContent!.includes("near a place found")));
  const [placed, typed] = [cards.nth(at), cards.nth(1 - at)];
  const year = counted.getByRole("combobox", { name: /is 2015$/ });
  await year.selectOption("Let users choose");
  const press = async (card: typeof placed, name: string) => {
    await card.getByRole("button", { name }).click();
    await expect(card.getByText("Changing the panel…")).toBeVisible();
    return { card, name, start: Date.now() };
  };
  const made = async ({ card, name, start }: Awaited<ReturnType<typeof press>>) => {
    await expect(card.getByRole("group", { name: "The changed panel" })).toBeVisible({ timeout: 120_000 })
      .catch(async (error: unknown) => { console.log(`${name}, not made: ${await card.innerText()}`); throw error; });
    console.log(`${name}: ${((Date.now() - start) / 1000).toFixed(1)} s`);
  };
  // Pressed one after the other, a page having one mouse, and made at once.
  const asked = modelRequests;
  await Promise.all([await press(placed, "Fix"), await press(typed, "Change the panel")].map(made));
  console.log(`model requests: ${modelRequests - asked}; draws with: ${JSON.stringify(await placed.getByRole("figure").locator(".a2ui-draw button").evaluateAll((each) => each.map((button) => button.getAttribute("aria-label"))))}`);
  for (const card of [placed, typed]) {
    for (const name of ["What changed", "Look at"]) console.log(`  ${name}: ${JSON.stringify(await card.getByRole("list", { name }).getByRole("listitem").allInnerTexts())}`);
    console.log(`  preview: ${(await wordsOf(card.getByRole("figure"))).slice(0, 400)}`);
    await card.getByRole("button", { name: "Use this" }).click();
  }
  expect(await Promise.all(keys.map((key) => wordsOf(page.locator(`[data-panel="${key}"].workspace-panel`)))), "the workspace's own panels").toEqual(before);
  const changedTitle = await typed.getByRole("textbox", { name: "Panel title" }).inputValue();
  const drawnTitle = await placed.getByRole("textbox", { name: "Panel title" }).inputValue();
  await dialog.getByRole("textbox", { name: "Title", exact: true }).fill("Live change run");
  await dialog.getByRole("button", { name: "Save app" }).click();
  await expect(dialog).toHaveCount(0);

  const models = modelRequests;
  const opening = page.context().waitForEvent("page");
  await page.getByRole("link", { name: "Open app" }).click();
  const app = await opening;
  await expect(panels(app)).toHaveCount(2, { timeout: 120_000 });
  await expect(app.locator(".a2ui-draw").getByRole("button", { name: "Draw a point", includeHidden: true })).toHaveCount(1);
  // Both may share a tab group, one behind the other.
  const tab = app.locator(".dv-tab", { hasText: changedTitle });
  if (await tab.count() > 0) await tab.click();
  const box = panels(app).filter({ hasNot: app.locator(".a2ui-draw") }).getByRole("spinbutton");
  await expect(box).toHaveValue("2015");
  const counts = (text: string) => text.match(/\d+(?:,\d{3})*/g)?.filter((each) => each !== "2015" && each !== "2014").join(" ");
  const own = before[keys.findIndex((_, index) => /2015/.test(before[index]!))]!;
  const panel = box.locator("xpath=ancestor::*[contains(@class,'workspace-panel')][1]");
  await expect.poll(async () => counts(await wordsOf(panel)), { timeout: 60_000, message: "the same numbers" }).toBe(counts(own));
  await box.fill("2014");
  await box.press("Enter");
  await expect.poll(async () => counts(await wordsOf(panel)), { timeout: 60_000, message: "another year's" }).not.toBe(counts(own));
  console.log(`2015: ${counts(own)}\nanother year: ${await wordsOf(panel)}`);

  // A point drawn narrows the list to what is within 1 km of it, held to the layer's own points, read apart from the panel.
  const drawTab = app.locator(".dv-tab", { hasText: drawnTitle });
  if (await drawTab.count() > 0) await drawTab.click();
  const list = panels(app).filter({ has: app.locator(".a2ui-draw") });
  const { features } = await app.evaluate(() => (window as unknown as { restQuery(layer: string, parameters: object): Promise<unknown> })
    .restQuery("ChicagoCr", { where: "1=1", outFields: "Case_Numbe", returnGeometry: true, outSR: 102100 })) as { features: { attributes: { Case_Numbe: string }; geometry?: Point }[] };
  type Point = { x: number; y: number };
  const crimes = features.flatMap(({ attributes, geometry }) => (geometry ? [{ number: attributes.Case_Numbe, at: geometry }] : []));
  // Web Mercator stretches lengths by the latitude's secant.
  const kmApart = (one: Point, other: Point) => Math.hypot(one.x - other.x, one.y - other.y) / Math.cosh(one.y / 6378137) / 1000;
  const listed = async () => { const text = await list.innerText(); return crimes.filter(({ number }) => text.includes(number)).map(({ number }) => number).sort(); };
  const all = (await listed()).length;
  const drawn: { at: Point; distance: string | null; units: string | null }[] = [];
  app.on("request", (request) => {
    const params = new URLSearchParams(request.postData() ?? new URL(request.url()).search);
    if (params.get("geometryType") !== "esriGeometryPoint") return;
    const at = JSON.parse(params.get("geometry")!) as Point & { spatialReference?: { wkid?: number } };
    expect([102100, 3857]).toContain(at.spatialReference?.wkid ?? Number(params.get("inSR")));
    drawn.push({ at, distance: params.get("distance"), units: params.get("units") });
  });
  const map = (await app.getByTestId("map").boundingBox())!;
  const drawAt = async (x: number, y: number) => {
    const before = drawn.at(-1)?.at;
    await list.getByRole("button", { name: "Draw a point" }).click();
    await expect(list.getByText("Drawing a point on the map…")).toBeVisible();
    await app.mouse.click(x, y);
    await expect(list.getByText("Drawing a point on the map…")).toHaveCount(0);
    // Asked as it is drawn, or at the panel's Run, where the model gave it one.
    const run = list.locator(".a2ui-run").first();
    if (await run.count() > 0) await run.click();
    // One drawing is asked in more than one request, the last of which may come after the next is begun.
    const moved = () => { const at = drawn.at(-1)?.at; return at !== undefined && (at.x !== before?.x || at.y !== before.y); };
    await expect.poll(moved, { timeout: 30_000, message: "asked near the point just drawn" }).toBe(true);
    return drawn.at(-1)!;
  };
  // Two points tell where the map's others are on the page.
  const [left, right] = [{ x: map.x + map.width * 0.4, y: map.y + map.height * 0.4 }, { x: map.x + map.width * 0.6, y: map.y + map.height * 0.6 }];
  const one = (await drawAt(left.x, left.y)).at, other = (await drawAt(right.x, right.y)).at;
  const pageOf = ({ x, y }: Point) => ({ x: left.x + (x - one.x) * (right.x - left.x) / (other.x - one.x), y: left.y + (y - one.y) * (right.y - left.y) / (other.y - one.y) });
  // The one with the most about it, of those on the map away from its edges, where its controls are.
  const inside = crimes.map((crime) => ({ ...crime, on: pageOf(crime.at) })).filter(({ on }) => on.x > map.x + map.width * 0.15 && on.x < map.x + map.width * 0.8 && on.y > map.y + map.height * 0.15 && on.y < map.y + map.height * 0.8);
  console.log(`drawn at ${JSON.stringify([one, other])}, ${kmApart(one, other).toFixed(1)} km apart; ${inside.length} of ${crimes.length} crimes may be drawn at`);
  const about = (at: Point) => crimes.filter((crime) => kmApart(at, crime.at) <= 1);
  const target = inside.sort((a, b) => about(b.at).length - about(a.at).length)[0]!;
  const last = await drawAt(target.on.x, target.on.y);
  const expected = about(last.at).map(({ number }) => number).sort();
  expect([last.distance, last.units]).toEqual(["1", "esriSRUnit_Kilometer"]);
  await expect.poll(listed, { timeout: 30_000, message: "the crimes within 1 km of the point drawn" }).toEqual(expected);
  expect(expected.length).toBeGreaterThan(0);
  expect(expected.length).toBeLessThan(all);
  console.log(`drawn: ${expected.length} of the ${all} listed before are within 1 km: ${expected.join(", ")}; the farthest ${Math.max(...about(last.at).map(({ at }) => kmApart(last.at, at))).toFixed(2)} km`);
  expect(modelRequests, "opening it, setting a year and drawing ask no model").toBe(models);
  await app.close();

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Apps" }).click();
  const saved = page.locator(".apps-list li", { hasText: "Live change run" });
  await saved.getByRole("button", { name: "Delete" }).click();
  await expect(saved).toHaveCount(0);
});
