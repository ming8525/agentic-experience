/**
 * The builder's conversation, turn by turn, with no React in it.
 *
 * The same transcript shape as the app's chat (`ChatState`), so the same
 * `ChatView` shows it. Its answers are words only, for now; what a turn
 * changed shows in the definition beside the conversation, and each tool call
 * is a note in the transcript, as the app's are.
 */

import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { HISTORY_LIMIT, type ChatEntry, type ChatState } from "@agentic-workspace/runtime/agent/chat-runner.js";
import type { DialogueMessage } from "@agentic-workspace/runtime/agent/map-prompt.js";
import type { ChatSource } from "@agentic-workspace/runtime/ChatView.js";
import type { BuilderAgent } from "./builder-agent.js";

export interface BuilderRunnerOptions {
  /** Built once, the first time a turn has a connection. */
  createAgent(connection: ConnectionSettings, hooks: { onCalled(name: string, summary: string): void }): BuilderAgent;
  readConnection(): ConnectionSettings | null;
}

export function createBuilderRunner(options: BuilderRunnerOptions): ChatSource {
  let state: ChatState = { entries: [], busy: false };
  let agent: BuilderAgent | undefined;
  const listeners = new Set<() => void>();

  function update(patch: Partial<ChatState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }
  const append = (entry: ChatEntry) => update({ entries: [...state.entries, entry] });

  function dialogue(): DialogueMessage[] {
    return state.entries
      .flatMap((entry): DialogueMessage[] =>
        entry.kind === "user" || (entry.kind === "assistant" && entry.text) ? [{ role: entry.kind, text: entry.text }] : [])
      .slice(-HISTORY_LIMIT);
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async ask(text) {
      if (state.busy) return;
      const connection = options.readConnection();
      const history = dialogue();
      append({ kind: "user", text });
      if (!connection) {
        append({ kind: "error", text: "There is no model connection. Sign in again." });
        return;
      }
      update({ busy: true });
      try {
        agent ??= options.createAgent(connection, { onCalled: (name, summary) => append({ kind: "note", text: `${name}: ${summary}` }) });
        const outcome = await agent.generate({ userText: text, history });
        if (outcome.text) append({ kind: "assistant", text: outcome.text });
      } catch (error) {
        append({ kind: "error", text: `The turn failed: ${error instanceof Error ? error.message : String(error)}` });
      } finally {
        update({ busy: false });
      }
    },
  };
}
