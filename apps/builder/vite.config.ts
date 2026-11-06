import { defineConfig } from "vite";
import { browserCompat } from "@agentic-workspace/web/vite-preset.js";

export default defineConfig({
  ...browserCompat,
  build: {
    license: true,
    // `app.html` is the preview frame's page: the runtime, served here so the
    // frame can borrow the builder's sign-in.
    rolldownOptions: { input: { builder: "index.html", preview: "app.html", oauthCallback: "oauth-callback.html" } },
  },
});
