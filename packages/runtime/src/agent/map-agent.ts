/**
 * Plays one turn of a conversation about a map: the model calls map tools,
 * then answers in a sentence, a surface, or both.
 *
 * The surface goes through one tool, `send_ui`, which takes A2UI Express and
 * refuses with what to fix, so the model repairs it inside the same turn.
 * Compiling and the catalog's own checks are `@a2ui/agent`'s; the checks of
 * each catalog part come with it (`ComposedCatalog.checks`); what is checked
 * for a map app is listed here, each where it lives, as it stands today and
 * open to change with live runs:
 *
 * - the surface binds the results the session holds, by paths and columns
 *   they have, and writes no data (`result-bindings.ts`);
 * - a button names an action something answers (`actions.ts`).
 */

import { createDeepAgent, createFilesystemMiddleware, StateBackend } from "deepagents/browser";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, sentenceOf, SurfaceRefusal, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { ArcGISResponsesModel } from "@agentic-workspace/core/model/arcgis-responses-model.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ContractTool, ANY_ARGUMENTS, endWhen, lastText, reportActivity, type TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import { replyScope, type MapResult } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { knownActions } from "./actions.js";
import { buildMapSystemPrompt, buildMapTurnMessage, type MapTurnContext } from "./map-prompt.js";
import { boundResults, resultBindingChecks, surfaceTargets } from "./result-bindings.js";

/** Submissions one turn may make: an attempt, a correction, and one more. */
export const MAX_SURFACE_ATTEMPTS = 3;

/** See the agent this replaced: low enough that an oversized result is evicted to a file, not inlined. */
export const TOOL_RESULT_TOKEN_LIMIT = 1500;

export class TurnError extends Error {
  constructor(message: string, readonly detail?: string) {
    super(message);
  }
}

export interface MapAgentOptions {
  /** What answers are drawn with; the agent needs its schemas, not its implementations. */
  readonly catalog: ComposedCatalog<ComponentApi>;
  readonly session: MapSession;
  /** What the app is for: the binding's intent, written by the builder. */
  readonly intent: string;
  readonly guidance?: string;
  readonly connection?: ConnectionSettings;
  /** Overrides the transport. Tests pass a scripted model. */
  readonly model?: BaseLanguageModel;
  /** Every tool call, with the first line of what the model was told. */
  onCalled?(name: string, summary: string): void;
  /** Each model call and tool call as it starts. */
  onActivity?(activity: TurnActivity): void;
}

export interface MapTurnOutcome {
  readonly text: string;
  /** The surface to draw — a `createSurface` with its components — or empty when the turn answered in words. */
  readonly surface: readonly AgentToRendererMessage[];
  /** What the surface's data model holds: this turn's results, in order, then any earlier one it binds. */
  readonly results: readonly MapResult[];
  /** What this answer presents, or the successful operations behind a text answer. Never the incidental map focus. */
  readonly targets: readonly string[];
  readonly called: readonly string[];
}

export interface MapAgent {
  readonly systemPrompt: string;
  generate(turn: MapTurnContext, signal?: AbortSignal): Promise<MapTurnOutcome>;
}

interface Submission {
  accepted: AgentToRendererMessage[] | null;
  /** The sentence the accepted call said under its surface. */
  said?: string;
  readonly rejections: string[];
  readonly results: MapResult[];
  readonly targets: Set<string>;
  readonly called: string[];
}

