import { defineConfig } from "vite";

export default defineConfig({
  build: {
    license: true,
    rolldownOptions: { input: { app: "index.html", oauthCallback: "oauth-callback.html" } },
  },
});
