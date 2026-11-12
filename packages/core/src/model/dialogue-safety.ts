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