export function createMapAgent(options: MapAgentOptions): MapAgent {
  const { catalog, session, intent, connection } = options;
  const sendUi = createSendUi(catalog.catalog, {
    macros: catalog.macros,
    checks: [...resultBindingChecks(session.results, catalog), ...catalog.checks, knownActions],
  });
  const systemPrompt = buildMapSystemPrompt({ intent, ...(options.guidance ? { guidance: options.guidance } : {}), sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: catalog.examples });

  const model = options.model ?? (() => {
    if (!connection) throw new Error("a map agent needs a connection or an explicit model");
    return new ArcGISResponsesModel({
      baseURL: connection.baseURL,
      model: connection.model,
      getArcGISToken: () => connection.getToken?.() ?? connection.token,
      onAuthenticationRejected: connection.onCredentialRejected,
    });
  })();

  function refuse(submission: Submission, error: unknown, advice?: string): string {
    const reason = error instanceof Error ? error.message : String(error);
    submission.rejections.push(reason);
    const remaining = MAX_SURFACE_ATTEMPTS - submission.rejections.length;
    return [
      `This surface was not accepted (attempt ${submission.rejections.length} of ${MAX_SURFACE_ATTEMPTS}). It has not been shown to the user.`,
      `What is wrong: ${reason}`,
      ...(advice ? [`What to do: ${advice}`] : []),
      remaining > 0
        ? `Call ${sendUi.name} again with the whole corrected surface, changing only what this message names. ${remaining} attempt${remaining === 1 ? "" : "s"} left.`
        : `No attempts are left. Do not call ${sendUi.name} again; answer in plain text.`,
    ].join("\n");
  }

  function buildAgent(turn: MapTurnContext, submission: Submission) {
    const scope = turn.reply && replyScope(session.results, turn.reply.targets);
    const send = new ContractTool({
      name: sendUi.name,
      description: sendUi.description,
      schema: sendUi.parameters as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        let messages: AgentToRendererMessage[];
        try {
          messages = sendUi.parse(args, turn.surfaceId);
          if (scope) {
            const outside = surfaceTargets(messages, session.results).find(handle => !scope.allows(handle));
            if (outside) throw new Error(scope.refusal(outside));
          }
        } catch (error) {
          return refuse(submission, error, error instanceof SurfaceRefusal ? error.advice : undefined);
        }
        submission.accepted = messages;
        submission.said = sentenceOf(args);
        // The turn ends here (`endWhen`): the sentence came with the surface.
        return "Surface accepted and shown.";
      },
    });

    const tools = session.tools({
      onResult: (result) => submission.results.push(result),
      onTarget: handle => submission.targets.add(handle),
      onCalled: (name, text) => {
        submission.called.push(name);
        options.onCalled?.(name, text.split("\n")[0] ?? "");
      },
    }, scope);

    return createDeepAgent({
      model,
      systemPrompt,
      tools: [send, ...tools],
      subagents: [],
      middleware: [
        // A turn that drew is done: no model call for a sentence it already said.
        endWhen(() => submission.accepted !== null),
        reportActivity((activity) => options.onActivity?.(activity)),
        createFilesystemMiddleware({
          tools: ["read_file"],
          backend: new StateBackend(),
          toolTokenLimitBeforeEvict: TOOL_RESULT_TOKEN_LIMIT,
        }),
      ],
    });
  }

  return {
    systemPrompt,
    async generate(turn, signal) {
      const submission: Submission = { accepted: null, rejections: [], results: [], targets: new Set(), called: [] };
      const result = await buildAgent(turn, submission).invoke(
        { messages: [new HumanMessage(buildMapTurnMessage(turn))] },
        signal ? { signal } : undefined,
      );
      const text = submission.accepted ? submission.said ?? "" : lastText(result.messages as BaseMessage[]).trim();
      if (submission.accepted === null && submission.rejections.length >= MAX_SURFACE_ATTEMPTS) {
        throw new TurnError(`The model could not produce a surface this app accepts within ${MAX_SURFACE_ATTEMPTS} attempts.`, submission.rejections.at(-1));
      }
      if (!text && submission.accepted === null) {
        throw new TurnError("The turn ended with neither an answer nor a surface.");
      }
      const bound = submission.accepted ? boundResults(submission.accepted) : [];
      const displayed = submission.accepted ? surfaceTargets(submission.accepted, session.results) : [];
      const earlier = bound.filter((id) => !submission.results.some((result) => result.id === id))
        .map((id) => session.results.get(id)).filter((result): result is MapResult => result !== undefined);
      return {
        text,
        surface: submission.accepted ?? [],
        results: [...submission.results, ...earlier],
        targets: displayed.length ? displayed : [...submission.targets],
        called: submission.called,
      };
    },
  };
}
