/**
 * A map app: the app's web map, and a conversation about it beside it.
 *
 * An app is not this page. It is a binding — which web map, and what the app
 * is for — and everything about the map's contents is read from the map when
 * the page opens; see `app-definition.ts`.
 *
 * The map loads without signing in, because looking at a public map is not
 * work a model does; the conversation needs a model, so the sign-in stands in
 * front of the chat and not in front of the map.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { UIAgentSurface, basicCatalog } from "@agentic-ui-experience/ui-react";
import { createUIRuntime } from "@agentic-ui-experience/ui-runtime";

import { createScopedCatalog, type BasicComponentName } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import { openWebMap, type OpenedMap, type WebMapBinding } from "@agentic-workspace/map/arcgis/arcgis-port.js";
import { createInlineSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { ConnectionBadge, useModelConnection, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { authErrorMessage } from "@agentic-workspace/web/auth/pkce-session.js";
import { createMapAgent } from "./agent/map-agent.js";
import { createChatRunner, type ChatEntry, type ChatRunner } from "./agent/chat-runner.js";
import type { MapAppDefinition } from "./app-definition.js";

/** The components and functions every answer may be drawn with. */
const COMPONENTS: readonly BasicComponentName[] = ["Text", "Row", "Column", "List", "Card", "Divider", "Button"];
const FUNCTIONS: readonly string[] = ["formatString", "formatNumber"];
const CATALOG_ID = "map-app";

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

/** One answer's renderer runtime: its own surface, its own data model. */
type SurfaceRuntime = Parameters<typeof UIAgentSurface>[0]["runtime"];

function useChat(opened: OpenedMap, intent: string, connection: ModelConnection) {
  const readConnection = useRef(connection.read);
  readConnection.current = connection.read;

  return useMemo(() => {
    const scoped = createScopedCatalog({ source: basicCatalog, id: CATALOG_ID, componentNames: COMPONENTS, functionNames: FUNCTIONS });
    const session = createMapSession(opened.port);
    let runner: ChatRunner<SurfaceRuntime> | undefined;
    function createRuntime(): SurfaceRuntime {
      return createUIRuntime({
        catalog: scoped.catalog,
        normalizeMode: "strict",
        // Clicks are taken here rather than from the surface component, which
        // is the same path the headless tests drive.
        onAction: (action) => void runner?.click(action.name, action.context),
        onError: (error) => runner?.report({ kind: "error", text: `Render error: ${error.message}` }),
      });
    }
    try {
      const schema = createInlineSchemaIndex(opened.port.layers);
      runner = createChatRunner({
        session,
        schema,
        catalogId: CATALOG_ID,
        createSurface: createRuntime,
        readConnection: () => readConnection.current(),
        createAgent: (settings, hooks) => createMapAgent({ scoped, session, intent, connection: settings, ...hooks }),
      });
      return { runner, error: null };
    } catch (error) {
      return { runner: null, error: error instanceof Error ? error.message : String(error) };
    }
  }, [opened, intent]);
}

function Entry({ entry, runner }: { readonly entry: ChatEntry<SurfaceRuntime>; readonly runner: ChatRunner<SurfaceRuntime> }) {
  switch (entry.kind) {
    case "user":
      return <li className="chat-user">{entry.text}</li>;
    case "note":
      return <li className="chat-note">{entry.text}</li>;
    case "error":
      return <li className="chat-error" role="alert">{entry.text}</li>;
    case "assistant":
      return (
        <li className="chat-assistant">
          {entry.surface && (
            <div className="chat-surface" data-surface={entry.surface.id}>
              <UIAgentSurface runtime={entry.surface.view} />
            </div>
          )}
          {entry.text && <p>{entry.text}</p>}
        </li>
      );
  }
}

