export interface PortalURLs {
  readonly root: string;
  readonly rest: string;
  readonly authorize: string;
  readonly token: string;
}

/** Accept a Portal root (including an Enterprise prefix) or its sharing/rest URL. */
export function normalizePortal(value: string): PortalURLs | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  const input = value.trim();
  if (!/^https:\/\//i.test(input) || /[\\\s?#]/.test(input)) return null;
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password || input.slice(8).split("/")[0].includes("@")) return null;
    // Reject ambiguous separators/dot segments rather than letting URL repair them.
    const rawPath = input.slice(input.indexOf("/", 8) < 0 ? input.length : input.indexOf("/", 8));
    const decoded = decodeURIComponent(rawPath);
    if (/[\\?#\s\x00-\x1f\x7f]/.test(decoded) || decoded.includes("//") || /(?:^|\/)\.{1,2}(?:\/|$)/.test(decoded)
      || /%2f|%5c/i.test(rawPath)) return null;
    const path = url.pathname.replace(/\/+$/, "").replace(/\/sharing\/rest$/i, "");
    if (/\/sharing(?:\/|$)/i.test(path)) return null;
    const root = `${url.origin}${path}`;
    const rest = `${root}/sharing/rest`;
    return Object.freeze({ root, rest, authorize: `${rest}/oauth2/authorize`, token: `${rest}/oauth2/token` });
  } catch { return null; }
}

export function authorizationURL(portal: PortalURLs, clientId: string, redirectUri: string, state: string, challenge: string): string {
  const url = new URL(portal.authorize);
  url.search = new URLSearchParams({
    client_id: clientId, response_type: "code", redirect_uri: redirectUri,
    state, code_challenge: challenge, code_challenge_method: "S256",
    expiration: "60",
  }).toString();
  return url.href;
}

export function randomPKCEValue(crypto: Crypto): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}
function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export async function pkceChallenge(verifier: string, crypto: Crypto): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}
