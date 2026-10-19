/** This tiny protocol is shared with the independent callback, never with the Host. */
export const OAUTH_MESSAGE = "workspace-oauth-code";
export type CallbackError = "denied" | "authorization_failed" | "invalid_callback";
export type OAuthMessage = { type: typeof OAUTH_MESSAGE; state: string } & ({ code: string } | { error: CallbackError });
const validState = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const validCode = (value: unknown): value is string => typeof value === "string" && /^[\x21-\x7e]{1,4096}$/.test(value);

/** Duplicate/oversized/mixed responses fail closed; arbitrary remote errors are never relayed. */
export function callbackMessage(search: string, hash: string): OAuthMessage | null {
  if (search.length > 12 * 1024) return null;
  const params = new URLSearchParams(search);
  const state = params.get("state");
  if (params.getAll("state").length !== 1 || !validState(state)) return null;
  const base = { type: OAUTH_MESSAGE, state } as const;
  if (hash || params.has("access_token") || params.has("token") || params.getAll("code").length > 1 || params.getAll("error").length > 1
    || (params.has("code") && params.has("error"))) return { ...base, error: "invalid_callback" };
  if (params.has("error")) return { ...base, error: params.get("error") === "access_denied" ? "denied" : "authorization_failed" };
  const code = params.get("code");
  return validCode(code) ? { ...base, code } : { ...base, error: "invalid_callback" };
}

/** Only exact protocol messages are accepted, even from the expected popup. */
export function parseOAuthMessage(value: unknown): OAuthMessage | null {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.length !== 3 || keys.some((key) => typeof key !== "string" || !["type", "state", "code", "error"].includes(key)
    || !("value" in descriptors[key]) || !descriptors[key].enumerable)) return null;
  const data = value as Record<string, unknown>;
  if (data.type !== OAUTH_MESSAGE || !validState(data.state)) return null;
  if (validCode(data.code)) return { type: OAUTH_MESSAGE, state: data.state, code: data.code };
  if (["denied", "authorization_failed", "invalid_callback"].includes(data.error as string)) {
    return { type: OAUTH_MESSAGE, state: data.state, error: data.error as CallbackError };
  }
  return null;
}
