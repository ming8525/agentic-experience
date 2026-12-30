/**
 * The builder: choose a web map, describe the app in a conversation, try it,
 * save it.
 *
 * The header holds what belongs to the app as a whole — its title, its map,
 * whether it is saved. The body is the builder's conversation, which writes
 * the definition, beside the app itself — `MapApp`, the component an app's own
 * page renders — in one of two modes. Design shows the app as it will be
 * saved: its surfaces land there as the builder makes them, and what the
 * author arranges there is the app's layout. Its workspace takes the whole
 * width beside the conversation, as near the app's own as the page allows; how
 * its surfaces are set out — being made, not opened, on demand — is said in the
 * app's summary above the conversation, where one on demand is put back. Live,
 * a toggle in the header, runs the app as its users will, a new conversation
 * each time it is turned on, with the app's chat open in place of the
 * builder's; nothing done there is written to the draft. Referencing an answer
 * there, or a builder write, goes back to Design and the builder's chat.
 *
 * Maps are bound on the portal the author signed in to; the saved definition
 * still records that portal, so the app JSON is unchanged. What the builder
 * reads from the map (its title and layers) feeds the conversation and is then
 * let go: an app stores the item id, and the map is read again whenever the
 * app opens.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { arcadeEngine } from "@agentic-workspace/a2ui/arcade.js";
import { DISPLAY_COMPONENTS } from "@agentic-workspace/a2ui/DisplayComponents.js";
import { choiceRow } from "@agentic-workspace/a2ui/ChoiceRow.js";
import { textInput } from "@agentic-workspace/a2ui/TextInputView.js";
import type { ReactCatalogComponent } from "@agentic-workspace/a2ui/react.js";
import { createAnswerSurface, type AnswerSurface } from "@agentic-workspace/a2ui/surface.js";
import { actionCard, renderSurface } from "@agentic-workspace/a2ui/SurfaceView.js";
import type { AnswerExample } from "@agentic-workspace/chat/transcript.js";
import type { SurfaceStart } from "@agentic-workspace/app-agent/surface-kernel.js";
import { ChatView } from "@agentic-workspace/chat/ChatView.js";
import { MessageReference } from "@agentic-workspace/chat/MessageReference.js";
import {
  AppDefinitionError,
  MAX_TITLE_CHARACTERS,
  parseDefinition,
  portalMismatch,
  type MapAppDefinition,
} from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys, surfacePutBack } from "@agentic-workspace/definition/layout.js";
import type { AppStore } from "@agentic-workspace/definition/app-store.js";
import { compileArcade } from "@agentic-workspace/map/arcgis/arcade.js";
import type { WebMapBinding } from "@agentic-workspace/map/port.js";
import { MapApp, OtherPortalPage, type DesignStatus } from "@agentic-workspace/runtime/AppPage.js";
import { drawsTable } from "@agentic-workspace/app-agent/answer-catalog.js";
import { ConnectionBadge, ModelPicker, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { BrandMark } from "@agentic-workspace/web/model/BrandMark.js";
import { addressOf, followLink, navigate } from "@agentic-workspace/web/navigation.js";
import { MapPicker } from "@agentic-workspace/web/portal/MapPicker.js";
import { sameParts, type DraftParts } from "./agent/builder-changes.js";
import type { BuilderDraft } from "./agent/builder-agent.js";
import { mapFit } from "./agent/map-fit.js";
import type { BuilderMapContext } from "./agent/builder-prompt.js";
import { BUILDER_OPENING_ID, builderCatalog, builderOpening, CHOOSE_MAP_ACTION, openingMapUpdate } from "./agent/builder-opening.js";
import { createBuilderRunner, type BuilderRunner } from "./agent/builder-runner.js";
import { APP_CARD_ID, appCard, appCardUpdate, appSummary, PUT_BACK_ACTION, TOGGLE_STARTERS_ACTION } from "./agent/builder-app-card.js";
import { DefaultMap } from "./DefaultMap.js";

/** What the app's `arcade` values run on as its surface agent makes a surface; the preview's page has its own (`pageCatalog`). */
const ARCADE = arcadeEngine(compileArcade);

