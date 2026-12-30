/**
 * The live tier: the real sign-in, model and services. Runs only with
 * `E2E_LIVE=1`, headed, against the dev server on :5175 (the callback the
 * Portal has registered). You sign in yourself in the popup; the token stays
 * in the browser's memory and session storage for the run and is written
 * nowhere — no stub, no storage state, no trace, video or screenshot.
 */

import { expect, test } from "@playwright/test";

const SAMPLE = "6ff29945e7264bb8a07bf2f6668a0588";
/** Time for a person to sign in in the popup. */
const SIGN_IN_MS = 180_000;

test.use({ headless: false });

test("live: after a human sign-in, a question about the sample map is answered from a query", async ({ page }) => {
  await page.goto(`/workspace?webmap=${SAMPLE}`);
  await page.getByRole("button", { name: "Sign in to ArcGIS" }).click();
  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  await expect(composer).toBeEnabled({ timeout: SIGN_IN_MS });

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
});
