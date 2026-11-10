/**
 * The builder's conversation, turn by turn, with no React in it.
 *
 * The same transcript as the app's chat (`createTranscript`), so the same
 * `ChatView` shows it. Its answers are words only, for now; what a turn
 * changed shows in the definition beside the conversation, and each tool call
 * is a note in the transcript, as the app's are.
 */

import { createTranscript, type ChatSource } from "@agentic-workspace/chat/transcript.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { BuilderAgent } from "./builder-agent.js";

export interface BuilderRunnerOptions {
  /** Built once, the first time a turn has a connection. */
  createAgent(connection: ConnectionSettings, hooks: { onCalled(name: string, summary: string): void }): BuilderAgent;
  readConnection(): ConnectionSettings | null;
}

export function createBuilderRunner(options: BuilderRunnerOptions): ChatSource {
  const transcript = createTranscript();
  const { append } = transcript;
  let agent: BuilderAgent | undefined;

  return {
    getState: transcript.getState,
    subscribe: transcript.subscribe,
    async ask(text) {
      if (transcript.getState().busy) return;
      const connection = options.readConnection();
      const history = transcript.dialogue();
      append({ kind: "user", text });
      if (!connection) {
        append({ kind: "error", text: "There is no model connection. Sign in again." });
        return;
      }
      transcript.setBusy(true);
      try {
        agent ??= options.createAgent(connection, { onCalled: (name, summary) => append({ kind: "note", text: `${name}: ${summary}` }) });
        const outcome = await agent.generate({ userText: text, history });
        if (outcome.text) append({ kind: "assistant", text: outcome.text });
      } catch (error) {
        append({ kind: "error", text: `The turn failed: ${error instanceof Error ? error.message : String(error)}` });
      } finally {
        transcript.setBusy(false);
      }
    },
  };
}
