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

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import type { ReactCatalogComponent } from "@agentic-workspace/a2ui/react.js";
import { createSendUi } from "@agentic-workspace/a2ui/express.js";
import { createAnswerSurface, type AnswerSurface } from "@agentic-workspace/a2ui/surface.js";
import type { PictureSource } from "@agentic-workspace/a2ui/picture.js";
import { holdButtons, renderSurface } from "@agentic-workspace/a2ui/SurfaceView.js";
import { ChatView } from "@agentic-workspace/chat/ChatView.js";
import { MessageReference, ReferenceButton } from "@agentic-workspace/chat/MessageReference.js";
import type { AnswerExample, AnswerQuote, ChatEntry } from "@agentic-workspace/chat/transcript.js";
import { portalMismatch, type LayoutNode, type MapAppDefinition, type SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import { foldedKeys, layoutKeys } from "@agentic-workspace/definition/layout.js";
import { openWebMap, type OpenedMap } from "@agentic-workspace/map/arcgis/arcgis-port.js";
import type { MapPort, Viewpoint, WebMapBinding } from "@agentic-workspace/map/port.js";
import type { ReadingQuestion } from "@agentic-workspace/map/results.js";
import { createSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession, type MapSession } from "@agentic-workspace/map/session.js";
import { BrandMark } from "@agentic-workspace/web/model/BrandMark.js";
import { ConnectionBadge, ModelPicker, type ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { addressOf, followLink } from "@agentic-workspace/web/navigation.js";
import { answerSendUi } from "@agentic-workspace/app-agent/answer-checks.js";
import type { SurfaceStart } from "@agentic-workspace/app-agent/surface-kernel.js";
import { createChatRunner, type ChatRunner } from "./agent/chat-runner.js";
import { untilIdle, useStage, type Stage, type StageRun } from "./app-stage.js";
import { createDesignView, type DesignView, type OnDemandChecks, type OnDemandSurface } from "./agent/design-view.js";
import { takeBack, type TakenBack } from "./agent/saved-conversation.js";
import type { SavedWorkspace, SavedWorkspaceOpening } from "./agent/saved-workspace.js";
import type { SurfaceFailure } from "./agent/saved-surfaces.js";
import { mapPictures, pageCatalog } from "./ui/page-catalog.js";
import { exampleQuestions } from "./ui/example-questions.js";
import { openingSurface } from "./ui/opening.js";
import { readingCard } from "./ui/reading-card.js";
import { conditionsSurface, type ConditionsBlock } from "./ui/conditions.js";
import type { Workspace } from "./ui/workspace.js";
import { reportStage } from "./stage-watch.js";
import { WorkspaceView } from "./Workspace.js";

type MapState =
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly opened: OpenedMap }
  | { readonly phase: "failed"; readonly error: string };

/** `view`: where a map opened now looks, for one a saved workspace is opened on, which is then nowhere else first. */
function useWebMap(binding: WebMapBinding, connection: ModelConnection, view?: Viewpoint) {
  // The map's element is drawn inside the workspace's layout, once that is ready.
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [state, setState] = useState<MapState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const currentConnection = useRef(connection);
  currentConnection.current = connection;
  const currentView = useRef(view);
  currentView.current = view;
  useEffect(() => {
    if (!container) return;
    let opened: OpenedMap | undefined;
    const abort = new AbortController();
    setState({ phase: "loading" });
    openWebMap(container, binding, {
      signal: abort.signal,
      ...(currentView.current ? { view: currentView.current } : {}),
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

/** What a conversation draws its answers with. What is pressed in one goes to its runner, once there is one; until then, nowhere. */
function chatDrawing({ catalogs }: MapAppDefinition, pictures: PictureSource) {
  const { catalog, drawn } = pageCatalog(catalogs, pictures);
  let runner: ChatRunner<SurfaceRuntime> | undefined;
  return {
    catalog, drawn, catalogId: catalog.catalog.id,
    answeredBy(next: ChatRunner<SurfaceRuntime>) { runner = next; },
    createSurface: () => createAnswerSurface(drawn, {
      // The same path the headless tests drive.
      onAction: (action) => void runner?.click(action.name, action.context, action.surfaceId),
      onError: (message) => runner?.report({ kind: "error", text: `Render error: ${message}` }),
    }),
    questionCard: (surfaceId: string, questions: readonly ReadingQuestion[]) => readingCard(createSendUi(catalog.catalog), surfaceId, questions),
  };
}

/** A saved workspace's conversation, read before its map is open: the run on the map goes on in it, with the same surfaces. */
interface EarlierChat {
  readonly taken: TakenBack<SurfaceRuntime>;
  readonly source: ShownChat;
  /** What the run on `port` goes on with, given to the first alone; its features' pictures are fetched from now on. */
  goOn(port: MapPort): { readonly drawing: ReturnType<typeof chatDrawing>; readonly taken: TakenBack<SurfaceRuntime> } | undefined;
}

function earlierChat(definition: MapAppDefinition, opening: SavedWorkspaceOpening): EarlierChat {
  let opened: (pictures: PictureSource) => void;
  const pictures = new Promise<PictureSource>((resolve) => { opened = resolve; });
  const drawing = chatDrawing(definition, async (layerId, objectId) => (await pictures)(layerId, objectId));
  const taken = takeBack(opening, drawing);
  let given = false;
  return {
    taken,
    source: { getState: taken.transcript.getState, subscribe: taken.transcript.subscribe, placedAs: (surfaceId) => taken.drawnBy(surfaceId)?.placed },
    goOn(port) {
      if (given) return undefined;
      given = true;
      opened(mapPictures(port));
      return { drawing, taken };
    },
  };
}

/** What a stage of the page runs on the map (`app-stage.ts`): the app's conversation, or the builder's Design view. */
type PageRun = StageRun & ({ readonly kind: "chat"; readonly runner: ChatRunner<SurfaceRuntime>; readonly session: MapSession } | { readonly kind: "design"; readonly view: DesignView });

/**
 * What Design's checks of on-demand surfaces found, per opened map and the catalogs that compile them: entering Design
 * again checks only a surface written since, and a map opened again, or other catalogs, check afresh.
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

/** The app's conversation on its map, or the Design view of its surfaces: made as the stage starts, from the app as it is then. */
function startRun(opened: OpenedMap, workspace: Workspace<SurfaceRuntime>, definition: MapAppDefinition, connection: () => ModelConnection, design: boolean, captureExamples: boolean, onAsk: () => void, keeps?: { readonly opening?: SavedWorkspaceOpening }, earlier?: EarlierChat | null): PageRun {
  const goesOn = earlier?.goOn(opened.port);
  const drawing = goesOn?.drawing ?? chatDrawing(definition, mapPictures(opened.port));
  const { catalog, drawn, createSurface, questionCard, catalogId } = drawing;
  const schema = createSchemaIndex(opened.port.layers);
  const session = createMapSession(opened.port, { describeFirst: schema.describeFirst });
  const sendUi = answerSendUi(catalog, session);
  const ended = reportStage({ opened, session, workspace });
  if (design) {
    // No conversation: a surface's buttons answer nothing here.
    const view = createDesignView({
      session, workspace, sendUi, checks: checksFor(opened, definition.catalogs), createSurface: () => createAnswerSurface(drawn, { onAction: () => undefined }),
    });
    return { kind: "design", view, idle: () => session.idle(), dispose() { ended(); view.dispose(); session.dispose(); } };
  }
  const { intent, guidance } = definition;
  const chat = createChatRunner({
    session,
    schema, captureExamples, createSurface, questionCard, onAsk,
    readConnection: () => connection().read(),
    // The model's code loads with the first question, not with the map.
    createAgent: async (settings, hooks) => (await import("@agentic-workspace/app-agent/app-agent.js")).createAppAgent({ catalog, session, intent, ...(guidance ? { guidance } : {}), connection: settings, ...hooks }),
    opening: openingSurface(createSendUi(catalog.catalog), { layers: opened.port.layers, starters: definition.starters ?? (keeps ? exampleQuestions(opened.port.layers) : []) }),
    workspace,
    saved: { surfaces: definition.surfaces ?? [], ...(definition.layout ? { layout: definition.layout } : {}), sendUi },
    ...(keeps ? {
      keeps: {
        ...(keeps.opening ? { opening: keeps.opening } : {}), ...(goesOn ? { taken: goesOn.taken } : {}), catalogId,
        drafting: {
          sendUiOn: (own) => answerSendUi(catalog, own),
          createSurface: (onAction) => createAnswerSurface(drawn, { onAction }),
          changeSurface: async ({ port, intent, revise, change, instructions, readings }, signal) => {
            const settings = connection().read();
            if (!settings) throw new Error("There is no model connection.");
            const { makeSavedSurface } = await import("@agentic-workspace/app-agent/surface-maker.js");
            return makeSavedSurface({ port, catalog, intent, connection: settings, asked: readings.map(({ question }) => question), usage: { conversation: "app", agent: "surface" } },
              { instructions, change, revise, have: [], ...(readings.length > 0 ? { brief: { readings } } : {}) }, signal);
          },
          writeTexts: async (panels, layers, signal) => {
            const settings = connection().read();
            if (!settings) throw new Error("There is no model connection.");
            return (await import("@agentic-workspace/app-agent/app-texts.js")).writeAppTexts(panels, layers, { connection: settings }, signal);
          },
        },
      },
    } : {}),
  });
  drawing.answeredBy(chat);
  return {
    kind: "chat", runner: chat, session, dispose() { ended(); chat.dispose(); session.dispose(); },
    idle: async () => { await untilIdle(() => chat.getState().busy, chat.subscribe); await session.idle(); },
  };
}

function ChatPanel({ stage, earlier, connection, review, onAsked, onShow }: Pick<MapAppProps, "connection" | "review" | "onAsked"> & {
  readonly stage: Stage<SurfaceRuntime, PageRun>;
  /** A saved conversation, shown until the stage runs it. */
  readonly earlier: EarlierChat | null;
  /** Shows the panel on a key, from the chat that says an answer was placed there. */
  readonly onShow: () => void;
}) {
  const failed = stage.state === "failed" && <p className="dialogue-error" role="alert">This map cannot be talked to: {stage.error}</p>;
  const runner = stage.run?.kind === "chat" ? stage.run.runner : undefined;
  const shown = runner ?? earlier?.source;
  if (!shown) return failed || <p className="chat-note" role="status">Starting the conversation…</p>;
  // The same conversation on the page before its run and after: it is not drawn again.
  return <>{failed}<AppConversation shown={shown} runner={runner} connection={connection} review={review} onAsked={onAsked} onShow={onShow} /></>;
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

/** How the Design view's surfaces are set out, for the builder to show beside its conversation. */
export interface DesignStatus {
  /** Surfaces are being made now. */
  readonly busy: boolean;
  /** The layout's surfaces that did not open, and why. */
  readonly failed: readonly SurfaceFailure[];
  /** The surfaces outside the layout, each with whether it still opens. */
  readonly onDemand: readonly OnDemandSurface[];
  /** Why the surfaces cannot be set out at all. */
  readonly error?: string;
  /** The surfaces shown as tabs here for lack of room that the layout sets apart, by key: the app keeps them apart. */
  readonly folded: readonly string[];
}

const NONE: readonly never[] = [];

/** What a conversation is shown from, whether or not anything answers it yet. */
type ShownChat = Pick<ChatRunner<SurfaceRuntime>, "getState" | "subscribe" | "placedAs">;

const OPENING_TEXT = "You can ask once the map is ready.";

function AppConversation({ shown, runner, connection, review, onAsked, onShow }: Pick<MapAppProps, "connection" | "review" | "onAsked"> & {
  shown: ShownChat;
  /** What answers it; none while its map is not open. */
  runner: ChatRunner<SurfaceRuntime> | undefined;
  onShow: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [attachment, setAttachment] = useState<{ runner: typeof runner; quote: AnswerQuote }>();
  const selected = attachment && attachment.runner === runner ? attachment.quote : undefined;
  const { busy, opening } = useSyncExternalStore(shown.subscribe, shown.getState);
  const asked = useSyncExternalStore(shown.subscribe, () => shown.getState().entries.some((entry) => entry.kind === "user"));
  const reportAsked = useRef(onAsked);
  reportAsked.current = onAsked;
  useEffect(() => { if (asked) reportAsked.current?.(); }, [asked]);
  const drawn = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (opening ? holdButtons(drawn.current!) : undefined), [opening]);
  const source = useMemo(() => ({ getState: shown.getState, subscribe: shown.subscribe, ask: async (text: string) => { await runner?.ask(text); } }), [shown, runner]);
  const select = (quote?: AnswerQuote) => { setAttachment(quote && { runner, quote }); input.current?.focus(); };
  return (<div ref={drawn} className="map-app-conversation">
    <ChatView
      source={source}
      ready={connection.ready}
      emptyText="Ask about this map's data."
      composerLabel="Ask about this map"
      openingText={OPENING_TEXT}
      renderSurface={renderSurface}
      renderConditions={renderConditions}
      renderElsewhere={(surface) => {
        // Placed in the workspace, the answer is there alone: the chat keeps its words and says so, replaced or closed,
        // and shows the panel on its key, folded in a dock or a launcher as it may be, or opens it again once closed.
        const placed = shown.placedAs(surface.id);
        return placed ? <button type="button" className="chat-placed" disabled={!!opening} title={`Show ${placed.title}`} onClick={() => { void runner?.show(placed.key); onShow(); }}>
          Placed beside the map: <strong>{placed.title}</strong>
        </button> : null;
      }}
      composerTools={<ModelPicker connection={connection} />}
      inputRef={input}
      composerContext={selected && <MessageReference label="Replying to" message={selected} onRemove={() => select()} />}
      onSend={text => { void runner?.ask(text, selected); setAttachment(undefined); }}
      turnActions={({ quote, example }) => ({
        answer: quote && <ReferenceButton to="reply" disabled={busy} onClick={() => select(quote)} />,
        exchange: review && runner && example && <ReferenceButton to="builder" disabled={review.disabled || busy} onClick={() => review.select(example, runner.startOf(example))} />,
      })}
    />
  </div>);
}

export interface MapAppProps {
  /** Optional authoring controls, separate from replying within the app conversation. */
  readonly review?: {
    /** An answer referenced, with what a surface made from it starts from. */
    readonly select: (answer: AnswerExample, start?: SurfaceStart) => void;
    readonly disabled: boolean;
  };
  /** A binding alone shows the browsable map. An app adds its conversation to the same view. */
  readonly source: MapAppDefinition | WebMapBinding;
  readonly connection: ModelConnection;
  /** Called with the loaded map, e.g. for the builder to read its layers. */
  readonly onOpened?: (map: OpenedMap) => void;
  /** Called once the conversation holds something its user asked, its answer still on its way or not. */
  readonly onAsked?: (() => void) | undefined;
  /** The builder must not keep saying Loading, or use a map that failed. */
  readonly onLoadState?: (phase: MapState["phase"]) => void;
  /**
   * Whether the chat is open as each run starts: in a workspace (the default), and in the builder as Live is entered.
   * The user opens and closes it either way; closed, it keeps its conversation, and a button that asks opens it.
   */
  readonly chatOpen?: boolean;
  /**
   * The app's own page, for someone who may never have seen it made: with panels to open with it starts on them, the
   * chat folded to a row that says they may ask (`AskRow`), which says too what fails while the chat is folded.
   */
  readonly own?: boolean;
  /**
   * The builder's Design view, instead of the conversation: the app's surfaces set out as it opens them, for the
   * author to arrange; what their hand arranges is the app's layout, told each time it changes. The workspace takes
   * the whole width, as near the app's own as the page allows, since a layout is kept in shares; how its surfaces are
   * set out is told to the builder (`onStatus`), which shows it beside its conversation.
   */
  readonly design?: {
    readonly onArranged: (layout: LayoutNode | undefined) => void;
    readonly onStatus?: (status: DesignStatus) => void;
    /** A surface to bring into view, as a tab, an edge pane or a controller shows one; a new `seq` shows it again. */
    readonly show?: { readonly key: string; readonly seq: number } | undefined;
  };
  /**
   * The workspace may be saved: told how each time its conversation starts on its map, null while none runs. `opening`:
   * the saved workspace it starts as.
   */
  readonly keeping?: { readonly opening?: SavedWorkspaceOpening; readonly onStarted: (workspace: SavedWorkspace | null) => void } | undefined;
  /** The builder's preview: a new number is a new run of the app, from the app as it is then. */
  readonly run?: number;
}

/** A panel draws its answer whole: an action card's action sits under its body. */
export const renderPanel = (view: SurfaceRuntime) => renderSurface(view, (body, action) => <>{body}{action}</>);

/** The Host's own catalog for what it draws in fixed Express, whatever the app's catalogs. */
let hostCatalog: ReturnType<typeof pageCatalog> | undefined;

/**
 * What an answer's queries counted (`conditions.ts`), folded under its heading until its user opens it: fixed Express,
 * drawn on its own surface, the lines put in as its data. An answer in the chat never changes, so neither do they.
 */
function ConditionsView({ block, of }: { readonly block: ConditionsBlock; readonly of: string }) {
  const surfaceId = `${of}-counted`;
  const view = useMemo(() => {
    hostCatalog ??= pageCatalog();
    const surface = createAnswerSurface(hostCatalog.drawn, { onAction: () => undefined });
    surface.ingest(conditionsSurface(createSendUi(hostCatalog.catalog.catalog), surfaceId, block));
    return surface;
  }, [surfaceId]);
  useEffect(() => () => view.dispose(), [view]);
  return (
    <details className="answer-conditions" data-conditions={block.heading}>
      <summary>{block.heading}</summary>
      {renderSurface(view, (body) => body)}
    </details>
  );
}

const renderConditions = (block: ConditionsBlock, of: string) => <ConditionsView key={of} block={block} of={of} />;

const CLEAR_ICON = <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>;
/** Marks named before the rest are counted. */
const MARKS_NAMED = 3;

/**
 * What this conversation left on the map, in the Host's words, in one small box at its bottom right, out of the way of
 * what the map shows: the filters it set on the map's layers, the features it marked and the sets it showed apart, a line
 * each, cut to its width with the whole on hover. Each is cleared with a click that runs the map's own action, with no
 * model; the next turn reads it from the map's state. The web map's own expressions are its layers' scope, never shown here.
 * A launcher on that corner stands above it (`--map-held-height`).
 */
function MapHeld({ session }: { readonly session: MapSession }) {
  const [filters, setFilters] = useState(() => session.filters());
  const [marks, setMarks] = useState(() => session.marks());
  const [shown, setShown] = useState(() => session.shown());
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setFilters(session.filters());
    return session.port.onFilterChange(() => setFilters(session.filters()));
  }, [session]);
  useEffect(() => {
    const read = () => { setMarks(session.marks()); setShown(session.shown()); };
    read();
    return session.onMarksChange(read);
  }, [session]);
  const held = filters.length > 0 || marks.length > 0 || shown.length > 0;
  useEffect(() => {
    const element = box.current;
    const map = element?.closest<HTMLElement>(".workspace-map");
    if (!element || !map) return;
    const observer = new ResizeObserver(() => map.style.setProperty("--map-held-height", `${element.offsetHeight}px`));
    observer.observe(element);
    return () => { observer.disconnect(); map.style.removeProperty("--map-held-height"); };
  }, [held]);
  if (!held) return null;
  const named = marks.slice(0, MARKS_NAMED).map((mark) => `“${mark.name}”`).join(", ") + (marks.length > MARKS_NAMED ? ` and ${marks.length - MARKS_NAMED} more` : "");
  return <div ref={box} className="map-held">
    {filters.length > 0 && <div className="map-held-group" role="group" aria-label="Map filters">
      <span className="map-held-label">Filtered</span>
      <span className="map-held-items">
        {filters.map(({ layerId, title, words }) => <span key={layerId} className="map-held-item" title={`“${title}”: ${words}`}>
          <span className="map-held-words">“{title}”: {words}</span>
          <button type="button" className="map-held-clear" aria-label={`Clear the filter on “${title}”`}
            onClick={() => void session.act("clearLayerFilter", { layer: layerId })}>{CLEAR_ICON}</button>
        </span>)}
      </span>
    </div>}
    {marks.length > 0 && <div className="map-held-group" role="group" aria-label="Map marks">
      <span className="map-held-label">Marked</span>
      <span className="map-held-items">
        <span className="map-held-item" title={marks.map((mark) => mark.name).join(", ")}>
          <span className="map-held-words">{named}</span>
          <button type="button" className="map-held-clear" aria-label="Take every mark off the map"
            onClick={() => void session.act("markFeatures", { how: "clear" })}>{CLEAR_ICON}</button>
        </span>
      </span>
    </div>}
    {shown.length > 0 && <div className="map-held-group" role="group" aria-label="Shown apart">
      <span className="map-held-label">Shown</span>
      <span className="map-held-items">
        {shown.map(({ handle, title, words, count, color }) => <span key={handle} className="map-held-item" title={`${words}: ${count} of “${title}”`}>
          <span className="map-held-swatch" style={{ background: color }} aria-hidden="true" />
          <span className="map-held-words">{words}</span>
          <button type="button" className="map-held-clear" aria-label={`Take “${words}” off the map`}
            onClick={() => void session.act("showOnMap", { how: "remove", [handle.includes("/") ? "ref" : "result"]: handle })}>{CLEAR_ICON}</button>
        </span>)}
      </span>
    </div>}
  </div>;
}

const NEVER = () => () => undefined;
const NOTHING_SAID: ReturnType<ShownChat["getState"]> = { entries: [], busy: true };

/**
 * In place of an app's folded chat, under its masthead and over nothing: until something is asked, that its user may,
 * with the app's starters; and what did not work since they last saw the chat, which alone would say it.
 */
function AskRow({ runner, starters, ready, asked, seen, chatId, onOpen, onStarter }: {
  readonly runner: ChatRunner<SurfaceRuntime> | undefined;
  readonly starters: readonly string[];
  readonly ready: boolean;
  readonly asked: boolean;
  /** The last entry shown before the chat was folded. */
  readonly seen: ChatEntry<SurfaceRuntime> | undefined;
  readonly chatId: string;
  onOpen(): void;
  onStarter(text: string): void;
}) {
  const { entries, busy } = useSyncExternalStore(runner?.subscribe ?? NEVER, runner?.getState ?? (() => NOTHING_SAID));
  const failed = entries.slice(seen ? entries.lastIndexOf(seen) + 1 : 0).flatMap((entry) => ((entry.kind === "note" || entry.kind === "error") && entry.failed ? [entry.failed] : []));
  if (asked && failed.length === 0) return null;
  return (
    <div className="map-app-ask a2ui-light">
      {!asked && <div className="map-app-ask-row" role="group" aria-label="Ask">
        <button type="button" className="primary-button" aria-expanded={false} aria-controls={chatId} onClick={onOpen}>Ask about this map</button>
        {starters.length > 0 && <div className="map-app-ask-starters">
          {starters.map((text) => <button key={text} type="button" className="secondary-button" disabled={!ready || busy} onClick={() => onStarter(text)}>{text}</button>)}
        </div>}
      </div>}
      {failed.length > 0 && <div role="alert">
        <button type="button" className="map-app-failed" title={`${failed.join("\n")}\nOpen the conversation`} onClick={onOpen}>
          <span>{failed.at(-1)}</span><strong>{failed.length > 1 ? `${failed.length - 1} more` : "Details"}</strong>
        </button>
      </div>}
    </div>
  );
}

/** The app itself: its map, and the conversation beside it. The builder previews exactly this. */
export function MapApp({ source, connection, onOpened, onAsked, onLoadState, review, chatOpen = true, own = false, design, keeping, run = 0 }: MapAppProps) {
  const definition = "map" in source ? source : null;
  const { container, state, retry } = useWebMap("map" in source ? source.map : source, connection, keeping?.opening?.state.view);
  const opened = state.phase === "ready" ? state.opened : null;
  const latest = useRef({ definition, connection, keeping });
  latest.current = { definition, connection, keeping };
  // As the page opens: saved since, the workspace is the one already here. One with nothing said waits for its map.
  const [earlier] = useState(() => (definition && !design && keeping?.opening?.conversation.entries.length ? earlierChat(definition, keeping.opening) : null));
  const talks = !!definition && !design;
  const startsOpen = own ? layoutKeys(definition?.layout).length === 0 : chatOpen;
  const [shown, setShown] = useState(startsOpen);
  /** What the chat's last entry was as it was folded: what fails after is said while it is. */
  const [seen, setSeen] = useState<ChatEntry<SurfaceRuntime>>();
  /** Its user opened or folded it in this run: from then on only what asks opens it. */
  const byHand = useRef(false);
  const openChat = () => { byHand.current = true; setShown(true); };
  // A Design view's surfaces are compiled by the app's catalogs: others are another Design view.
  const name = !definition ? "map" : design ? `design:${(definition.catalogs ?? []).join(",")}` : `run:${run}`;
  const stage = useStage<SurfaceRuntime, PageRun>(opened, name, !!definition && !design, (workspace) => {
    const { definition: app, keeping: keeps } = latest.current;
    return opened && app ? startRun(opened, workspace, app, () => latest.current.connection, !!design, !!review, openChat, keeps, earlier) : null;
  });
  const { workspace } = stage;
  useEffect(() => () => earlier?.taken.dispose(), [earlier]);
  const saved = stage.run?.kind === "chat" ? stage.run.runner.savedWorkspace ?? null : null;
  useEffect(() => {
    latest.current.keeping?.onStarted(saved);
    return () => latest.current.keeping?.onStarted(null);
  }, [saved]);
  // Written again as the builder writes: what is open and unchanged stays.
  const view = stage.run?.kind === "design" ? stage.run.view : null;
  const surfaces = JSON.stringify(definition?.surfaces ?? []), layout = JSON.stringify(definition?.layout ?? null);
  useEffect(() => {
    if (view) void view.show({ surfaces: JSON.parse(surfaces) as SavedSurface[], ...(layout !== "null" ? { layout: JSON.parse(layout) as LayoutNode } : {}) });
  }, [view, surfaces, layout]);
  // Shown once its panel is open: the Design view may still be setting the surfaces out.
  const showing = design?.show;
  const pendingShow = useRef<string | undefined>(undefined);
  useEffect(() => {
    const tryShow = () => {
      const key = pendingShow.current;
      if (!key || !workspace.getState().panels.some((panel) => panel.key === key)) return;
      pendingShow.current = undefined;
      workspace.show(key);
    };
    pendingShow.current = showing?.key;
    tryShow();
    return workspace.subscribe(tryShow);
  }, [workspace, showing?.key, showing?.seq]);
  const reportOpened = useRef(onOpened);
  reportOpened.current = onOpened;
  const reportLoadState = useRef(onLoadState);
  reportLoadState.current = onLoadState;
  useEffect(() => {
    reportLoadState.current?.(state.phase);
    if (opened) reportOpened.current?.(opened);
  }, [opened, state.phase]);
  // Each run opens as it is told to.
  useEffect(() => { byHand.current = false; setSeen(undefined); setShown(startsOpen); }, [talks, run, startsOpen]);
  const runner = stage.run?.kind === "chat" ? stage.run.runner : undefined;
  const asked = useSyncExternalStore(runner?.subscribe ?? NEVER, () => runner?.getState().entries.some(({ kind }) => kind === "user") ?? false);
  const foldChat = () => { byHand.current = true; setSeen(runner?.getState().entries.at(-1)); setShown(false); };
  // With no panel to start on, the app's chat is what there is, unless its user has already said.
  useEffect(() => {
    if (!own) return;
    let current = true;
    const instead = () => { if (current && !byHand.current) setShown(true); };
    if (stage.state === "failed") instead();
    void runner?.noneOpened().then((none) => { if (none) instead(); });
    return () => { current = false; };
  }, [own, runner, stage.state]);
  const collapsed = !talks || !shown;
  const chatId = useId();
  const chat = useRef<HTMLElement>(null);
  // A drawer over the workspace, as the chat is on a narrow page (`styles.css`), gives way to the panel it shows.
  const showPanel = () => {
    if (chat.current && getComputedStyle(chat.current).position === "absolute") foldChat();
  };
  /** Opened to be typed in: its box has the focus. */
  const typing = useRef(false);
  useEffect(() => {
    if (shown && typing.current) chat.current?.querySelector<HTMLInputElement>(".chat-composer input")?.focus();
    typing.current = false;
  }, [shown]);
  const designed = useDesign(stage);
  const reportStatus = useRef(design?.onStatus);
  reportStatus.current = design?.onStatus;
  const designError = stage.state === "failed" ? stage.error : undefined;
  // A string, so a workspace change that folds nothing anew renders nothing here.
  const folded = useSyncExternalStore(workspace.subscribe, () => {
    if (!design) return "";
    const { layout, drawn } = workspace.getState();
    return foldedKeys(layout, drawn).join("\n");
  });
  useEffect(() => {
    reportStatus.current?.({
      busy: designed.busy, failed: designed.failed, onDemand: designed.onDemand, ...(designError ? { error: designError } : {}),
      folded: folded ? folded.split("\n") : [],
    });
  }, [designed.busy, designed.failed, designed.onDemand, designError, folded]);

  return (
    <div className={["map-app-body", collapsed && "is-chat-collapsed", design && "is-design"].filter(Boolean).join(" ")}>
      {own && talks && !shown && <AskRow runner={runner} starters={definition.starters ?? []} ready={connection.ready} asked={asked} seen={seen} chatId={chatId}
        onOpen={() => { typing.current = true; openChat(); }} onStarter={(text) => { openChat(); void runner?.ask(text); }} />}
      <WorkspaceView workspace={workspace} renderPanel={renderPanel} arranged={definition && design && view ? {
        layout: definition.layout,
        isSurface: (key) => definition.surfaces?.some((surface) => surface.key === key) ?? false,
        onChange: (arranged) => { view.arranged(arranged); design.onArranged(arranged); },
      } : undefined} map={<div className="map-app-map">
        <div ref={container} className="map-app-view" data-testid="map" />
        {stage.run?.kind === "chat" && <MapHeld session={stage.run.session} />}
        {state.phase === "loading" && <p className="map-app-status">Loading the map…</p>}
        {state.phase === "failed" && (
          <p className="map-app-status dialogue-error" role="alert">
            The map did not load: {state.error} <button type="button" className="secondary-button" onClick={retry}>Retry</button>
          </p>
        )}
      </div>} />
      {/* Closed, a tab on the app's right edge opens it again, clear of the map's own controls. */}
      {talks && !shown && (!own || asked) && (
        <button type="button" className="map-app-chat-open a2ui-light" aria-expanded={false} aria-controls={chatId} aria-label="Open the conversation" title="Open the conversation" onClick={openChat}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" /></svg>
          <span>Conversation</span>
        </button>
      )}
      {/* Hidden rather than unmounted, so a conversation survives being put away. */}
      <aside ref={chat} id={chatId} className="map-app-chat" aria-label="Conversation" hidden={collapsed}>
        {talks && <div className="map-app-chat-head a2ui-light">
          <span>Conversation</span>
          <button type="button" className="shell-icon-button" aria-expanded={true} aria-controls={chatId} aria-label="Close the conversation" title="Close the conversation" onClick={foldChat}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </div>}
        {talks && (opened || earlier
          ? <ChatPanel earlier={earlier} review={review} stage={stage} connection={connection} onAsked={onAsked} onShow={showPanel} />
          : <p className="chat-note">The conversation starts once the map has loaded.</p>)}
      </aside>
    </div>
  );
}

export interface AppPageProps {
  readonly definition: MapAppDefinition;
  readonly connection: ModelConnection;
  /** What the masthead draws for the title, where it does more than say it: a workspace's is renamed, and changes its map. The mark then stands without the product's name. */
  readonly heading?: (title: string) => ReactNode;
  /** What is done to the page, at the masthead's end, before the account: a workspace's Save. */
  readonly actions?: (title: string) => ReactNode;
  readonly onAsked?: () => void;
  /** For a workspace; without it, this is an app's own page. */
  readonly keeping?: MapAppProps["keeping"];
  /** Said under the masthead, above the map. */
  readonly notice?: ReactNode;
}

export function AppPage({ definition, connection, heading, actions, onAsked, keeping, notice }: AppPageProps) {
  const [mapTitle, setMapTitle] = useState<string | null>(null);
  const title = definition.title ?? mapTitle ?? definition.map.itemId;
  const mismatch = portalMismatch(definition.map.portal, connection.portal);
  if (mismatch) return <OtherPortalPage reason={mismatch} connection={connection} />;

  return (
    <main className="map-app">
      <header className="map-app-head">
        <a className="wordmark" href={addressOf("/")} onClick={followLink}><BrandMark /><span className={heading ? "visually-hidden" : undefined}>Agentic Experience</span></a>
        {heading ? heading(title) : <span className="stage-label">{title}</span>}
        {actions && <span className="masthead-actions">{actions(title)}</span>}
        {connection.ready && <ConnectionBadge connection={connection} />}
      </header>
      {notice}
      <MapApp source={definition} connection={connection} onOpened={(map) => setMapTitle(map.title)} onAsked={onAsked} keeping={keeping} own={!keeping} />
    </main>
  );
}

/** A page that could not open an app, saying why. */
export function NoAppPage({ heading, children, back = { to: "/apps", label: "All apps" } }: {
  readonly heading: string; readonly children: ReactNode; readonly back?: { readonly to: string; readonly label: string };
}) {
  return (
    <main className="map-app">
      <section className="map-app-empty">
        <h1>{heading}</h1>
        {children}
        <p><a href={addressOf(back.to)} onClick={followLink}>{back.label}</a></p>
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
