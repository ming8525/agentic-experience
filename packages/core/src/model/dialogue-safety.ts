export const dialogueLimits = Object.freeze({ userCharacters: 4000, assistantCharacters: 8000, turns: 6, transcriptBytes: 24 * 1024 });
export interface ConnectionSettings {
  baseURL: string;
  model: string;
  /** The current token: it changes when the session refreshes it. */
  readonly token: string;
  /** A token usable now, refreshed first if it has expired; rejects when there is none. */
  getToken?: () => Promise<string>;
  /**
   * The service refused `token`. Resolves true when a refreshed token is worth one retry.
   * Bound to the connection generation, never included in agent input/config.
   */
  onCredentialRejected?: (token: string) => Promise<boolean>;
}

/** The lazy runner carries only a safe display string and a closed rejection flag. */
export class DialogueRunError extends Error {
  constructor(message: string, readonly credentialRejected: boolean) { super(message); }
}

export const dialogueBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
export function containsCredential(value: unknown, token: string, seen = new Set<object>()): boolean {
  if (typeof value === "string") return value.includes(token);
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  return Object.entries(value).some(([key, item]) => key.includes(token) || containsCredential(item, token, seen));
}
