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
 * An answer may also be set out in the workspace, where the model asked for a
 * panel (`surface-panels.ts`): it is shown there alone, the
 * chat keeping its words and saying it was placed, and never comes back to the
 * chat, replaced or closed. An app opens with the
 * surfaces its layout names; the others are on demand (`saved-surfaces.ts`).
 * Each turn is told the panels and the surfaces, and the model opens a surface by
 * key when one answers.
 */

import { componentsOf, eventNames } from "@agentic-workspace/a2ui/tree.js";
import { askedText, turnHooks, type AnswerExample, type AnswerQuote, type ChatEntry, type ChatSource, type Conditions, type TurnHooks } from "@agentic-workspace/chat/transcript.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { reportReadingQuestion } from "@agentic-workspace/core/model/surface-measures.js";
import { askedWords, chosenWords, countedLines, keptLine, readingOptions } from "@agentic-workspace/map/conditions.js";
import type { AnsweredReading, MapResult, ReadingQuestion } from "@agentic-workspace/map/results.js";
import type { SchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { isMapAction, type MapSession } from "@agentic-workspace/map/session.js";
import type { OpeningSurface } from "../ui/opening.js";
import { READING_ACTION, readingChosen } from "../ui/reading-card.js";
import { captureSurface, surfaceStart, type SurfaceStart } from "@agentic-workspace/app-agent/surface-kernel.js";
import { describeArrangement, watchingOf, type Workspace } from "../ui/workspace.js";
import { turnSurfaces, type AppState } from "./app-state.js";
import type { AppAgent } from "@agentic-workspace/app-agent/app-agent.js";
import { TurnError } from "@agentic-workspace/core/model/turn-error.js";
import { boundResults, withResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { createSurfacePanels, type ConversationSurface, type SurfaceRenderer } from "./surface-panels.js";
import type { TurnLayout } from "@agentic-workspace/app-agent/app-prompt.js";
import { actionFailed, panelFailed, questionFailed } from "./failure-words.js";
import { createSavedSurfaces, type AppSurfaces } from "./saved-surfaces.js";
import type { DraftingWith } from "./app-draft.js";
import { createConversationKeeping, takeBack, type TakenBack } from "./saved-conversation.js";
import { createSavedWorkspace, type SavedWorkspace, type SavedWorkspaceOpening } from "./saved-workspace.js";
import { DRAW_ACTION, RUN_ACTION, SUGGEST_ACTION } from "@agentic-workspace/app-agent/surface-inputs.js";

export type { SurfaceRenderer };

export interface ChatRunnerOptions<S extends SurfaceRenderer> {
  readonly session: MapSession;
  readonly schema: SchemaIndex;
  readonly captureExamples?: boolean;
  /** A fresh surface runtime for one answer. */
  createSurface(): S;
  /** Built once, the first time a turn has a connection; it may load the model's code then. */
  createAgent(connection: ConnectionSettings, hooks: TurnHooks): AppAgent | Promise<AppAgent>;
  readConnection(): ConnectionSettings | null;
  /** What the app shows before anyone asks (`opening.ts`), as the first answer. */
  readonly opening?: OpeningSurface;
  /** The Host's card asking which reading the user means (`reading-card.ts`), drawn on `surfaceId` in place of an answer. */
  questionCard(surfaceId: string, questions: readonly ReadingQuestion[]): readonly AgentToRendererMessage[];
  /** Where answers may be set out beside the map; without one, as headless, every answer is in the chat. */
  readonly workspace?: Workspace<S>;
  /** The app's saved surfaces, where the ones it opens with go (`layout`), and what they are compiled and checked by, as a turn's are. */
  readonly saved?: AppSurfaces;
  /** The workspace may be saved (`saved-workspace.ts`), as a user's own is and an app's is not; `opening`: the saved one it starts as. */
  readonly keeps?: { readonly opening?: SavedWorkspaceOpening; /** Its conversation, where the page took it back to be read before the map: this one goes on in it. */ readonly taken?: TakenBack<S>; readonly drafting: DraftingWith; /** The catalog its answers are drawn from, by id. */ readonly catalogId: string };
  /** A button that asks (`ask`) was pressed: its answer comes in the chat, which the page may have folded. */
  readonly onAsk?: () => void;
  readonly now?: () => Date;
}

export interface ChatRunner<S extends SurfaceRenderer = SurfaceRenderer> extends ChatSource<S> {
  /** The workspace as it is saved, where it may be. */
  readonly savedWorkspace?: SavedWorkspace;
  ask(text: string, replyTo?: AnswerQuote): Promise<void>;
  /** Something the page saw that belongs in the transcript, such as a render error. */
  report(entry: ChatEntry<S> & { readonly kind: "note" | "error" }): void;
  /** A button in a generated surface: `surfaceId` is the surface it was clicked on, when known. */
  click(name: string, context: Record<string, unknown>, surfaceId?: string): Promise<void>;
  /**
   * Shows the panel on `key`: brought forward while open; while the user has it closed, made again with no model, as Run
   * asks, a turn running or not, and set out where a new panel goes. Why not, in the chat, when it cannot be.
   */
  show(key: string): Promise<void>;
  /** Settles once the panels the app opens with are set out: whether it has any and none opened. */
  noneOpened(): Promise<boolean>;
  /** The key and title an answer was placed in the workspace with, as it was answered; undefined for one drawn in the chat. */
  placedAs(surfaceId: string): { readonly key: string; readonly title: string } | undefined;
  /** What a surface made for the app starts from, for one of this conversation's answers its author refers to (`surfaceStart`). */
  startOf(example: AnswerExample): SurfaceStart | undefined;
  /**
   * Ends the conversation at once, for a page that goes on without it: a turn running is abandoned, its answer never
   * shown or set out, and nothing more is placed. The session is its owner's to let go.
   */
  dispose(): void;
}

export function createChatRunner<S extends SurfaceRenderer>(options: ChatRunnerOptions<S>): ChatRunner<S> {
  const { session, schema } = options;
  const layerOf = (result: string) => session.results.get(result)?.layerId;
  const { workspace } = options;
  const keeps = workspace && options.saved ? options.keeps : undefined;
  const taken = keeps?.taken ?? takeBack<S>(keeps?.opening, { catalogId: options.keeps?.catalogId ?? "", createSurface: () => options.createSurface(), questionCard: options.questionCard });
  /**
   * `asking`: the Host's questions, by the surface each is drawn on: what it asks, what has been chosen of each, and the reply
   * the turn that asked was, which its answer is too. Open until the user's next message, whether chosen there or typed.
   * `references`: result ids restart at r1 in every session, so only this runner can resolve its own answers.
   */
  const { transcript, cards: asking, references } = taken;
  const { append } = transcript;
  /** A saved conversation is read, not used, until its workspace is set out: nothing pressed or asked meanwhile is done, then or later. */
  const readOnly = () => transcript.getState().opening === true;
  const now = () => (options.now?.() ?? new Date()).toISOString();
  // Read as the answer is drawn, while its results are the ones it was asked with.
  const starts = new WeakMap<AnswerExample, SurfaceStart>();
  let agent: { readonly connection: ConnectionSettings; readonly agent: Promise<AppAgent> } | undefined;
  let turns = 0;
  let openingView: S | undefined;
  /** What each answer's surface was given, so it can be drawn again in a panel. */
  const answers = new Map<string, ConversationSurface>();
  /** What each question was answered with: the Host's words for the choice, or what the user typed next. */
  const replies = new Map<ReadingQuestion, string>();
  const panels = createSurfacePanels({ session, workspace, answers, createSurface: () => options.createSurface() });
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
    const entry: ChatEntry<S> = { kind: "assistant", text: "", surface: { id: options.opening.id, view } };
    taken.once.add(entry);
    transcript.prepend(entry);
  }
  // Set out after the opening, which is the conversation's first answer.
  const saved = createSavedSurfaces({
    session, workspace, answers, panels, transcript, createSurface: () => options.createSurface(),
    ...(options.saved ? { saved: options.saved } : {}),
  });

  const conversation = createConversationKeeping({ session, answers, taken });
  const kept = keeps && workspace && options.saved ? createSavedWorkspace({
    session, workspace, panels, answers, transcript, conversation, taken, sendUi: options.saved.sendUi, drafting: keeps.drafting, show, ...(keeps.opening ? { opening: keeps.opening } : {}),
  }) : undefined;

  // A saved conversation goes on where it was: its turns are counted on, and its opening no longer invites the first.
  for (const entry of transcript.getState().entries) {
    if (entry.kind === "user") pastOpening();
    if (entry.kind === "assistant" && entry.surface) turns = Math.max(turns, Number(/^turn-(\d+)$/.exec(entry.surface.id)?.[1] ?? 0));
  }

  /** The opening once something was asked: what the map holds, with no question to start from. */
  function pastOpening(): void {
    if (openingView && options.opening) openingView.ingest(options.opening.afterFirstQuestion);
    openingView = undefined;
  }

  /** The agent for the model and the sign-in now: a conversation carries sentences, not an agent's state, so a switch loses nothing. */
  function agentFor(connection: ConnectionSettings): Promise<AppAgent> {
    if (agent?.connection !== connection) {
      // What a turn abandoned still reports is not written down.
      const hooks = turnHooks(transcript);
      const built = Promise.resolve().then(() => options.createAgent(connection, {
        onCalled: (name, summary) => { if (!life.signal.aborted) hooks.onCalled(name, summary); },
        onActivity: (activity) => { if (!life.signal.aborted) hooks.onActivity(activity); },
      }));
      // One that failed to load is tried again next turn.
      built.catch(() => { if (agent?.agent === built) agent = undefined; });
      agent = { connection, agent: built };
    }
    return agent.agent;
  }

  /** The app and the conversation as a turn starts: read once, for what it is told. */
  function readState(): AppState {
    return {
      saved: saved.list(), failed: saved.failed(), session,
      chat: { answers, shown: transcript.getState().entries.flatMap((entry) => entry.kind === "assistant" && entry.surface ? [entry.surface.id] : []) },
      ...(workspace ? { workspace: workspace.getState() } : {}),
    };
  }

  /**
   * What a click on the surface `surfaceId` replies to, with the handles it shows: a panel by its title, the words of the
   * answer it shows and what it shows now, as it may have been asked again or changed since; an answer in the chat by its
   * quote, or, a saved surface opened there with none, by its title. None for a surface no answer draws, as the opening.
   */
  function replyIn(surfaceId: string | undefined): AnswerQuote | undefined {
    if (surfaceId === undefined) return undefined;
    const panel = workspace?.getState().panels.find((each) => each.surfaceId === surfaceId);
    const own = panel?.from ?? surfaceId;
    const from = answers.get(own)?.said ?? own;
    const answer = conversation.drawnBy(own);
    const entry = transcript.getState().entries.find((each) => each.kind === "assistant" && each.surface?.id === from);
    const said = entry?.kind === "assistant" ? entry : undefined;
    if (!panel && said?.quote) return said.quote;
    if (!answer) return undefined;
    const quote = { question: panel?.title ?? answer.title, answer: said?.text ?? "" };
    references.set(quote, panel?.shows ?? answer.shows);
    return quote;
  }

  /**
   * What an answer drew, in the history a next turn carries: the Host's words, marked so, never the model's. Its results by
   * handle and description, their columns being in the turn's list of results, and where it went.
   */
  function drewText(shows: readonly string[], placedOn: string | undefined, saved: string | undefined): string {
    const drew = shows.length > 0
      ? `drew ${shows.map((id) => `${id} ${JSON.stringify(session.results.get(id)?.description ?? "")}`).join(", ")}`
      : "drew a surface of no result";
    const where = [saved !== undefined ? `the app's saved surface "${saved}"` : "", placedOn !== undefined ? `placed as panel "${placedOn}"` : ""].filter(Boolean);
    return `[Host: this answer ${drew}${where.length > 0 ? `; ${where.join(", ")}` : ""}]`;
  }

  /** `said`: what the next turns are told instead of `text`, the Host's words for a choice on its question. */
  async function ask(text: string, replyTo?: AnswerQuote, said?: string): Promise<void> {
    if (readOnly()) return;
    await Promise.all([saved.ready(), kept?.ready()]);
    if (transcript.getState().busy || life.signal.aborted) return;
    // A question stands until the user's next message, chosen on it or not.
    for (const [on, card] of asking) {
      if (!card.open) continue;
      card.open = false;
      for (const question of card.asked) replies.set(question, text);
      if (said === undefined) reportReadingQuestion({ conversation: "app", on, options: card.asked.flatMap((question) => readingOptions(question).map(({ text }) => text)), typed: true });
    }
    const targets = replyTo && references.get(replyTo);
    if (replyTo && !targets) {
      append({ kind: "error", text: "That answer belongs to another conversation. Choose an answer from this one." });
      return;
    }
    const connection = options.readConnection();
    const history = transcript.dialogue();
    pastOpening();
    append({ kind: "user", text, ...(replyTo ? { replyTo } : {}), ...(said !== undefined ? { dialogueText: said } : {}) });
    if (!connection) {
      append({ kind: "error", text: "There is no model connection. Sign in to talk to this map." });
      return;
    }
    turns += 1;
    const surfaceId = `turn-${turns}`;
    transcript.setBusy(true);
    const start = transcript.getState().entries.length;
    try {
      const state = readState();
      const surfaces = turnSurfaces(state);
      // Every result the turn is told by handle, in its history or a key's slot, is listed with its columns.
      const named = [
        ...history.flatMap(({ surfaceId: id }) => (id === undefined ? [] : conversation.drawnBy(id)?.shows ?? [])),
        ...surfaces.flatMap(({ slot }) => slot?.shows ?? []),
      ];
      const [schemaText, mapState] = await untilEnded(Promise.all([
        schema.describe(replyTo ? replyTo.question + "\n" + text : text), session.describeState(targets, named),
      ]));
      const told = state.workspace ? describeArrangement(state.workspace) : undefined;
      // Looked at and moved as the turn runs; a turn the conversation ended moves nothing more.
      const layout: TurnLayout | undefined = workspace && told !== undefined ? {
        current: () => workspace.getState().layout,
        arrange: (moves) => {
          if (life.signal.aborted) throw new Error("the conversation ended");
          return workspace.arrange(moves);
        },
      } : undefined;
      const turnAgent = await untilEnded(agentFor(connection));
      const outcome = await untilEnded(turnAgent.generate({
        userText: said ?? text, history, schema: schemaText, mapState, surfaceId, ...(told !== undefined ? { workspace: told } : {}), ...(layout ? { layout } : {}),
        ...(replyTo && targets ? { reply: { quote: replyTo, targets } } : {}),
        ...(state.saved.length > 0 ? { saved: state.saved } : {}), ...(surfaces.length > 0 ? { surfaces } : {}),
      }, life.signal));
      // Not answered yet: the Host's question alone, in place of an answer, until the user says which reading they mean.
      if (outcome.question) {
        const view = options.createSurface();
        view.ingest(options.questionCard(surfaceId, outcome.question));
        asking.set(surfaceId, { asked: outcome.question, view, ...(replyTo ? { replyTo } : {}), chosen: [], open: true });
        append({ kind: "assistant", text: "", at: now(), surface: { id: surfaceId, view, dialogueText: askedWords(outcome.question) } });
        reportReadingQuestion({ conversation: "app", on: surfaceId, options: outcome.question.flatMap((question) => readingOptions(question).map(({ text }) => text)) });
        return;
      }
      let surface: { id: string; view: S } | undefined;
      let startsFrom: SurfaceStart | undefined;
      const placed = outcome.place;
      const opened = outcome.opened !== undefined ? saved.savedOf(outcome.opened) : undefined;
      if (outcome.surface.length > 0) {
        const messages = withResults(outcome.surface, outcome.results, session.layersData());
        const view = options.createSurface();
        view.ingest(messages);
        surface = { id: surfaceId, view };
        const watch = placed ? placed.watch : opened?.watch;
        // The live surface it draws, as the session holds its results now: every result was made by a query, so it holds.
        const shows = boundResults(outcome.surface);
        const held = captureSurface({ ui: outcome.ui ?? "", shows }, session, { mode: placed || opened ? "live" : "slice", ...(watch ? { watch } : {}) });
        if ("problems" in held) throw new Error(`its surface cannot be held: ${held.problems.join("; ")}`);
        if (options.captureExamples) {
          // Made for the app, it keeps the reading its user chose: the questions its results rest on, with their replies.
          const readings: AnsweredReading[] = [...new Set(shows.flatMap((id) => session.results.get(id)?.answered ?? []))]
            .map((question) => ({ question, reply: replies.get(question) ?? "" }));
          startsFrom = { ...surfaceStart({ ui: outcome.ui ?? "", shows, messages: outcome.surface }, session, watch), ...(readings.length > 0 ? { readings } : {}) };
        }
        answers.set(surfaceId, {
          ...held, messages, title: placed?.title ?? opened?.title ?? text, key: placed?.key ?? opened?.key ?? surfaceId,
          ...(opened ? { saved: opened.key } : {}), ...(opened?.icon && !placed ? { icon: opened.icon } : {}), ...(placed ? { placed: true as const } : {}),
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
      if (example && startsFrom) starts.set(example, startsFrom);
      // What the answer counted, in the Host's words: what its surface binds, or every query of a text answer's turn, some
      // only looked at on the way; and, whether a follow-up meant it or not, what it kept from an earlier question.
      const counted: readonly MapResult[] = outcome.surface.length > 0
        ? boundResults(outcome.surface).flatMap((id) => session.results.get(id) ?? []) : outcome.results;
      const lines = [...countedLines(counted, session.port.layers), ...outcome.kept.map((entry) => keptLine(entry, session.results, session.port.layers))];
      const conditions: Conditions | undefined = lines.length > 0 ? { heading: outcome.surface.length > 0 ? "Counted" : "Asked this turn", lines } : undefined;
      append({
        kind: "assistant", text: outcome.text, at: now(), quote, ...(example ? { example } : {}), ...(conditions ? { conditions } : {}),
        ...(surface ? { surface: { ...surface, dialogueText: drewText(boundResults(outcome.surface), placed?.key, opened?.key) } } : {}),
      });
      // A change that kept the Express is new data for the answer the panel showed, which may be put in in place.
      const dataOf = outcome.changed?.keptUi ? state.workspace?.panels.find((each) => each.key === outcome.changed!.key)?.from : undefined;
      if (placed) panels.place(surfaceId, dataOf, placed.at);
    } catch (error) {
      if (life.signal.aborted) return;
      const detail = error instanceof TurnError && error.detail ? ` (${error.detail})` : "";
      const reason = error instanceof Error ? error.message : String(error);
      append({ kind: "error", text: `The turn failed: ${reason}${detail}`, failed: questionFailed(reason) });
    } finally {
      transcript.setBusy(false);
    }
  }

  async function show(key: string): Promise<void> {
    if (!workspace || life.signal.aborted || readOnly()) return;
    const { panels: open, closed } = workspace.getState();
    if (open.some((panel) => panel.key === key)) { workspace.show(key); return; }
    const slot = closed.find((each) => each.key === key);
    if (!slot) return;
    // Placed on its key, closed again or removed meanwhile: it is no longer this one's to set out.
    const still = () => !life.signal.aborted && workspace.getState().closed.some((each) => each.key === key && each.from === slot.from);
    try {
      const reopening = slot.panel && kept ? kept.reopen(slot.panel) : saved.reopen(slot);
      const surfaceId = await (kept ? kept.during(reopening) : reopening);
      if (!still()) return;
      const panel = panels.place(surfaceId);
      if (slot.panel && panel) panels.drawAgain(panel);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (slot.failed !== undefined && still()) workspace.keepClosed([{ ...slot, failed: reason }]);
      append({ kind: "note", text: `"${slot.title}" could not be opened again: ${reason}`, failed: panelFailed(slot.title, reason) });
    }
  }

  return {
    ...(kept ? { savedWorkspace: kept } : {}),
    getState: transcript.getState,
    subscribe: transcript.subscribe,
    ask,
    report: append,
    startOf: (example) => starts.get(example),
    async click(name, context, surfaceId) {
      if (readOnly()) return;
      // A panel's Run asks it again with what its user chose, with no model.
      if (name === RUN_ACTION) {
        if (!surfaceId || !panels.run(surfaceId, context)) append({ kind: "error", text: "Run was pressed on a surface no panel shows, so nothing was asked." });
        return;
      }
      // A panel's Draw lets its user draw on the map, for its Run, with no model.
      if (name === DRAW_ACTION) {
        if (!surfaceId || !panels.draw(surfaceId, context["name"], context["tool"])) append({ kind: "error", text: "Draw was pressed on a surface no panel shows, so nothing is drawn." });
        return;
      }
      // A choice on the Host's question: the Host's words for it are the user's next message, once each question has one,
      // a reply to what the question's own turn replied to.
      if (name === READING_ACTION) {
        const card = surfaceId === undefined ? undefined : asking.get(surfaceId);
        const q = Number(context["q"]), c = Number(context["c"]);
        const chose = card?.asked[q] && readingOptions(card.asked[q])[c];
        if (!card || !chose || !card.open || transcript.getState().busy) return;
        card.chosen[q] = c;
        card.view.ingest(readingChosen(surfaceId!, q, chose.label));
        if (card.asked.some((_, index) => card.chosen[index] === undefined)) return;
        const words = card.asked.map((question, index) => readingOptions(question)[card.chosen[index]!]!.text).join("; ");
        reportReadingQuestion({ conversation: "app", on: surfaceId!, options: card.asked.flatMap((question) => readingOptions(question).map(({ text }) => text)), chosen: words });
        await ask(words, card.replyTo, chosenWords(words));
        return;
      }
      // A panel's box to type in is given the field's values for what its user types, with no model; elsewhere it suggests nothing.
      if (name === SUGGEST_ACTION) {
        if (surfaceId) panels.suggest(surfaceId, context["name"], context["typed"]);
        return;
      }
      if (isMapAction(name)) {
        const panel = workspace?.getState().panels.find((each) => each.surfaceId === surfaceId);
        // A panel that watches the view would be asked again on its own zoom or pan and lose what was clicked: it selects, and
        // the view stays. One that watches the selection would be on its selecting: it moves, and the selection stays.
        const watching = panel && watchingOf(panel, layerOf)?.on;
        const moves = name === "zoomTo" || name === "panTo";
        const stay = watching?.includes("view") ?? false;
        const keep = moves && watching?.includes("selection") ? { select: "none" } : {};
        // A button names a whole result as its panel was drawn; asked again, the panel shows a newer one there, and acts on it.
        // A row's ref is read from the rows it shows, so is already the newer one's.
        const at = panel && typeof context["result"] === "string" ? panel.boundAt.indexOf(context["result"]) : -1;
        const current = at >= 0 ? { ...context, result: panel!.shows[at]! } : context;
        const acting = session.act(name, { ...current, ...keep }, { stay });
        const outcome = await (kept ? kept.during(acting) : acting);
        // A move and a pop-up are seen on the map, and a panel shows the choice it made; a filter set from the chat changes
        // what later answers are about, so it is said there; a failure always is.
        if (!outcome.ok) append({ kind: "error", text: outcome.text, failed: actionFailed(name, outcome.text) });
        else if (!moves && name !== "showPopup" && !panel) append({ kind: "note", text: outcome.text });
        return;
      }
      // A follow-up is a reply to the answer it was clicked in, so "these" are that answer's.
      const asked = askedText(name, context);
      if (asked !== undefined) {
        options.onAsk?.();
        await ask(asked, replyIn(surfaceId));
        return;
      }
      append({ kind: "error", text: `A button named "${name}" was clicked, but nothing in this app answers it.` });
    },
    dispose() {
      life.abort();
      kept?.dispose();
      panels.dispose();
    },
    show,
    noneOpened: saved.noneOpened,
    placedAs: (surfaceId) => conversation.drawnBy(surfaceId)?.placed,
  };
}
