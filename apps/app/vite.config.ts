import { defineConfig } from "vite";

export default defineConfig({
  // `/` in development; a deployment beside other apps builds with its sub-path, e.g. `APP_BASE=/agentic-experience/`.
  base: process.env.APP_BASE ?? "/",
  // The client ID, which cannot be changed on the sign-in page: the code's (`DEFAULT_CLIENT_ID`), unless a deployment
  // builds with its own; `APP_CLIENT_ID=` (empty) builds one where users enter theirs.
  define: process.env.APP_CLIENT_ID === undefined ? {} : { "import.meta.env.APP_CLIENT_ID": JSON.stringify(process.env.APP_CLIENT_ID) },
  build: {
    license: true,
    rolldownOptions: { input: { app: "index.html", oauthCallback: "oauth-callback.html" } },
  },
});
