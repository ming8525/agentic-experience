import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  // deepagents -> micromatch -> picomatch leaks Node platform/path at import time.
  // Only these two compatibility fixes; never inject process.env or credentials.
  // `--mode baseline` reproduces the unmodified browser-entry failure.
  define: mode === "baseline" ? {} : { "process.platform": JSON.stringify("browser") },
  resolve: {
    alias: mode === "baseline" ? [] : [{ find: /^path$/, replacement: "path-browserify" }],
  },
  build: { license: true },
}));
