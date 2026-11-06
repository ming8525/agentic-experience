/**
 * The builder: bind an app to a web map, say what it is for, try it, save it.
 *
 * The preview is the app itself — `MapApp`, the component an app's own page
 * renders — given the definition being edited and the same sign-in, so what
 * the author talks to here is what a user will talk to.
 *
 * What the builder reads from the map (its title and layers) is used to draft
 * the intent and is then let go. It is not saved: an app stores the item id,
 * and the map is read again whenever the app opens.
 */

import { useEffect, useRef, useState } from "react";

import { ArcGISResponsesModel } from "@agentic-workspace/core/model/arcgis-responses-model.js";
import type { LayerInfo } from "@agentic-workspace/map/port.js";
import { MapApp } from "@agentic-workspace/runtime/AppPage.js";
import {
  AppDefinitionError,
  DEFAULT_INTENT,
  MAX_INTENT_CHARACTERS,
  parseDefinition,
  type MapAppDefinition,
} from "@agentic-workspace/runtime/app-definition.js";
import type { AppStore } from "@agentic-workspace/runtime/app-store.js";
import { ConnectionBadge, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { DEFAULT_PORTAL } from "@agentic-workspace/web/model/connection-config.js";
import { followLink, navigate } from "@agentic-workspace/web/navigation.js";
import { draftIntent } from "./intent-draft.js";

interface Form {
  readonly portal: string;
  readonly itemId: string;
  readonly title: string;
  readonly intent: string;
}

const EMPTY_FORM: Form = { portal: DEFAULT_PORTAL, itemId: "", title: "", intent: "" };

function formOf(definition: MapAppDefinition): Form {
  return { portal: definition.map.portal, itemId: definition.map.itemId, title: definition.title ?? "", intent: definition.intent };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

  const [form, setForm] = useState<Form>(() => (existing ? formOf(existing) : EMPTY_FORM));
  /** What the preview is showing: the form as of the last "Open map" or edit of the intent. */
  const [previewed, setPreviewed] = useState<MapAppDefinition | null>(existing);
  const [map, setMap] = useState<{ readonly title: string; readonly layers: readonly LayerInfo[] } | null>(null);
  const [note, setNote] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const draftAbort = useRef<AbortController | null>(null);
  useEffect(() => () => draftAbort.current?.abort(), []);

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

  const change = (patch: Partial<Form>) => {
    setForm((current) => ({ ...current, ...patch }));
    setSavedId(null);
  };

  /** The form as a definition; an empty intent previews with the default, but does not save. */
  function definitionOf(current: Form, forSaving: boolean): MapAppDefinition {
    return parseDefinition({
      map: { portal: current.portal.trim(), itemId: current.itemId.trim() },
      intent: forSaving ? current.intent : current.intent.trim() || DEFAULT_INTENT,
      ...(current.title.trim() ? { title: current.title } : {}),
    });
  }

  function openMap() {
    try {
      const next = definitionOf(form, false);
      setProblem(null);
      if (next.map.portal !== previewed?.map.portal || next.map.itemId !== previewed?.map.itemId) setMap(null);
      setPreviewed(next);
    } catch (error) {
      setProblem(messageOf(error));
    }
  }

  /** The preview's conversation restarts with the new intent, so it follows only a finished edit. */
  function applyIntent(intent: string) {
    if (!previewed) return;
    const next = intent.trim() || DEFAULT_INTENT;
    if (next !== previewed.intent && next.length <= MAX_INTENT_CHARACTERS) setPreviewed({ ...previewed, intent: next });
  }

  async function draft() {
    const settings = connection.read();
    if (!map || !settings) return;
    draftAbort.current?.abort();
    const abort = new AbortController();
    draftAbort.current = abort;
    setDrafting(true);
    setProblem(null);
    try {
      const model = new ArcGISResponsesModel({ baseURL: settings.baseURL, model: settings.model, getArcGISToken: () => settings.token });
      const intent = await draftIntent(model, { mapTitle: map.title, layers: map.layers, note }, abort.signal);
      change({ intent });
      applyIntent(intent);
    } catch (error) {
      if (!abort.signal.aborted) setProblem(`No draft: ${messageOf(error)}`);
    } finally {
      if (draftAbort.current === abort) setDrafting(false);
    }
  }

  function save() {
    try {
      // An untitled app is listed by the map's title as it was when saved,
      // rather than by its item id.
      const titled = form.title.trim() || !map ? form : { ...form, title: map.title };
      const definition = definitionOf(titled, true);
      const app = store.save(definition, appId ?? undefined);
      setProblem(null);
      setSavedId(app.id);
      if (!appId) navigate(`/build?app=${app.id}`, { replace: true });
    } catch (error) {
      setProblem(error instanceof AppDefinitionError ? `Not saved: ${error.message}` : messageOf(error));
    }
  }

  const mapChanged = !previewed || form.portal.trim() !== previewed.map.portal || form.itemId.trim().toLowerCase() !== previewed.map.itemId;

  return (
    <main className="builder">
      <header className="map-app-head">
        <a className="wordmark" href="/" onClick={followLink}><span className="brand-mark" aria-hidden="true">a</span>Agentic Workspace</a>
        <span className="stage-label">{appId ? "Edit app" : "New app"}</span>
        {connection.ready && <ConnectionBadge connection={connection} />}
      </header>
      <div className="builder-body">
        <form className="builder-form" onSubmit={(event) => { event.preventDefault(); save(); }}>
          <fieldset>
            <legend>Web map</legend>
            <label>Portal
              <input type="url" value={form.portal} spellCheck={false} onChange={(event) => change({ portal: event.target.value })} />
            </label>
            <label>Item id
              <input
                type="text"
                value={form.itemId}
                placeholder="32 hexadecimal characters"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => change({ itemId: event.target.value })}
              />
            </label>
            <button type="button" className="secondary-button" disabled={!form.itemId.trim() || !mapChanged} onClick={openMap}>
              Open map
            </button>
            {map && !mapChanged && (
              <p className="subtle">{map.title} · {map.layers.length} feature layer{map.layers.length === 1 ? "" : "s"}: {map.layers.map((layer) => layer.title).join(", ") || "none"}</p>
            )}
          </fieldset>

          <fieldset disabled={!previewed}>
            <legend>What the app is for</legend>
            <label>Title
              <input type="text" value={form.title} placeholder={map?.title ?? "The web map's title"} onChange={(event) => change({ title: event.target.value })} />
            </label>
            <label>Intent
              <textarea
                rows={7}
                value={form.intent}
                maxLength={MAX_INTENT_CHARACTERS}
                placeholder="Who will use this app, and what they want to find out from this map."
                onChange={(event) => change({ intent: event.target.value })}
                onBlur={(event) => applyIntent(event.target.value)}
              />
            </label>
            <div className="builder-draft">
              <input
                type="text"
                aria-label="A note for the draft"
                placeholder="Optional note for the draft, e.g. 给社区民警用"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
              <button type="button" className="secondary-button" disabled={!map || mapChanged || !connection.ready || drafting} onClick={() => void draft()}>
                {drafting ? "Drafting…" : "Draft from the map"}
              </button>
            </div>
          </fieldset>

          <div className="dialogue-actions">
            <button type="submit" className="primary-button" disabled={!previewed || mapChanged || !form.intent.trim()}>Save</button>
            {savedId && <span role="status">Saved · <a href={`/?app=${savedId}`} onClick={followLink}>Open the app</a></span>}
          </div>
          {problem && <p className="dialogue-error" role="alert">{problem}</p>}
        </form>

        <section className="builder-preview" aria-label="Preview">
          {previewed
            ? <MapApp definition={previewed} connection={connection} onOpened={(opened) => setMap({ title: opened.title, layers: opened.port.layers })} />
            : <p className="chat-note">Enter a web map's item id and open it to preview the app.</p>}
        </section>
      </div>
    </main>
  );
}
