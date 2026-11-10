/**
 * A conversation about a map, turn by turn, with no React in it.
 *
 * Each answer that draws gets its own surface, kept in the transcript: a chat
 * scrolls back, and an answer from three turns ago must still show what it
 * showed. So every turn has its own surface id and its own data model, holding
 * exactly the results that turn's queries produced, and a button on an old
 * answer still works — a map action carries everything it needs in its
 * context, and `ask` is a new message.
 *
 * The order rule is the one the previous runner kept: the Host's data first,
 * then the components that bind it, in one ingestion, so a surface is never
 * briefly an empty shape.
 *
 * A click on a map action runs here and goes nowhere near the model. It was
 * already decided — the user pressed "zoom to this one" — and a model round
 * trip would only make a map that responds in seconds instead of at once.
 */

import { A2UI_PROTOCOL_VERSION, type SpecA2UIMessage } from "@agentic-ui-experience/ui-core";

import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { resultDataModel, resultPath } from "@agentic-workspace/map/results.js";
import type { SchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { isMapAction, type MapSession } from "@agentic-workspace/map/session.js";
import { TurnError, type MapAgent } from "./map-agent.js";
import { ASK_ACTION, type DialogueMessage } from "./map-prompt.js";

/** Earlier sentences a turn carries. Older ones drop off; the map state carries what matters. */
export const HISTORY_LIMIT = 12;

/** The renderer's runtime, as far as a turn needs it. Structural, so a headless one satisfies it. */
export interface TurnSurface {
  ingest(messages: readonly SpecA2UIMessage[]): void;
}

export type ChatEntry<S extends TurnSurface = TurnSurface> =
  | { readonly kind: "user"; readonly text: string }
  | { readonly kind: "assistant"; readonly text: string; readonly surface?: { readonly id: string; readonly view: S } }
  /** What ran: a tool the model called, or a map action a click ran. */
  | { readonly kind: "note"; readonly text: string }
  | { readonly kind: "error"; readonly text: string };

export interface ChatState<S extends TurnSurface = TurnSurface> {
  readonly entries: readonly ChatEntry<S>[];
  readonly busy: boolean;
}

export interface ChatRunnerOptions<S extends TurnSurface> {
  readonly session: MapSession;
  readonly schema: SchemaIndex;
  readonly catalogId: string;
  /** A fresh surface runtime for one answer. */
  createSurface(): S;
  /** Built once, the first time a turn has a connection. */
  createAgent(connection: ConnectionSettings, hooks: { onCalled(name: string, summary: string): void }): MapAgent;
  readConnection(): ConnectionSettings | null;
}

export interface ChatRunner<S extends TurnSurface = TurnSurface> {
  getState(): ChatState<S>;
  subscribe(listener: () => void): () => void;
  ask(text: string): Promise<void>;
  /** Something the page saw that belongs in the transcript, such as a render error. */
  report(entry: ChatEntry<S> & { readonly kind: "note" | "error" }): void;
  /** A button in a generated surface. */
  click(name: string, context: Record<string, unknown>): Promise<void>;
}

export function createChatRunner<S extends TurnSurface>(options: ChatRunnerOptions<S>): ChatRunner<S> {
  const { session, schema } = options;
  let state: ChatState<S> = { entries: [], busy: false };
  let agent: MapAgent | undefined;
  let turns = 0;
  const listeners = new Set<() => void>();

  function update(patch: Partial<ChatState<S>>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function append(entry: ChatEntry<S>): void {
    update({ entries: [...state.entries, entry] });
  }

  function dialogue(): DialogueMessage[] {
    return state.entries
      .flatMap((entry): DialogueMessage[] =>
        entry.kind === "user" || (entry.kind === "assistant" && entry.text)
          ? [{ role: entry.kind, text: entry.text }]
          : [])
      .slice(-HISTORY_LIMIT);
  }

  function agentFor(connection: ConnectionSettings): MapAgent {
    agent ??= options.createAgent(connection, {
      onCalled: (name, summary) => append({ kind: "note", text: `${name}: ${summary}` }),
    });
    return agent;
  }

  async function ask(text: string): Promise<void> {
    if (state.busy) return;
    const connection = options.readConnection();
    const history = dialogue();
    append({ kind: "user", text });
    if (!connection) {
      append({ kind: "error", text: "There is no model connection. Sign in to talk to this map." });
      return;
    }
    turns += 1;
    const surfaceId = `turn-${turns}`;
    update({ busy: true });
    try {
      const [schemaText, mapState] = await Promise.all([schema.describe(text), session.describeState()]);
      const outcome = await agentFor(connection).generate({ userText: text, history, schema: schemaText, mapState, surfaceId });
      let surface: { id: string; view: S } | undefined;
      if (outcome.components.length > 0) {
        const view = options.createSurface();
        // One ingestion: the surface, this turn's results, then what binds them.
        view.ingest([
          { version: A2UI_PROTOCOL_VERSION, createSurface: { surfaceId, catalogId: options.catalogId } },
          ...outcome.results.map((result): SpecA2UIMessage => ({
            version: A2UI_PROTOCOL_VERSION,
            updateDataModel: { surfaceId, path: resultPath(result.id), value: resultDataModel(result) },
          })),
          ...outcome.components,
        ]);
        surface = { id: surfaceId, view };
      }
      append({ kind: "assistant", text: outcome.text, ...(surface ? { surface } : {}) });
    } catch (error) {
      const detail = error instanceof TurnError && error.detail ? ` (${error.detail})` : "";
      append({ kind: "error", text: `The turn failed: ${error instanceof Error ? error.message : String(error)}${detail}` });
    } finally {
      update({ busy: false });
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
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
