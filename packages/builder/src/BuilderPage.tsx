/**
 * The builder: choose a web map, describe the app in a conversation, try it,
 * save it.
 *
 * The header holds what belongs to the app as a whole — its title, its map,
 * whether it is saved. The body is the builder's conversation, which writes
 * the definition, beside the preview, which is the app itself — `MapApp`, the
 * component an app's own page renders — with its chat open, so the author
 * sees the app as its users first will.
 *
 * Maps are bound on the portal the author signed in to; the saved definition
 * still records that portal, so the app JSON is unchanged. What the builder
 * reads from the map (its title and layers) feeds the conversation and is then
 * let go: an app stores the item id, and the map is read again whenever the
 * app opens.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { DISPLAY_COMPONENTS } from "@agentic-workspace/a2ui/DisplayComponents.js";
import type { ReactCatalogComponent } from "@agentic-workspace/a2ui/react.js";
import { createAnswerSurface, type AnswerSurface } from "@agentic-workspace/a2ui/surface.js";
import { SurfaceView } from "@agentic-workspace/a2ui/SurfaceView.js";
import type { AnswerExample } from "@agentic-workspace/chat/transcript.js";
import { ChatView } from "@agentic-workspace/chat/ChatView.js";
import { MessageReference } from "@agentic-workspace/chat/MessageReference.js";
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
import { ConnectionBadge, ModelPicker, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { followLink, navigate } from "@agentic-workspace/web/navigation.js";
import { sameParts, type DraftParts } from "./agent/builder-changes.js";
import { createBuilderAgent, type BuilderDraft } from "./agent/builder-agent.js";
import { BUILDER_OPENING_ID, builderCatalog, builderOpening, CHOOSE_MAP_ACTION, openingMapUpdate } from "./agent/builder-opening.js";
import { createProposals } from "./agent/builder-proposal.js";
import { createBuilderRunner, type BuilderRunner } from "./agent/builder-runner.js";
import { MapPicker } from "./MapPicker.js";

interface OpenedMapInfo {
  readonly itemId: string;
  readonly title: string;
  readonly layers: readonly LayerInfo[];
}

/** What decides "saved": the definition as it would be written, compared as text. */
function savedForm(definition: { readonly map: WebMapBinding; readonly intent: string; readonly guidance?: string; readonly title?: string; readonly catalogs?: readonly string[]; readonly starters?: readonly string[] }): string {
  return JSON.stringify({ portal: definition.map.portal, itemId: definition.map.itemId, intent: definition.intent.trim(), guidance: definition.guidance ?? "", title: definition.title?.trim() ?? "", catalogs: definition.catalogs ?? [], starters: definition.starters ?? [] });
}

type BuilderSurface = AnswerSurface<ReactCatalogComponent>;

