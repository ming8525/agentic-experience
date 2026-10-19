/** Proposed HTTPS defaults, not evidence of live deployment or Responses compatibility. */
export const MODEL_PROFILES = Object.freeze([
  Object.freeze({ model: "gpt-6-astra", label: "GPT-6 Astra", baseURL: "https://aimodelsdev.arcgis.com/gpt-6-astra/openai/v1" }),
  Object.freeze({ model: "gpt-6-sol", label: "GPT-6 Sol", baseURL: "https://aimodelsdev.arcgis.com/gpt-6-sol/openai/v1" }),
] as const);
export type ModelId = typeof MODEL_PROFILES[number]["model"];
export const DEFAULT_MODEL = MODEL_PROFILES[0].model;
export const DEFAULT_PORTAL = "https://devext.arcgis.com";
// Public development client ID. Each deployment's exact callback needs registration.
export const PORTAL_CLIENT_ID = "HpuiPucqx1hl0T0P";
export const CALLBACK_PATH = "/oauth-callback.html";
