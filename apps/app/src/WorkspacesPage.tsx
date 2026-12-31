/** The workspaces the signed-in account saved in this browser: opened, renamed or deleted. */

import { useCallback, useEffect, useState } from "react";
import type { WorkspaceOwner } from "@agentic-workspace/definition/workspace-record.js";
import type { StoredWorkspace } from "@agentic-workspace/definition/workspace-store.js";
import { BrandMark } from "@agentic-workspace/web/model/BrandMark.js";
import { ConnectionBadge, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { addressOf, followLink } from "@agentic-workspace/web/navigation.js";
import { TitleDialog } from "./TitleDialog.js";
import { WorkspaceCards } from "./WorkspaceCards.js";
import { workspaces as store } from "./workspaces.js";

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function WorkspacesPage({ owner, connection }: { readonly owner: WorkspaceOwner; readonly connection: ModelConnection }) {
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
  }, [portal, username]);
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
      <section className="page-body a2ui-light">
        <p className="subtle">Saved in this browser by {username}. A workspace keeps its map, panels, layout and conversation.</p>
        {failed && <p className="dialogue-error" role="alert">{failed}</p>}
        {listed?.length === 0 && <p className="subtle">None yet. Start one from New workspace: it is kept here once you ask something.</p>}
        {listed && listed.length > 0 && (
          <WorkspaceCards
            connection={connection}
            workspaces={listed.flatMap((entry) => ("workspace" in entry ? [entry.workspace] : []))}
            actions={({ id, title }) => <>
              <button type="button" className="link-button" onClick={() => setRenaming({ id, title })}>Rename</button>
              <button type="button" className="link-button" onClick={() => void remove(id, title)}>Delete</button>
            </>}
          >
            {listed.map((entry) => "error" in entry && (
              <li key={entry.id}>
                <span><strong>{entry.id}</strong> <span className="dialogue-error">cannot be read: {entry.error}</span></span>
                <span className="apps-actions"><button type="button" className="link-button" onClick={() => void remove(entry.id, entry.id)}>Delete</button></span>
              </li>
            ))}
          </WorkspaceCards>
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
