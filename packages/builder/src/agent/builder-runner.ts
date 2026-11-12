/**
 * The builder's conversation, turn by turn, with no React in it.
 *
 * The same transcript as the app's chat (`createTranscript`), so the same
 * `ChatView` shows it. It opens with the Host's surface (`builder-opening.ts`);
 * the model's answers are words only, for now — what a turn changed shows in
 * the definition beside the conversation, and each tool call is a step in the
 * transcript, as the app's are.
 */

import { askedText, createTranscript, type ChatSource } from "@agentic-workspace/chat/transcript.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { BuilderAgent } from "./builder-agent.js";

/** The renderer's runtime, as far as the runner needs it. */
export interface BuilderSurface {
  ingest(messages: readonly AgentToRendererMessage[]): void;
}

export interface BuilderRunnerOptions<S extends BuilderSurface> {
  /** Built once, the first time a turn has a connection. */
  createAgent(connection: ConnectionSettings, hooks: { onCalled(name: string, summary: string): void }): BuilderAgent;
  readConnection(): ConnectionSettings | null;
  /** What the builder shows before anyone asks, as the first answer. */
  readonly opening?: { readonly id: string; readonly messages: readonly AgentToRendererMessage[]; createSurface(): S };
}

export interface BuilderRunner<S extends BuilderSurface = BuilderSurface> extends ChatSource<S> {
  /** A button in the opening. */
  click(name: string, context: Record<string, unknown>): Promise<void>;
}

export function createBuilderRunner<S extends BuilderSurface>(options: BuilderRunnerOptions<S>): BuilderRunner<S> {
  const transcript = createTranscript<S>();
  const { append } = transcript;
  let agent: { readonly model: string; readonly agent: BuilderAgent } | undefined;
  if (options.opening) {
    const view = options.opening.createSurface();
    view.ingest(options.opening.messages);
    // No text, so it is not a sentence the next turn carries.
    append({ kind: "assistant", text: "", surface: { id: options.opening.id, view } });
  }

  async function ask(text: string): Promise<void> {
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
      // The model chosen now; the conversation carries sentences, so a switch loses nothing.
      if (agent?.model !== connection.model) {
        agent = { model: connection.model, agent: options.createAgent(connection, { onCalled: (name, summary) => append({ kind: "step", name, text: summary }) }) };
      }
      const outcome = await agent.agent.generate({ userText: text, history });
      if (outcome.text) append({ kind: "assistant", text: outcome.text });
    } catch (error) {
      append({ kind: "error", text: `The turn failed: ${error instanceof Error ? error.message : String(error)}` });
    } finally {
      transcript.setBusy(false);
    }
  }

  return {
    getState: transcript.getState,
    subscribe: transcript.subscribe,
    ask,
    async click(name, context) {
      const asked = askedText(name, context);
      if (asked !== undefined) {
        await ask(asked);
        return;
      }
      append({ kind: "error", text: `A button named "${name}" was clicked, but nothing in the builder answers it.` });
    },
  };
}
