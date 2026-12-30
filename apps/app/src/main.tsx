/**
 * One document: a new workspace, the workspaces, the apps list, every app and the builder.
 *
 *   /                 New workspace: choosing its map
 *   /workspace?webmap=…  a new workspace on a map (`&portal=`, `&catalogs=`)
 *   /workspace?id=…   a saved workspace, the signed-in account's own
 *   /workspaces       the workspaces that account saved in this browser
 *   /apps             the apps saved in this browser
 *   /?app=id          a saved app
 *   /build[?app=id]   the builder, new or editing; no page links to it
 *   /login?next=…     signing in; every other page is shown signed in
 *   /dev/gallery      dev only: recorded answers, drawn (`dev/AnswerGallery.tsx`)
 *
 * In development, each model request's usage is logged and kept on
 * `window.modelUsage` (`dev/model-usage-log.ts`), and the open map's state and a
 * REST query on its layers are on `window.mapState` and `window.restQuery`
 * (`dev/map-state.ts`).
 *
 * The sign-in is made here, once, and handed to whichever page is showing, so
 * moving between the builder and an app keeps it; a reload takes it back from
 * the tab's session storage. Signed out — never yet, or by signing out — every
 * page sends you to the sign-in, which sends you back. A sign-in that ran out
 * under a page (its token expired and could not be refreshed, as another tab's
 * refresh may leave it) is made again over that page, which stays as it is.
 */

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "@arcgis/core/assets/esri/themes/light/main.css";
import { createAppStore } from "@agentic-workspace/definition/app-store.js";
import type { WorkspaceOwner } from "@agentic-workspace/definition/workspace-record.js";
import { browserRecords, createWorkspaceStore } from "@agentic-workspace/definition/workspace-store.js";
import { LoginPage, useModelConnection, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { addressOf, followLink, navigate, useAddress, useEntry } from "@agentic-workspace/web/navigation.js";
import "@agentic-workspace/web/styles.css";
import { NavShell } from "./NavShell.js";
import { NewWorkspacePage } from "./NewWorkspacePage.js";

const store = createAppStore(localStorage);
const workspaces = createWorkspaceStore(browserRecords(indexedDB));

// Each page loads when it is first shown, so signing in waits for none of them: the map SDK,
// the model and A2UI are the app's and the builder's, not the sign-in's.
const AppsPage = lazy(() => import("@agentic-workspace/builder/AppsPage.js").then((module) => ({ default: module.AppsPage })));
const BuilderPage = lazy(() => import("@agentic-workspace/builder/BuilderPage.js").then((module) => ({ default: module.BuilderPage })));
const WorkspacePage = lazy(() => import("./WorkspacePage.js").then((module) => ({ default: module.WorkspacePage })));
const WorkspacesPage = lazy(() => import("./WorkspacesPage.js").then((module) => ({ default: module.WorkspacesPage })));
const AppPage = lazy(() => import("@agentic-workspace/runtime/AppPage.js").then((module) => ({ default: module.AppPage })));
const NoAppPage = lazy(() => import("@agentic-workspace/runtime/AppPage.js").then((module) => ({ default: module.NoAppPage })));

// Dev only: the imports are dropped from the build with the branches that use them.
if (import.meta.env.DEV) void import("./dev/model-usage-log.js").then((module) => module.installModelUsageLog());
if (import.meta.env.DEV) void import("./dev/map-state.js").then((module) => module.installMapState());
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
      links={<a className="text-button" href={addressOf("/apps")} onClick={followLink}>All apps</a>}
    />
  );
}

/**
 * Where to go after signing in: a path on this page, and nothing else — a
 * `next` that could name another site would make the sign-in an open redirect.
 */
function nextOf(params: URLSearchParams): string {
  const next = params.get("next") ?? "/";
  return next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/login") ? next : "/";
}

/**
 * Whose the page shown is: the account signed in, and still that one while a sign-in that ran out is made again; null once
 * its user signed out. Another account is given a page of its own.
 */
function useOwner(connection: ModelConnection): WorkspaceOwner | null {
  const [owner, setOwner] = useState<WorkspaceOwner | null>(null);
  const left = connection.phase === "signed_out" && connection.error === null;
  const now = connection.ready ? { portal: connection.portal!, username: connection.username! } : left ? null : owner;
  if (now?.portal === owner?.portal && now?.username === owner?.username) return owner;
  setOwner(now);
  return now;
}

const SIGN_IN = { headline: "Agentic Experience", blurb: <p>Create agentic apps with natural language, and let them evolve as users' needs change.</p> };

/** The sign-in made again, over the page it ran out under: a modal, so the page and any dialog of it wait. */
function SignInAgain({ connection }: { readonly connection: ModelConnection }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} className="login-main login-again" aria-label="Sign in again" onCancel={(event) => event.preventDefault()} onClose={() => dialog.current?.showModal()}>
      <LoginPage connection={connection} headline={SIGN_IN.headline} blurb={<p>Your sign-in ran out. Sign in again to go on: the page is as you left it.</p>} />
    </dialog>
  );
}

function Shell() {
  const connection = useModelConnection(() => {});
  const address = useAddress();
  const params = address.searchParams;
  const onLogin = address.pathname === "/login";
  const owner = useOwner(connection);
  const gallery = AnswerGallery !== null && address.pathname === "/dev/gallery";

  useEffect(() => {
    if (onLogin && connection.ready) navigate(nextOf(params), { replace: true });
    // "exchanging" off the sign-in page is a reload refreshing its stored credential.
    if (!onLogin && !gallery && !owner && !connection.ready && connection.phase !== "exchanging") {
      navigate(`/login?next=${encodeURIComponent(address.pathname + address.search)}`, { replace: true });
    }
  }, [onLogin, connection.ready, owner, address.href]);

  if (gallery) return <Suspense><AnswerGallery /></Suspense>;
  if (onLogin || !owner) {
    return (
      <main className="login-main">
        <LoginPage
          connection={connection}
          {...SIGN_IN}
        />
      </main>
    );
  }

  return <>
    <Suspense><Page key={`${owner.portal} ${owner.username}`} connection={connection} owner={owner} /></Suspense>
    {!connection.ready && <SignInAgain connection={connection} />}
  </>;
}

function Page({ connection, owner }: { readonly connection: ModelConnection; readonly owner: WorkspaceOwner }) {
  const address = useAddress();
  const entry = useEntry();
  const app = address.searchParams.get("app");
  switch (address.pathname) {
    case "/":
      if (app) return <SavedApp id={app} connection={connection} />;
      return <NavShell at="/"><NewWorkspacePage connection={connection} /></NavShell>;
    case "/workspace":
      // Another map is another workspace, begun afresh; one just saved, whose address is replaced, is the same.
      return <NavShell at="/workspace"><WorkspacePage key={entry} search={address.search} store={workspaces} apps={store} owner={owner} connection={connection} /></NavShell>;
    case "/workspaces":
      return <NavShell at="/workspaces"><WorkspacesPage store={workspaces} owner={owner} connection={connection} /></NavShell>;
    case "/apps":
      return <NavShell at="/apps"><AppsPage store={store} connection={connection} /></NavShell>;
    case "/build":
      return <BuilderPage connection={connection} store={store} appId={app} />;
    default:
      return <NoAppPage heading="Not found"><p>Nothing is at {address.pathname}.</p></NoAppPage>;
  }
}

createRoot(document.getElementById("root")!).render(<Shell />);
