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
 */

import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { createTranscript, type ChatEntry, type ChatSource } from "@agentic-workspace/chat/transcript.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { resultDataModel, type MapResult } from "@agentic-workspace/map/results.js";
import type { SchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { isMapAction, type MapSession } from "@agentic-workspace/map/session.js";
import { TurnError, type MapAgent } from "./map-agent.js";
import { ASK_ACTION } from "./map-prompt.js";

/** The renderer's runtime, as far as a turn needs it. Structural, so a headless one satisfies it. */
export interface TurnSurface {
  ingest(messages: readonly AgentToRendererMessage[]): void;
}

/** The surface with its results as its data model, at `/results/<id>`. */
function withResults(surface: readonly AgentToRendererMessage[], results: readonly MapResult[]): AgentToRendererMessage[] {
  const dataModel = { results: Object.fromEntries(results.map((result) => [result.id, resultDataModel(result)])) };
  return surface.map((message) => ("createSurface" in message
    ? { ...message, createSurface: { ...message.createSurface, dataModel } }
    : message));
}

export interface ChatRunnerOptions<S extends TurnSurface> {
  readonly session: MapSession;
  readonly schema: SchemaIndex;
  /** A fresh surface runtime for one answer. */
  createSurface(): S;
  /** Built once, the first time a turn has a connection. */
  createAgent(connection: ConnectionSettings, hooks: { onCalled(name: string, summary: string): void }): MapAgent;
  readConnection(): ConnectionSettings | null;
  /** What the app shows before anyone asks (`opening.ts`), as the first answer. */
  readonly opening?: { readonly id: string; readonly messages: readonly AgentToRendererMessage[] };
}

export interface ChatRunner<S extends TurnSurface = TurnSurface> extends ChatSource<S> {
  /** Something the page saw that belongs in the transcript, such as a render error. */
  report(entry: ChatEntry<S> & { readonly kind: "note" | "error" }): void;
  /** A button in a generated surface. */
  click(name: string, context: Record<string, unknown>): Promise<void>;
}

export function createChatRunner<S extends TurnSurface>(options: ChatRunnerOptions<S>): ChatRunner<S> {
  const { session, schema } = options;
  const transcript = createTranscript<S>();
  const { append } = transcript;
  let agent: MapAgent | undefined;
  let turns = 0;
  if (options.opening) {
    const view = options.createSurface();
    view.ingest(options.opening.messages);
    // No text, so it is not a sentence the next turn carries.
    append({ kind: "assistant", text: "", surface: { id: options.opening.id, view } });
  }

  function agentFor(connection: ConnectionSettings): MapAgent {
    agent ??= options.createAgent(connection, {
      onCalled: (name, summary) => append({ kind: "note", text: `${name}: ${summary}` }),
    });
    return agent;
  }

  async function ask(text: string): Promise<void> {
    if (transcript.getState().busy) return;
    const connection = options.readConnection();
    const history = transcript.dialogue();
    append({ kind: "user", text });
    if (!connection) {
      append({ kind: "error", text: "There is no model connection. Sign in to talk to this map." });
      return;
    }
    turns += 1;
    const surfaceId = `turn-${turns}`;
    transcript.setBusy(true);
    try {
      const [schemaText, mapState] = await Promise.all([schema.describe(text), session.describeState()]);
      const outcome = await agentFor(connection).generate({ userText: text, history, schema: schemaText, mapState, surfaceId });
      let surface: { id: string; view: S } | undefined;
      if (outcome.surface.length > 0) {
        const view = options.createSurface();
        view.ingest(withResults(outcome.surface, outcome.results));
        surface = { id: surfaceId, view };
      }
      append({ kind: "assistant", text: outcome.text, ...(surface ? { surface } : {}) });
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
      if (name === ASK_ACTION && typeof context["text"] === "string" && context["text"].trim()) {
        await ask(context["text"].trim());
        return;
      }
      append({ kind: "error", text: `A button named "${name}" was clicked, but nothing in this app answers it.` });
    },
  };
}
