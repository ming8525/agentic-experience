/**
 * The builder: a conversation whose product is an app.
 *
 *   builder  → conversation → a scoped service contract  =  an app
 *   end-user → conversation with that app → generated UI
 *
 * This page only does the first line. It has no import from the runtime and no
 * way to run anything — when the user asks to see the app, it saves the scope
 * and opens `app.html` in a frame: the runtime's own page, served beside the
 * builder so the frame can borrow its sign-in. That is a deliberately weaker
 * coupling than mounting the runner here: it means
 * the preview goes through storage, through `parseAppScope` and through the
 * registry check, so "it previewed fine" is a statement about the real load
 * path rather than about an object that happened to be in memory.
 *
 * Signing in comes first, before the compose box rather than in a drawer under
 * it. The builder is a conversation and there is nothing to do here without a
 * model; a page that lets you type and then refuses is worse than a page that
 * says what it needs.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { CapabilityRegistry } from "@agentic-workspace/core/capability/registry.js";
import type { AgentSkill } from "@agentic-workspace/core/skills/skill.js";
import type { AppStore, SavedApp } from "@agentic-workspace/web/apps/store.js";
import { serveConnection } from "@agentic-workspace/web/model/connection-bridge.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ConnectionBadge, LoginPage, useModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import type { AppScope } from "@agentic-workspace/core/scope/contract.js";
import { createScopeBuilderAgent, type BuilderMessage, type ScopeBuilderAgent } from "./scope-agent.js";
import { scopeToJson } from "./scope-tool.js";


/** Where an app of this id lives: the one thing the builder knows about the runtime. */
function appHref(id: string): string {
  return `app.html#/${encodeURIComponent(id)}`;
}

/**
 * The app, in a frame, with the builder's sign-in lent to it.
 *
 * Reloaded by key whenever the saved app changes, because a replacement scope
 * is a different app: no surface and no provider state should survive one.
 */
function AppPreview({ app, readConnection, connectionGeneration }: {
  readonly app: SavedApp;
  readonly readConnection: () => ConnectionSettings | null;
  readonly connectionGeneration: unknown;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const readRef = useRef(readConnection);
  readRef.current = readConnection;
  const serverRef = useRef<ReturnType<typeof serveConnection>>(undefined);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const server = serveConnection(frame, () => readRef.current());
    serverRef.current = server;
    return () => {
      server.stop();
      serverRef.current = undefined;
    };
  }, []);

  // Signing in or out while the preview is open pushes the change down.
  useEffect(() => { serverRef.current?.push(); }, [connectionGeneration]);

  return (
    <section className="spike preview">
      <header className="spike-head">
        <h2>Preview</h2>
        <div className="spike-controls">
          <span className="subtle">This is <code>{appHref(app.id)}</code> — the page an end-user opens.</span>
          <a className="secondary-button" href={appHref(app.id)} target="_blank" rel="noreferrer">Open on its own</a>
        </div>
      </header>
      <iframe
        ref={frameRef}
        className="preview-frame"
        data-testid="preview-frame"
        title={`Preview of ${app.title}`}
        src={appHref(app.id)}
      />
    </section>
  );
}

export interface BuilderPageProps {
  /** What this build provides. The same registry the app runs scopes over. */
  readonly capabilities: CapabilityRegistry;
  /** Provider guidance, offered to the builder by name and description. */
  readonly skills: readonly AgentSkill[];
  /** Where a submitted scope is saved, and where the app reads it back. */
  readonly store: AppStore;
}

