import { expect, test } from "@playwright/test";

import { ITEM_ID } from "../fixtures/map.js";
import { CREDENTIAL_KEY, seedCredential, stub } from "../support/stubs.js";

const APP = `/?webmap=${ITEM_ID}`;

test("a stored credential opens the map without the sign-in, and a reload keeps it", async ({ page }) => {
  const stubs = await stub(page);
  await seedCredential(page);
  await page.goto(APP);

  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  await expect(composer).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/");

  await page.reload();
  await expect(composer).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/");
  expect(await page.evaluate((key) => sessionStorage.getItem(key), CREDENTIAL_KEY)).not.toBeNull();
  expect(stubs.modelRequests).toHaveLength(0);
});

test("without a stored credential, the app sends you to the sign-in and back", async ({ page }) => {
  await stub(page);
  await page.goto(APP);

  await expect(page.getByRole("button", { name: "Sign in to ArcGIS" })).toBeVisible();
  const url = new URL(page.url());
  expect(url.pathname).toBe("/login");
  expect(url.searchParams.get("next")).toBe(APP);
});
