/**
 * The builder's conversation, turn by turn, with no React in it.
 *
 * The same transcript as the app's chat (`createTranscript`), so the same
 * `ChatView` shows it. It opens with the Host's surface (`builder-opening.ts`);
 * the model's answers are words only, for now — what a turn changed shows in
 * the definition beside the conversation, and each tool call is a step in the
 * transcript, as the app's are.
 */

import { askedText, createTranscript, turnHooks, type ChatEntry, type ChatSource, type TurnHooks } from "@agentic-workspace/chat/transcript.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { BuilderAgent } from "./builder-agent.js";

/** The renderer's runtime, as far as the runner needs it. */
export interface BuilderSurface {
  ingest(messages: readonly AgentToRendererMessage[]): void;
}

export interface BuilderRunnerOptions<S extends BuilderSurface> {
  /** Built once, the first time a turn has a connection. */
  createAgent(connection: ConnectionSettings, hooks: TurnHooks): BuilderAgent;
  readConnection(): ConnectionSettings | null;
  /** What the builder shows before anyone asks, as the first answer. */
  readonly opening?: {
    readonly id: string;
    readonly messages: readonly AgentToRendererMessage[];
    createSurface(): S;
    /** Its buttons the page answers, such as opening the map picker, by action name. */
    readonly actions?: Readonly<Record<string, () => void>>;
  };
}

export interface BuilderRunner<S extends BuilderSurface = BuilderSurface> extends ChatSource<S> {
  /** A button in the opening. */
  click(name: string, context: Record<string, unknown>): Promise<void>;
  /** Messages for the opening's surface, such as a change to its data model. */
  updateOpening(messages: readonly AgentToRendererMessage[]): void;
}

export function createBuilderRunner<S extends BuilderSurface>(options: BuilderRunnerOptions<S>): BuilderRunner<S> {
  const transcript = createTranscript<S>();
  const { append } = transcript;
  let agent: { readonly model: string; readonly agent: BuilderAgent } | undefined;
  let opening: S | undefined;
  let openingEntry: ChatEntry<S> | undefined;
  if (options.opening) {
    const view = opening = options.opening.createSurface();
    view.ingest(options.opening.messages);
    // No text, so it is not a sentence the next turn carries.
    openingEntry = { kind: "assistant", text: "", surface: { id: options.opening.id, view } };
    append(openingEntry);
  }

  async function ask(text: string): Promise<void> {
    if (transcript.getState().busy) return;
    const connection = options.readConnection();
    const history = transcript.dialogue();
    // The opening is a way in: once the author says anything, it goes. The map is changed from the header after.
    if (openingEntry) {
      transcript.remove(openingEntry);
      openingEntry = undefined;
      opening = undefined;
    }
    append({ kind: "user", text });
    if (!connection) {
      append({ kind: "error", text: "There is no model connection. Sign in again." });
      return;
    }
    transcript.setBusy(true);
    try {
      // The model chosen now; the conversation carries sentences, so a switch loses nothing.
      if (agent?.model !== connection.model) {
        agent = { model: connection.model, agent: options.createAgent(connection, turnHooks(transcript)) };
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
    updateOpening: (messages) => opening?.ingest(messages),
    async click(name, context) {
      const pageAction = options.opening?.actions?.[name];
      if (pageAction) {
        pageAction();
        return;
      }
      const asked = askedText(name, context);
      if (asked !== undefined) {
        await ask(asked);
        return;
      }
      append({ kind: "error", text: `A button named "${name}" was clicked, but nothing in the builder answers it.` });
    },
  };
}
