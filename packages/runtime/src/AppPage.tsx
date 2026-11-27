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

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import type { ReactCatalogComponent } from "@agentic-workspace/a2ui/react.js";
import { createSendUi } from "@agentic-workspace/a2ui/express.js";
import { createAnswerSurface, type AnswerSurface } from "@agentic-workspace/a2ui/surface.js";
import { renderSurface } from "@agentic-workspace/a2ui/SurfaceView.js";
import { ChatView } from "@agentic-workspace/chat/ChatView.js";
import { MessageReference, ReferenceButton } from "@agentic-workspace/chat/MessageReference.js";
import type { AnswerExample, AnswerQuote, ChatEntry } from "@agentic-workspace/chat/transcript.js";
import { portalMismatch, type LayoutNode, type MapAppDefinition, type Widget } from "@agentic-workspace/definition/app-definition.js";
import { openWebMap, type OpenedMap } from "@agentic-workspace/map/arcgis/arcgis-port.js";
import type { WebMapBinding } from "@agentic-workspace/map/port.js";
import { createSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { ConnectionBadge, ModelPicker, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { followLink } from "@agentic-workspace/web/navigation.js";
import { answerSendUi } from "@agentic-workspace/app-agent/answer-checks.js";
import { createChatRunner, type ChatRunner } from "./agent/chat-runner.js";
import { pageCatalog } from "./ui/page-catalog.js";
import { openingSurface } from "./ui/opening.js";
import { createWorkspace, type Workspace } from "./ui/workspace.js";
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

function useChat(opened: OpenedMap, workspace: Workspace<SurfaceRuntime>, definition: MapAppDefinition | null, connection: ModelConnection, captureExamples: boolean) {
  const intent = definition?.intent, guidance = definition?.guidance;
  // By value: a preview passes a new definition object every render.
  const catalogs = (definition?.catalogs ?? []).join(",");
  const starters = JSON.stringify(definition?.starters ?? []);
  const widgets = JSON.stringify(definition?.widgets ?? []);
  // Read as the conversation starts, not a change of app: the author arranging the preview is not a new conversation,
  // and widgets written before anyone asks revise the one there is (`ChatRunner.revise`).
  const written = useRef({ widgets, layout: definition?.layout });
  written.current = { widgets, layout: definition?.layout };
  /** Bumped when written widgets need a new conversation after all. */
  const [restarts, setRestarts] = useState(0);
  const readConnection = useRef(connection.read);
  readConnection.current = connection.read;

  const chat = useMemo(() => {
    if (!definition || intent === undefined) return { runner: null, error: null };
    const { catalog, drawn } = pageCatalog(definition.catalogs);
    let runner: ChatRunner<SurfaceRuntime> | undefined;
    function createRuntime(): SurfaceRuntime {
      return createAnswerSurface(drawn, {
        // The same path the headless tests drive.
        onAction: (action) => void runner?.click(action.name, action.context, action.surfaceId),
        onError: (message) => runner?.report({ kind: "error", text: `Render error: ${message}` }),
      });
    }
    try {
      const schema = createSchemaIndex(opened.port.layers);
      const session = createMapSession(opened.port, { describeFirst: schema.describeFirst });
      runner = createChatRunner({
        session,
        schema, captureExamples,
        createSurface: createRuntime,
        readConnection: () => readConnection.current(),
        // The model's code loads with the first question, not with the map.
        createAgent: async (settings, hooks) => (await import("@agentic-workspace/app-agent/map-agent.js")).createMapAgent({ catalog, session, intent, ...(guidance ? { guidance } : {}), connection: settings, ...hooks }),
        opening: openingSurface(createSendUi(catalog.catalog), { layers: opened.port.layers, starters: JSON.parse(starters) as string[] }),
        workspace,
        canPlace: () => matchMedia(WORKSPACE_MEDIA).matches,
        widgets: { widgets: JSON.parse(written.current.widgets) as Widget[], ...(written.current.layout ? { layout: written.current.layout } : {}), sendUi: answerSendUi(catalog, session.results) },
      });
      return { runner, error: null, widgets: written.current.widgets };
    } catch (error) {
      return { runner: null, error: error instanceof Error ? error.message : String(error) };
    }
  }, [opened, workspace, intent, guidance, catalogs, starters, captureExamples, restarts]);

  // Each write of the widgets after the conversation started, in turn; one it cannot take starts a new one.
  const revised = useRef<{ runner: ChatRunner<SurfaceRuntime> | null; widgets: string | undefined }>({ runner: null, widgets: undefined });
  useEffect(() => {
    const { runner } = chat;
    if (!runner) return;
    if (revised.current.runner !== runner) revised.current = { runner, widgets: chat.widgets };
    if (revised.current.widgets === widgets) return;
    revised.current.widgets = widgets;
    const layout = written.current.layout;
    void runner.revise({ widgets: JSON.parse(widgets) as Widget[], ...(layout ? { layout } : {}) }).then((taken) => {
      if (!taken && revised.current.runner === runner) {
        revised.current.runner = null;
        setRestarts((count) => count + 1);
      }
    });
  }, [chat, widgets]);

  // A changed app is a new conversation (the builder's preview, once the app
  // is edited): the one before stays above it to read, and is never carried
  // to the model; what it left on the map goes, so the new one starts as the
  // app opens. A new map opens clean.
  const [earlier, setEarlier] = useState<readonly (readonly ChatEntry<SurfaceRuntime>[])[]>([]);
  const shown = useRef<{ readonly opened: OpenedMap; readonly runner: ChatRunner<SurfaceRuntime> | null } | null>(null);
  const resetting = useRef<Promise<void> | null>(null);
  const [resetState, setResetState] = useState<"ready" | "waiting" | "failed">("ready");
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = { opened, runner: chat.runner };
    if (!before || before.runner === chat.runner) return;
    // Panels belong to the conversation that set them out; their buttons would answer to one that is gone.
    workspace.clear();
    const entries = before.runner?.getState().entries ?? [];
    if (!chat.runner) setEarlier([]); // Undoing the first draft ends the preview entirely.
    else if (entries.some((entry) => entry.kind === "user")) setEarlier((list) => [...list, entries]);
    if (before.opened !== opened) { setResetState("ready"); return; }
    if (!before.runner && !resetting.current) return; // The first draft keeps the map the author was browsing.
    // A previous turn can still be applying a filter. Let it finish before resetting the shared map.
    const previous = before.runner;
    const idle = previous?.getState().busy ? new Promise<void>(resolve => {
      const unsubscribe = previous.subscribe(() => {
        if (!previous.getState().busy) { unsubscribe(); resolve(); }
      });
    }) : Promise.resolve();
    let current = true;
    setResetState("waiting");
    resetting.current = Promise.all([resetting.current, idle]).then(async () => {
      if (current) await opened.port.reset();
    }).then(() => { if (current) { resetting.current = null; setResetState("ready"); } }, () => { if (current) setResetState("failed"); });
    return () => { current = false; };
  }, [opened, workspace, chat.runner]);

  return { ...chat, earlier, resetState };
}