/**
 * What decides "saved": the definition as it would be written, compared as text. Keys are sorted, as the draft and
 * `parseDefinition` may write one object's keys in another order (a map node's `share` and `controllers`); lists keep theirs.
 */
function savedForm(definition: Pick<MapAppDefinition, "map" | "intent" | "guidance" | "title" | "catalogs" | "starters" | "surfaces" | "layout">): string {
  return JSON.stringify({ portal: definition.map.portal, itemId: definition.map.itemId, intent: definition.intent.trim(), guidance: definition.guidance ?? "", title: definition.title?.trim() ?? "", catalogs: definition.catalogs ?? [], starters: definition.starters ?? [], surfaces: definition.surfaces ?? [], layout: definition.layout ?? null }, sortedKeys);
}

function sortedKeys(_key: string, value: unknown): unknown {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : value;
}

type BuilderSurface = AnswerSurface<ReactCatalogComponent>;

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
  const [parts, setParts] = useState<DraftParts>({
    title: existing?.title ?? "", intent: existing?.intent ?? "", guidance: existing?.guidance ?? "", catalogs: existing?.catalogs ?? [],
    starters: existing?.starters ?? [], surfaces: existing?.surfaces ?? [], layout: existing?.layout,
    // The map the intent was written for: a saved app's own, then whichever map the builder last wrote it for.
    writtenFor: existing ? existing.map.itemId : null,
  });
  const { title, intent, guidance, catalogs, starters, surfaces, layout, writtenFor } = parts;
  const [map, setMap] = useState<BuilderMapContext | null>(null);
  const [mapFailed, setMapFailed] = useState(false);
  const [saved, setSaved] = useState<string | null>(existing ? savedForm(existing) : null);
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const [selected, setSelected] = useState<{ example: AnswerExample; start?: SurfaceStart; mapId: string; parts: DraftParts } | null>(null);
  /** Which mode the app is shown in, and Live's runs so far: each time it is turned on is a new one. */
  const [mode, setMode] = useState<{ readonly previewing: boolean; readonly run: number }>({ previewing: false, run: 0 });
  /** The map chip, which the map modal gives focus back to. */
  const mapChip = useRef<HTMLButtonElement>(null);
  /** An answer referenced in Live: the composer takes focus once Design and the builder's chat are back. */
  const focusComposer = useRef(false);
  useEffect(() => {
    if (mode.previewing || !focusComposer.current) return;
    focusComposer.current = false;
    composer.current?.focus();
  }, [mode.previewing]);
  /** How the Design view has set the surfaces out, while it is shown. */
  const [designStatus, setDesignStatus] = useState<DesignStatus | null>(null);
  /** The surface a build card's row asked the Design view to show. */
  const [showing, setShowing] = useState<{ readonly key: string; readonly seq: number }>();
  const composer = useRef<HTMLInputElement>(null);
  /** Put back, as the app card's button calls it: the latest, over the draft as it is then. */
  const putBackRef = useRef<(key: string) => void>(() => undefined);

  // The builder's tools read and write the definition between renders.
  const current = useRef({ map, parts });
  /** Parts of the draft written at once: by the builder's tools, by a change undone, and by the author's hand in the header and the Design view. */
  const update: BuilderDraft["update"] = (next) => {
    current.current = { ...current.current, parts: { ...current.current.parts, ...next } };
    setParts(current.current.parts);
  };
  /** The builder's writes, and its changes undone: shown in Design, never merged into a preview running. */
  const write: BuilderDraft["update"] = (next) => {
    update(next);
    setMode((now) => now.previewing ? { ...now, previewing: false } : now);
  };
  current.current = { map: map && map.itemId === binding?.itemId ? map : null, parts };
  const latestConnection = useRef(connection);
  latestConnection.current = connection;
  const hasPreview = !!binding && !!intent.trim() && writtenFor === binding.itemId;

  const conversation = useMemo(() => {
    const composed = builderCatalog<ReactCatalogComponent>([...DISPLAY_COMPONENTS, actionCard, choiceRow, textInput]);
    const catalog = composed.catalog;
    const draft: BuilderDraft = { map: () => current.current.map, get: () => current.current.parts, update: write };
    // A surface's buttons answer through the runner they belong to.
    let runner: BuilderRunner<BuilderSurface> | undefined = undefined;
    runner = createBuilderRunner<BuilderSurface>({
      opening: appId ? undefined : {
        id: BUILDER_OPENING_ID,
        messages: builderOpening(composed),
        actions: { [CHOOSE_MAP_ACTION]: () => setPicking(true) },
      },
      createSurface: () => createAnswerSurface(catalog, { onAction: (action) => void runner?.click(action) }),
      draft,
      catalog: composed,
      readConnection: () => latestConnection.current.read(),
      onAnswerOther: () => composer.current?.focus(),
      // A build card's row: back to Design, which shows that surface.
      onShowSurface: (key) => {
        setMode((now) => now.previewing ? { ...now, previewing: false } : now);
        setShowing((now) => ({ key, seq: (now?.seq ?? 0) + 1 }));
      },
      // The model's code loads with the author's first message.
      createAgent: async (settings, hooks) => (await import("./agent/builder-agent.js")).createBuilderAgent({ connection: settings, ...hooks, draft, catalog: composed, ideasLanguage: navigator.language, arcade: ARCADE }),
    });
    return runner;
  }, []);
  // The app card's starters, folded until the author shows them.
  const [startersShown, setStartersShown] = useState(false);
  /** The app as it stands, the Host's card beside the conversation; its Put back and its starters' button are the page's, with no model. */
  const card = useMemo(() => {
    const composed = builderCatalog<ReactCatalogComponent>([...DISPLAY_COMPONENTS, actionCard, choiceRow, textInput]);
    const view = createAnswerSurface(composed.catalog, {
      onAction: ({ name, context }) => {
        if (name === PUT_BACK_ACTION && typeof context["key"] === "string") putBackRef.current(context["key"]);
        if (name === TOGGLE_STARTERS_ACTION) setStartersShown((shown) => !shown);
      },
    });
    view.ingest(appCard(composed));
    return view;
  }, []);

  const { busy } = useSyncExternalStore(conversation.subscribe, conversation.getState);
  const earlier = useSyncExternalStore(conversation.subscribe, conversation.earlier);
  const held = useSyncExternalStore(conversation.subscribe, conversation.held);
  useEffect(() => setProblem(null), [binding, title, intent, guidance, catalogs, starters, surfaces, layout]);
  // Selecting a map updates only the Host's opening. The first model request belongs to the author.
  const openedMap = current.current.map;
  useEffect(() => {
    conversation.updateOpening(openingMapUpdate(openedMap ?? (binding ? mapFailed ? "failed" : "loading" : null)));
  }, [conversation, openedMap, binding, mapFailed]);
  // A change is undone only while the app is as it left it, and the map card's buttons follow the map open.
  const openItemId = openedMap?.itemId ?? null;
  useEffect(() => conversation.draftChanged(), [conversation, openItemId, parts]);

  if (appId && !existing) {
    return (
      <main className="builder">
        <section className="map-app-empty">
          <h1>This app cannot be edited</h1>
          <p>{loaded && "error" in loaded ? loaded.error : `There is no saved app "${appId}" in this browser.`}</p>
          <p><a href={addressOf("/build")} onClick={followLink}>Start a new app</a> · <a href={addressOf("/apps")} onClick={followLink}>All apps</a></p>
        </section>
      </main>
    );
  }
  const mismatch = existing ? portalMismatch(existing.map.portal, connection.portal) : null;
  if (mismatch) return <OtherPortalPage reason={mismatch} connection={connection} />;

  const example = selected && selected.mapId === openedMap?.itemId && sameParts(selected.parts, parts) ? selected.example : undefined;
  const effectiveTitle = title.trim() || openedMap?.title || "";
  const extras = { ...(guidance ? { guidance } : {}), ...(catalogs.length > 0 ? { catalogs } : {}), starters,
    ...(surfaces.length > 0 ? { surfaces } : {}), ...(layout ? { layout } : {}) };
  const candidate = binding ? { map: binding, intent, title: effectiveTitle, ...extras } : null;
  const dirty = candidate === null || saved === null || savedForm(candidate) !== saved;
  // An app is saved for the map it was written for: after a map change, once the author keeps or rewrites it.
  const elsewhere = binding !== null && intent.trim().length > 0 && writtenFor !== binding.itemId;
  const canSave = candidate !== null && openedMap !== null && dirty && hasPreview && !busy && held.length === 0;

  const preview: MapAppDefinition | null = binding && hasPreview
    ? { map: binding, intent: intent.trim(), ...(effectiveTitle ? { title: effectiveTitle } : {}), ...extras }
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

  const fit = useMemo(() => openedMap ? mapFit(openedMap.layers) : null, [openedMap]);
  const design = preview && !mode.previewing ? designStatus : null;

  /** A surface on demand opens with the app again, where a new panel goes: written at once, like the author's hand in Design. */
  putBackRef.current = (key: string) => {
    const { surfaces: all, layout: now } = current.current.parts;
    if (!all.some((surface) => surface.key === key) || layoutKeys(now).includes(key)) return;
    update({ surfaces: all, layout: surfacePutBack({ surfaces: all, layout: now }, key, { wide: (surface) => drawsTable(surface.ui) }) });
  };
  const cardState = useMemo(() => ({ title: effectiveTitle, intent: intent.trim(), guidance, elsewhere, catalogs, starters, surfaces, layout, design, startersShown }),
    [effectiveTitle, intent, guidance, elsewhere, catalogs, starters, surfaces, layout, design, startersShown]);
  useEffect(() => card.ingest(appCardUpdate(cardState)), [card, cardState]);
  // Folded to one line, so the conversation keeps its room; the author opens it.
  const [cardOpen, setCardOpen] = useState(false);

  const saveState = !binding
    ? "No map yet"
    : saved === null ? "Not saved yet" : dirty ? "Unsaved changes" : "Saved";
  const whyNotSave = binding && !openedMap ? "The map must load before the app can be saved."
    : binding && !intent.trim() ? "Ask the builder for a draft before saving the app."
      : elsewhere ? "The app was written for another map: keep it for this one, or rewrite it, in the conversation."
        : held.length > 0 ? `Choose, on its build card, what ${held.map((title) => `“${title}”`).join(", ")} ${held.length === 1 ? "compares" : "compare"}, or remove ${held.length === 1 ? "it" : "them"}.` : undefined;
  const live = !!preview && mode.previewing;
  const mapLabel = openedMap?.title ?? (mapFailed ? "Could not load" : binding ? "Loading…" : "Choose a map");

  return (
    <main className="builder">
      <header className="map-app-head builder-head a2ui-light">
        <div className="builder-head-app">
          <a className="wordmark" href={addressOf("/")} onClick={followLink}><BrandMark /><span className="wordmark-text">Agentic Experience</span></a>
          <input
            className="builder-title"
            type="text"
            disabled={busy}
            aria-label="App title"
            value={title}
            maxLength={MAX_TITLE_CHARACTERS}
            placeholder={openedMap?.title ?? "Untitled app"}
            onChange={(event) => update({ title: event.target.value })}
          />
          <button ref={mapChip} type="button" className="map-chip" aria-label={`Map: ${mapLabel}`} title={`Map: ${mapLabel}. Choose another`} aria-haspopup="dialog" aria-expanded={picking} disabled={busy} onClick={() => setPicking(true)}
            data-state={openedMap ? "ready" : mapFailed ? "failed" : binding ? "loading" : "none"}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 3.5l4-1.5 5 1.5 4-1.5v10.5l-4 1.5-5-1.5-4 1.5zM5.5 2v10.5M10.5 3.5V14" /></svg>
            <span>{mapLabel}</span>
          </button>
        </div>
        <div className="builder-head-actions">
          <button
            type="button"
            className="live-toggle"
            aria-pressed={live}
            disabled={!preview || busy}
            title={!preview ? "Ask the builder for a draft before trying the app."
              : live ? "Back to Design: the app as it will be saved: arrange its surfaces. Closing one keeps it in the app, on demand. Buttons do nothing there; try them in Live."
                : "Try the app as its users will, in a new conversation each time. Nothing done here is saved."}
            onClick={() => setMode((now) => now.previewing ? { ...now, previewing: false } : { previewing: true, run: now.run + 1 })}
          >
            <span className="live-toggle-light" aria-hidden="true" />
            Live
          </button>
          <button
            type="button"
            className="primary-button save-button"
            disabled={!canSave}
            aria-label={`Save (${saveState})`}
            title={whyNotSave ? `${saveState}. ${whyNotSave}` : saveState}
            data-state={!binding ? "none" : saved === null ? "new" : dirty ? "dirty" : "saved"}
            onClick={save}
          >
            Save
            <span className="save-dot" aria-hidden="true" />
          </button>
          <span className="visually-hidden" role="status">{saveState}</span>
          {appId && !dirty
            ? <a className="shell-icon-button" href={addressOf(`/?app=${appId}`)} onClick={followLink} aria-label="Open saved app" title="Open saved app"><OpenIcon /></a>
            : <span className="shell-icon-button is-disabled" role="link" aria-disabled="true" aria-label="Open saved app" title="Save first; the app opens as it was saved."><OpenIcon /></span>}
          <ConnectionBadge connection={connection} />
        </div>
        {picking && <MapPicker connection={connection} current={binding?.itemId ?? null} returnFocus={mapChip} onChoose={chooseMap} onClose={() => setPicking(false)} />}
      </header>
      {problem && <p className="dialogue-error builder-problem" role="alert">{problem}</p>}
      {fit && <p className="builder-map-fit" role="note">{fit}</p>}
      <div className={live ? "builder-body is-live" : "builder-body"}>
        <section className="builder-conversation" aria-label="Build the app" hidden={live}>
          {intent.trim() && (
            <div className={cardOpen ? "builder-summary is-open" : "builder-summary"} data-surface={APP_CARD_ID}>
              <button type="button" className="builder-summary-toggle" aria-expanded={cardOpen} aria-controls="builder-app-card" onClick={() => setCardOpen((open) => !open)}>
                <span className="builder-summary-title">{effectiveTitle || "Untitled app"}</span>
                <span className="builder-summary-counts">{appSummary(cardState)}</span>
              </button>
              <div id="builder-app-card" className="builder-summary-card" hidden={!cardOpen}>{renderSurface(card, (view) => view)}</div>
            </div>
          )}
          <ChatView
            source={conversation}
            ready={connection.ready}
            emptyText={existing ? "What would you like to change about this app?" : "What would you like to explore with this map?"}
            inputRef={composer}
            canSend={!selected || !!example}
            composerLabel={selected ? "What should the app do differently?" : "Ask the builder"}
            composerContext={selected && <MessageReference
              label="From preview"
              message={selected.example}
              notice={example ? undefined : "Draft changed. Select an answer again or remove this reference."}
              onRemove={() => { setSelected(null); composer.current?.focus(); }}
            />}
            onSend={(text) => {
              setSelected(null);
              void conversation.ask(text, example, example && selected?.start);
            }}
            renderSurface={renderSurface}
            composerTools={<ModelPicker connection={connection} />}
            earlier={earlier}
          />
        </section>
        <section className="builder-preview" aria-label={preview ? live ? "Live" : "Design" : binding ? "Selected map" : "Default map"}>
          {binding ? <MapApp
            key={binding.itemId}
            source={preview ?? binding}
            connection={connection}
            chatOpen={live}
            run={mode.run}
            review={{
              disabled: busy || !openedMap,
              // Back to Design, with the answer referenced in the builder's composer.
              select: (answer, start) => {
                if (!openedMap || busy) return;
                setSelected({ example: answer, ...(start ? { start } : {}), mapId: openedMap.itemId, parts });
                focusComposer.current = true;
                setMode((now) => now.previewing ? { ...now, previewing: false } : now);
                if (!mode.previewing) composer.current?.focus();
              },
            }}
            // What the author arranges in Design is the app's layout: written at once, with no model and no card.
            {...(mode.previewing ? {} : { design: { onArranged: (arranged) => update({ surfaces: current.current.parts.surfaces, layout: arranged }), onStatus: setDesignStatus, show: showing } })}
            onLoadState={(phase) => {
              if (phase !== "ready") setMap(null);
              setMapFailed(phase === "failed");
            }}
            onOpened={(opened) => setMap({ itemId: binding.itemId, title: opened.title, snippet: opened.snippet, layers: opened.port.layers, port: opened.port })}
          /> : <DefaultMap />}
        </section>
      </div>
    </main>
  );
}

/** "Open in a new tab": a box with an arrow leaving it. */
function OpenIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4" /></svg>;
}
