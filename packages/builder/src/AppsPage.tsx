/**
 * The apps saved in this browser, and the way to make a new one.
 */

import { useState } from "react";

import type { AppStore } from "@agentic-workspace/definition/app-store.js";
import { ConnectionBadge, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { BrandMark } from "@agentic-workspace/web/model/BrandMark.js";
import { addressOf, followLink } from "@agentic-workspace/web/navigation.js";

export function AppsPage({ store, connection }: { readonly store: AppStore; readonly connection: ModelConnection }) {
  const [apps, setApps] = useState(() => store.list());

  function remove(id: string, name: string) {
    if (!confirm(`Delete "${name}"? It is saved only in this browser.`)) return;
    store.remove(id);
    setApps(store.list());
  }

  return (
    <main className="map-app">
      <header className="map-app-head">
        <a className="wordmark" href={addressOf("/")} onClick={followLink}><BrandMark />Agentic App Builder</a>
        <span className="stage-label">Apps</span>
        <ConnectionBadge connection={connection} />
      </header>
      <section className="apps-page">
        <p><a className="primary-button" href={addressOf("/build")} onClick={followLink}>New app</a></p>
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
