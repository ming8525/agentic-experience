/** The workspaces the signed-in account saved in this browser: opened, renamed or deleted. */

import { useCallback, useEffect, useState } from "react";
import type { WorkspaceOwner } from "@agentic-workspace/definition/workspace-record.js";
import type { StoredWorkspace, WorkspaceStore } from "@agentic-workspace/definition/workspace-store.js";
import { BrandMark } from "@agentic-workspace/web/model/BrandMark.js";
import { ConnectionBadge, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { addressOf, followLink } from "@agentic-workspace/web/navigation.js";
import { TitleDialog } from "./TitleDialog.js";

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function WorkspacesPage({ store, owner, connection }: { readonly store: WorkspaceStore; readonly owner: WorkspaceOwner; readonly connection: ModelConnection }) {
  const [listed, setListed] = useState<readonly StoredWorkspace[]>();
  const [failed, setFailed] = useState<string>();
  const [renaming, setRenaming] = useState<{ readonly id: string; readonly title: string }>();
  const { portal, username } = owner;

  const refresh = useCallback(async () => {
    try {
      setListed(await store.list({ portal, username }));
      setFailed(undefined);
    } catch (error) {
      setFailed(`The workspaces could not be read: ${reasonOf(error)}`);
    }
  }, [store, portal, username]);
  useEffect(() => { void refresh(); }, [refresh]);

  async function remove(id: string, title: string) {
    if (!confirm(`Delete "${title}"? It is saved only in this browser.`)) return;
    try {
      await store.remove(owner, id);
      await refresh();
    } catch (error) {
      setFailed(`"${title}" was not deleted: ${reasonOf(error)}`);
    }
  }

  return (
    <main className="map-app">
      <header className="map-app-head">
        <a className="wordmark" href={addressOf("/")} onClick={followLink}><BrandMark />Agentic Experience</a>
        <span className="stage-label">Workspaces</span>
        <ConnectionBadge connection={connection} />
      </header>
      <section className="apps-page">
        <p className="subtle">Saved in this browser by {username}. A workspace keeps its map, panels and layout, not its conversation.</p>
        {failed && <p className="dialogue-error" role="alert">{failed}</p>}
        {listed?.length === 0 && <p className="subtle">None is saved yet. Start one from New workspace, and save it there.</p>}
        {listed && listed.length > 0 && (
          <ul className="apps-list">
            {listed.map((entry) => ("error" in entry ? (
              <li key={entry.id}>
                <span><strong>{entry.id}</strong> <span className="dialogue-error">cannot be read: {entry.error}</span></span>
                <span className="apps-actions"><button type="button" className="link-button" onClick={() => void remove(entry.id, entry.id)}>Delete</button></span>
              </li>
            ) : (
              <li key={entry.id}>
                <a href={addressOf(`/workspace?id=${entry.id}`)} onClick={followLink}><strong>{entry.workspace.title}</strong></a>
                <span className="subtle">Saved {new Date(entry.workspace.savedAt).toLocaleString()}</span>
                <span className="apps-actions">
                  <button type="button" className="link-button" onClick={() => setRenaming({ id: entry.id, title: entry.workspace.title })}>Rename</button>
                  <button type="button" className="link-button" onClick={() => void remove(entry.id, entry.workspace.title)}>Delete</button>
                </span>
              </li>
            )))}
          </ul>
        )}
      </section>
      {renaming && (
        <TitleDialog
          heading="Rename the workspace" title={renaming.title} action="Rename" onClose={() => setRenaming(undefined)}
          onNamed={async (title) => {
            try {
              await store.rename(owner, renaming.id, title);
              await refresh();
              return undefined;
            } catch (error) {
              return reasonOf(error);
            }
          }}
        />
      )}
    </main>
  );
}
