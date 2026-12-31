/** Saved workspaces as cards, each with how many panels are open in it, on its map's thumbnail, which the record does not hold: the portal is asked for all of them at once, and one it does not give is drawn without. */

import { useEffect, useState, type ReactNode } from "react";
import type { WorkspaceRecord } from "@agentic-workspace/definition/workspace-record.js";
import type { ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { addressOf, followLink } from "@agentic-workspace/web/navigation.js";
import { Thumbnail } from "@agentic-workspace/web/portal/MapPicker.js";
import { webMapsById, type WebMapSummary } from "@agentic-workspace/web/portal/web-maps.js";

type Named = Pick<WorkspaceRecord, "id" | "title" | "savedAt" | "map" | "panels">;

const panelCount = (open: number): string => (open === 0 ? "" : `${open} ${open === 1 ? "panel" : "panels"} · `);

export function WorkspaceCards({ connection, workspaces, actions, children }: {
  readonly connection: ModelConnection;
  readonly workspaces: readonly Named[];
  /** What may be done to one, under its card. */
  readonly actions?: (workspace: Named) => ReactNode;
  /** Items after them. */
  readonly children?: ReactNode;
}) {
  const [maps, setMaps] = useState<ReadonlyMap<string, WebMapSummary>>(new Map());
  const ids = [...new Set(workspaces.map(({ map }) => map.itemId))].sort().join(" ");
  useEffect(() => {
    const settings = connection.read();
    if (!ids || !settings || !connection.portal) return;
    const abort = new AbortController();
    webMapsById({ portal: connection.portal, token: settings.token, signal: abort.signal }, ids.split(" "))
      .then((found) => setMaps(new Map(found.map((map) => [map.id, map]))))
      .catch(() => { /* The cards stay without. */ });
    return () => abort.abort();
  }, [ids, connection.portal]);
  return (
    <ul className="map-picker-list workspace-cards">
      {workspaces.map((workspace) => {
        const map = maps.get(workspace.map.itemId);
        return (
          <li key={workspace.id}>
            <a className="map-card" href={addressOf(`/chat?id=${workspace.id}`)} onClick={followLink}>
              <Thumbnail connection={connection} map={map ?? { id: workspace.map.itemId }} />
              <span className="map-card-title">{workspace.title}</span>
              <span className="map-card-meta">{map?.title}</span>
              <span className="map-card-meta">{panelCount(workspace.panels.length)}Saved {new Date(workspace.savedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</span>
            </a>
            {actions && <span className="apps-actions">{actions(workspace)}</span>}
          </li>
        );
      })}
      {children}
    </ul>
  );
}
