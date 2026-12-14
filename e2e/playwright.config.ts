/**
 * Chromium only. The stubbed tier (default) runs against its own Vite server
 * on :5186, so a `pnpm dev` on :5175 is neither needed nor disturbed. The live
 * tier (`E2E_LIVE=1`) needs the Portal's registered callback, so it uses the
 * dev server on :5175, reusing one that is already running. `E2E_LIVE=builder`
 * runs the preview-feedback journey; `E2E_LIVE=eval`, the builder's evaluation set; `E2E_LIVE=tasks`, the task
 * evaluation.
 */
import { defineConfig, devices } from "@playwright/test";

const feedback = process.env["E2E_LIVE"] === "builder";
const evaluation = process.env["E2E_LIVE"] === "eval";
const tasks = process.env["E2E_LIVE"] === "tasks";
const live = feedback || evaluation || tasks || process.env["E2E_LIVE"] === "1";
const port = live ? 5175 : 5186;

export default defineConfig({
  testDir: "./tests",
  testMatch: feedback ? "live-feedback.spec.ts" : evaluation ? "live-eval.spec.ts" : tasks ? "live-tasks.spec.ts" : live ? "live.spec.ts" : "*.spec.ts",
  testIgnore: live ? [] : ["live*.spec.ts"],
  fullyParallel: true,
  forbidOnly: !!process.env["CI"],
  retries: 0,
  timeout: live ? 360_000 : 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  outputDir: "./test-results",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // Nothing that could hold a live token is recorded.
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: live
    ? { command: "pnpm --filter @agentic-workspace/app dev", url: `http://127.0.0.1:${port}/`, reuseExistingServer: true, timeout: 120_000 }
    : { command: "vite --config vite.config.ts", url: `http://127.0.0.1:${port}/`, reuseExistingServer: !process.env["CI"], timeout: 120_000 },
});
