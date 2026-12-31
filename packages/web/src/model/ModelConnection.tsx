/**
 * The sign-in, made once per document.
 *
 * The builder and every app are one document, and the page that owns the
 * document makes the connection and hands it to whichever of them is showing,
 * so moving between them keeps it. The credential is kept in this tab's
 * session storage, so a reload stays signed in; a new tab signs in again, but
 * for one a page of ours opens with an opener, which the browser gives a copy.
 * The access token is refreshed before it expires while the refresh token lasts.
 *
 * Signing in is its own screen, shown before anything else: every page here
 * is for working with a model, so it is the precondition rather than a
 * setting beside the work.
 */

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { CALLBACK_PATH, MODEL_PROFILES } from "./connection-config.js";
import { authErrorMessage, createPKCESession } from "../auth/pkce-session.js";
import { mayLeave } from "../navigation.js";
import { BrandMark } from "./BrandMark.js";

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
 * The account signed in, at the masthead's end: its initial, which opens who it is, on which portal, and Sign out. In a
 * menu, so that Sign out is not beside a page's Save. It leaves the page shown, so a page that would lose something asks first.
 */
export function ConnectionBadge({ connection }: { readonly connection: ModelConnection }) {
  const menu = useId();
  const name = connection.username ?? "";
  return (
    <span className="connection-badge">
      <button type="button" className="account-button" popoverTarget={menu} aria-label={`Account: ${name}`} title={name}>{[...name][0]?.toUpperCase()}</button>
      {/* A popover: over the map and its panels, closed by Esc or a click elsewhere. */}
      <div id={menu} popover="auto" className="account-menu">
        <strong>{name}</strong>
        {connection.portal && <span className="subtle">{new URL(connection.portal).host}</span>}
        <button type="button" className="secondary-button" popoverTarget={menu} popoverTargetAction="hide" onClick={() => { if (mayLeave()) connection.disconnect(); }}>Sign out</button>
      </div>
    </span>
  );
}

/**
 * Which model answers, beside the composer: a conversation may switch as it
 * goes, and the next message is answered by the one chosen. The sign-in is
 * the Portal's, so it holds across models.
 */
export function ModelPicker({ connection }: { readonly connection: ModelConnection }) {
  const chosen = MODEL_PROFILES.find((entry) => entry.model === connection.model)!;
  return (
    <select
      className="model-picker"
      aria-label="Model"
      title={chosen.label}
      value={connection.model}
      onChange={(event) => connection.changeModel(event.target.value)}
    >
      {MODEL_PROFILES.map((entry) => (
        <option key={entry.model} value={entry.model} title={entry.label}>{entry.tier}</option>
      ))}
    </select>
  );
}

/** Said only while something is happening, or has happened: a first visit needs no "not connected". */
function statusOf(connection: ModelConnection): string | null {
  switch (connection.phase) {
    case "connected": return "Authorized";
    case "authorizing": return "Waiting for the sign-in window";
    case "exchanging": return "Finishing the sign-in";
    case "expired": return "Your sign-in expired · sign in again";
    default: return null;
  }
}
export interface LoginPageProps {
  readonly connection: ModelConnection;
  /** The product's name, the page's heading. */
  readonly headline: string;
  /** What it does, in a sentence or two. */
  readonly blurb: ReactNode;
}

/**
 * Signing in, on a soft gray. A deployment built with its client ID (and so its Portal) shows
 * only the button; a build without one asks for both, and says what signing in does, for whoever is setting it up.
 */
export function LoginPage({ connection, headline, blurb }: LoginPageProps) {
  const busy = connection.phase === "authorizing" || connection.phase === "exchanging";
  const error = authErrorMessage(connection.error);
  const status = statusOf(connection);
  const fixed = connection.fixedSignIn;
  const callback = new URL(CALLBACK_PATH, window.location.origin).href;
  const portalHost = connection.portal ? new URL(connection.portal).host : null;

  return (
    <section className="login-screen">
      <div className="login-hero">
        <BrandMark className="login-mark" />
        <h1 id="main-heading" tabIndex={-1}>{headline}</h1>
        <span className="login-rule" aria-hidden="true" />
        <div className="login-blurb">{blurb}</div>

        <form
          className="login-form"
          onSubmit={(event) => { event.preventDefault(); if (!busy && connection.portal && connection.clientId) connection.login(); }}
        >
          {!fixed && (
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
              <label htmlFor="client-id">Client ID
                <input
                  id="client-id"
                  type="text"
                  value={connection.clientIdInput}
                  placeholder="App ID of your Portal app"
                  maxLength={64}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={!!connection.clientIdInput.trim() && !connection.clientId}
                  aria-describedby="connection-hint"
                  onChange={(event) => connection.changeClientId(event.target.value)}
                />
              </label>
            </div>
          )}

          <div className="connection-actions">
            <button type="submit" className="login-button" aria-label="Sign in to ArcGIS" disabled={busy || !connection.portal || !connection.clientId}>
              Sign in
            </button>
            {busy && (
              <button type="button" className="login-cancel" onClick={connection.cancel}>Cancel</button>
            )}
          </div>
          <p className="login-account" role="status" aria-live="polite">
            {status ?? <>With your ArcGIS account{portalHost ? <> on {portalHost}</> : null}</>}
          </p>

          {error && <p className="dialogue-error connection-error" role="alert">{error}</p>}

          {!fixed && (
            <details className="login-detail">
              <summary>What signing in does, and does not do</summary>
              <p className="connection-hint" id="connection-hint">
                The authorization is kept in this tab's session storage, so a reload stays signed in, and
                it is refreshed before it expires while the Portal's refresh token lasts. The builder and
                every app share it; a new tab signs in for itself, unless one of these pages opened it as its own, and closing the tab forgets it. The client ID you sign in with
                is remembered in this browser. Changing the Portal or the client ID clears the authorization;
                the model is chosen beside each conversation and changing it keeps the authorization. Signing out ends this
                application's connection only; it does not sign you out of the Portal web session.
              </p>
              <p className="connection-hint">
                Signing in requires the client ID to be the App ID of an application on the target Portal with this
                page's exact callback address ({callback}) registered, and to support PKCE and CORS for the browser token
                exchange; an existing ArcGIS web sign-in does not mean this application is authorized. A request is only
                issued when you click sign in or deliberately send a message.
              </p>
            </details>
          )}
        </form>
      </div>
    </section>
  );
}
