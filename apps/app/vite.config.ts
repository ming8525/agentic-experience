import { defineConfig } from "vite";
import { browserCompat } from "@agentic-workspace/web/vite-preset.js";

export default defineConfig({
  ...browserCompat,
  build: {
    license: true,
    rolldownOptions: { input: { app: "index.html", oauthCallback: "oauth-callback.html" } },
  },
});
