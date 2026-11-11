/**
 * Plays one turn of a conversation about a map: the model calls map tools,
 * then answers in a sentence, a surface, or both.
 *
 * The surface goes through one tool, `send_ui`, which takes A2UI Express and
 * refuses with what to fix, so the model repairs it inside the same turn.
 * Compiling and the catalog's own checks are `@a2ui/agent`'s; what is checked
 * here is this app's, as it stands today and open to change with live runs:
 *
 * - every turn gets its own surface and binds only what this turn's queries
 *   produced: a path into an earlier turn's result would render blank;
 * - a binding inside a row template names a column the rows have;
 * - the model does not write the data model, because what it would write is
 *   a copy of values the Host already put there;
 * - a button names an action something answers: a map action runs directly,
 *   `ask` comes back as the user's next message.
 */

import { createDeepAgent, createFilesystemMiddleware, StateBackend } from "deepagents/browser";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";

import type { Catalog, ComponentApi } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { absolutePaths, componentsOf, dataWrites, eventNames, templateScopes } from "@agentic-workspace/a2ui/tree.js";
import { ArcGISResponsesModel } from "@agentic-workspace/core/model/arcgis-responses-model.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ContractTool, ANY_ARGUMENTS, lastText } from "@agentic-workspace/core/model/tool-loop.js";
import type { MapResult } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { ASK_ACTION, buildMapSystemPrompt, buildMapTurnMessage, CLICKABLE_ACTIONS, type MapTurnContext } from "./map-prompt.js";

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
  readonly catalog: Catalog<ComponentApi>;
  readonly session: MapSession;
  /** What the app is for: the binding's intent, written by the builder. */
  readonly intent: string;
  readonly connection?: ConnectionSettings;
  /** Overrides the transport. Tests pass a scripted model. */
  readonly model?: BaseLanguageModel;
  /** Every tool call, with the first line of what the model was told. */
  onCalled?(name: string, summary: string): void;
}

export interface MapTurnOutcome {
  readonly text: string;
  /** The surface to draw — a `createSurface` with its components — or empty when the turn answered in words. */
  readonly surface: readonly AgentToRendererMessage[];
  /** Results this turn's queries produced, in order. The surface binds these. */
  readonly results: readonly MapResult[];
  readonly called: readonly string[];
}

export interface MapAgent {
  readonly systemPrompt: string;
  generate(turn: MapTurnContext, signal?: AbortSignal): Promise<MapTurnOutcome>;
}

interface Submission {
  accepted: AgentToRendererMessage[] | null;
  readonly rejections: string[];
  readonly results: MapResult[];
  readonly called: string[];
}

/** The `/results/<id>` a surface binds or iterates. */
function referencedResults(messages: readonly AgentToRendererMessage[]): string[] {
  const ids = absolutePaths(componentsOf(messages)).map((path) => /^\/results\/([^/]+)/.exec(path)?.[1]);
  return [...new Set(ids.filter((id): id is string => id !== undefined))];
}

/**
 * Inside a template over a result's rows, every relative binding names a
 * column of those rows. A name that is not one binds nothing, silently: a Text
 * renders blank, and a button's context arrives without the value — found
 * live as a locate button refused on click, after the surface was accepted.
 */
function unknownRowColumns(messages: readonly AgentToRendererMessage[], results: readonly MapResult[], catalog: Catalog<ComponentApi>): string[] {
  const problems: string[] = [];
  for (const scope of templateScopes(componentsOf(messages), catalog.componentRefMap)) {
    const resultId = /^\/results\/([^/]+)\/rows$/.exec(scope.path)?.[1];
    const result = results.find((entry) => entry.id === resultId);
    if (!result) continue;
    const reported = new Set<string>();
    for (const { componentId, name } of scope.bindings) {
      if (result.columns.includes(name) || reported.has(`${componentId}/${name}`)) continue;
      reported.add(`${componentId}/${name}`);
      problems.push(`component "${componentId}" in the template over ${scope.path} binds "${name}", which its rows do not have`
        + ` (each row has: ${result.columns.join(", ")})`);
    }
  }
  return problems;
}

