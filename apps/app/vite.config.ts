import { defineConfig } from "vite";

export default defineConfig({
  // `/` in development; a deployment beside other apps builds with its sub-path, e.g. `APP_BASE=/agenticapp/`.
  base: process.env.APP_BASE ?? "/",
  // A deployment's own client ID, which then cannot be changed on the sign-in page; without one, users enter theirs.
  define: { "import.meta.env.APP_CLIENT_ID": JSON.stringify(process.env.APP_CLIENT_ID ?? "") },
  build: {
    license: true,
    rolldownOptions: { input: { app: "index.html", oauthCallback: "oauth-callback.html" } },
  },
});
