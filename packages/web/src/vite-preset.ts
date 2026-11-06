/**
 * What both deployables need from Vite to bundle the agent harness for a
 * browser. Only the entry compatibility fixes already verified in the SDK
 * spike; each app's own config merges this and adds its pages.
 */
export const browserCompat = {
  define: {
    "process.platform": JSON.stringify("browser"),
    // In dev, Vite also writes each define onto globalThis, so the line above
    // makes `process` an object with no `env` — and `@arcgis/toolkit` reads
    // `process.env.ESRI_INTERNAL` whenever `process` is an object, which threw
    // and left a blank page. Defining the one variable it reads gives `env` a body.
    "process.env.ESRI_INTERNAL": "undefined",
  },
  resolve: { alias: [{ find: /^path$/, replacement: "path-browserify" }] },
};
