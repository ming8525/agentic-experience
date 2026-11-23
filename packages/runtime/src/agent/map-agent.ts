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

import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, sentenceOf, SurfaceRefusal, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ContractTool, ANY_ARGUMENTS, lastText, type TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import { Attempts, createTurnAgent, MAX_ATTEMPTS, modelFor } from "@agentic-workspace/core/model/turn-agent.js";
import { replyScope, type KeptCondition, type MapResult } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { knownActions } from "./actions.js";
import { buildMapSystemPrompt, buildMapTurnMessage, type MapTurnContext } from "./map-prompt.js";
import { boundResults, resultBindingChecks, surfaceTargets } from "./result-bindings.js";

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
  /** Conditions of earlier questions that what this answer presents keeps (`MapResult.kept`). */
  readonly kept: readonly KeptCondition[];
}

export interface MapAgent {
  readonly systemPrompt: string;
  generate(turn: MapTurnContext, signal?: AbortSignal): Promise<MapTurnOutcome>;
}

interface Submission {
  accepted: AgentToRendererMessage[] | null;
  /** The sentence the accepted call said under its surface. */
  said?: string;
  readonly attempts: Attempts;
  readonly results: MapResult[];
  readonly targets: Set<string>;
  readonly called: string[];
  /** What the filters the model set kept of earlier questions. */
  readonly kept: KeptCondition[];
}

export function createMapAgent(options: MapAgentOptions): MapAgent {
  const { catalog, session, intent, connection } = options;
  const sendUi = createSendUi(catalog.catalog, {
    macros: catalog.macros,
    checks: [...resultBindingChecks(session.results, catalog), ...catalog.checks, knownActions],
  });
  const systemPrompt = buildMapSystemPrompt({ intent, ...(options.guidance ? { guidance: options.guidance } : {}), sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: catalog.examples });

  const model = modelFor(options.model, connection, "a map agent");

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
          return submission.attempts.refuse(sendUi.name, error, error instanceof SurfaceRefusal ? error.advice : undefined);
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
      onKept: kept => submission.kept.push(...kept),
      onCalled: (name, text) => {
        submission.called.push(name);
        options.onCalled?.(name, text.split("\n")[0] ?? "");
      },
    }, scope);

    return createTurnAgent({
      model, systemPrompt, tools: [send, ...tools],
      done: () => submission.accepted !== null,
      onActivity: (activity) => options.onActivity?.(activity),
    });
  }

  return {
    systemPrompt,
    async generate(turn, signal) {
      const submission: Submission = { accepted: null, attempts: new Attempts(), results: [], targets: new Set(), called: [], kept: [] };
      const result = await buildAgent(turn, submission).invoke(
        { messages: [new HumanMessage(buildMapTurnMessage(turn))] },
        signal ? { signal } : undefined,
      );
      const text = submission.accepted ? submission.said ?? "" : lastText(result.messages as BaseMessage[]).trim();
      if (submission.accepted === null && submission.attempts.exhausted) {
        throw new TurnError(`The model could not produce a surface this app accepts within ${MAX_ATTEMPTS} attempts.`, submission.attempts.reasons.at(-1));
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
        // What a surface presents is what it binds, and the map it filtered; a sentence rests on every query of the turn.
        kept: [...submission.results.filter((result) => !submission.accepted || bound.includes(result.id)).flatMap((result) => result.kept ?? []), ...submission.kept]
          .filter((entry, index, all) => all.findIndex((other) => other.from === entry.from && other.where === entry.where) === index),
      };
    },
  };
}
