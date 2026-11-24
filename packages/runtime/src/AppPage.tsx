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

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { ReactCatalogComponent } from "@agentic-workspace/a2ui/react.js";
import { createSendUi } from "@agentic-workspace/a2ui/express.js";
import { createAnswerSurface, type AnswerSurface } from "@agentic-workspace/a2ui/surface.js";
import { renderSurface } from "@agentic-workspace/a2ui/SurfaceView.js";
import { ChatView } from "@agentic-workspace/chat/ChatView.js";
import { MessageReference, ReferenceButton } from "@agentic-workspace/chat/MessageReference.js";
import type { AnswerExample, AnswerQuote, ChatEntry } from "@agentic-workspace/chat/transcript.js";
import { portalMismatch, type MapAppDefinition } from "@agentic-workspace/definition/app-definition.js";
import { openWebMap, type OpenedMap } from "@agentic-workspace/map/arcgis/arcgis-port.js";
import type { WebMapBinding } from "@agentic-workspace/map/port.js";
import { createSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { ConnectionBadge, ModelPicker, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { followLink } from "@agentic-workspace/web/navigation.js";
import { createChatRunner, type ChatRunner } from "./agent/chat-runner.js";
import { pageCatalog } from "./ui/page-catalog.js";
import { openingSurface } from "./ui/opening.js";

type MapState =
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly opened: OpenedMap }
  | { readonly phase: "failed"; readonly error: string };

function useWebMap(binding: WebMapBinding, connection: ModelConnection) {
  const container = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<MapState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const currentConnection = useRef(connection);
  currentConnection.current = connection;
  useEffect(() => {
    let opened: OpenedMap | undefined;
    const abort = new AbortController();
    setState({ phase: "loading" });
    openWebMap(container.current!, binding, {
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
  }, [binding.portal, binding.itemId, attempt]);
  return { container, state, retry: () => setAttempt((value) => value + 1) };
}

/** One answer's renderer: its own surface, its own data model. */
type SurfaceRuntime = AnswerSurface<ReactCatalogComponent>;

function useChat(opened: OpenedMap, definition: MapAppDefinition | null, connection: ModelConnection, captureExamples: boolean) {
  const intent = definition?.intent, guidance = definition?.guidance;
  // By value: a preview passes a new definition object every render.
  const catalogs = (definition?.catalogs ?? []).join(",");
  const starters = JSON.stringify(definition?.starters ?? []);
  const readConnection = useRef(connection.read);
  readConnection.current = connection.read;

  const chat = useMemo(() => {
    if (!definition || intent === undefined) return { runner: null, error: null };
    const { catalog, drawn } = pageCatalog(definition.catalogs);
    let runner: ChatRunner<SurfaceRuntime> | undefined;
    function createRuntime(): SurfaceRuntime {
      return createAnswerSurface(drawn, {
        // The same path the headless tests drive.
        onAction: (action) => void runner?.click(action.name, action.context),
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
        createAgent: async (settings, hooks) => (await import("./agent/map-agent.js")).createMapAgent({ catalog, session, intent, ...(guidance ? { guidance } : {}), connection: settings, ...hooks }),
        opening: openingSurface(createSendUi(catalog.catalog), { layers: opened.port.layers, starters: JSON.parse(starters) as string[] }),
      });
      return { runner, error: null };
    } catch (error) {
      return { runner: null, error: error instanceof Error ? error.message : String(error) };
    }
  }, [opened, intent, guidance, catalogs, starters, captureExamples]);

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
    const entries = before.runner?.getState().entries ?? [];
    if (!chat.runner) setEarlier([]); // Undoing the first draft ends the preview entirely.
    else if (entries.some((entry) => entry.kind === "user")) setEarlier((list) => [...list, entries]);
    if (before.opened !== opened) { setResetState("ready"); return; }
    if (!before.runner && !resetting.current) return; // First Apply keeps the map the author was browsing.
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
  }, [opened, chat.runner]);

  return { ...chat, earlier, resetState };
}

function ChatPanel({ opened, definition, connection, review }: Pick<MapAppProps, "connection" | "review"> & { readonly opened: OpenedMap; readonly definition: MapAppDefinition | null }) {
  const chat = useChat(opened, definition, connection, !!review);
  if (!definition) return null;
  if (chat.resetState === "waiting") return <p className="chat-note" role="status">Preparing the updated preview…</p>;
  if (chat.resetState === "failed") return <p className="dialogue-error" role="alert">Could not reset the preview map. Reopen the map to try again.</p>;
  if (!chat.runner) return <p className="dialogue-error" role="alert">This map cannot be talked to: {chat.error}</p>;
  return <AppConversation runner={chat.runner} earlier={chat.earlier} connection={connection} review={review} />;
}

function AppConversation({ runner, earlier, connection, review }: Pick<MapAppProps, "connection" | "review"> & {
  runner: ChatRunner<SurfaceRuntime>; earlier: readonly (readonly ChatEntry<SurfaceRuntime>[])[];
}) {
  const input = useRef<HTMLInputElement>(null);
  const [attachment, setAttachment] = useState<{ runner: typeof runner; quote: AnswerQuote }>();
  const selected = attachment?.runner === runner ? attachment.quote : undefined;
  const select = (quote?: AnswerQuote) => { setAttachment(quote && { runner, quote }); input.current?.focus(); };
  return (
    <ChatView
      source={runner}
      ready={connection.ready}
      emptyText="Ask about this map's data."
      composerLabel="Ask about this map"
      renderSurface={renderSurface}
      composerTools={<ModelPicker connection={connection} />}
      inputRef={input}
      composerContext={selected && <MessageReference label="Replying to" message={selected} onRemove={() => select()} />}
      onSend={text => { void runner.ask(text, selected); setAttachment(undefined); }}
      turnActions={({ quote, example }) => ({
        answer: quote && <ReferenceButton to="reply" disabled={runner.getState().busy} onClick={() => select(quote)} />,
        exchange: review && example && <ReferenceButton to="builder" disabled={review.disabled || runner.getState().busy} onClick={() => review.select(example)} />,
      })}
      earlier={earlier}
    />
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
}

/** The app itself: its map, and the conversation beside it. The builder previews exactly this. */
export function MapApp({ source, connection, onOpened, onLoadState, review, chat = "open" }: MapAppProps) {
  const definition = "map" in source ? source : null;
  const { container, state, retry } = useWebMap("map" in source ? source.map : source, connection);
  const opened = state.phase === "ready" ? state.opened : null;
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
      <div className="map-app-map">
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
      </div>
      {/* Hidden rather than unmounted, so a conversation survives being put away. */}
      <aside className="map-app-chat" hidden={collapsed}>
        {opened
          ? <ChatPanel review={review} opened={opened} definition={definition} connection={connection} />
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
