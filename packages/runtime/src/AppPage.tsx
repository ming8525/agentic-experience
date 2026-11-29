/**
 * A map app: the app's web map, and a conversation about it beside it.
 *
 * The sign-in is passed in rather than made here: the builder and the apps are
 * one document sharing one sign-in, and the builder's preview is this same
 * component.
 *
 * An app is not this page. It is a binding — which web map, and what the app
 * is for — and everything about the map's contents is read from the map when
 * the page opens; see `app-definition.ts`.
 *
 * The page is shown signed in: the sign-in is its own screen, before any page
 * (see `apps/app/src/main.tsx`).
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import type { ReactCatalogComponent } from "@agentic-workspace/a2ui/react.js";
import { createSendUi } from "@agentic-workspace/a2ui/express.js";
import { createAnswerSurface, type AnswerSurface } from "@agentic-workspace/a2ui/surface.js";
import { renderSurface } from "@agentic-workspace/a2ui/SurfaceView.js";
import { ChatView } from "@agentic-workspace/chat/ChatView.js";
import { MessageReference, ReferenceButton } from "@agentic-workspace/chat/MessageReference.js";
import type { AnswerExample, AnswerQuote } from "@agentic-workspace/chat/transcript.js";
import { portalMismatch, type LayoutNode, type MapAppDefinition, type Widget } from "@agentic-workspace/definition/app-definition.js";
import { widgetPutBack } from "@agentic-workspace/definition/layout.js";
import { drawsTable } from "@agentic-workspace/app-agent/answer-catalog.js";
import { openWebMap, type OpenedMap } from "@agentic-workspace/map/arcgis/arcgis-port.js";
import type { WebMapBinding } from "@agentic-workspace/map/port.js";
import { createSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { ConnectionBadge, ModelPicker, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { followLink } from "@agentic-workspace/web/navigation.js";
import { answerSendUi } from "@agentic-workspace/app-agent/answer-checks.js";
import { createChatRunner, type ChatRunner } from "./agent/chat-runner.js";
import { untilIdle, useStage, type Stage, type StageRun } from "./app-stage.js";
import { createDesignView, type DesignView, type OnDemandChecks } from "./agent/design-view.js";
import { pageCatalog } from "./ui/page-catalog.js";
import { openingSurface } from "./ui/opening.js";
import type { Workspace } from "./ui/workspace.js";
import { WorkspaceView } from "./Workspace.js";

type MapState =
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly opened: OpenedMap }
  | { readonly phase: "failed"; readonly error: string };

function useWebMap(binding: WebMapBinding, connection: ModelConnection) {
  // The map's element is drawn inside the workspace's layout, once that is ready.
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [state, setState] = useState<MapState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const currentConnection = useRef(connection);
  currentConnection.current = connection;
  useEffect(() => {
    if (!container) return;
    let opened: OpenedMap | undefined;
    const abort = new AbortController();
    setState({ phase: "loading" });
    openWebMap(container, binding, {
      signal: abort.signal,
      readCredential: () => {
        const current = currentConnection.current;
        const settings = current.portal === binding.portal ? current.read() : null;
        if (!settings?.getToken || !settings.onCredentialRejected) throw new Error("The authorization is no longer available.");
        return { getToken: settings.getToken, onCredentialRejected: settings.onCredentialRejected };
      },
    })
      .then((map) => {
        opened = map;
        if (abort.signal.aborted) map.destroy();
        else setState({ phase: "ready", opened: map });
      })
      .catch((error: unknown) => {
        if (!abort.signal.aborted) setState({ phase: "failed", error: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      abort.abort();
      opened?.destroy();
    };
  }, [container, binding.portal, binding.itemId, attempt]);
  return { container: setContainer, state, retry: () => setAttempt((value) => value + 1) };
}

/** One answer's renderer: its own surface, its own data model. */
type SurfaceRuntime = AnswerSurface<ReactCatalogComponent>;

/** What a stage of the page runs on the map (`app-stage.ts`): the app's conversation, or the builder's Design view. */
type PageRun = StageRun & ({ readonly kind: "chat"; readonly runner: ChatRunner<SurfaceRuntime> } | { readonly kind: "design"; readonly view: DesignView });

