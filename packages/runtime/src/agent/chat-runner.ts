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
 */

import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { componentsOf, eventNames } from "@agentic-workspace/a2ui/tree.js";
import { askedText, createTranscript, turnHooks, type AnswerQuote, type ChatEntry, type ChatSource, type TurnHooks } from "@agentic-workspace/chat/transcript.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { SchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { isMapAction, type MapSession } from "@agentic-workspace/map/session.js";
import type { OpeningSurface } from "../ui/opening.js";
import { describeWorkspace, type Workspace } from "../ui/workspace.js";
import type { MapAgent } from "./map-agent.js";
import { TurnError } from "./turn-error.js";
import { boundResults, withResults } from "./result-bindings.js";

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
}

export interface ChatRunner<S extends TurnSurface = TurnSurface> extends ChatSource<S> {
  ask(text: string, replyTo?: AnswerQuote): Promise<void>;
  /** Something the page saw that belongs in the transcript, such as a render error. */
  report(entry: ChatEntry<S> & { readonly kind: "note" | "error" }): void;
  /** A button in a generated surface. */
  click(name: string, context: Record<string, unknown>): Promise<void>;
  /**
   * Sets an answer out in the workspace, under the key it was placed on or its
   * own id, or brings its panel forward when the panel still shows it.
   */
  pin(surfaceId: string): void;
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
  const answers = new Map<string, { readonly messages: readonly AgentToRendererMessage[]; readonly title: string; readonly shows: readonly string[]; readonly key: string }>();
  const { workspace } = options;
  const canPlace = () => !!workspace && (options.canPlace?.() ?? true);

  function place(surfaceId: string): void {
    const answer = answers.get(surfaceId);
    if (!workspace || !answer) return;
    const view = options.createSurface();
    view.ingest(answer.messages);
    workspace.place({ key: answer.key, title: answer.title, view, from: surfaceId, shows: answer.shows });
  }
  if (options.opening) {
    const view = options.createSurface();
    openingView = view;
    view.ingest(options.opening.messages);
    // No text, so it is not a sentence the next turn carries.
    append({ kind: "assistant", text: "", surface: { id: options.opening.id, view } });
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
      const outcome = await (await agentFor(connection)).generate({
        userText: text, history, schema: schemaText, mapState, surfaceId, ...(told !== undefined ? { workspace: told } : {}),
        ...(replyTo && targets ? { reply: { quote: replyTo, targets } } : {}),
      });
      let surface: { id: string; view: S } | undefined;
      // The page may have narrowed while the turn ran.
      const placed = outcome.place && canPlace() ? outcome.place : undefined;
      if (outcome.surface.length > 0) {
        const messages = withResults(outcome.surface, outcome.results);
        const view = options.createSurface();
        view.ingest(messages);
        surface = { id: surfaceId, view };
        answers.set(surfaceId, { messages, title: placed?.title ?? text, key: placed?.key ?? surfaceId, shows: boundResults(outcome.surface) });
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
    async click(name, context) {
      if (isMapAction(name)) {
        const outcome = await session.act(name, context);
        append(outcome.ok ? { kind: "note", text: outcome.text } : { kind: "error", text: outcome.text });
        return;
      }
      const asked = askedText(name, context);
      if (asked !== undefined) {
        await ask(asked);
        return;
      }
      append({ kind: "error", text: `A button named "${name}" was clicked, but nothing in this app answers it.` });
    },
    pin(surfaceId) {
      const answer = answers.get(surfaceId);
      if (!workspace || !answer || !canPlace()) return;
      const panel = workspace.getState().panels.find((each) => each.key === answer.key);
      if (panel?.from === surfaceId) workspace.show(answer.key);
      else place(surfaceId);
    },
  };
}