export function BuilderPage({ capabilities, skills, store }: BuilderPageProps) {
  const connection = useModelConnection(() => {});
  const [history, setHistory] = useState<readonly BuilderMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [scope, setScope] = useState<AppScope>();
  const [rejections, setRejections] = useState<readonly string[]>([]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const apps = useSyncExternalStore(store.subscribe, store.list);
  const saved = scope ? apps.find((app) => app.id === scope.id) : undefined;

  const agentRef = useMemo(() => ({ current: undefined as ScopeBuilderAgent | undefined }), []);
  const agentFor = useCallback((settings: ConnectionSettings) => {
    // The builder can see every provider, so it is offered every provider's
    // own guidance — as a name and a description it may choose to read.
    agentRef.current ??= createScopeBuilderAgent({
      registry: capabilities,
      connection: settings,
      skills,
    });
    return agentRef.current;
  }, [agentRef, capabilities, skills]);

  /**
   * One turn. `force` is the user deciding to stop being interviewed — it
   * makes the submission happen, and cannot make a bad app acceptable.
   */
  const converse = useCallback(async (text: string, force = false) => {
    const settings = connection.read();
    if (!settings) {
      setError("The authorization has expired. Sign in again below.");
      return;
    }
    const next: readonly BuilderMessage[] = text
      ? [...history, { role: "user" as const, text }]
      : history;
    setHistory(next);
    setDraft("");
    setError(undefined);
    setBusy(true);
    try {
      const turn = await agentFor(settings).converse(next, { force });
      setHistory([...next, { role: "assistant", text: turn.text }]);
      setRejections(turn.rejections);
      if (turn.scope) {
        setScope(turn.scope);
        // Saved the moment it is accepted. The scope *is* the app, so there is
        // nothing to lose by writing it and a whole conversation to lose by
        // waiting for a Save click.
        store.save(turn.scope);
        // A replacement app is a different app; whatever was in the frame is
        // not it, and the key below reloads the frame.
        setPreviewing(false);
      }
    } catch (failure) {
      setError(`The builder turn failed: ${(failure as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [agentFor, connection, history]);

  if (!connection.ready) {
    return (
      <main className="app-shell">
        <header className="masthead">
          <span className="wordmark"><span className="brand-mark" aria-hidden="true">a</span>Agentic Workspace</span>
          <span className="stage-label">builder</span>
        </header>
        <LoginPage
          connection={connection}
          eyebrow="The other half: a conversation whose product is an app"
          headline="An app is a scope, not an interface."
          blurb={
            <>
              <p>
                Say what the app is for. What comes back is a scope over the
                {" "}{capabilities.names.length} capabilities this build provides — and that scope is
                the whole app: it is saved, opened by URL, and its interface is generated per turn.
              </p>
              <p>The builder is a conversation, so there is nothing to do here without a model.</p>
            </>
          }
        />
      </main>
    );
  }

  return (
    <main className="app-shell">
      <header className="masthead">
        <span className="wordmark"><span className="brand-mark" aria-hidden="true">a</span>Agentic Workspace</span>
        <span className="stage-label">builder</span>
        <a className="masthead-link" href="app.html">All apps</a>
        <ConnectionBadge connection={connection} />
      </header>

      <section className="spike">
        <header className="spike-head">
          <h2>Builder</h2>
          <div className="spike-controls">
            <button
              type="button"
              onClick={() => void converse("", true)}
              disabled={busy || history.length === 0}
            >
              Build it now
            </button>
            <button
              type="button"
              onClick={() => {
                setHistory([]);
                setScope(undefined);
                setRejections([]);
                setPreviewing(false);
              }}
              disabled={busy}
            >
              Start over
            </button>
          </div>
        </header>
        <div className="spike-body spike-body-builder">
          <div className="builder-chat">
            <ol className="builder-transcript" data-testid="builder-transcript">
              {history.length === 0 && (
                <li className="builder-hint">
                  Say what the app is for — “an app that finds cafes nearby and lets me save a walk”. The
                  builder may ask before it builds, and it can only choose from the
                  {" "}{capabilities.names.length} capabilities this build provides.
                </li>
              )}
              {history.map((entry, index) => (
                <li key={index} className={`builder-${entry.role}`}>{entry.text}</li>
              ))}
              {busy && <li className="builder-assistant builder-pending">…</li>}
            </ol>
            <form
              className="builder-compose"
              onSubmit={(event) => {
                event.preventDefault();
                if (draft.trim()) void converse(draft.trim());
              }}
            >
              <input
                type="text"
                aria-label="Message the builder"
                placeholder="What is the app for?"
                value={draft}
                disabled={busy}
                onChange={(event) => setDraft(event.target.value)}
              />
              <button type="submit" disabled={busy || !draft.trim()}>Send</button>
            </form>
            {error && <p className="builder-error" data-testid="builder-error">{error}</p>}
            {rejections.length > 0 && (
              <ol className="builder-rejections" data-testid="builder-rejections">
                {rejections.map((rejection, index) => (
                  <li key={index}>Refused: {rejection}</li>
                ))}
              </ol>
            )}
          </div>
          <div className="builder-scope">
            <h3>The app</h3>
            {scope && saved
              ? (
                <>
                  <pre data-testid="builder-scope">{scopeToJson(scope)}</pre>
                  <p className="subtle">Saved as <code>{saved.id}</code>, in this browser.</p>
                  <button type="button" onClick={() => setPreviewing(true)} disabled={previewing}>
                    {previewing ? "Previewing below" : "Preview this app"}
                  </button>
                </>
              )
              : <p>No app yet. The scope appears here the moment one is accepted — it is the whole app.</p>}
          </div>
        </div>
      </section>

      {previewing && saved && (
        <AppPreview
          key={saved.updatedAt}
          app={saved}
          readConnection={connection.read}
          connectionGeneration={connection.phase}
        />
      )}
    </main>
  );
}