function ChatPanel({ opened, workspace, definition, connection, review }: Pick<MapAppProps, "connection" | "review"> & {
  readonly opened: OpenedMap; readonly workspace: Workspace<SurfaceRuntime>; readonly definition: MapAppDefinition | null;
}) {
  const chat = useChat(opened, workspace, definition, connection, !!review);
  if (!definition) return null;
  if (chat.resetState === "waiting") return <p className="chat-note" role="status">Preparing the updated preview…</p>;
  if (chat.resetState === "failed") return <p className="dialogue-error" role="alert">Could not reset the preview map. Reopen the map to try again.</p>;
  if (!chat.runner) return <p className="dialogue-error" role="alert">This map cannot be talked to: {chat.error}</p>;
  return <AppConversation runner={chat.runner} workspace={workspace} widgets={definition.widgets ?? []} earlier={chat.earlier} connection={connection} review={review} />;
}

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

function AppConversation({ runner, workspace, widgets, earlier, connection, review }: Pick<MapAppProps, "connection" | "review"> & {
  runner: ChatRunner<SurfaceRuntime>; earlier: readonly (readonly ChatEntry<SurfaceRuntime>[])[];
  workspace: Workspace<SurfaceRuntime>; widgets: readonly Widget[];
}) {
  const panels = useSyncExternalStore(workspace.subscribe, workspace.getState).panels;
  const busy = useSyncExternalStore(runner.subscribe, runner.getState).busy;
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
      composerTools={<>
        <ModelPicker connection={connection} />
        {widgets.length > 0 && <WidgetPicker widgets={widgets} open={panels.map((panel) => panel.key)} disabled={busy} onPick={(key) => {
          if (panels.some((panel) => panel.key === key)) workspace.show(key);
          else void runner.openWidget(key);
        }} />}
      </>}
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
      earlier={earlier}
    />
  </>);
}

