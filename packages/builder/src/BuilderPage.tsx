/**
 * The builder: choose a web map, describe the app in a conversation, try it,
 * save it.
 *
 * The header holds what belongs to the app as a whole — its title, its map,
 * whether it is saved. The body is the builder's conversation, which writes
 * the definition, beside the preview, which is the app itself — `MapApp`, the
 * component an app's own page renders — with its chat put away until the
 * author wants to try it.
 *
 * Maps are bound on the portal the author signed in to; the saved definition
 * still records that portal, so the app JSON is unchanged. What the builder
 * reads from the map (its title and layers) feeds the conversation and is then
 * let go: an app stores the item id, and the map is read again whenever the
 * app opens.
 */

import { useEffect, useMemo, useRef, useState } from "react";

import { ChatView } from "@agentic-workspace/chat/ChatView.js";
import {
  AppDefinitionError,
  DEFAULT_INTENT,
  MAX_TITLE_CHARACTERS,
  parseDefinition,
  portalMismatch,
  type AppCatalogName,
  type MapAppDefinition,
} from "@agentic-workspace/definition/app-definition.js";
import type { AppStore } from "@agentic-workspace/definition/app-store.js";
import type { LayerInfo, WebMapBinding } from "@agentic-workspace/map/port.js";
import { MapApp, OtherPortalPage } from "@agentic-workspace/runtime/AppPage.js";
import { ConnectionBadge, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { followLink, navigate } from "@agentic-workspace/web/navigation.js";
import { createBuilderAgent } from "./agent/builder-agent.js";
import { createBuilderRunner } from "./agent/builder-runner.js";
import { MapPicker } from "./MapPicker.js";

interface OpenedMapInfo {
  readonly itemId: string;
  readonly title: string;
  readonly layers: readonly LayerInfo[];
}

/** What decides "saved": the definition as it would be written, compared as text. */
function savedForm(definition: { readonly map: WebMapBinding; readonly intent: string; readonly title?: string; readonly catalogs?: readonly string[] }): string {
  return JSON.stringify({ portal: definition.map.portal, itemId: definition.map.itemId, intent: definition.intent.trim(), title: definition.title?.trim() ?? "", catalogs: definition.catalogs ?? [] });
}

export interface BuilderPageProps {
  readonly connection: ModelConnection;
  readonly store: AppStore;
  /** The app being edited; none for a new one. */
  readonly appId: string | null;
}

export function BuilderPage({ connection, store, appId }: BuilderPageProps) {
  const loaded = appId ? store.get(appId) : null;
  const existing = loaded && "app" in loaded ? loaded.app.definition : null;

  const [binding, setBinding] = useState<WebMapBinding | null>(existing?.map ?? null);
  const [title, setTitleState] = useState(existing?.title ?? "");
  const [intent, setIntentState] = useState(existing?.intent ?? "");
  const [catalogs, setCatalogsState] = useState<readonly AppCatalogName[]>(existing?.catalogs ?? []);
  const [map, setMap] = useState<OpenedMapInfo | null>(null);
  const [saved, setSaved] = useState<string | null>(existing ? savedForm(existing) : null);
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // The builder's tools read and write the definition between renders.
  const current = useRef({ map, title, intent, catalogs });
  current.current = { map: map && map.itemId === binding?.itemId ? map : null, title, intent, catalogs };
  const readConnection = useRef(connection.read);
  readConnection.current = connection.read;

  const conversation = useMemo(() => createBuilderRunner({
    readConnection: () => readConnection.current(),
    createAgent: (settings, hooks) => createBuilderAgent({
      connection: settings,
      ...hooks,
      draft: {
        map: () => current.current.map,
        title: () => current.current.title,
        intent: () => current.current.intent,
        catalogs: () => current.current.catalogs,
        setTitle: (next) => {
          current.current = { ...current.current, title: next };
          setTitleState(next);
        },
        setIntent: (next) => {
          current.current = { ...current.current, intent: next };
          setIntentState(next);
        },
        setCatalogs: (next) => {
          current.current = { ...current.current, catalogs: next };
          setCatalogsState(next);
        },
      },
    }),
  }), []);

  useEffect(() => setProblem(null), [binding, title, intent, catalogs]);

  if (appId && !existing) {
    return (
      <main className="builder">
        <section className="map-app-empty">
          <h1>This app cannot be edited</h1>
          <p>{loaded && "error" in loaded ? loaded.error : `There is no saved app "${appId}" in this browser.`}</p>
          <p><a href="/build" onClick={followLink}>Start a new app</a> · <a href="/" onClick={followLink}>All apps</a></p>
        </section>
      </main>
    );
  }
  const mismatch = existing ? portalMismatch(existing.map.portal, connection.portal) : null;
  if (mismatch) return <OtherPortalPage reason={mismatch} connection={connection} />;

  const openedMap = current.current.map;
  const effectiveTitle = title.trim() || openedMap?.title || "";
  const candidate = binding ? { map: binding, intent, title: effectiveTitle, ...(catalogs.length > 0 ? { catalogs } : {}) } : null;
  const dirty = candidate === null || saved === null || savedForm(candidate) !== saved;
  const canSave = candidate !== null && intent.trim().length > 0 && dirty;

  const preview: MapAppDefinition | null = binding
    ? { map: binding, intent: intent.trim() || DEFAULT_INTENT, ...(effectiveTitle ? { title: effectiveTitle } : {}), ...(catalogs.length > 0 ? { catalogs } : {}) }
    : null;

  function chooseMap(itemId: string) {
    setPicking(false);
    if (!connection.portal) return;
    if (binding?.itemId === itemId) return;
    setMap(null);
    setBinding({ portal: connection.portal, itemId });
  }

  function save() {
    if (!candidate) return;
    try {
      const definition = parseDefinition(candidate);
      const app = store.save(definition, appId ?? undefined);
      setSaved(savedForm(definition));
      if (!appId) navigate(`/build?app=${app.id}`, { replace: true });
    } catch (error) {
      setProblem(error instanceof AppDefinitionError ? `Not saved: ${error.message}` : error instanceof Error ? error.message : String(error));
    }
  }

  const saveState = !binding
    ? "No map yet"
    : saved === null ? "Not saved yet" : dirty ? "Unsaved changes" : "Saved";

  return (
    <main className="builder">
      <header className="map-app-head builder-head">
        <a className="wordmark" href="/" onClick={followLink}><span className="brand-mark" aria-hidden="true">a</span>Agentic Workspace</a>
        <input
          className="builder-title"
          type="text"
          aria-label="App title"
          value={title}
          maxLength={MAX_TITLE_CHARACTERS}
          placeholder={openedMap?.title ?? "Untitled app"}
          onChange={(event) => setTitleState(event.target.value)}
        />
        <div className="builder-map">
          <button type="button" className="secondary-button" aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking(!picking)}>
            Map: {openedMap?.title ?? (binding ? "Loading…" : "Choose a map")} ▾
          </button>
          {picking && <MapPicker connection={connection} current={binding?.itemId ?? null} onChoose={chooseMap} onClose={() => setPicking(false)} />}
        </div>
        <span className={dirty && saved !== null ? "builder-state is-dirty" : "builder-state"} role="status">{saveState}</span>
        <button
          type="button"
          className="primary-button"
          disabled={!canSave}
          title={binding && !intent.trim() ? "Describe the app in the conversation first; it writes the intent." : undefined}
          onClick={save}
        >
          Save
        </button>
        {appId && !dirty
          ? <a className="text-button" href={`/?app=${appId}`} onClick={followLink}>Open app</a>
          : <span className="text-button is-disabled" aria-disabled="true" title="Save first; the app opens as it was saved.">Open app</span>}
        <ConnectionBadge connection={connection} />
      </header>
      {problem && <p className="dialogue-error builder-problem" role="alert">{problem}</p>}
      <div className="builder-body">
        <section className="builder-conversation" aria-label="Build the app">
          <div className="builder-summary">
            <p className="builder-summary-title">{effectiveTitle || "Untitled app"}</p>
            <p className={intent.trim() ? "builder-summary-intent" : "builder-summary-intent subtle"}>
              {intent.trim() || "No intent yet. Tell the builder who this app is for and what they want to find out."}
            </p>
            {catalogs.length > 0 && <p className="builder-summary-catalogs">Answers can also use: {catalogs.join(", ")}</p>}
          </div>
          <ChatView
            source={conversation}
            ready={connection.ready}
            emptyText={binding
              ? "Who is this app for, and what will they want to find out from the map? Ask for a draft, or describe it."
              : "Choose a web map with the Map button above, then tell me who the app is for."}
            composerLabel="Describe the app"
          />
        </section>
        <section className="builder-preview" aria-label="Preview">
          {preview
            ? (
              <MapApp
                definition={preview}
                connection={connection}
                chat="collapsible"
                onOpened={(opened) => setMap({ itemId: preview.map.itemId, title: opened.title, layers: opened.port.layers })}
              />
            )
            : <p className="chat-note">Choose a web map to preview the app.</p>}
        </section>
      </div>
    </main>
  );
}
