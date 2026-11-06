/**
 * The sign-in, as one screen that both programs show and neither contains.
 *
 * It used to be a `<details>` drawer pinned under the page, open by default,
 * repeating a page of disclosure text under a builder and under every app.
 * That was two mistakes at once: the same panel defined once but *placed*
 * twice, and a page that lets you start work and then refuses. Neither half
 * does anything without a model — the builder is a conversation, an app's
 * interface is generated — so signing in is not a setting, it is the
 * precondition, and it gets the screen to itself.
 *
 * It is a screen rather than its own HTML document for a reason worth keeping
 * written down. The access token lives only in this module's memory; a real
 * `login.html` would have to hand it across a full navigation, which means
 * either writing it somewhere an injected script can read or an opener
 * handshake that breaks the moment someone opens the builder directly. One
 * screen, two entry points, one definition is the whole of what was wanted
 * from "a separate page" without paying for it in credentials.
 */

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { MODEL_PROFILES } from "./connection-config.js";
import { authErrorMessage, createPKCESession } from "../auth/pkce-session.js";

export function useModelConnection(onChange: (notice: string) => void) {
  const currentChange = useRef(onChange);
  currentChange.current = onChange;
  const [controller] = useState(() => createPKCESession((notice) => currentChange.current(notice)));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  useEffect(() => () => controller.dispose(), [controller]);
  return { ...controller, ...state, ready: state.phase === "connected", read: controller.readConnection };
}

export type ModelConnection = ReturnType<typeof useModelConnection>;

export interface DialogueConnectionProps {
  connectionReady: boolean;
  readConnection: () => ConnectionSettings | null;
  getContextRevision: () => number;
}

function statusOf(connection: ModelConnection): string {
  switch (connection.phase) {
    case "connected": return "Authorized";
    case "authorizing": return "Waiting for the popup to authorize";
    case "exchanging": return "Exchanging the authorization";
    case "expired": return "Credential expired · sign in again";
    default: return "Not connected";
  }
}

/**
 * Who is signed in, in the masthead.
 *
 * The only trace the connection leaves on a working page. Signing out is here
 * because it is the one thing someone looks for and would otherwise have to
 * reload to find.
 */
export function ConnectionBadge({ connection }: { readonly connection: ModelConnection }) {
  return (
    <span className="connection-badge">
      <span className="subtle">{MODEL_PROFILES.find((entry) => entry.model === connection.model)!.label}</span>
      <button type="button" className="link-button" onClick={connection.disconnect}>Sign out</button>
    </span>
  );
}

export interface LoginPageProps {
  readonly connection: ModelConnection;
  readonly eyebrow: string;
  readonly headline: string;
  /** Why this page needs a model, in the page's own words. */
  readonly blurb: ReactNode;
}

export function LoginPage({ connection, eyebrow, headline, blurb }: LoginPageProps) {
  const busy = connection.phase === "authorizing" || connection.phase === "exchanging";
  const profile = MODEL_PROFILES.find((entry) => entry.model === connection.model)!;
  const error = authErrorMessage(connection.error);

  return (
    <section className="login-page">
      <div className="login-intro">
        <p className="eyebrow">{eyebrow}</p>
        <h1 id="main-heading" tabIndex={-1}>{headline}</h1>
        {blurb}
      </div>

      <form
        className="login-form"
        onSubmit={(event) => { event.preventDefault(); if (!busy && connection.portal) connection.login(); }}
      >
        <div className="connection-fields">
          <label htmlFor="portal-url">Portal URL
            <input
              id="portal-url"
              type="text"
              inputMode="url"
              value={connection.portalInput}
              maxLength={2048}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={!connection.portal}
              aria-describedby="connection-hint"
              onChange={(event) => connection.changePortal(event.target.value)}
            />
          </label>
          <label htmlFor="model-profile">Model
            <select
              id="model-profile"
              value={connection.model}
              onChange={(event) => connection.changeModel(event.target.value)}
            >
              {MODEL_PROFILES.map((entry) => (
                <option key={entry.model} value={entry.model}>{entry.label}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="dialogue-actions connection-actions">
          <button type="submit" className="primary-button" disabled={busy || !connection.portal}>
            Sign in to ArcGIS
          </button>
          {busy && (
            <button type="button" className="secondary-button" onClick={connection.cancel}>Cancel sign-in</button>
          )}
          <span className="subtle" role="status" aria-live="polite">{statusOf(connection)}</span>
        </div>

        {error && <p className="dialogue-error connection-error" role="alert">{error}</p>}

        <p className="connection-hint">
          Target service: <code>{new URL(profile.baseURL).host}</code> · <code>{profile.model}</code> · Responses API
        </p>
        <details className="login-detail">
          <summary>What signing in does, and does not do</summary>
          <p className="connection-hint" id="connection-hint">
            The authorization lives only in this workspace's memory, is cleared on refresh, and is never
            stored or refreshed. The builder lends it to a preview frame for the life of that frame;
            an app opened on its own signs in for itself. Changing the Portal clears the authorization;
            changing the model cancels an unfinished sign-in but keeps a valid authorization for the same
            Portal. Signing out ends this application's connection only; it does not sign you out of the
            Portal web session.
          </p>
          <p className="connection-hint">
            The built-in HTTPS addresses are the configuration we intend to use; the real deployment, the
            model permissions and the Responses capability are all still unverified. Signing in requires
            the target Portal to have this page's exact callback address registered, and to support PKCE
            and CORS for the browser token exchange; an existing ArcGIS web sign-in does not mean this
            application is authorized. A request is only issued when you click sign in or deliberately
            send a message.
          </p>
        </details>
      </form>
    </section>
  );
}
