import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ConnectionSettings } from "./agent/dialogue-safety.js";
import { MODEL_PROFILES } from "./connection-config.js";
import { authErrorMessage, createPKCESession } from "./auth/pkce-session.js";

export function useModelConnection(onChange: (notice: string) => void) {
  const currentChange = useRef(onChange);
  currentChange.current = onChange;
  const [controller] = useState(() => createPKCESession((notice) => currentChange.current(notice)));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  useEffect(() => () => controller.dispose(), [controller]);
  return { ...controller, ...state, ready: state.phase === "connected", read: controller.readConnection };
}

export interface DialogueConnectionProps {
  connectionReady: boolean;
  readConnection: () => ConnectionSettings | null;
  getContextRevision: () => number;
}

export function ModelConnection({ connection }: { connection: ReturnType<typeof useModelConnection> }) {
  const [open, setOpen] = useState(true);
  const busy = connection.phase === "authorizing" || connection.phase === "exchanging";
  const profile = MODEL_PROFILES.find((entry) => entry.model === connection.model)!;
  const status = connection.ready ? "Authorized · shared by both dialogues"
    : connection.phase === "authorizing" ? "Waiting for the popup to authorize"
      : connection.phase === "exchanging" ? "Exchanging the authorization"
        : connection.phase === "expired" ? "Credential expired · sign in again" : "Not connected · the manual form still works";
  const error = authErrorMessage(connection.error);
  return (
    <details className="model-connection" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary aria-label="Model connection"><span>Model connection</span><span className="connection-status">{status}</span></summary>
      <div className="connection-body">
        <div className="connection-fields">
          <label htmlFor="portal-url">Portal URL
            <input id="portal-url" type="text" inputMode="url" value={connection.portalInput} maxLength={2048} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-invalid={!connection.portal} aria-describedby="connection-hint" onChange={(event) => connection.changePortal(event.target.value)} />
          </label>
          <label htmlFor="model-profile">Model
            <select id="model-profile" value={connection.model} onChange={(event) => connection.changeModel(event.target.value)}>
              {MODEL_PROFILES.map((entry) => <option key={entry.model} value={entry.model}>{entry.label}</option>)}
            </select>
          </label>
        </div>
        <p className="connection-hint">Target service: <code>{new URL(profile.baseURL).host}</code> · <code>{profile.model}</code> · Responses API</p>
        <div className="dialogue-actions connection-actions">
          <button type="button" className="primary-button" disabled={busy || !connection.portal} onClick={connection.login}>{connection.ready ? "Sign in to ArcGIS again" : "Sign in to ArcGIS"}</button>
          {busy && <button type="button" className="secondary-button" onClick={connection.cancel}>Cancel sign-in</button>}
          {connection.ready && <button type="button" className="secondary-button" onClick={connection.disconnect}>Disconnect</button>}
          <span className="subtle" role="status" aria-live="polite">{status}</span>
        </div>
        {error && <p className="dialogue-error connection-error" role="alert">{error}</p>}
        <p className="connection-hint" id="connection-hint">The authorization lives only in this workspace's memory, is shared by both pages, is cleared on refresh, and is never stored or refreshed. Changing the Portal clears the authorization; changing the model cancels an unfinished sign-in but keeps a valid authorization for the same Portal. A connection change clears both dialogues and their candidates, and leaves the current form, drafts and records untouched. Disconnecting only ends this application's connection; it does not sign you out of the Portal web session.</p>
        <p className="connection-hint">The built-in HTTPS addresses are the configuration we intend to use; the real deployment, the model permissions and the Responses capability are all still unverified. Signing in requires the target Portal to have this page's exact callback address registered, and to support PKCE and CORS for the browser token exchange; an existing ArcGIS web sign-in does not mean this application is authorized. A request is only issued when you click sign in or deliberately send a message.</p>
      </div>
    </details>
  );
}