/**
 * What Design's checks of on-demand widgets found, per opened map and the catalogs that compile them: entering Design
 * again checks only a widget written since, and a map opened again, or other catalogs, check afresh.
 */
const ON_DEMAND_CHECKS = new WeakMap<OpenedMap, Map<string, OnDemandChecks>>();

function checksFor(opened: OpenedMap, catalogs: readonly string[] | undefined): OnDemandChecks {
  const byCatalogs = ON_DEMAND_CHECKS.get(opened) ?? new Map<string, OnDemandChecks>();
  ON_DEMAND_CHECKS.set(opened, byCatalogs);
  const key = (catalogs ?? []).join(",");
  const checks = byCatalogs.get(key) ?? new Map();
  byCatalogs.set(key, checks);
  return checks;
}

/** The app's conversation on its map, or the Design view of its widgets: made as the stage starts, from the app as it is then. */
function startRun(opened: OpenedMap, workspace: Workspace<SurfaceRuntime>, definition: MapAppDefinition, connection: () => ModelConnection, design: boolean, captureExamples: boolean): PageRun {
  const { catalog, drawn } = pageCatalog(definition.catalogs);
  const schema = createSchemaIndex(opened.port.layers);
  const session = createMapSession(opened.port, { describeFirst: schema.describeFirst });
  const sendUi = answerSendUi(catalog, session.results);
  if (design) {
    // No conversation: a widget's buttons answer nothing here.
    const view = createDesignView({
      session, workspace, sendUi, checks: checksFor(opened, definition.catalogs), createSurface: () => createAnswerSurface(drawn, { onAction: () => undefined }),
    });
    return { kind: "design", view, idle: () => session.idle(), dispose() { view.dispose(); session.dispose(); } };
  }
  let runner: ChatRunner<SurfaceRuntime> | undefined = undefined;
  const { intent, guidance } = definition;
  runner = createChatRunner({
    session,
    schema, captureExamples,
    createSurface: () => createAnswerSurface(drawn, {
      // The same path the headless tests drive.
      onAction: (action) => void runner?.click(action.name, action.context, action.surfaceId),
      onError: (message) => runner?.report({ kind: "error", text: `Render error: ${message}` }),
    }),
    readConnection: () => connection().read(),
    // The model's code loads with the first question, not with the map.
    createAgent: async (settings, hooks) => (await import("@agentic-workspace/app-agent/map-agent.js")).createMapAgent({ catalog, session, intent, ...(guidance ? { guidance } : {}), connection: settings, ...hooks }),
    opening: openingSurface(createSendUi(catalog.catalog), { layers: opened.port.layers, starters: definition.starters ?? [] }),
    workspace,
    canPlace: () => matchMedia(WORKSPACE_MEDIA).matches,
    widgets: { widgets: definition.widgets ?? [], ...(definition.layout ? { layout: definition.layout } : {}), sendUi },
  });
  const chat = runner;
  return {
    kind: "chat", runner: chat, dispose() { chat.dispose(); session.dispose(); },
    idle: async () => { await untilIdle(() => chat.getState().busy, chat.subscribe); await session.idle(); },
  };
}

function ChatPanel({ stage, workspace, connection, review }: Pick<MapAppProps, "connection" | "review"> & {
  readonly stage: Stage<SurfaceRuntime, PageRun>; readonly workspace: Workspace<SurfaceRuntime>;
}) {
  if (stage.state === "failed") return <p className="dialogue-error" role="alert">This map cannot be talked to: {stage.error}</p>;
  if (stage.run?.kind !== "chat") return <p className="chat-note" role="status">Starting the conversation…</p>;
  return <AppConversation runner={stage.run.runner} workspace={workspace} connection={connection} review={review} />;
}

/** The Design view of a stage, and its state as it changes. */
function useDesign(stage: Stage<SurfaceRuntime, PageRun>) {
  const view = stage.run?.kind === "design" ? stage.run.view : null;
  const subscribe = useCallback((listener: () => void) => view?.subscribe(listener) ?? (() => undefined), [view]);
  const busy = useSyncExternalStore(subscribe, () => view?.busy() ?? false);
  const failed = useSyncExternalStore(subscribe, () => view?.failed() ?? NONE);
  const onDemand = useSyncExternalStore(subscribe, () => view?.onDemand() ?? NONE);
  return { view, busy, failed, onDemand };
}

