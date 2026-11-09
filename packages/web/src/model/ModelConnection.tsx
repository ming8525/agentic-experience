/**
 * The sign-in, made once per document.
 *
 * The builder and every app are one document, and the page that owns the
 * document makes the connection and hands it to whichever of them is showing,
 * so moving between them keeps it. The credential is kept in this tab's
 * session storage, so a reload stays signed in; a new tab signs in again.
 * The access token is refreshed before it expires while the refresh token lasts.
 *
 * Signing in is its own screen, shown before anything else: every page here
 * is for working with a model, so it is the precondition rather than a
 * setting beside the work.
 */

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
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

function statusOf(connection: ModelConnection): string {
  switch (connection.phase) {
    case "connected": return "Authorized";
    case "authorizing": return "Waiting for the popup to authorize";
    case "exchanging": return "Exchanging the authorization";
    case "expired": return "Credential expired · sign in again";
    default: return "Not connected";
  }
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
            The authorization is kept in this tab's session storage, so a reload stays signed in, and
            it is refreshed before it expires while the Portal's refresh token lasts. The builder and
            every app share it; a new tab signs in for itself, and closing the tab forgets it. Changing the Portal clears the authorization;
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
