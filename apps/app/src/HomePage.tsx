/** Where the product starts: what it does, the workspaces last saved, and maps to begin one on. Asks no model. */

import { useEffect, useRef, useState } from "react";
import type { WorkspaceOwner, WorkspaceRecord } from "@agentic-workspace/definition/workspace-record.js";
import { browserRecords, createWorkspaceStore } from "@agentic-workspace/definition/workspace-store.js";
import { BrandMark } from "@agentic-workspace/web/model/BrandMark.js";
import { ConnectionBadge, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { addressOf, followLink } from "@agentic-workspace/web/navigation.js";
import { MapCards, useMyWebMaps } from "@agentic-workspace/web/portal/MapPicker.js";
import { NewWorkspace, startOn } from "./NewWorkspace.js";
import { WorkspaceCards } from "./WorkspaceCards.js";

// Only to list: whether its answers can still be drawn (`workspaces.ts`) is checked as one is opened, so this page loads no catalog.
const store = createWorkspaceStore(browserRecords(indexedDB));
/** A row of cards. */
const ROW = 4;

export function HomePage({ owner: { portal, username }, connection }: { readonly owner: WorkspaceOwner; readonly connection: ModelConnection }) {
  /** Undefined until read, which is soon: what is under it is not drawn before, so nothing moves. */
  const [recent, setRecent] = useState<readonly WorkspaceRecord[]>();
  const [failed, setFailed] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const browse = useRef<HTMLButtonElement>(null);
  const listing = useMyWebMaps(connection);
  useEffect(() => {
    let current = true;
    store.list({ portal, username }).then(
      (all) => { if (current) setRecent(all.flatMap((entry) => ("workspace" in entry ? [entry.workspace] : [])).slice(0, ROW)); },
      () => { if (current) { setFailed(true); setRecent([]); } },
    );
    return () => { current = false; };
  }, [portal, username]);

  return (
    <main className="map-app">
      <header className="map-app-head">
        <a className="wordmark" href={addressOf("/")} onClick={followLink}><BrandMark />Agentic Experience</a>
        <ConnectionBadge connection={connection} />
      </header>
      <div className="page-body home a2ui-light">
        <h1>Ask your map anything</h1>
        <p className="home-about">Pick a web map, ask questions about its data, and keep the answers as panels beside it.</p>
        {failed && <p className="dialogue-error" role="alert">Your saved workspaces could not be read.</p>}
        {recent && recent.length > 0 && (
          <section aria-labelledby="home-recent">
            <div className="home-head">
              <h2 id="home-recent">Recent workspaces</h2>
              <a className="link-button" href={addressOf("/workspaces")} onClick={followLink}>View all</a>
            </div>
            <WorkspaceCards connection={connection} workspaces={recent} />
          </section>
        )}
        {recent && (
          <section aria-labelledby="home-maps">
            <div className="home-head">
              <h2 id="home-maps">Start from a map</h2>
              <button ref={browse} type="button" className="link-button" aria-haspopup="dialog" onClick={() => setBrowsing(true)}>Browse all maps</button>
            </div>
            {listing.phase === "loading" && <p className="subtle">Loading your web maps…</p>}
            {listing.phase === "failed" && <p className="dialogue-error" role="alert">{listing.error}</p>}
            {listing.phase === "ready" && (listing.maps.length === 0
              ? <p className="subtle">You have no web maps on this portal. Browse all maps opens another's by its item id.</p>
              : <MapCards connection={connection} maps={listing.maps.slice(0, recent.length > 0 ? ROW : 2 * ROW)} onChoose={startOn} />)}
          </section>
        )}
      </div>
      {browsing && <NewWorkspace connection={connection} returnFocus={browse} onClose={() => setBrowsing(false)} />}
    </main>
  );
}
