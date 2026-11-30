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
 * An answer may also be set out in the workspace: where the model asked for a
 * panel and the page has room, or where the user pins it (`answer-panels.ts`);
 * the page shows the answer in one place at a time. An app opens with the
 * widgets its layout names; the others are on demand (`conversation-widgets.ts`).
 * Each turn is told the panels and the widgets, and the model opens a widget by
 * key when one answers.
 */

import { componentsOf, eventNames } from "@agentic-workspace/a2ui/tree.js";
import { askedText, createTranscript, turnHooks, type AnswerQuote, type ChatEntry, type ChatSource, type TurnHooks } from "@agentic-workspace/chat/transcript.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { SchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { isMapAction, type MapSession } from "@agentic-workspace/map/session.js";
import type { OpeningSurface } from "../ui/opening.js";
import { describeWorkspace, type Workspace } from "../ui/workspace.js";
import type { MapAgent } from "@agentic-workspace/app-agent/map-agent.js";
import { TurnError } from "@agentic-workspace/core/model/turn-error.js";
import { boundResults, withResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { createAnswerPanels, type Answer, type TurnSurface } from "./answer-panels.js";
import type { TurnLayout } from "@agentic-workspace/app-agent/map-prompt.js";
import { createConversationWidgets, type AppWidgets } from "./conversation-widgets.js";

export type { TurnSurface };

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
  readonly widgets?: AppWidgets;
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
  /**
   * Ends the conversation at once, for a page that goes on without it: a turn running is abandoned, its answer never
   * shown or set out, and nothing more is placed. The session is its owner's to let go.
   */
  dispose(): void;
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
  const answers = new Map<string, Answer>();
  const { workspace } = options;
  const canPlace = () => !!workspace && (options.canPlace?.() ?? true);
  const panels = createAnswerPanels({ session, workspace, answers, createSurface: () => options.createSurface() });
  /** The conversation's life: ended, a turn running is abandoned at once. */
  const life = new AbortController();
  /** Settles as `running` does, or rejects the moment the conversation ends, whatever `running` still does. */
  const untilEnded = <T>(running: Promise<T>): Promise<T> => Promise.race([running, new Promise<never>((_, reject) => {
    if (life.signal.aborted) reject(new Error("the conversation ended"));
    life.signal.addEventListener("abort", () => reject(new Error("the conversation ended")), { once: true });
  })]);
  if (options.opening) {
    const view = options.createSurface();
    openingView = view;
    view.ingest(options.opening.messages);
    // No text, so it is not a sentence the next turn carries.
    append({ kind: "assistant", text: "", surface: { id: options.opening.id, view } });
  }
  // Set out after the opening, which is the conversation's first answer.
  const widgets = createConversationWidgets({
    session, workspace, canPlace, answers, panels, transcript, createSurface: () => options.createSurface(),
    ...(options.widgets ? { widgets: options.widgets } : {}),
  });

  /** The agent for the model chosen now: a conversation carries sentences, not an agent's state, so a switch loses nothing. */
  function agentFor(connection: ConnectionSettings): Promise<MapAgent> {
    if (agent?.model !== connection.model) {
      // What a turn abandoned still reports is not written down.
      const hooks = turnHooks(transcript);
      const built = Promise.resolve().then(() => options.createAgent(connection, {
        onCalled: (name, summary) => { if (!life.signal.aborted) hooks.onCalled(name, summary); },
        onActivity: (activity) => { if (!life.signal.aborted) hooks.onActivity(activity); },
      }));
      // One that failed to load is tried again next turn.
      built.catch(() => { if (agent?.agent === built) agent = undefined; });
      agent = { model: connection.model, agent: built };
    }
    return agent.agent;
  }

  async function ask(text: string, replyTo?: AnswerQuote): Promise<void> {
    await widgets.ready();
    if (transcript.getState().busy || life.signal.aborted) return;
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
      const [schemaText, mapState] = await untilEnded(Promise.all([
        schema.describe(replyTo ? replyTo.question + "\n" + text : text), session.describeState(targets),
      ]));
      const told = workspace && canPlace() ? describeWorkspace(workspace.getState()) : undefined;
      // Looked at and moved as the turn runs; a turn the conversation ended moves nothing more.
      const layout: TurnLayout | undefined = workspace && told !== undefined ? {
        current: () => workspace.getState().layout,
        arrange: (moves) => {
          if (life.signal.aborted) throw new Error("the conversation ended");
          return workspace.arrange(moves);
        },
      } : undefined;
      const changeable = told !== undefined ? panels.sources() : [];
      const have = widgets.list();
      const turnAgent = await untilEnded(agentFor(connection));
      const outcome = await untilEnded(turnAgent.generate({
        userText: text, history, schema: schemaText, mapState, surfaceId, ...(told !== undefined ? { workspace: told } : {}), ...(layout ? { layout } : {}),
        ...(replyTo && targets ? { reply: { quote: replyTo, targets } } : {}),
        ...(have.length > 0 ? { widgets: { have, notes: widgets.notes() } } : {}),
        ...(changeable.length > 0 ? { panels: changeable } : {}),
      }, life.signal));
      let surface: { id: string; view: S } | undefined;
      // The page may have narrowed while the turn ran.
      const placed = outcome.place && canPlace() ? outcome.place : undefined;
      const opened = outcome.opened !== undefined ? widgets.widgetOf(outcome.opened) : undefined;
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
          ...(opened?.icon && !placed ? { icon: opened.icon } : {}),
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
      const caveats = outcome.kept.map((entry) => `${entry.opened ? "Kept from what the app showed" : "Kept from an earlier question"}: “${entry.description}”${entry.where ? ` (${entry.where})` : ""}`);
      append({
        kind: "assistant", text: outcome.text, quote, ...(example ? { example } : {}), ...(caveats.length > 0 ? { caveats } : {}), ...(surface ? { surface } : {}),
      });
      // A change that kept the Express is new data for the answer the panel showed, which may be put in in place.
      const dataOf = outcome.changed?.keptUi ? changeable.find((each) => each.key === outcome.changed!.key)?.from : undefined;
      if (placed) panels.place(surfaceId, dataOf, placed.at);
    } catch (error) {
      if (life.signal.aborted) return;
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
      if (isMapAction(name)) {
        const panel = workspace?.getState().panels.find((each) => each.surface === surfaceId);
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
    dispose() {
      life.abort();
      panels.dispose();
    },
    canPin: (surfaceId) => (answers.get(surfaceId)?.shows.length ?? 0) > 0,
    pin(surfaceId) {
      const answer = answers.get(surfaceId);
      if (!workspace || !answer || answer.shows.length === 0 || !canPlace()) return;
      const panel = workspace.getState().panels.find((each) => each.key === answer.key);
      if (panel?.from === surfaceId) workspace.show(answer.key);
      else panels.place(surfaceId);
    },
  };
}
