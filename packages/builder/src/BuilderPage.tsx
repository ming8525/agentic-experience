/**
 * The builder: choose a web map, describe the app in a conversation, try it,
 * save it.
 *
 * The header holds what belongs to the app as a whole — its title, its map,
 * whether it is saved. The body is the builder's conversation, which writes
 * the definition, beside the app itself — `MapApp`, the component an app's own
 * page renders — in one of two modes. Design shows the app as it will be
 * saved: its widgets land there as the builder makes them, and what the
 * author arranges there is the app's layout. Its workspace takes the whole
 * width beside the conversation, as near the app's own as the page allows; how
 * its widgets are set out — being made, not opened, on demand — is said in the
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

import { DISPLAY_COMPONENTS } from "@agentic-workspace/a2ui/DisplayComponents.js";
import { choiceRow } from "@agentic-workspace/a2ui/ChoiceRow.js";
import type { ReactCatalogComponent } from "@agentic-workspace/a2ui/react.js";
import { createAnswerSurface, type AnswerSurface } from "@agentic-workspace/a2ui/surface.js";
import { actionCard, renderSurface } from "@agentic-workspace/a2ui/SurfaceView.js";
import type { AnswerExample } from "@agentic-workspace/chat/transcript.js";
import { ChatView } from "@agentic-workspace/chat/ChatView.js";
import { MessageReference } from "@agentic-workspace/chat/MessageReference.js";
import {
  AppDefinitionError,
  MAX_TITLE_CHARACTERS,
  parseDefinition,
  portalMismatch,
  type MapAppDefinition,
} from "@agentic-workspace/definition/app-definition.js";
import { widgetPutBack } from "@agentic-workspace/definition/layout.js";
import type { AppStore } from "@agentic-workspace/definition/app-store.js";
import type { WebMapBinding } from "@agentic-workspace/map/port.js";
import { MapApp, OtherPortalPage, type DesignStatus } from "@agentic-workspace/runtime/AppPage.js";
import { drawsTable } from "@agentic-workspace/app-agent/answer-catalog.js";
import { ConnectionBadge, ModelPicker, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { BrandMark } from "@agentic-workspace/web/model/BrandMark.js";
import { addressOf, followLink, navigate } from "@agentic-workspace/web/navigation.js";
import { sameParts, type DraftParts } from "./agent/builder-changes.js";
import type { BuilderDraft } from "./agent/builder-agent.js";
import { mapFit } from "./agent/map-fit.js";
import type { BuilderMapContext } from "./agent/builder-prompt.js";
import { BUILDER_OPENING_ID, builderCatalog, builderOpening, CHOOSE_MAP_ACTION, openingMapUpdate } from "./agent/builder-opening.js";
import { createBuilderRunner, type BuilderRunner } from "./agent/builder-runner.js";
import { MapPicker } from "./MapPicker.js";
import { DefaultMap } from "./DefaultMap.js";

/**
 * What decides "saved": the definition as it would be written, compared as text. Keys are sorted, as the draft and
 * `parseDefinition` may write one object's keys in another order (a map node's `share` and `controllers`); lists keep theirs.
 */