/** The app's widgets, any of which opens with no model, or comes forward when it is open. */
function WidgetPicker({ widgets, open, disabled, onPick }: {
  readonly widgets: readonly Widget[]; readonly open: readonly string[]; readonly disabled: boolean; readonly onPick: (key: string) => void;
}) {
  return (
    <select className="model-picker" aria-label="Open a widget" title="Open a widget" value="" disabled={disabled}
      onChange={(event) => { if (event.target.value) onPick(event.target.value); }}>
      <option value="">Widgets</option>
      {widgets.map((widget) => <option key={widget.key} value={widget.key} title={widget.purpose}>{widget.title}{open.includes(widget.key) ? " · open" : ""}</option>)}
    </select>
  );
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
  /** The builder's preview: what the author arranges around the map is the app's layout, told each time their hand changes it. */
  readonly onArranged?: (layout: LayoutNode | undefined) => void;
}

/** A panel draws its answer whole: an action card's action sits under its body. */
const renderPanel = (view: SurfaceRuntime) => renderSurface(view, (body, action) => <>{body}{action}</>);

/** The app itself: its map, and the conversation beside it. The builder previews exactly this. */
export function MapApp({ source, connection, onOpened, onLoadState, review, chat = "open", onArranged }: MapAppProps) {
  const definition = "map" in source ? source : null;
  const { container, state, retry } = useWebMap("map" in source ? source.map : source, connection);
  const opened = state.phase === "ready" ? state.opened : null;
  // A new map is a new conversation, with nothing set out yet.
  const workspace = useMemo(() => createWorkspace<SurfaceRuntime>(), [opened]);
  const reportOpened = useRef(onOpened);
  reportOpened.current = onOpened;
  const reportLoadState = useRef(onLoadState);
  reportLoadState.current = onLoadState;
  useEffect(() => {
    reportLoadState.current?.(state.phase);
    if (opened) reportOpened.current?.(opened);
  }, [opened, state.phase]);
  const [shown, setShown] = useState(true);
  const hasApp = !!definition;
  useEffect(() => { if (!hasApp) setShown(true); }, [hasApp]);
  const collapsed = !hasApp || (chat === "collapsible" && !shown);

  return (
    <div className={collapsed ? "map-app-body is-chat-collapsed" : "map-app-body"}>
      <WorkspaceView workspace={workspace} renderPanel={renderPanel} arranged={definition && onArranged ? {
        layout: definition.layout,
        isWidget: (key) => definition.widgets?.some((widget) => widget.key === key) ?? false,
        onChange: onArranged,
      } : undefined} map={<div className="map-app-map">
        <div ref={container} className="map-app-view" data-testid="map" />
        {state.phase === "loading" && <p className="map-app-status">Loading the map…</p>}
        {state.phase === "failed" && (
          <p className="map-app-status dialogue-error" role="alert">
            The map did not load: {state.error} <button type="button" className="secondary-button" onClick={retry}>Retry</button>
          </p>
        )}
        {hasApp && chat === "collapsible" && opened && (
          <button type="button" className="map-app-try" aria-expanded={shown} onClick={() => setShown(!shown)}>
            {shown ? "Hide the app's chat" : "Show the app's chat"}
          </button>
        )}
      </div>} />
      {/* Hidden rather than unmounted, so a conversation survives being put away. */}
      <aside className="map-app-chat" hidden={collapsed}>
        {opened
          ? <ChatPanel review={review} opened={opened} workspace={workspace} definition={definition} connection={connection} />
          : hasApp && <p className="chat-note">The conversation starts once the map has loaded.</p>}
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
