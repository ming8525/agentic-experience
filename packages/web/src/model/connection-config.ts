import { withBase } from "../base-path.js";

/** Proposed HTTPS defaults, not evidence of live deployment or Responses compatibility. */
/**
 * The models a conversation may switch between as it goes, named for the
 * user by what they are for; the model's own name is the tooltip.
 */
export const MODEL_PROFILES = Object.freeze([
  Object.freeze({ model: "gpt-6-sol", label: "GPT-6 Sol", tier: "Medium", baseURL: "https://aimodelsdev.arcgis.com/gpt-6-sol/openai/v1" }),
  Object.freeze({ model: "gpt-6-astra", label: "GPT-6 Astra", tier: "Advanced", baseURL: "https://aimodelsdev.arcgis.com/gpt-6-astra/openai/v1" }),
] as const);
export type ModelId = typeof MODEL_PROFILES[number]["model"];
export const DEFAULT_MODEL: ModelId = "gpt-6-sol";
export const DEFAULT_PORTAL = "https://devext.arcgis.com";
export const CALLBACK_PATH = withBase("/oauth-callback.html");
/**
 * The Portal app this project signs in through on `DEFAULT_PORTAL`: an App ID, public by design (PKCE has no secret),
 * whose redirect URIs hold the development and preview callbacks.
 */
export const DEFAULT_CLIENT_ID = "HpuiPucqx1hl0T0P";
/**
 * The client ID this build signs in with: `DEFAULT_CLIENT_ID`, unless built with `APP_CLIENT_ID`
 * (`apps/app/vite.config.ts`), a deployment's own; set empty, there is none and users enter theirs.
 */
export const BUILT_IN_CLIENT_ID: string = import.meta.env?.APP_CLIENT_ID ?? DEFAULT_CLIENT_ID;
