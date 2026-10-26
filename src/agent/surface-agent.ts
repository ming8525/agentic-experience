/**
 * Generates one turn's surface with a model.
 *
 * The agent has no tools. The app still decides which service method runs and
 * the Host still writes the data; the only thing delegated here is the
 * component tree. That keeps one question isolated — can a model emit A2UI
 * messages this catalog accepts — without a tool loop in the way.
 *
 * It is built on `deepagents/browser` because the builder side will need the
 * harness and there is no reason for the two halves to differ. Filesystem,
 * skills, planning and subagents are all unused at this depth.
 */

import { createDeepAgent, createFilesystemMiddleware, StateBackend } from "deepagents/browser";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import { splitUIEnvelope, type SpecA2UIMessage } from "@agentic-ui-experience/ui-core";

import type { ScopedCatalog } from "../a2ui/scoped-catalog.js";
import { assertNoAgentDataWrites, assertWhatYouSeeIsWhatYouSubmit, type ComponentDefinition } from "../a2ui/regions.js";
import type { AppScope } from "../scope/food-scope.js";
import { ArcGISResponsesModel } from "./arcgis-responses-model.js";
import type { ConnectionSettings } from "./dialogue-safety.js";
import { buildSurfaceSystemPrompt, buildTurnMessage, type TurnContext } from "./surface-prompt.js";

export class SurfaceGenerationError extends Error {
  constructor(message: string, readonly detail?: string) {
    super(message);
  }
}

export interface SurfaceAgentOptions {
  readonly scope: AppScope;
  readonly scoped: ScopedCatalog;
  readonly connection?: ConnectionSettings;
  /** Paths a submit action may carry without being displayed. */
  readonly identityPaths?: readonly string[];
  /**
   * Overrides the transport. Tests pass a scripted model so the plumbing —
   * envelope splitting, catalog validation, the app's rules — can fail on its
   * own terms rather than inside a live call.
   */
  readonly model?: BaseLanguageModel;
}

export interface SurfaceAgent {
  /** The assistant's conversational text and the surface it emitted. */
  generate(turn: TurnContext, signal?: AbortSignal): Promise<{
    readonly text: string;
    readonly messages: SpecA2UIMessage[];
  }>;
  readonly systemPrompt: string;
}

/** Extracts the last assistant message's text from a deep agent result. */
function lastText(messages: readonly BaseMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.getType() !== "ai") continue;
    const { content } = message;
    if (typeof content === "string") return content;
    return content
      .map((part) => (typeof part === "object" && part && "text" in part ? String(part.text) : ""))
      .join("");
  }
  return "";
}

export function createSurfaceAgent(options: SurfaceAgentOptions): SurfaceAgent {
  const { scope, scoped, connection } = options;
  const systemPrompt = buildSurfaceSystemPrompt({ scope, scoped });

  const model = options.model ?? (() => {
    if (!connection) throw new Error("a surface agent needs a connection or an explicit model");
    return new ArcGISResponsesModel({
      baseURL: connection.baseURL,
      model: connection.model,
      // Read per call so a reconnect is picked up without rebuilding the
      // agent, and so the token is never captured in agent config or in
      // message history.
      getArcGISToken: () => connection.token,
    });
  })();

  // `tools: []` does not mean no tools: the standard middleware registers
  // ls, read_file, write_file, edit_file, delete, glob, grep and task. The
  // allowlist is the narrowest the middleware permits (`read_file` is
  // mandatory) and `task` comes from the subagent middleware regardless, so
  // the floor is those two — pointed at an empty in-memory backend, and the
  // prompt tells the model not to reach for them.
  const agent = createDeepAgent({
    model,
    systemPrompt,
    tools: [],
    subagents: [],
    middleware: [createFilesystemMiddleware({ tools: ["read_file"], backend: new StateBackend() })],
  });

  return {
    systemPrompt,
    async generate(turn, signal) {
      const result = await agent.invoke(
        { messages: [new HumanMessage(buildTurnMessage(turn))] },
        signal ? { signal } : undefined,
      );
      const raw = lastText(result.messages as BaseMessage[]);
      const envelope = splitUIEnvelope(raw);

      if (envelope.a2uiInner === null || !envelope.closed) {
        throw new SurfaceGenerationError("The model returned no <a2ui-json> surface.", envelope.visibleText);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(envelope.a2uiInner);
      } catch (error) {
        throw new SurfaceGenerationError("The <a2ui-json> payload is not valid JSON.", (error as Error).message);
      }

      let messages: SpecA2UIMessage[];
      try {
        messages = scoped.parse(payload);
      } catch (error) {
        throw new SurfaceGenerationError("The surface failed this app's catalog validation.", (error as Error).message);
      }

      // The same checks the hand-written turns are held to. A failure here is
      // the prompt's problem, not the user's, so it reads as a generation
      // failure rather than a surface that quietly misbehaves.
      try {
        assertNoAgentDataWrites(messages);
        const components = messages.flatMap((message) =>
          "updateComponents" in message ? message.updateComponents.components : []) as ComponentDefinition[];
        assertWhatYouSeeIsWhatYouSubmit(components, { identityPaths: options.identityPaths ?? [] });
      } catch (error) {
        throw new SurfaceGenerationError("The surface breaks this app's rules.", (error as Error).message);
      }

      return { text: envelope.visibleText.trim(), messages };
    },
  };
}
