/**
 * A conversation about a map, turn by turn, with no React in it.
 *
 * Each answer that draws gets its own surface, kept in the transcript: a chat
 * scrolls back, and an answer from three turns ago must still show what it
 * showed. So every turn has its own surface id and its own data model, holding
 * that turn's results and any earlier one its surface binds, and a button on an old
 * answer still works — a map action carries everything it needs in its
 * context, and `ask` is a new message.
 *
 * The Host's data and the components that bind it arrive as one message: the
 * model's `createSurface`, with the results it binds put in as its data model,
 * so a surface is never briefly an empty shape.
 *
 * A click on a map action runs here and goes nowhere near the model. It was
 * already decided — the user pressed "zoom to this one" — and a model round
 * trip would only make a map that responds in seconds instead of at once.
 *
 * An answer may also be set out in the workspace (`ui/workspace.ts`): where the
 * model asked for a panel and the page has room, or where the user pins it. The
 * panel gets a surface of its own, given the same messages; the page shows the
 * answer in one place at a time, and the chat's surface is what it was answered with.
 * A panel placed with `refreshOn` asks its results again whenever their
 * layer's filter changes or the view comes to rest, whoever moved it; the
 * chat's answer keeps what it showed. A panel's tables mark the rows whose
 * features are selected — by a row or a button, or clicked on the map; a
 * query's highlight shows an answer, and selects nothing; its filter controls
 * mark the option the layer's filter is set to.
 *
 * An app opens with the widgets its layout names (`app-agent/widgets.ts`):
 * made again here from their queries as the conversation starts, with no
 * model, set out together as the layout says, and then the conversation's
 * like any other panel. Any of its widgets opens again the same way when
 * the user asks for it (`openWidget`). Each turn is told the widgets, and
 * the model may open one by key; an answer it draws and sets out on a
 * widget's key is what that widget shows for the rest of the conversation,
 * the Widgets menu included, until the widget itself is opened there again.
 * Written again before anyone asks — the builder's preview, as the author
 * drafts — the widgets are revised in place (`revise`): what is open and
 * unchanged stays, and only the rest is made. A widget's Choice, clicked, makes
 * it again within the row chosen, or all of them, with no model.
 */

