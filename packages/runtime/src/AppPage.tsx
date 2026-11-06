/**
 * An app, opened by id.
 *
 * This page has never heard of the builder. It takes a saved scope, checks it
 * against the capabilities this build actually has, and runs it — which is the
 * same thing whether the user opened the URL themselves or the builder put it
 * in an iframe. That sameness is the point of the split: a preview that went
 * down a different path would prove nothing about the app.
 *
 * Three ways this ends, and all three are worth showing:
 *
 *   - no id: the apps that exist, as links. An app launcher, nothing more.
 *   - a scope the current registry refuses: named, with the refusal. A scope
 *     pins no registry version, so a build that dropped a provider legitimately
 *     cannot open an app that used it, and pretending otherwise would run an
 *     app that is not the one that was saved.
 *   - a scope that loads: the runner, and nothing else on the page.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { AppStore, SavedApp } from "@agentic-workspace/web/apps/store.js";
import type { ProviderSet } from "@agentic-workspace/web/capability/provider-set.js";
import { isPreview, requestConnection } from "@agentic-workspace/web/model/connection-bridge.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ConnectionBadge, LoginPage, useModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import type { AppScope } from "@agentic-workspace/core/scope/contract.js";
import { AppRunnerView, useAppRunner } from "./AppRunner.js";


/** The id in `#<id>`, kept in sync with the address bar. */
function useAppId(): string {
  return useSyncExternalStore(
    (listener) => {
      window.addEventListener("hashchange", listener);
      return () => window.removeEventListener("hashchange", listener);
    },
    () => decodeURIComponent(location.hash.replace(/^#\/?/, "")),
  );
}

/**
 * The authorization, from whichever of the two places this document has one.
 *
 * Standalone, it signs in for itself. As the builder's preview frame it asks
 * the parent, because making someone sign in twice to look at their own app is
 * not a security boundary, just an obstacle.
 */
function useConnection() {
  const preview = useRef(isPreview()).current;
  const own = useModelConnection(() => {});
  const [lent, setLent] = useState<ConnectionSettings | null>(null);
  const lentRef = useRef(lent);
  lentRef.current = lent;

  useEffect(() => requestConnection(setLent), []);

  const read = useCallback(
    () => (preview ? lentRef.current : own.read()),
    [preview, own],
  );
  return { preview, own, read, ready: preview ? lent !== null : own.ready };
}

function RunningApp({ providers, scope, title, readConnection, connectionReady }: {
  readonly providers: ProviderSet;
  readonly scope: AppScope;
  readonly title: string;
  readonly readConnection: () => ConnectionSettings | null;
  readonly connectionReady: boolean;
}) {
  const runner = useAppRunner({
    scope,
    surfaceId: `app-${scope.id}`,
    createApp: useCallback(() => providers.open(scope.methods), [providers, scope]),
    readConnection,
    connectionReady,
  });

  // Opens the surface. Nothing runs yet: a scope says what an app can do, not
  // what it should do first, so the app waits for the user to say something.
  useEffect(() => {
    runner.restart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <AppRunnerView
      runner={runner}
      title={title}
      onRestart={runner.restart}
      surfaceTestId="app-surface"
      logTestId="app-log"
    />
  );
}

function AppIndex({ apps }: { readonly apps: readonly SavedApp[] }) {
  return (
    <section className="spike">
      <header className="spike-head"><h2>Apps</h2></header>
      {apps.length === 0
        ? (
          <p className="surface-empty" data-testid="app-index-empty">
            No apps yet. Nothing here is hand-written — every app on this page came out of a builder
            conversation, so the builder is where the first one comes from.
          </p>
        )
        : (
          <ul className="app-index" data-testid="app-index">
            {apps.map((app) => (
              <li key={app.id}>
                <a href={`#/${encodeURIComponent(app.id)}`}>{app.title}</a>
                <span className="subtle">{app.id} · saved {app.updatedAt.slice(0, 16).replace("T", " ")}</span>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}

export interface AppPageProps {
  /** What this build can run. The same set the builder designs against. */
  readonly providers: ProviderSet;
  /** Where saved apps are read from, checked against `providers`. */
  readonly store: AppStore;
}

export function AppPage({ providers, store }: AppPageProps) {
  const id = useAppId();
  const connection = useConnection();
  const apps = useSyncExternalStore(store.subscribe, store.list);
  const entry = id ? apps.find((app) => app.id === id) : undefined;
  // Re-read only when the stored app actually changes. The scope's identity is
  // what the runner's catalog, agent and host all hang off, so re-parsing on
  // every render would quietly rebuild the app under a running conversation.
  const loaded = useMemo(() => (id ? store.read(id) : undefined), [store, id, entry?.updatedAt]);

  /**
   * The index needs no model; running an app does.
   *
   * So the sign-in screen stands in front of an app and not in front of the
   * list of them — looking at what you have is not work a model does. A
   * preview frame never shows it: its authorization comes from the builder,
   * and it is still arriving on the first render.
   */
  const needsSignIn = Boolean(id) && !connection.ready && !connection.preview;

  return (
    <main className={connection.preview ? "app-shell is-preview" : "app-shell"}>
      {!connection.preview && (
        <header className="masthead">
          <a className="wordmark" href="#"><span className="brand-mark" aria-hidden="true">a</span>Agentic Workspace</a>
          <span className="stage-label">{id ? loaded?.saved.title ?? id : "apps"}</span>
          {id && <a className="masthead-link" href="app.html">All apps</a>}
          {connection.ready && <ConnectionBadge connection={connection.own} />}
        </header>
      )}

      {needsSignIn && (
        <LoginPage
          connection={connection.own}
          eyebrow={loaded?.ok ? `An app over ${loaded.scope.methods.length} capabilities` : "An app"}
          headline={loaded?.saved.title ?? "Sign in to open this app"}
          blurb={
            <p>
              This app has no interface until one is generated, so it needs a model before it can answer
              anything. Its scope — what it may do — is already fixed and signing in does not widen it.
            </p>
          }
        />
      )}

      {!id && <AppIndex apps={apps} />}

      {id && !needsSignIn && !loaded && (
        <section className="spike">
          <p className="dialogue-error" role="alert" data-testid="app-missing">
            No app with the id <code>{id}</code> is saved in this browser.
          </p>
        </section>
      )}

      {loaded && !loaded.ok && !needsSignIn && (
        <section className="spike">
          <p className="dialogue-error" role="alert" data-testid="app-refused">
            “{loaded.saved.title}” cannot be opened by this build: {loaded.error}
          </p>
          <p className="connection-hint">
            A scope names capabilities but pins no version of the registry that provides them, so an app
            saved against a different build can stop loading. It is refused rather than trimmed — a
            smaller app is not the app that was saved.
          </p>
        </section>
      )}

      {loaded?.ok && !needsSignIn && (
        <RunningApp
          key={loaded.saved.updatedAt}
          providers={providers}
          scope={loaded.scope}
          title={loaded.saved.title}
          readConnection={connection.read}
          connectionReady={connection.ready}
        />
      )}
    </main>
  );
}