/** What the Design view says beside the workspace, clear of the map's controls: widgets being made, and each of the layout's that did not open. */
function DesignNotes({ stage }: { readonly stage: Stage<SurfaceRuntime, PageRun> }) {
  const { busy, failed } = useDesign(stage);
  if (stage.state === "failed") return <p className="design-notes dialogue-error" role="alert">The widgets cannot be set out: {stage.error}</p>;
  return (busy || failed.length > 0) && <div className="design-notes" role="status">
    {busy && <p>Making the widgets…</p>}
    {failed.map(({ key, title, reason }) => <p key={key}>The widget “{title}” did not open: {reason}</p>)}
  </div>;
}

/**
 * The widgets on demand, each with whether it still opens and a way back into the layout: beside the workspace, where
 * the app's chat would be, so it covers nothing of the map.
 */
function DesignOnDemand({ stage, onPutBack }: { readonly stage: Stage<SurfaceRuntime, PageRun>; readonly onPutBack: (key: string) => void }) {
  const { view, onDemand } = useDesign(stage);
  return (<>
    {view && <section className="design-on-demand" aria-label="Widgets on demand">
      <h2>On demand</h2>
      <p className="design-hint">Closing a widget here keeps it in the app, on demand: the app's assistant opens it when it answers a question. To delete a widget, ask the builder. Buttons do nothing here; try them in Preview.</p>
      {onDemand.length > 0 && <ul>
        {onDemand.map(({ key, title, opens, reason }) => <li key={key} data-widget={key}>
          <span className="design-on-demand-title">{title}</span>
          <span className="design-on-demand-check" data-opens={opens === undefined ? undefined : String(opens)}>
            {opens === undefined ? "Checking…" : opens ? "Opens" : `Does not open: ${reason}`}
          </span>
          <button type="button" className="secondary-button" onClick={() => onPutBack(key)} title="Open it with the app again, beside the map">Open with the app</button>
        </li>)}
      </ul>}
    </section>}
  </>);
}
const NONE: readonly never[] = [];

/** Wide enough to set an answer out beside the map; narrower, answers stay in the chat. */
const WORKSPACE_MEDIA = "(min-width: 1024px)";

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const media = matchMedia(query);
      media.addEventListener("change", listener);
      return () => media.removeEventListener("change", listener);
    },
    () => matchMedia(query).matches,
  );
}

function AppConversation({ runner, workspace, connection, review }: Pick<MapAppProps, "connection" | "review"> & {
  runner: ChatRunner<SurfaceRuntime>; workspace: Workspace<SurfaceRuntime>;
}) {
  const panels = useSyncExternalStore(workspace.subscribe, workspace.getState).panels;
  const wide = useMedia(WORKSPACE_MEDIA);
  const input = useRef<HTMLInputElement>(null);
  const [attachment, setAttachment] = useState<{ runner: typeof runner; quote: AnswerQuote }>();
  const selected = attachment?.runner === runner ? attachment.quote : undefined;
  const select = (quote?: AnswerQuote) => { setAttachment(quote && { runner, quote }); input.current?.focus(); };
  return (<>
    <ChatView
      source={runner}
      ready={connection.ready}
      emptyText="Ask about this map's data."
      composerLabel="Ask about this map"
      renderSurface={renderSurface}
      renderElsewhere={(surface) => {
        // In a panel, the chat keeps the answer's words and names the panel; closed or replaced, the surface is back.
        const panel = panels.find((each) => each.from === surface.id);
        return panel ? <p className="chat-placed">In the workspace: <strong>{panel.title}</strong></p> : null;
      }}
      composerTools={<ModelPicker connection={connection} />}
      inputRef={input}
      composerContext={selected && <MessageReference label="Replying to" message={selected} onRemove={() => select()} />}
      onSend={text => { void runner.ask(text, selected); setAttachment(undefined); }}
      turnActions={({ quote, example, surface }) => ({
        answer: <>
          {quote && <ReferenceButton to="reply" disabled={runner.getState().busy} onClick={() => select(quote)} />}
          {surface && wide && runner.canPin(surface.id) && <PinButton
            pinned={panels.some((panel) => panel.from === surface.id)}
            onClick={() => runner.pin(surface.id)}
          />}
        </>,
        exchange: review && example && <ReferenceButton to="builder" disabled={review.disabled || runner.getState().busy} onClick={() => review.select(example)} />,
      })}
    />
  </>);
}

