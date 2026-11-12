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

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { ReactCatalogComponent } from "@agentic-workspace/a2ui/react.js";
import { inLocale } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi } from "@agentic-workspace/a2ui/express.js";
import { createAnswerSurface, type AnswerSurface } from "@agentic-workspace/a2ui/surface.js";
import { iconButton } from "@agentic-workspace/a2ui/IconButton.js";
import { vegaChart } from "@agentic-workspace/a2ui/VegaChart.js";
import { SurfaceView } from "@agentic-workspace/a2ui/SurfaceView.js";
import { ChatView } from "@agentic-workspace/chat/ChatView.js";
import { portalMismatch, type MapAppDefinition } from "@agentic-workspace/definition/app-definition.js";
import { openWebMap, type OpenedMap } from "@agentic-workspace/map/arcgis/arcgis-port.js";
import type { WebMapBinding } from "@agentic-workspace/map/port.js";
import { createInlineSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { ConnectionBadge, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { followLink } from "@agentic-workspace/web/navigation.js";
import { createMapAgent } from "./agent/map-agent.js";
import { createChatRunner, type ChatRunner } from "./agent/chat-runner.js";
import { answerCatalog } from "./ui/answer-catalog.js";
import { MAP_ICONS } from "./ui/map-icons.js";
import { OPENING_SURFACE_ID, openingSurface } from "./ui/opening.js";

type MapState =
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly opened: OpenedMap }
  | { readonly phase: "failed"; readonly error: string };

function useWebMap(binding: WebMapBinding) {
  const container = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<MapState>({ phase: "loading" });
  useEffect(() => {
    let opened: OpenedMap | undefined;
    let cancelled = false;
    setState({ phase: "loading" });
    openWebMap(container.current!, binding)
      .then((map) => {
        opened = map;
        if (cancelled) map.destroy();
        else setState({ phase: "ready", opened: map });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ phase: "failed", error: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      cancelled = true;
      opened?.destroy();
    };
  }, [binding.portal, binding.itemId]);
  return { container, state };
}

/** One answer's renderer: its own surface, its own data model. */
type SurfaceRuntime = AnswerSurface<ReactCatalogComponent>;

function useChat(opened: OpenedMap, definition: MapAppDefinition, connection: ModelConnection) {
  const { intent } = definition;
  // By value: a preview passes a new definition object every render.
  const catalogs = (definition.catalogs ?? []).join(",");
  const starters = JSON.stringify(definition.starters ?? []);
  const readConnection = useRef(connection.read);
  readConnection.current = connection.read;

  return useMemo(() => {
    const catalog = answerCatalog<ReactCatalogComponent>(definition.catalogs, [iconButton(MAP_ICONS), vegaChart]);
    const session = createMapSession(opened.port);
    let runner: ChatRunner<SurfaceRuntime> | undefined;
    // Dates and plurals in the page's language; the basic functions alone write en-US.
    const drawn = inLocale(catalog, navigator.language);
    function createRuntime(): SurfaceRuntime {
      return createAnswerSurface(drawn, {
        // The same path the headless tests drive.
        onAction: (action) => void runner?.click(action.name, action.context),
        onError: (message) => runner?.report({ kind: "error", text: `Render error: ${message}` }),
      });
    }
    try {
      const schema = createInlineSchemaIndex(opened.port.layers);
      runner = createChatRunner({
        session,
        schema,
        createSurface: createRuntime,
        readConnection: () => readConnection.current(),
        createAgent: (settings, hooks) => createMapAgent({ catalog, session, intent, connection: settings, ...hooks }),
        opening: {
          id: OPENING_SURFACE_ID,
          messages: openingSurface(createSendUi(catalog), { layers: opened.port.layers, starters: JSON.parse(starters) as string[] }),
        },
      });
      return { runner, error: null };
    } catch (error) {
      return { runner: null, error: error instanceof Error ? error.message : String(error) };
    }
  }, [opened, intent, catalogs, starters]);
}

const renderSurface = (view: SurfaceRuntime) => <SurfaceView answer={view} />;

function ChatPanel({ opened, definition, connection }: { readonly opened: OpenedMap; readonly definition: MapAppDefinition; readonly connection: ModelConnection }) {
  const chat = useChat(opened, definition, connection);
  if (!chat.runner) return <p className="dialogue-error" role="alert">This map cannot be talked to: {chat.error}</p>;
  return (
    <ChatView
      source={chat.runner}
      ready={connection.ready}
      emptyText="Ask about this map's data."
      composerLabel="Ask about this map"
      renderSurface={renderSurface}
    />
  );
}

export interface MapAppProps {
  readonly definition: MapAppDefinition;
  readonly connection: ModelConnection;
  /** Called with the loaded map, e.g. for the builder to read its layers. */
  readonly onOpened?: (map: OpenedMap) => void;
  /**
   * "open" (an app's own page): the chat is always beside the map.
   * "collapsible" (the builder's preview): the chat starts open, showing the
   * app as its users first see it, and can be put away to see more of the map;
   * it keeps its conversation while hidden.
   */
  readonly chat?: "open" | "collapsible";
}

/** The app itself: its map, and the conversation beside it. The builder previews exactly this. */
export function MapApp({ definition, connection, onOpened, chat = "open" }: MapAppProps) {
  const { container, state } = useWebMap(definition.map);
  const opened = state.phase === "ready" ? state.opened : null;
  const reportOpened = useRef(onOpened);
  reportOpened.current = onOpened;
  useEffect(() => {
    if (opened) reportOpened.current?.(opened);
  }, [opened]);
  const [shown, setShown] = useState(true);
  const collapsed = chat === "collapsible" && !shown;

  return (
    <div className={collapsed ? "map-app-body is-chat-collapsed" : "map-app-body"}>
      <div className="map-app-map">
        <div ref={container} className="map-app-view" data-testid="map" />
        {state.phase === "loading" && <p className="map-app-status">Loading the map…</p>}
        {state.phase === "failed" && <p className="map-app-status dialogue-error" role="alert">The map did not load: {state.error}</p>}
        {chat === "collapsible" && (
          <button type="button" className="map-app-try" aria-expanded={shown} onClick={() => setShown(!shown)}>
            {shown ? "Hide the app's chat" : "Show the app's chat"}
          </button>
        )}
      </div>
      {/* Hidden rather than unmounted, so a conversation survives being put away. */}
      <aside className="map-app-chat" hidden={collapsed}>
        {opened
          ? <ChatPanel opened={opened} definition={definition} connection={connection} />
          : <p className="chat-note">The conversation starts once the map has loaded.</p>}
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
      <MapApp definition={definition} connection={connection} onOpened={(map) => setMapTitle(map.title)} />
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