import type { AgentToRendererMessage, SendUi } from "@agentic-workspace/a2ui/express.js";
import { filterApi } from "@agentic-workspace/a2ui/filter.js";
import { boundPath, tableApi } from "@agentic-workspace/a2ui/table.js";
import { componentsOf, eventNames } from "@agentic-workspace/a2ui/tree.js";
import { askedText, createTranscript, turnHooks, type AnswerQuote, type ChatEntry, type ChatSource, type TurnHooks } from "@agentic-workspace/chat/transcript.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { LayoutNode, Widget } from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys } from "@agentic-workspace/definition/layout.js";
import type { SchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { NO_FILTER, resultDataModel, resultPath } from "@agentic-workspace/map/results.js";
import { isMapAction, type MapSession } from "@agentic-workspace/map/session.js";
import type { OpeningSurface } from "../ui/opening.js";
import { describeWorkspace, type RefreshOn, type Workspace, type WorkspacePanel } from "../ui/workspace.js";
import type { MapAgent } from "@agentic-workspace/app-agent/map-agent.js";
import { TurnError } from "@agentic-workspace/app-agent/turn-error.js";
import { boundResults, withResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { CHOOSE_ACTION, chosenOf, openWidget, type Chosen } from "@agentic-workspace/app-agent/widgets.js";

/** The renderer's runtime, as far as a turn needs it. Structural, so a headless one satisfies it. */
export interface TurnSurface {
  ingest(messages: readonly AgentToRendererMessage[]): void;
  dispose(): void;
}

export interface ChatRunnerOptions<S extends TurnSurface> {
  readonly session: MapSession;
  readonly schema: SchemaIndex;
  readonly captureExamples?: boolean;
  /** A fresh surface runtime for one answer. */
  createSurface(): S;
  /** Built once, the first time a turn has a connection; it may load the model's code then. */
  createAgent(connection: ConnectionSettings, hooks: TurnHooks): MapAgent | Promise<MapAgent>;
  readConnection(): ConnectionSettings | null;
  /** What the app shows before anyone asks (`opening.ts`), as the first answer. */
  readonly opening?: OpeningSurface;
  /** Where answers may be set out beside the map. */
  readonly workspace?: Workspace<S>;
  /** Whether the page has room for the workspace now; asked each turn and each pin. */
  canPlace?(): boolean;
  /** The app's widgets, where the ones it opens with go (`layout`), and what their surfaces are compiled and checked by, as a turn's are. */
  readonly widgets?: { readonly widgets: readonly Widget[]; readonly layout?: LayoutNode; readonly sendUi: SendUi };
}

export interface ChatRunner<S extends TurnSurface = TurnSurface> extends ChatSource<S> {
  ask(text: string, replyTo?: AnswerQuote): Promise<void>;
  /** Something the page saw that belongs in the transcript, such as a render error. */
  report(entry: ChatEntry<S> & { readonly kind: "note" | "error" }): void;
  /** A button in a generated surface: `surfaceId` is the surface it was clicked on, when known. */
  click(name: string, context: Record<string, unknown>, surfaceId?: string): Promise<void>;
  /**
   * Sets an answer out in the workspace, under the key it was placed on or its
   * own id, or brings its panel forward when the panel still shows it.
   */
  pin(surfaceId: string): void;
  /** Whether an answer may be set out: it binds a result, as one the model places must. */
  canPin(surfaceId: string): boolean;
  /** Opens one of the app's widgets again, made with no model, as the Host places a panel; not while a turn runs. */
  openWidget(key: string): Promise<void>;
  /**
   * The app's widgets written again, as the conversation a new one would be: the ones its layout opens set out,
   * those already open and unchanged left as they are, the rest made. False, changing nothing, once anything was
   * asked or filtered, or with no room to set them out: then only a new conversation is.
   */
  revise(next: { readonly widgets: readonly Widget[]; readonly layout?: LayoutNode }): Promise<boolean>;
}

export function createChatRunner<S extends TurnSurface>(options: ChatRunnerOptions<S>): ChatRunner<S> {
  const { session, schema } = options;
  const transcript = createTranscript<S>();
  const { append } = transcript;
  // Result ids restart at r1 in every session. Only this runner can resolve its own answers.
  const references = new WeakMap<AnswerQuote, readonly string[]>();
  let agent: { readonly model: string; readonly agent: Promise<MapAgent> } | undefined;
  let turns = 0;
  let openingView: S | undefined;
  /** What each answer's surface was given, so it can be drawn again in a panel. */
  const answers = new Map<string, {
    readonly messages: readonly AgentToRendererMessage[]; readonly title: string; readonly shows: readonly string[]; readonly key: string;
    readonly refreshOn?: readonly RefreshOn[];
    /** The Express it was accepted from: with `shows`, how it was made. */
    readonly ui?: string;
    /** The app's widget it was opened from. */
    readonly widget?: string;
  }>();
  /** Widgets of the layout that did not open, as each turn is told. */
  let widgetsFailed: readonly { readonly key: string; readonly title: string; readonly reason: string }[] = [];
  /**
   * The answer an app's widget shows in this conversation instead of its own, by key: the last drawn by a turn and set out
   * on that key, until the widget itself is opened there again. Never kept with the app.
   */
  const variants = new Map<string, string>();
  /** What each widget's Choice chose in this conversation, by key: the widget is made within it. Never kept with the app. */
  const choices = new Map<string, Chosen>();
  /** The app's widgets as they are now (`revise`). */
  let widgets = options.widgets;
  const widgetOf = (key: string) => widgets?.widgets.find((widget) => widget.key === key);
  const { workspace } = options;
  const canPlace = () => !!workspace && (options.canPlace?.() ?? true);

  /** What the Host says on a panel asked again on filters: the filter its results are under, per layer; nothing while there is none. */
  function filterNote(shows: readonly string[]): string {
    const results = shows.flatMap((id) => session.results.get(id) ?? []).filter((result) => result.layerFilter !== undefined && result.layerFilter !== NO_FILTER);
    return [...new Map(results.map((result) => [result.layerId, result])).values()].map((result) => {
      const title = session.port.layers.find((layer) => layer.id === result.layerId)?.title ?? result.layerId;
      return `Map filter on "${title}": ${result.layerFilter}`;
    }).join(" · ");
  }

  /**
   * The tables and filter controls of an answer that show a result's rows, by the
   * index of the result among those it binds: each marks the rows the map has
   * chosen (`MapSession.chosenRows`).
   */
  function selectable(messages: readonly AgentToRendererMessage[], shows: readonly string[]) {
    return componentsOf(messages).flatMap((component) => {
      const property = component.component === tableApi.name ? "rows" : component.component === filterApi.name ? "options" : undefined;
      const path = property && boundPath(component, property);
      const index = path ? shows.findIndex((id) => path === resultPath(id, "rows")) : -1;
      return index >= 0 ? [{ component, index }] : [];
    });
  }

  /** Marks in a panel's tables and filter controls the rows the map has chosen now. */
  function markSelection(key: string): void {
    const panel = workspace?.getState().panels.find((each) => each.key === key);
    const answer = panel && answers.get(panel.from);
    if (!panel || !answer) return;
    const indices = [...new Set(selectable(answer.messages, answer.shows).map((table) => table.index))];
    panel.view.ingest(indices.flatMap((index) => {
      const layerId = session.results.get(panel.shows[index]!)?.layerId;
      const at = (part: string, value: unknown) => ({ version: "1.0" as const, updateDataModel: { surfaceId: panel.from, path: resultPath(answer.shows[index]!, part), value } });
      return [at("selected", session.chosenRows(panel.shows[index]!)), at("unfiltered", layerId !== undefined && session.port.filterOf(layerId) === null)];
    }));
  }

  /** Per panel, the refresh running, and whether another was asked for meanwhile: one at a time, the latest wins. */
  const running = new Set<string>();
  const queued = new Set<string>();

  function refresh(key: string): void {
    if (running.has(key)) { queued.add(key); return; }
    running.add(key);
    void refreshPanel(key).finally(() => {
      running.delete(key);
      if (queued.delete(key)) refresh(key);
    });
  }

  /**
   * Asks again the results a panel shows that ran under another filter or view
   * than the map's now, each as a new result, and puts each where the surface
   * binds the one it replaces: the surface is the answer's, its data the map's.
   */
  async function refreshPanel(key: string): Promise<void> {
    const panel = workspace?.getState().panels.find((each) => each.key === key);
    const answer = panel && answers.get(panel.from);
    if (!workspace || !panel?.refreshes || !answer) return;
    const stale = panel.shows.flatMap((id, index) => {
      const result = session.results.get(id);
      return result && (result.layerFilter !== undefined || result.view) && !session.isCurrent(id) ? [index] : [];
    });
    if (stale.length === 0) return;
    const shows = [...panel.shows];
    const failed: string[] = [];
    for (const index of stale) {
      try {
        shows[index] = (await session.requery(shows[index]!)).id;
      } catch (error) {
        failed.push(`${shows[index]}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (workspace.getState().panels.find((each) => each.key === key)?.view !== panel.view) return;
    panel.view.ingest(stale.filter((index) => shows[index] !== panel.shows[index]).map((index) => ({
      version: "1.0",
      updateDataModel: { surfaceId: panel.from, path: resultPath(answer.shows[index]!), value: resultDataModel(session.results.get(shows[index]!)!) },
    })));
    workspace.refreshed(key, { shows, note: [filterNote(shows), ...(failed.length > 0 ? [`Not updated: ${failed.join("; ")}`] : [])].filter(Boolean).join(" · ") });
    markSelection(key);
  }

  function place(surfaceId: string): void {
    const panel = panelOf(surfaceId);
    if (!workspace || !panel) return;
    workspace.place(panel);
    if (widgetOf(panel.key)) {
      if (answers.get(surfaceId)!.widget === panel.key) variants.delete(panel.key);
      else variants.set(panel.key, surfaceId);
    }
    settle(panel);
  }

  /** An answer as a panel would show it, drawn afresh. */
  function panelOf(surfaceId: string): WorkspacePanel<S> | undefined {
    const answer = answers.get(surfaceId);
    if (!workspace || !answer) return undefined;
    const view = options.createSurface();
    // Its own copy: a renderer keeps the data model it is given, and a panel's may be asked again.
    const messages = structuredClone(answer.messages);
    // Its tables and filter controls show what the map has chosen, where the Host puts it.
    for (const { component, index } of selectable(messages, answer.shows)) {
      component["selected"] = { "@path": resultPath(answer.shows[index]!, "selected") };
      if (component.component === filterApi.name) component["unfiltered"] = { "@path": resultPath(answer.shows[index]!, "unfiltered") };
    }
    view.ingest(messages);
    const layers = [...new Set(answer.shows.flatMap((id) => session.results.get(id)?.layerId ?? []))];
    const refreshes = answer.refreshOn ? { on: answer.refreshOn, layers } : undefined;
    // A table is wide: it reads best under the map.
    const below = componentsOf(answer.messages).some((component) => component.component === tableApi.name);
    return {
      key: answer.key, title: answer.title, view, from: surfaceId, shows: answer.shows, ...(below ? { edge: "bottom" as const } : {}),
      ...(refreshes ? { refreshes, note: filterNote(answer.shows) } : {}),
    };
  }

  /** A panel just set out: its rows marked as the map has chosen, and brought up to the map if it changed meanwhile. */
  function settle(panel: WorkspacePanel<S>): void {
    markSelection(panel.key);
    if (panel.refreshes) refresh(panel.key);
  }

  // A layer's filter changed, or the view, whoever changed it: the panels asked again on it are.
  session.port.onFilterChange((layerId) => {
    for (const panel of workspace?.getState().panels ?? []) {
      markSelection(panel.key);
      if (panel.refreshes?.on.includes("filter") && panel.refreshes.layers.includes(layerId)) refresh(panel.key);
    }
  });
  session.port.onViewChange(() => {
    for (const panel of workspace?.getState().panels ?? []) {
      if (panel.refreshes?.on.includes("view")) refresh(panel.key);
    }
  });
  session.onHighlightChange(() => {
    for (const panel of workspace?.getState().panels ?? []) markSelection(panel.key);
  });
  if (options.opening) {
    const view = options.createSurface();
    openingView = view;
    view.ingest(options.opening.messages);
    // No text, so it is not a sentence the next turn carries.
    append({ kind: "assistant", text: "", surface: { id: options.opening.id, view } });
  }

  let widgetsOpened = 0;
  /** A widget made again as an answer, under the next widget surface; why not, when it no longer holds. */
  async function made(widget: Widget, sendUi: SendUi): Promise<{ readonly surfaceId: string } | { readonly reason: string }> {
    const surfaceId = `widget-${++widgetsOpened}`;
    try {
      const opened = await openWidget(widget, session, sendUi, surfaceId, undefined, choices.get(widget.key));
      const results = opened.shows.flatMap((id) => session.results.get(id) ?? []);
      answers.set(surfaceId, {
        messages: withResults(opened.messages, results), title: widget.title, key: widget.key, shows: opened.shows, ui: opened.ui, widget: widget.key,
        ...(widget.follows ? { refreshOn: widget.follows } : {}),
      });
      return { surfaceId };
    } catch (error) {
      return { reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Without room for a workspace, a widget is an answer in the chat. */
  function inChat(surfaceId: string): void {
    const view = options.createSurface();
    view.ingest(answers.get(surfaceId)!.messages);
    append({ kind: "assistant", text: "", surface: { id: surfaceId, view } });
  }

  /** The widgets the app opens with, made again before anyone asks and set out together as its layout says. */
  async function openLayout({ widgets, layout, sendUi }: NonNullable<ChatRunnerOptions<S>["widgets"]>): Promise<void> {
    transcript.setBusy(true);
    const failed: { key: string; title: string; reason: string }[] = [];
    try {
      const opened: string[] = [];
      for (const key of layoutKeys(layout)) {
        const widget = widgets.find((each) => each.key === key);
        if (!widget) continue;
        const outcome = await made(widget, sendUi);
        if ("reason" in outcome) failed.push({ key, title: widget.title, reason: outcome.reason });
        else opened.push(outcome.surfaceId);
      }
      if (workspace && layout && canPlace()) {
        const panels = opened.flatMap((surfaceId) => panelOf(surfaceId) ?? []);
        workspace.open(panels, layout);
        panels.forEach(settle);
      } else {
        opened.forEach(inChat);
      }
      for (const { title, reason } of failed) append({ kind: "note", text: `The widget "${title}" did not open: ${reason}` });
    } finally {
      widgetsFailed = failed;
      transcript.setBusy(false);
    }
  }
  /** What a turn waits for: the widgets the conversation opened with, and any revision since. */
  let started = options.widgets && layoutKeys(options.widgets.layout).length > 0 ? openLayout(options.widgets) : Promise.resolve();

  async function reviseWidgets(next: Parameters<ChatRunner<S>["revise"]>[0]): Promise<boolean> {
    const state = transcript.getState();
    if (!widgets || !workspace || !canPlace() || state.busy || state.entries.some((entry) => entry.kind === "user")
      || session.port.layers.some((layer) => session.port.filterOf(layer.id) !== null)) return false;
    const before = widgets.widgets;
    widgets = { sendUi: widgets.sendUi, widgets: next.widgets, ...(next.layout ? { layout: next.layout } : {}) };
    const keys = layoutKeys(next.layout);
    const unchanged = (key: string) => {
      const was = before.find((widget) => widget.key === key), now = widgetOf(key);
      return !!was && !!now && JSON.stringify(was) === JSON.stringify(now);
    };
    const kept = workspace.getState().panels.filter((panel) => keys.includes(panel.key) && unchanged(panel.key)).map((panel) => panel.key);
    // One that did not open, unchanged, would not open now either.
    const stillFailed = widgetsFailed.filter(({ key }) => keys.includes(key) && unchanged(key));
    const making = keys.flatMap((key) => {
      const widget = widgetOf(key);
      return widget && !kept.includes(key) && !stillFailed.some((each) => each.key === key) ? [widget] : [];
    });
    for (const widget of making) choices.delete(widget.key);
    transcript.setBusy(true);
    const failed = [...stillFailed];
    try {
      const opened: string[] = [];
      for (const widget of making) {
        const outcome = await made(widget, widgets.sendUi);
        if ("reason" in outcome) failed.push({ key: widget.key, title: widget.title, reason: outcome.reason });
        else opened.push(outcome.surfaceId);
      }
      const panels = opened.flatMap((surfaceId) => panelOf(surfaceId) ?? []);
      workspace.drop(workspace.getState().panels.filter((panel) => !kept.includes(panel.key) && !panels.some((each) => each.key === panel.key)).map((panel) => panel.key));
      if (panels.length > 0 && next.layout) {
        workspace.open(panels, next.layout);
        panels.forEach(settle);
      }
      for (const { title, reason } of failed.slice(stillFailed.length)) append({ kind: "note", text: `The widget "${title}" did not open: ${reason}` });
    } finally {
      widgetsFailed = failed;
      transcript.setBusy(false);
    }
    return true;
  }

  /** The agent for the model chosen now: a conversation carries sentences, not an agent's state, so a switch loses nothing. */
  function agentFor(connection: ConnectionSettings): Promise<MapAgent> {
    if (agent?.model !== connection.model) {
      const built = Promise.resolve().then(() => options.createAgent(connection, turnHooks(transcript)));
      // One that failed to load is tried again next turn.
      built.catch(() => { if (agent?.agent === built) agent = undefined; });
      agent = { model: connection.model, agent: built };
    }
    return agent.agent;
  }

  async function ask(text: string, replyTo?: AnswerQuote): Promise<void> {
    await started;
    if (transcript.getState().busy) return;
    const targets = replyTo && references.get(replyTo);
    if (replyTo && !targets) {
      append({ kind: "error", text: "That answer belongs to another conversation. Choose an answer from this one." });
      return;
    }
    const connection = options.readConnection();
    const history = transcript.dialogue();
    if (openingView && options.opening) {
      openingView.ingest(options.opening.afterFirstQuestion);
      openingView = undefined;
    }
    append({ kind: "user", text, ...(replyTo ? { replyTo } : {}) });
    if (!connection) {
      append({ kind: "error", text: "There is no model connection. Sign in to talk to this map." });
      return;
    }
    turns += 1;
    const surfaceId = `turn-${turns}`;
    transcript.setBusy(true);
    const start = transcript.getState().entries.length;
    try {
      const [schemaText, mapState] = await Promise.all([
        schema.describe(replyTo ? replyTo.question + "\n" + text : text), session.describeState(targets),
      ]);
      const told = workspace && canPlace() ? describeWorkspace(workspace.getState()) : undefined;
      const notes = Object.fromEntries([
        // Until it opens after all.
        ...widgetsFailed.filter(({ key }) => ![...answers.values()].some((answer) => answer.widget === key))
          .map(({ key, reason }) => [key, `it did not open with the app: ${reason}`]),
        ...[...variants].map(([key, from]) => [key, `in this conversation it shows one you drew: ${JSON.stringify(answers.get(from)!.title)}`]),
      ]);
      const outcome = await (await agentFor(connection)).generate({
        userText: text, history, schema: schemaText, mapState, surfaceId, ...(told !== undefined ? { workspace: told } : {}),
        ...(replyTo && targets ? { reply: { quote: replyTo, targets } } : {}),
        ...(widgets?.widgets.length ? { widgets: { have: widgets.widgets, notes } } : {}),
      });
      let surface: { id: string; view: S } | undefined;
      // The page may have narrowed while the turn ran.
      const placed = outcome.place && canPlace() ? outcome.place : undefined;
      const opened = outcome.opened !== undefined ? widgetOf(outcome.opened) : undefined;
      // Opened by the model, it was made over all of its options.
      if (opened) choices.delete(opened.key);
      if (outcome.surface.length > 0) {
        const messages = withResults(outcome.surface, outcome.results);
        const view = options.createSurface();
        view.ingest(messages);
        surface = { id: surfaceId, view };
        // A widget opened in the chat is still that widget: set out later, it goes under its key.
        const refreshOn = placed ? placed.refreshOn : opened?.follows;
        answers.set(surfaceId, {
          messages, title: placed?.title ?? opened?.title ?? text, key: placed?.key ?? opened?.key ?? surfaceId, shows: boundResults(outcome.surface),
          ...(refreshOn ? { refreshOn } : {}), ...(outcome.ui ? { ui: outcome.ui } : {}), ...(opened ? { widget: opened.key } : {}),
        });
      }
      const components = componentsOf(outcome.surface);
      // Some drawn answers have no accompanying sentence. Retain their authored words, not rendered result rows.
      const quote = { question: text, answer: outcome.text || components.flatMap(c =>
        (c.component === "Text" || c.component === "Heading") && typeof c.text === "string" ? [c.text] : []).join(" ") };
      references.set(quote, outcome.targets);
      const example = options.captureExamples ? {
        question: text, answer: outcome.text,
        operations: transcript.getState().entries.slice(start).flatMap(entry =>
          entry.kind === "step" ? [`${entry.name}: ${entry.text.slice(0, 300)}`] : []).slice(0, 12),
        components: [...new Set(components.map(c => c.component))],
        actions: [...new Set(eventNames(components))],
      } : undefined;
      // A follow-up may mean an earlier question's condition or not; either way the user sees that it was kept.
      const caveats = outcome.kept.map((entry) => `Kept from an earlier question: “${entry.description}”${entry.where ? ` (${entry.where})` : ""}`);
      append({
        kind: "assistant", text: outcome.text, quote, ...(example ? { example } : {}), ...(caveats.length > 0 ? { caveats } : {}), ...(surface ? { surface } : {}),
      });
      if (placed) place(surfaceId);
    } catch (error) {
      const detail = error instanceof TurnError && error.detail ? ` (${error.detail})` : "";
      append({ kind: "error", text: `The turn failed: ${error instanceof Error ? error.message : String(error)}${detail}` });
    } finally {
      transcript.setBusy(false);
    }
  }

  return {
    getState: transcript.getState,
    subscribe: transcript.subscribe,
    ask,
    report: append,
    async click(name, context, surfaceId) {
      if (name === CHOOSE_ACTION) {
        const widget = widgetOf(answers.get(surfaceId ?? "")?.widget ?? "");
        const ref = typeof context["ref"] === "string" ? context["ref"] : undefined;
        const chosen = ref === undefined ? undefined : chosenOf(session, ref);
        if (!widget || !widgets || (ref !== undefined && !chosen)) {
          append({ kind: "error", text: "That choice belongs to a widget this conversation no longer has." });
          return;
        }
        if (chosen) choices.set(widget.key, chosen);
        else choices.delete(widget.key);
        const outcome = await made(widget, widgets.sendUi);
        if ("reason" in outcome) append({ kind: "note", text: `The widget "${widget.title}" could not be made again: ${outcome.reason}` });
        else if (canPlace()) place(outcome.surfaceId);
        else inChat(outcome.surfaceId);
        return;
      }
      if (isMapAction(name)) {
        const panel = workspace?.getState().panels.find((each) => each.from === surfaceId);
        // A panel that follows the view would be asked again on its own zoom and lose what was clicked: it selects, and the view stays.
        const stay = panel?.refreshes?.on.includes("view") ?? false;
        const outcome = await session.act(name, context, { stay });
        // A zoom is seen on the map, and a panel shows the choice it made; a filter set from the chat changes what later
        // answers are about, so it is said there; a failure always is.
        if (!outcome.ok) append({ kind: "error", text: outcome.text });
        else if (name !== "zoomTo" && !panel) append({ kind: "note", text: outcome.text });
        return;
      }
      const asked = askedText(name, context);
      if (asked !== undefined) {
        await ask(asked);
        return;
      }
      append({ kind: "error", text: `A button named "${name}" was clicked, but nothing in this app answers it.` });
    },
    async openWidget(key) {
      await started;
      const widget = widgetOf(key);
      if (!widget || transcript.getState().busy) return;
      // What this conversation drew on its key is what it shows, until a turn opens the widget itself.
      const variant = variants.get(key);
      if (variant && canPlace()) {
        place(variant);
        return;
      }
      transcript.setBusy(true);
      try {
        const outcome = await made(widget, widgets!.sendUi);
        if ("reason" in outcome) append({ kind: "note", text: `The widget "${widget.title}" did not open: ${outcome.reason}` });
        else if (canPlace()) place(outcome.surfaceId);
        else inChat(outcome.surfaceId);
      } finally {
        transcript.setBusy(false);
      }
    },
    revise(next) {
      // In turn, after the widgets the conversation opened with.
      const revised = started.then(() => reviseWidgets(next));
      started = revised.then(() => undefined);
      return revised;
    },
    canPin: (surfaceId) => (answers.get(surfaceId)?.shows.length ?? 0) > 0,
    pin(surfaceId) {
      const answer = answers.get(surfaceId);
      if (!workspace || !answer || answer.shows.length === 0 || !canPlace()) return;
      const panel = workspace.getState().panels.find((each) => each.key === answer.key);
      if (panel?.from === surfaceId) workspace.show(answer.key);
      else place(surfaceId);
    },
  };
}