/** Moves an answer out to the workspace, or brings forward the panel it already is. */
function PinButton({ pinned, onClick }: { readonly pinned: boolean; readonly onClick: () => void }) {
  const label = pinned ? "Show in workspace" : "Move to workspace";
  return (
    <button type="button" className="chat-reference-button" data-pinned={pinned || undefined} aria-label={label} title={label} onClick={onClick}>
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M14 4v16" />
        <path d="M5 12h6M8.5 9.5 11 12l-2.5 2.5" />
      </svg>
    </button>
  );
}

export interface MapAppProps {
  /** Optional authoring controls, separate from replying within the app conversation. */
  readonly review?: {
    readonly select: (answer: AnswerExample) => void;
    readonly disabled: boolean;
  };
  /** A binding alone shows the browsable map. An app adds its conversation to the same view. */
  readonly source: MapAppDefinition | WebMapBinding;
  readonly connection: ModelConnection;
  /** Called with the loaded map, e.g. for the builder to read its layers. */
  readonly onOpened?: (map: OpenedMap) => void;
  /** The builder must not keep saying Loading, or use a map that failed. */
  readonly onLoadState?: (phase: MapState["phase"]) => void;
  /**
   * "open" (an app's own page): the chat is always beside the map.
   * "collapsible" (the builder's preview): the chat starts open, showing the
   * app as its users first see it, and can be put away to see more of the map;
   * it keeps its conversation while hidden.
   */
  readonly chat?: "open" | "collapsible";
  /**
   * The builder's Design view, instead of the conversation: the app's widgets set out as it opens them, for the
   * author to arrange; what their hand arranges is the app's layout, told each time it changes.
   */
  readonly design?: { readonly onArranged: (layout: LayoutNode | undefined) => void };
  /** The builder's preview: a new number is a new run of the app, from the app as it is then. */
  readonly run?: number;
}

/** A panel draws its answer whole: an action card's action sits under its body. */
const renderPanel = (view: SurfaceRuntime) => renderSurface(view, (body, action) => <>{body}{action}</>);

