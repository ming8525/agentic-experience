/**
 * What both deployables need from Vite to bundle the agent harness for a
 * browser. Only the entry compatibility fixes already verified in the SDK
 * spike; each app's own config merges this and adds its pages.
 */
export const browserCompat = {
  define: { "process.platform": JSON.stringify("browser") },
  resolve: { alias: [{ find: /^path$/, replacement: "path-browserify" }] },
};
