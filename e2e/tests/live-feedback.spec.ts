import { expect, test } from "@playwright/test";
import { tryAuthoring } from "../support/live-authoring.js";

test.use({ headless: false });

test("live: a preference from a name ranking transfers to a population ranking after reopening", async ({ page }) => {
  test.setTimeout(720_000);
  await page.goto("/build");
  await page.getByRole("button", { name: "Sign in to ArcGIS" }).click();
  await expect(page.getByRole("textbox", { name: "Describe the app" })).toBeEnabled({ timeout: 180_000 });
  await tryAuthoring(page);
});