const renderSurface = (view: BuilderSurface) => <SurfaceView answer={view} />;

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
  const [guidance, setGuidanceState] = useState(existing?.guidance ?? "");
  const [catalogs, setCatalogsState] = useState<readonly AppCatalogName[]>(existing?.catalogs ?? []);
  const [starters, setStartersState] = useState<readonly string[]>(existing?.starters ?? []);
  // The map the intent was written for: a saved app's own, then whichever map an applied proposal was made for.
  const [writtenFor, setWrittenForState] = useState<string | null>(existing ? existing.map.itemId : null);
  const [map, setMap] = useState<OpenedMapInfo | null>(null);
  const [mapFailed, setMapFailed] = useState(false);
  const [saved, setSaved] = useState<string | null>(existing ? savedForm(existing) : null);
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const [selected, setSelected] = useState<{ example: AnswerExample; mapId: string; parts: DraftParts } | null>(null);
  const composer = useRef<HTMLInputElement>(null);

  // The builder's tools read and write the definition between renders.
  const current = useRef({ map, title, intent, guidance, catalogs, starters, writtenFor });
  current.current = { map: map && map.itemId === binding?.itemId ? map : null, title, intent, guidance, catalogs, starters, writtenFor };
  const readConnection = useRef(connection.read);
  readConnection.current = connection.read;

  const conversation = useMemo(() => {
    const composed = builderCatalog<ReactCatalogComponent>(DISPLAY_COMPONENTS);
    const catalog = composed.catalog;
    const proposals = createProposals();
    const draft: BuilderDraft = {
      map: () => current.current.map,
      title: () => current.current.title,
      intent: () => current.current.intent,
      guidance: () => current.current.guidance,
      setGuidance: (next) => {
        current.current = { ...current.current, guidance: next };
        setGuidanceState(next);
      },
      catalogs: () => current.current.catalogs,
      starters: () => current.current.starters,
      writtenFor: () => current.current.writtenFor,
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
      setStarters: (next) => {
        current.current = { ...current.current, starters: next };
        setStartersState(next);
      },
      setWrittenFor: (next) => {
        current.current = { ...current.current, writtenFor: next };
        setWrittenForState(next);
      },
    };
    // A surface's buttons answer through the runner they belong to.
    let runner: BuilderRunner<BuilderSurface> | undefined = undefined;
    runner = createBuilderRunner<BuilderSurface>({
      opening: {
        id: BUILDER_OPENING_ID,
        messages: builderOpening(composed),
        actions: { [CHOOSE_MAP_ACTION]: () => setPicking(true) },
      },
      createSurface: () => createAnswerSurface(catalog, { onAction: (action) => void runner?.click(action.name, action.context) }),
      proposals,
      draft,
      onApplied: () => setSelected(null),
      catalog: composed,
      readConnection: () => readConnection.current(),
      createAgent: (settings, hooks) => createBuilderAgent({ connection: settings, ...hooks, draft, proposals, catalog: composed }),
    });
    return runner;
  }, []);

  const { busy } = useSyncExternalStore(conversation.subscribe, conversation.getState);
  const earlier = useSyncExternalStore(conversation.subscribe, conversation.earlier);
  useEffect(() => setProblem(null), [binding, title, intent, guidance, catalogs, starters]);
  // The opening names the open map and starts the conversation only once there is one.
  const openTitle = map && map.itemId === binding?.itemId ? map.title : null;
  useEffect(() => conversation.updateOpening(openingMapUpdate(openTitle)), [conversation, openTitle]);
  // A proposal applies only on the map it was made for; a change is undone only while the app is as it left it.
  const openItemId = openTitle === null ? null : binding?.itemId ?? null;
  useEffect(() => conversation.draftChanged(), [conversation, openItemId, title, intent, guidance, catalogs, starters, writtenFor]);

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
  const parts: DraftParts = { title, intent, guidance, catalogs, starters, writtenFor };
  const example = selected && selected.mapId === openedMap?.itemId && sameParts(selected.parts, parts) ? selected.example : undefined;
  const effectiveTitle = title.trim() || openedMap?.title || "";
  const extras = { ...(guidance ? { guidance } : {}), ...(catalogs.length > 0 ? { catalogs } : {}), ...(starters.length > 0 ? { starters } : {}) };
  const candidate = binding ? { map: binding, intent, title: effectiveTitle, ...extras } : null;
  const dirty = candidate === null || saved === null || savedForm(candidate) !== saved;
  // An app is saved for the map it was written for: after a map change, once the author keeps or rewrites it.
  const elsewhere = binding !== null && intent.trim().length > 0 && writtenFor !== binding.itemId;
  const canSave = candidate !== null && openedMap !== null && intent.trim().length > 0 && dirty && !elsewhere && !busy;

  const preview: MapAppDefinition | null = binding
    ? { map: binding, intent: intent.trim() || DEFAULT_INTENT, ...(effectiveTitle ? { title: effectiveTitle } : {}), ...extras }
    : null;

  function chooseMap(itemId: string) {
    setPicking(false);
    if (!connection.portal) return;
    if (binding?.itemId === itemId) return;
    setMap(null);
    setMapFailed(false);
    setBinding({ portal: connection.portal, itemId });
  }

  function save() {
    if (!candidate || !canSave) return;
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
          disabled={busy}
          aria-label="App title"
          value={title}
          maxLength={MAX_TITLE_CHARACTERS}
          placeholder={openedMap?.title ?? "Untitled app"}
          onChange={(event) => setTitleState(event.target.value)}
        />
        <div className="builder-map">
          <button type="button" className="secondary-button" aria-haspopup="dialog" aria-expanded={picking} disabled={busy} onClick={() => setPicking(!picking)}>
            Map: {openedMap?.title ?? (mapFailed ? "Could not load" : binding ? "Loading…" : "Choose a map")} ▾
          </button>
          {picking && <MapPicker connection={connection} current={binding?.itemId ?? null} onChoose={chooseMap} onClose={() => setPicking(false)} />}
        </div>
        <span className={dirty && saved !== null ? "builder-state is-dirty" : "builder-state"} role="status">{saveState}</span>
        <button
          type="button"
          className="primary-button"
          disabled={!canSave}
          title={binding && !openedMap ? "The map must load before the app can be saved."
            : binding && !intent.trim() ? "Describe the app in the conversation first; it writes the intent."
              : elsewhere ? "The app was written for another map: keep it for this one, or rewrite it, in the conversation." : undefined}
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
            {guidance && <p className="builder-summary-guidance">Answer preference: {guidance}</p>}
            {elsewhere && <p className="builder-summary-elsewhere">Written for another map: keep it for this one, or rewrite it, in the conversation.</p>}
            {catalogs.length > 0 && <p className="builder-summary-catalogs">Answers can also use: {catalogs.join(", ")}</p>}
            {starters.length > 0 && <p className="builder-summary-starters">Opens with: {starters.map((text) => `“${text}”`).join(" · ")}</p>}
          </div>
          <ChatView
            source={conversation}
            ready={connection.ready}
            emptyText="Who is this app for, and what will they want to find out from the map?"
            inputRef={composer}
            canSend={!selected || !!example}
            composerLabel={selected ? "What should the app do differently?" : "Describe the app"}
            composerContext={selected && <MessageReference
              label="From preview"
              message={selected.example}
              notice={example ? undefined : "Draft changed. Select an answer again or remove this reference."}
              onRemove={() => { setSelected(null); composer.current?.focus(); }}
            />}
            onSend={(text) => {
              setSelected(null);
              void conversation.ask(text, example);
            }}
            renderSurface={renderSurface}
            composerTools={<ModelPicker connection={connection} />}
            earlier={earlier}
            changed="the map changed"
          />
        </section>
        <section className="builder-preview" aria-label="Preview">
          {preview
            ? (
              <MapApp
                definition={preview}
                connection={connection}
                chat="collapsible"
                review={{
                  disabled: busy || !openedMap,
                  select: (answer) => {
                    if (!openedMap || busy) return;
                    setSelected({ example: answer, mapId: openedMap.itemId, parts });
                    composer.current?.focus();
                  },
                }}
                onLoadState={(phase) => {
                  if (phase !== "ready") setMap(null);
                  setMapFailed(phase === "failed");
                }}
                onOpened={(opened) => setMap({ itemId: preview.map.itemId, title: opened.title, layers: opened.port.layers })}
              />
            )
            : <p className="chat-note">Choose a web map to preview the app.</p>}
        </section>
      </div>
    </main>
  );
}
