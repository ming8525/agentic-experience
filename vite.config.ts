import { defineConfig } from "vite";

export default defineConfig({
  // Only the browser-entry compatibility fixes already verified in the SDK spike.
  define: { "process.platform": JSON.stringify("browser") },
  resolve: { alias: [{ find: /^path$/, replacement: "path-browserify" }] },
  build: {
    license: true,
    rolldownOptions: { input: { main: "index.html", oauthCallback: "oauth-callback.html" } },
  },
});
