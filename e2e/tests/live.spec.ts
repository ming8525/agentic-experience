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

test("live: after signing in, a map is chosen on New workspace, a question about it is answered from a query, and the workspace is kept until its user agrees to leave it", async ({ page }) => {
  // Each question the page asks, refused until said otherwise.
  const asked: string[] = [];
  let leave = false;
  page.on("dialog", (dialog) => { asked.push(dialog.type()); void (leave ? dialog.accept() : dialog.dismiss()); });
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

  // Refused, each way out leaves the workspace and its address as they were.
  const leaving = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "New workspace" });
  const answered = modelRequests;
  const ways: [string, () => Promise<unknown>][] = [
    ["confirm", () => leaving.click()],
    ["confirm", () => page.evaluate(() => history.back())],
    ["beforeunload", () => page.evaluate(() => location.reload())],
  ];
  for (const [index, [kind, go]] of ways.entries()) {
    await go();
    await expect.poll(() => asked.length).toBe(index + 1);
    expect(asked.at(-1)).toBe(kind);
    await expect(page).toHaveURL(new RegExp(`/workspace\\?webmap=${SAMPLE}$`));
    await expect(answer).toContainText("134");
  }
  leave = true;
  await leaving.click();
  await expect(choose).toBeVisible();
  expect(modelRequests, "leaving asks no model").toBe(answered);
});
