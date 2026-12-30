/** Where the product starts: choosing the map a workspace is on. Asks no model. */

import { BrandMark } from "@agentic-workspace/web/model/BrandMark.js";
import { ConnectionBadge, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { addressOf, followLink, navigate } from "@agentic-workspace/web/navigation.js";
import { MapChoice } from "@agentic-workspace/web/portal/MapPicker.js";

export function NewWorkspacePage({ connection }: { readonly connection: ModelConnection }) {
  return (
    <main className="map-app">
      <header className="map-app-head">
        <a className="wordmark" href={addressOf("/")} onClick={followLink}><BrandMark />Agentic Experience</a>
        <span className="stage-label">New workspace</span>
        <ConnectionBadge connection={connection} />
      </header>
      <section className="new-workspace" aria-labelledby="new-workspace-title">
        <h1 id="new-workspace-title">Choose a web map</h1>
        <MapChoice connection={connection} onChoose={(itemId) => navigate(`/workspace?webmap=${itemId}`)} />
      </section>
    </main>
  );
}
