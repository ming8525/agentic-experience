/**
 * The app's own Vite config, served on a port of its own with a cache of its
 * own, so the suite neither needs nor disturbs a `pnpm dev` already running.
 */
import { fileURLToPath } from "node:url";
import { mergeConfig } from "vite";
import app from "../apps/app/vite.config.ts";

export default mergeConfig(app, {
  // Scan the browser-only contract entry too, so its SDK imports do not cause a mid-test reload.
  optimizeDeps: { entries: ["*.html", fileURLToPath(new URL("../packages/map/src/arcgis/portal-request.browser-test.ts", import.meta.url))] },
  root: fileURLToPath(new URL("../apps/app", import.meta.url)),
  cacheDir: fileURLToPath(new URL("./node_modules/.vite", import.meta.url)),
  server: { host: "127.0.0.1", port: 5186, strictPort: true },
});