function savedForm(definition: Pick<MapAppDefinition, "map" | "intent" | "guidance" | "title" | "catalogs" | "starters" | "widgets" | "layout">): string {
  return JSON.stringify({ portal: definition.map.portal, itemId: definition.map.itemId, intent: definition.intent.trim(), guidance: definition.guidance ?? "", title: definition.title?.trim() ?? "", catalogs: definition.catalogs ?? [], starters: definition.starters ?? [], widgets: definition.widgets ?? [], layout: definition.layout ?? null }, sortedKeys);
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
    starters: existing?.starters ?? [], widgets: existing?.widgets ?? [], layout: existing?.layout,
    // The map the intent was written for: a saved app's own, then whichever map the builder last wrote it for.
    writtenFor: existing ? existing.map.itemId : null,
  });
  const { title, intent, guidance, catalogs, starters, widgets, layout, writtenFor } = parts;
  const [map, setMap] = useState<BuilderMapContext | null>(null);
  const [mapFailed, setMapFailed] = useState(false);
  const [saved, setSaved] = useState<string | null>(existing ? savedForm(existing) : null);
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const [selected, setSelected] = useState<{ example: AnswerExample; mapId: string; parts: DraftParts } | null>(null);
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
  /** How the Design view has set the widgets out, while it is shown. */
  const [designStatus, setDesignStatus] = useState<DesignStatus | null>(null);
  const composer = useRef<HTMLInputElement>(null);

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
    const composed = builderCatalog<ReactCatalogComponent>([...DISPLAY_COMPONENTS, actionCard, choiceRow]);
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
      // The model's code loads with the author's first message.
      createAgent: async (settings, hooks) => (await import("./agent/builder-agent.js")).createBuilderAgent({ connection: settings, ...hooks, draft, catalog: composed, ideasLanguage: navigator.language }),
    });
    return runner;
  }, []);

  const { busy } = useSyncExternalStore(conversation.subscribe, conversation.getState);
  const earlier = useSyncExternalStore(conversation.subscribe, conversation.earlier);
  useEffect(() => setProblem(null), [binding, title, intent, guidance, catalogs, starters, widgets, layout]);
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
          <p><a href={addressOf("/build")} onClick={followLink}>Start a new app</a> · <a href={addressOf("/")} onClick={followLink}>All apps</a></p>
        </section>
      </main>
    );
  }
  const mismatch = existing ? portalMismatch(existing.map.portal, connection.portal) : null;
  if (mismatch) return <OtherPortalPage reason={mismatch} connection={connection} />;

  const example = selected && selected.mapId === openedMap?.itemId && sameParts(selected.parts, parts) ? selected.example : undefined;
  const effectiveTitle = title.trim() || openedMap?.title || "";
  const extras = { ...(guidance ? { guidance } : {}), ...(catalogs.length > 0 ? { catalogs } : {}), ...(starters.length > 0 ? { starters } : {}),
    ...(widgets.length > 0 ? { widgets } : {}), ...(layout ? { layout } : {}) };
  const candidate = binding ? { map: binding, intent, title: effectiveTitle, ...extras } : null;
  const dirty = candidate === null || saved === null || savedForm(candidate) !== saved;
  // An app is saved for the map it was written for: after a map change, once the author keeps or rewrites it.
  const elsewhere = binding !== null && intent.trim().length > 0 && writtenFor !== binding.itemId;
  const canSave = candidate !== null && openedMap !== null && dirty && hasPreview && !busy;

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

  /** A widget on demand opens with the app again, where a new panel goes: written at once, like the author's hand in Design. */
  function putBack(key: string) {
    const { widgets: all, layout: now } = current.current.parts;
    update({ widgets: all, layout: widgetPutBack({ widgets: all, layout: now }, key, { wide: (widget) => drawsTable(widget.ui) }) });
  }

  const saveState = !binding
    ? "No map yet"
    : saved === null ? "Not saved yet" : dirty ? "Unsaved changes" : "Saved";
  const whyNotSave = binding && !openedMap ? "The map must load before the app can be saved."
    : binding && !intent.trim() ? "Ask the builder for a draft before saving the app."
      : elsewhere ? "The app was written for another map: keep it for this one, or rewrite it, in the conversation." : undefined;
  const live = !!preview && mode.previewing;
  const mapLabel = openedMap?.title ?? (mapFailed ? "Could not load" : binding ? "Loading…" : "Choose a map");

  return (
    <main className="builder">
      <header className="map-app-head builder-head a2ui-light">
        <div className="builder-head-app">
          <a className="wordmark" href={addressOf("/")} onClick={followLink}><BrandMark /><span className="wordmark-text">Agentic App Builder</span></a>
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
              : live ? "Back to Design: the app as it will be saved: arrange its widgets. Closing one keeps it in the app, on demand. Buttons do nothing there; try them in Live."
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
          {intent.trim() && <div className="builder-summary">
            <p className="builder-summary-title">{effectiveTitle || "Untitled app"}</p>
            <p className="builder-summary-intent">{intent.trim()}</p>
            {guidance && <p className="builder-summary-guidance">Guidance: {guidance}</p>}
            {elsewhere && <p className="builder-summary-elsewhere">Written for another map: keep it for this one, or rewrite it, in the conversation.</p>}
            {catalogs.length > 0 && <p className="builder-summary-catalogs">Answers can also use: {catalogs.join(", ")}</p>}
            {starters.length > 0 && <p className="builder-summary-starters">Opens with: {starters.map((text) => `“${text}”`).join(" · ")}</p>}
            {widgets.length > 0 && <p className="builder-summary-starters">Widgets: {widgets.map((widget) => `“${widget.title}”`).join(" · ")}</p>}
            {design && <DesignSummary status={design} titleOf={(key) => widgets.find((widget) => widget.key === key)?.title ?? key} onPutBack={putBack} />}
          </div>}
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
              void conversation.ask(text, example);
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
              select: (answer) => {
                if (!openedMap || busy) return;
                setSelected({ example: answer, mapId: openedMap.itemId, parts });
                focusComposer.current = true;
                setMode((now) => now.previewing ? { ...now, previewing: false } : now);
                if (!mode.previewing) composer.current?.focus();
              },
            }}
            // What the author arranges in Design is the app's layout: written at once, with no model and no card.
            {...(mode.previewing ? {} : { design: { onArranged: (arranged) => update({ widgets: current.current.parts.widgets, layout: arranged }), onStatus: setDesignStatus } })}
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