export function createMapAgent(options: MapAgentOptions): MapAgent {
  const { catalog, session, intent, connection } = options;
  const sendUi = createSendUi(catalog);
  const systemPrompt = buildMapSystemPrompt({ intent, sendTool: sendUi.name, uiContract: sendUi.prompt });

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
    const send = new ContractTool({
      name: sendUi.name,
      description: sendUi.description,
      schema: sendUi.parameters as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        let messages: AgentToRendererMessage[];
        try {
          messages = sendUi.parse(args, turn.surfaceId);
        } catch (error) {
          return refuse(submission, error);
        }
        const written = dataWrites(messages);
        if (written.length > 0) {
          return refuse(submission, new Error(`the surface writes the data model at ${written.join(", ")}`),
            "Remove every $/path = ... assignment. Query results are already in the data model at the paths the query reported; bind to them, or write fixed wording as a literal.");
        }
        const available = submission.results.map((result) => result.id);
        const stale = referencedResults(messages).filter((id) => !available.includes(id));
        if (stale.length > 0) {
          return refuse(submission, new Error(`it binds /results/${stale.join(", /results/")}, which this turn did not produce`),
            available.length > 0
              ? `This turn's data model holds only ${available.map((id) => `$/results/${id}`).join(", ")}. Bind to those, or call queryFeatures again for what you need.`
              : "This turn has run no query, so its data model is empty. Call queryFeatures for the data first, or draw without bindings.");
        }
        const unknownColumns = unknownRowColumns(messages, submission.results, catalog);
        if (unknownColumns.length > 0) {
          return refuse(submission, new Error(unknownColumns.join("; ")),
            "Inside a row template a path is relative to the row and must be one of its columns exactly, case included —"
            + ' the feature id is "objectId", whatever the layer calls its id field.');
        }
        const unknownActions = eventNames(componentsOf(messages)).filter((name) => !CLICKABLE_ACTIONS.includes(name));
        if (unknownActions.length > 0) {
          return refuse(submission, new Error(`a button's event is ${[...new Set(unknownActions)].map((name) => `"${name}"`).join(", ")}, which nothing answers`),
            `Use one of ${CLICKABLE_ACTIONS.join(", ")}. For anything else the user might want next, use Event("${ASK_ACTION}", {text: "<the request, as the user would say it>"}).`);
        }
        submission.accepted = messages;
        return `Surface accepted and ready to show. Do not call ${sendUi.name} again; reply with one short sentence for the user.`;
      },
    });

    const tools = session.tools({
      onResult: (result) => submission.results.push(result),
      onCalled: (name, text) => {
        submission.called.push(name);
        options.onCalled?.(name, text.split("\n")[0] ?? "");
      },
    });

    return createDeepAgent({
      model,
      systemPrompt,
      tools: [send, ...tools],
      subagents: [],
      middleware: [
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
      const submission: Submission = { accepted: null, rejections: [], results: [], called: [] };
      const result = await buildAgent(turn, submission).invoke(
        { messages: [new HumanMessage(buildMapTurnMessage(turn))] },
        signal ? { signal } : undefined,
      );
      const text = lastText(result.messages as BaseMessage[]).trim();
      if (submission.accepted === null && submission.rejections.length >= MAX_SURFACE_ATTEMPTS) {
        throw new TurnError(`The model could not produce a surface this app accepts within ${MAX_SURFACE_ATTEMPTS} attempts.`, submission.rejections.at(-1));
      }
      if (!text && submission.accepted === null) {
        throw new TurnError("The turn ended with neither an answer nor a surface.");
      }
      return {
        text,
        surface: submission.accepted ?? [],
        results: submission.results,
        called: submission.called,
      };
    },
  };
}