/** The app itself: its map, and the conversation beside it. The builder previews exactly this. */
export function MapApp({ source, connection, onOpened, onLoadState, review, chat = "open", design, run = 0 }: MapAppProps) {
  const definition = "map" in source ? source : null;
  const { container, state, retry } = useWebMap("map" in source ? source.map : source, connection);
  const opened = state.phase === "ready" ? state.opened : null;
  const latest = useRef({ definition, connection });
  latest.current = { definition, connection };
  // A Design view's widgets are compiled by the app's catalogs: others are another Design view.
  const name = !definition ? "map" : design ? `design:${(definition.catalogs ?? []).join(",")}` : `run:${run}`;
  const stage = useStage<SurfaceRuntime, PageRun>(opened, name, !!definition && !design, (workspace) => {
    const { definition: app } = latest.current;
    return opened && app ? startRun(opened, workspace, app, () => latest.current.connection, !!design, !!review) : null;
  });
  const { workspace } = stage;
  // Written again as the builder writes: what is open and unchanged stays.
  const view = stage.run?.kind === "design" ? stage.run.view : null;
  const widgets = JSON.stringify(definition?.widgets ?? []), layout = JSON.stringify(definition?.layout ?? null);
  useEffect(() => {
    if (view) void view.show({ widgets: JSON.parse(widgets) as Widget[], ...(layout !== "null" ? { layout: JSON.parse(layout) as LayoutNode } : {}) });
  }, [view, widgets, layout]);
  const reportOpened = useRef(onOpened);
  reportOpened.current = onOpened;
  const reportLoadState = useRef(onLoadState);
  reportLoadState.current = onLoadState;
  useEffect(() => {
    reportLoadState.current?.(state.phase);
    if (opened) reportOpened.current?.(opened);
  }, [opened, state.phase]);
  const [shown, setShown] = useState(true);
  const talks = !!definition && !design;
  useEffect(() => { if (!talks) setShown(true); }, [talks]);
  // In Design the column beside the workspace says how the widgets are set out and lists those on demand, if the app has widgets.
  const listsOnDemand = !!design && (!!definition?.widgets?.length || stage.state === "failed");
  const collapsed = talks ? chat === "collapsible" && !shown : !listsOnDemand;

  return (
    <div className={["map-app-body", collapsed && "is-chat-collapsed", design && "is-design"].filter(Boolean).join(" ")}>
      <WorkspaceView workspace={workspace} renderPanel={renderPanel} arranged={definition && design && view ? {
        layout: definition.layout,
        isWidget: (key) => definition.widgets?.some((widget) => widget.key === key) ?? false,
        onChange: (arranged) => { view.arranged(arranged); design.onArranged(arranged); },
      } : undefined} map={<div className="map-app-map">
        <div ref={container} className="map-app-view" data-testid="map" />
        {state.phase === "loading" && <p className="map-app-status">Loading the map…</p>}
        {state.phase === "failed" && (
          <p className="map-app-status dialogue-error" role="alert">
            The map did not load: {state.error} <button type="button" className="secondary-button" onClick={retry}>Retry</button>
          </p>
        )}
        {talks && chat === "collapsible" && opened && (
          <button type="button" className="map-app-try" aria-expanded={shown} onClick={() => setShown(!shown)}>
            {shown ? "Hide the app's chat" : "Show the app's chat"}
          </button>
        )}
      </div>} />
      {/* Hidden rather than unmounted, so a conversation survives being put away. */}
      <aside className={listsOnDemand ? "map-app-chat design-side" : "map-app-chat"} hidden={collapsed}>
        {opened
          ? definition && (design
            ? listsOnDemand && <>
              <DesignNotes stage={stage} />
              <DesignOnDemand stage={stage} onPutBack={(key) => design.onArranged(widgetPutBack({ widgets: definition.widgets ?? [], layout: definition.layout }, key, { wide: (widget) => drawsTable(widget.ui) }))} />
            </>
            : <ChatPanel review={review} stage={stage} workspace={workspace} connection={connection} />)
          : talks && <p className="chat-note">The conversation starts once the map has loaded.</p>}
      </aside>
    </div>
  );
}

export interface AppPageProps {
  readonly definition: MapAppDefinition;
  readonly connection: ModelConnection;
  /** Links in the masthead, e.g. back to the builder. */
  readonly links?: ReactNode;
}

export function AppPage({ definition, connection, links }: AppPageProps) {
  const [mapTitle, setMapTitle] = useState<string | null>(null);
  const title = definition.title ?? mapTitle ?? definition.map.itemId;
  const mismatch = portalMismatch(definition.map.portal, connection.portal);
  if (mismatch) return <OtherPortalPage reason={mismatch} connection={connection} />;

  return (
    <main className="map-app">
      <header className="map-app-head">
        <a className="wordmark" href="/" onClick={followLink}><span className="brand-mark" aria-hidden="true">a</span>Agentic Workspace</a>
        <span className="stage-label">{title}</span>
        {links}
        {connection.ready && <ConnectionBadge connection={connection} />}
      </header>
      <MapApp source={definition} connection={connection} onOpened={(map) => setMapTitle(map.title)} />
    </main>
  );
}

/** A page that could not open an app, saying why. */
export function NoAppPage({ heading, children }: { readonly heading: string; readonly children: ReactNode }) {
  return (
    <main className="map-app">
      <section className="map-app-empty">
        <h1>{heading}</h1>
        {children}
        <p><a href="/" onClick={followLink}>All apps</a></p>
      </section>
    </main>
  );
}

/**
 * An app whose map is on another portal than the sign-in's. Shown instead of
 * loading it, because the sign-in cannot reach that portal's private content
 * and the conversation would be held under the wrong account.
 */
export function OtherPortalPage({ reason, connection }: { readonly reason: string; readonly connection: ModelConnection }) {
  return (
    <NoAppPage heading="This app is on another portal">
      <p>{reason}</p>
      <p><button type="button" className="secondary-button" onClick={connection.disconnect}>Sign out</button></p>
    </NoAppPage>
  );
}