function SignIn({ connection }: { readonly connection: ModelConnection }) {
  const busy = connection.phase === "authorizing" || connection.phase === "exchanging";
  const error = authErrorMessage(connection.error);
  return (
    <div className="chat-signin">
      <p>Sign in to talk to this map. The map itself needs no sign-in; the conversation needs a model.</p>
      <button type="button" className="primary-button" disabled={busy || !connection.portal} onClick={connection.login}>
        {busy ? "Waiting for sign-in…" : "Sign in to ArcGIS"}
      </button>
      {busy && <button type="button" className="text-button" onClick={connection.cancel}>Cancel</button>}
      {error && <p className="dialogue-error" role="alert">{error}</p>}
    </div>
  );
}

function Chat({ runner, connection }: { readonly runner: ChatRunner<SurfaceRuntime>; readonly connection: ModelConnection }) {
  const state = useSyncExternalStore(runner.subscribe, runner.getState);
  const [draft, setDraft] = useState("");
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    void end.current?.scrollIntoView({ block: "end" });
  }, [state.entries.length, state.busy]);

  return (
    <>
      <ol className="chat-log" data-testid="chat-log">
        {state.entries.length === 0 && <li className="chat-note">Ask about this map's data.</li>}
        {state.entries.map((entry, index) => <Entry key={index} entry={entry} runner={runner} />)}
        {state.busy && <li className="chat-note chat-pending">Working…</li>}
        <li ref={end} aria-hidden="true" />
      </ol>
      {connection.ready
        ? (
          <form
            className="chat-composer"
            onSubmit={(event) => {
              event.preventDefault();
              const text = draft.trim();
              if (!text || state.busy) return;
              setDraft("");
              void runner.ask(text);
            }}
          >
            <input
              type="text"
              aria-label="Ask about this map"
              placeholder="Ask about this map…"
              value={draft}
              disabled={state.busy}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button type="submit" disabled={state.busy || !draft.trim()}>Send</button>
          </form>
        )
        : <SignIn connection={connection} />}
    </>
  );
}

function ChatPanel({ opened, intent, connection }: { readonly opened: OpenedMap; readonly intent: string; readonly connection: ModelConnection }) {
  const chat = useChat(opened, intent, connection);
  if (!chat.runner) return <p className="dialogue-error" role="alert">This map cannot be talked to: {chat.error}</p>;
  return <Chat runner={chat.runner} connection={connection} />;
}

export function AppPage({ definition }: { readonly definition: MapAppDefinition }) {
  const connection = useModelConnection(() => {});
  const { container, state } = useWebMap(definition.map);
  const title = definition.title ?? (state.phase === "ready" ? state.opened.title : definition.map.itemId);

  return (
    <main className="map-app">
      <header className="map-app-head">
        <a className="wordmark" href="#"><span className="brand-mark" aria-hidden="true">a</span>Agentic Workspace</a>
        <span className="stage-label">{title}</span>
        {connection.ready && <ConnectionBadge connection={connection} />}
      </header>
      <div className="map-app-body">
        <div className="map-app-map">
          <div ref={container} className="map-app-view" data-testid="map" />
          {state.phase === "loading" && <p className="map-app-status">Loading the map…</p>}
          {state.phase === "failed" && <p className="map-app-status dialogue-error" role="alert">The map did not load: {state.error}</p>}
        </div>
        <aside className="map-app-chat">
          {state.phase === "ready"
            ? <ChatPanel opened={state.opened} intent={definition.intent} connection={connection} />
            : <p className="chat-note">The conversation starts once the map has loaded.</p>}
        </aside>
      </div>
    </main>
  );
}

/** No binding in the address: say what one looks like. */
export function NoMapPage() {
  return (
    <main className="map-app">
      <section className="map-app-empty">
        <h1>No map bound</h1>
        <p>An app is a web map and what it is for. Open this page with <code>?webmap=&lt;item id&gt;</code>, and optionally <code>&amp;intent=…</code> and <code>&amp;portal=…</code>.</p>
      </section>
    </main>
  );
}