/**
 * How the Design view set the widgets out, in the app's summary: being made, shown as tabs for lack of room though the
 * layout sets them apart (a drag here saves what is shown, tabs and all), the layout's that did not open, and those on demand, each with whether it still opens and a way back into the layout. Each list folds, so the conversation
 * keeps its room; neither is shown when it has nothing to say.
 */
function DesignSummary({ status, titleOf, onPutBack }: {
  readonly status: DesignStatus;
  readonly titleOf: (key: string) => string;
  readonly onPutBack: (key: string) => void;
}) {
  const { busy, failed, onDemand, error, folded } = status;
  const notOpened = failed.length + (error ? 1 : 0);
  return (<>
    {busy && <p className="builder-summary-making" role="status">Making the widgets…</p>}
    {folded.length > 0 && <p className="builder-summary-folded" title="The app keeps them side by side, and draws them so where there is room, unless a drag here saves the tabs.">
      Shown as tabs here for lack of room: {folded.map((key) => `“${titleOf(key)}”`).join(" · ")}. Dragging here saves what is shown.
    </p>}
    {notOpened > 0 && <details className="builder-summary-notes" open>
      <summary>{error ? "The widgets cannot be set out" : `${failed.length === 1 ? "1 widget" : `${failed.length} widgets`} did not open`}</summary>
      <ul>
        {error && <li>{error}</li>}
        {failed.map(({ key, title, reason }) => <li key={key} data-widget={key}>“{title}”: {reason}</li>)}
      </ul>
    </details>}
    {onDemand.length > 0 && <details className="builder-summary-on-demand" aria-label="Widgets on demand" open>
      <summary>On demand: {onDemand.map(({ title }) => `“${title}”`).join(" · ")}</summary>
      <p className="builder-summary-hint">Closed in Design, a widget stays in the app, on demand: the app's assistant opens it when it answers a question. To delete one, ask the builder.</p>
      <ul>
        {onDemand.map(({ key, title, opens, reason }) => <li key={key} data-widget={key}>
          <span className="builder-summary-widget">{title}</span>
          <span className="builder-summary-check" data-opens={opens === undefined ? undefined : String(opens)}>
            {opens === undefined ? "Checking…" : opens ? "Opens" : `Does not open: ${reason}`}
          </span>
          <button type="button" className="secondary-button" onClick={() => onPutBack(key)} title="Open it with the app again, where a new panel goes">Put back</button>
        </li>)}
      </ul>
    </details>}
  </>);
}
