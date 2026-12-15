/**
 * The apps saved in this browser, and the way to make a new one; each exported as a file of its definition, and a file
 * imported as a new app (`appFile`, `AppStore.importFile`).
 */

import { useRef, useState, type ChangeEvent } from "react";

import type { StoredApp } from "@agentic-workspace/definition/app-definition.js";
import { appFile, type AppStore } from "@agentic-workspace/definition/app-store.js";
import { ConnectionBadge, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { BrandMark } from "@agentic-workspace/web/model/BrandMark.js";
import { addressOf, followLink } from "@agentic-workspace/web/navigation.js";

export function AppsPage({ store, connection }: { readonly store: AppStore; readonly connection: ModelConnection }) {
  const [apps, setApps] = useState(() => store.list());
  const [imported, setImported] = useState<{ readonly said: string; readonly refused?: true } | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  function exportApp(app: StoredApp) {
    const file = appFile(app);
    const url = URL.createObjectURL(new Blob([file.text], { type: "application/json" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: file.name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  async function importApp(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const app = store.importFile(await file.text());
      setImported({ said: `Imported “${app.definition.title ?? app.definition.map.itemId}” as a new app.` });
      setApps(store.list());
    } catch (error) {
      setImported({ said: `${file.name} was not imported: ${error instanceof Error ? error.message : String(error)}`, refused: true });
    }
  }

  function remove(id: string, name: string) {
    if (!confirm(`Delete "${name}"? It is saved only in this browser.`)) return;
    store.remove(id);
    setApps(store.list());
  }

  return (
    <main className="map-app">
      <header className="map-app-head">
        <a className="wordmark" href={addressOf("/")} onClick={followLink}><BrandMark />Agentic Experience</a>
        <span className="stage-label">Apps</span>
        <ConnectionBadge connection={connection} />
      </header>
      <section className="apps-page">
        <p className="apps-commands">
          <a className="primary-button" href={addressOf("/build")} onClick={followLink}>New app</a>
          <button type="button" className="link-button" onClick={() => picker.current?.click()}>Import app…</button>
          <input ref={picker} type="file" accept=".json,application/json" hidden aria-label="App file to import" onChange={(event) => void importApp(event)} />
        </p>
        {imported && <p className={imported.refused ? "dialogue-error" : "subtle"} role={imported.refused ? "alert" : "status"}>{imported.said}</p>}
        {apps.length === 0
          ? <p className="subtle">No apps are saved in this browser yet. An app is a web map and what it is for.</p>
          : (
            <ul className="apps-list">
              {apps.map((entry) => {
                if ("error" in entry) {
                  return (
                    <li key={entry.id}>
                      <strong>{entry.id}</strong> <span className="dialogue-error">cannot be read: {entry.error}</span>
                      <button type="button" className="link-button" onClick={() => remove(entry.id, entry.id)}>Delete</button>
                    </li>
                  );
                }
                const { definition } = entry.app;
                const name = definition.title ?? definition.map.itemId;
                return (
                  <li key={entry.id}>
                    <a href={addressOf(`/?app=${entry.id}`)} onClick={followLink}><strong>{name}</strong></a>
                    <span className="subtle">{definition.intent}</span>
                    <span className="apps-actions">
                      <a href={addressOf(`/build?app=${entry.id}`)} onClick={followLink}>Edit</a>
                      <button type="button" className="link-button" onClick={() => exportApp(entry.app)}>Export</button>
                      <button type="button" className="link-button" onClick={() => remove(entry.id, name)}>Delete</button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
      </section>
    </main>
  );
}
