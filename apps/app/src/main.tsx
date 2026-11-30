/**
 * One document: the apps list, the builder, and every app.
 *
 *   /                 the apps saved in this browser
 *   /build[?app=id]   the builder, new or editing
 *   /?app=id          a saved app
 *   /?webmap=…        a map tried without saving an app (`&intent=`, `&portal=`, `&title=`)
 *   /login?next=…     signing in; every other page is shown signed in
 *   /dev/gallery      dev only: recorded answers, drawn (`dev/AnswerGallery.tsx`)
 *
 * In development, each model request's usage is logged and kept on
 * `window.modelUsage` (`dev/model-usage-log.ts`).
 *
 * The sign-in is made here, once, and handed to whichever page is showing, so
 * moving between the builder and an app keeps it; a reload takes it back from
 * the tab's session storage. Signed out — never yet, by signing out, or because
 * the token expired and could not be refreshed — every page sends you to the
 * sign-in, which sends you back.
 */

import { lazy, Suspense, useEffect } from "react";
import { createRoot } from "react-dom/client";
import "@arcgis/core/assets/esri/themes/light/main.css";
import { definitionFromAddress } from "@agentic-workspace/definition/app-definition.js";
import { createAppStore } from "@agentic-workspace/definition/app-store.js";
import { DEFAULT_PORTAL } from "@agentic-workspace/web/model/connection-config.js";
import { LoginPage, useModelConnection, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { addressOf, followLink, navigate, useAddress } from "@agentic-workspace/web/navigation.js";
import "@agentic-workspace/web/styles.css";

const store = createAppStore(localStorage);

// Each page loads when it is first shown, so signing in waits for none of them: the map SDK,
// the model and A2UI are the app's and the builder's, not the sign-in's.
const AppsPage = lazy(() => import("@agentic-workspace/builder/AppsPage.js").then((module) => ({ default: module.AppsPage })));
const BuilderPage = lazy(() => import("@agentic-workspace/builder/BuilderPage.js").then((module) => ({ default: module.BuilderPage })));
const AppPage = lazy(() => import("@agentic-workspace/runtime/AppPage.js").then((module) => ({ default: module.AppPage })));
const NoAppPage = lazy(() => import("@agentic-workspace/runtime/AppPage.js").then((module) => ({ default: module.NoAppPage })));

// Dev only: the imports are dropped from the build with the branches that use them.
if (import.meta.env.DEV) void import("./dev/model-usage-log.js").then((module) => module.installModelUsageLog());
const AnswerGallery = import.meta.env.DEV
  ? lazy(() => import("./dev/AnswerGallery.js").then((module) => ({ default: module.AnswerGallery })))
  : null;

function SavedApp({ id, connection }: { readonly id: string; readonly connection: ModelConnection }) {
  const read = store.get(id);
  if (!read) return <NoAppPage heading="No such app"><p>There is no app "{id}" saved in this browser.</p></NoAppPage>;
  if ("error" in read) return <NoAppPage heading="This app cannot be opened"><p>{read.error}</p></NoAppPage>;
  return (
    <AppPage
      key={id}
      definition={read.app.definition}
      connection={connection}
      links={<a className="text-button" href={addressOf(`/build?app=${id}`)} onClick={followLink}>Edit</a>}
    />
  );
}

function AddressApp({ search, connection }: { readonly search: string; readonly connection: ModelConnection }) {
  try {
    const definition = definitionFromAddress(search, connection.portal ?? DEFAULT_PORTAL)!;
    return <AppPage key={search} definition={definition} connection={connection} />;
  } catch (error) {
    return <NoAppPage heading="This address does not bind a map"><p>{error instanceof Error ? error.message : String(error)}</p></NoAppPage>;
  }
}

/**
 * Where to go after signing in: a path on this page, and nothing else — a
 * `next` that could name another site would make the sign-in an open redirect.
 */
function nextOf(params: URLSearchParams): string {
  const next = params.get("next") ?? "/";
  return next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/login") ? next : "/";
}

function Shell() {
  const connection = useModelConnection(() => {});
  const address = useAddress();
  const params = address.searchParams;
  const onLogin = address.pathname === "/login";
  const gallery = AnswerGallery !== null && address.pathname === "/dev/gallery";

  useEffect(() => {
    if (onLogin && connection.ready) navigate(nextOf(params), { replace: true });
    // "exchanging" off the sign-in page is a reload refreshing its stored credential.
    if (!onLogin && !gallery && !connection.ready && connection.phase !== "exchanging") {
      navigate(`/login?next=${encodeURIComponent(address.pathname + address.search)}`, { replace: true });
    }
  }, [onLogin, connection.ready, address.href]);

  if (gallery) return <Suspense><AnswerGallery /></Suspense>;
  if (onLogin || !connection.ready) {
    return (
      <main className="map-app">
        <header className="map-app-head">
          <span className="wordmark"><span className="brand-mark" aria-hidden="true">a</span>Agentic App Builder</span>
        </header>
        <LoginPage
          connection={connection}
          eyebrow="AI agent-powered"
          headline="Describe an app, and it is built"
          blurb={<>
            <p>
              Agentic App Builder turns what you say in natural language into an app's instructions and widgets on
              your web map, giving you an Agentic App that runs at once and keeps evolving as you ask.
            </p>
            <ol className="login-steps">
              <li><strong>Describe</strong><span>Say what the app is for and who uses it, in your own words.</span></li>
              <li><strong>Generate</strong><span>Agents write its instructions and widgets on your web map.</span></li>
              <li><strong>Run and evolve</strong><span>Open it at once, and keep refining it by asking.</span></li>
            </ol>
          </>}
        />
      </main>
    );
  }

  return <Suspense><Page connection={connection} /></Suspense>;
}

function Page({ connection }: { readonly connection: ModelConnection }) {
  const address = useAddress();
  const params = address.searchParams;
  if (address.pathname === "/build") return <BuilderPage connection={connection} store={store} appId={params.get("app")} />;
  if (address.pathname !== "/") return <NoAppPage heading="Not found"><p>Nothing is at {address.pathname}.</p></NoAppPage>;
  const app = params.get("app");
  if (app) return <SavedApp id={app} connection={connection} />;
  if (params.has("webmap")) return <AddressApp search={address.search} connection={connection} />;
  return <AppsPage store={store} connection={connection} />;
}

createRoot(document.getElementById("root")!).render(<Shell />);
