/**
 * Plays one turn of a conversation about a map: the model calls map tools,
 * then answers in a sentence, a surface, or both.
 *
 * The surface goes through one tool, `send_ui`, which takes A2UI Express and
 * refuses with what to fix, so the model repairs it inside the same turn.
 * Compiling and the catalog's own checks are `@a2ui/agent`'s; what is checked
 * here is this app's, as it stands today and open to change with live runs:
 *
 * - every turn gets its own surface, and binds results the session holds —
 *   this turn's or an earlier one's; the Host puts each it binds in the data
 *   model, so a path to a result that does not exist would render blank;
 * - a binding into a result names something it has: a column its rows have,
 *   a row it kept;
 * - a chart draws a result's rows, bound, and names their columns — a field
 *   that is not there draws an empty chart, silently;
 * - the model does not write the data model: values are bound from what the
 *   queries returned, and the words about them are the model's;
 * - a button names an action something answers: a map action runs directly,
 *   `ask` comes back as the user's next message.
 */

import { createDeepAgent, createFilesystemMiddleware, StateBackend } from "deepagents/browser";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";

import type { Catalog, ComponentApi } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { specReads } from "@agentic-workspace/a2ui/chart.js";
import { absolutePaths, componentsOf, dataWrites, eventNames, templateScopes } from "@agentic-workspace/a2ui/tree.js";
import { ArcGISResponsesModel } from "@agentic-workspace/core/model/arcgis-responses-model.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ContractTool, ANY_ARGUMENTS, lastText } from "@agentic-workspace/core/model/tool-loop.js";
import { resultDataModel, type MapResult } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { ANSWER_MACROS } from "../ui/answer-catalog.js";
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
  /** What the surface's data model holds: this turn's results, in order, then any earlier one it binds. */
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
 * Every binding into a result names something it has. A name that is not
 * there binds nothing, silently: a Text renders blank, and a button's context
 * arrives without the value — found live as a locate button refused on click,
 * after the surface was accepted.
 *
 * Inside a template over a result's rows, a relative path names a column; an
 * absolute path names a part of the result, and into its rows, a row it kept
 * and one of that row's columns.
 */
function unknownResultPaths(messages: readonly AgentToRendererMessage[], held: (id: string) => MapResult | undefined, catalog: Catalog<ComponentApi>): string[] {
  const problems: string[] = [];
  const components = componentsOf(messages);
  for (const scope of templateScopes(components, catalog.componentRefMap)) {
    const resultId = /^\/results\/([^/]+)\/rows$/.exec(scope.path)?.[1];
    const result = resultId === undefined ? undefined : held(resultId);
    if (!result) continue;
    const reported = new Set<string>();
    for (const { componentId, name } of scope.bindings) {
      if (result.columns.includes(name) || reported.has(`${componentId}/${name}`)) continue;
      reported.add(`${componentId}/${name}`);
      problems.push(`component "${componentId}" in the template over ${scope.path} binds "${name}", which its rows do not have`
        + ` (each row has: ${result.columns.join(", ")})`);
    }
  }
  for (const path of absolutePaths(components)) {
    const [, id, part, index, column] = /^\/results\/([^/]+)(?:\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?)?/.exec(path) ?? [];
    const result = id === undefined ? undefined : held(id);
    if (!result || part === undefined) continue;
    const parts = Object.keys(resultDataModel(result));
    if (!parts.includes(part)) {
      problems.push(`${path} names "${part}", which a result does not have (it has: ${parts.join(", ")})`);
    } else if (part === "rows" && index !== undefined && !(/^\d+$/.test(index) && Number(index) < result.rows.length)) {
      problems.push(`${path} names row "${index}", but ${id} kept rows 0 to ${result.rows.length - 1}`);
    } else if (part === "rows" && column !== undefined && !result.columns.includes(column)) {
      problems.push(`${path} names "${column}", which ${id}'s rows do not have (each row has: ${result.columns.join(", ")})`);
    }
  }
  return problems;
}

/**
 * Every chart's data is a result's rows, bound, and every field it names is a
 * column of them or one the spec makes. Data written out is values typed by
 * the model; data from anywhere else is not the map's.
 */
function chartProblems(messages: readonly AgentToRendererMessage[], held: (id: string) => MapResult | undefined): string[] {
  const problems: string[] = [];
  for (const chart of componentsOf(messages).filter((component) => component.component === "VegaChart")) {
    const reads = specReads(chart["spec"]);
    const bound = reads.data.map((data) => {
      const path = ((data as { values?: { "@path"?: unknown } } | null)?.values)?.["@path"];
      return typeof path === "string" ? /^\/results\/([^/]+)\/rows$/.exec(path)?.[1] : undefined;
    });
    if (reads.data.length === 0 || bound.includes(undefined) || reads.elsewhere.length > 0) {
      problems.push(`chart "${chart.id}" ${reads.elsewhere.length > 0 ? `names data by ${reads.elsewhere.join(", ")}` : "has data that is not a result's rows"};`
        + " its data is {values: $/results/<id>/rows}");
      continue;
    }
    const columns = new Set([...bound.flatMap((id) => held(id!)?.columns ?? []), ...reads.made]);
    const unknown = reads.fields.filter((field) => !columns.has(field));
    if (unknown.length > 0 && bound.every((id) => held(id!))) {
      problems.push(`chart "${chart.id}" names ${unknown.map((field) => `"${field}"`).join(", ")}, which its rows do not have`
        + ` (each row has: ${[...new Set(bound.flatMap((id) => held(id!)!.columns))].join(", ")})`);
    }
  }
  return problems;
}

export function createMapAgent(options: MapAgentOptions): MapAgent {
  const { catalog, session, intent, connection } = options;
  const sendUi = createSendUi(catalog, { macros: ANSWER_MACROS });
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
            "Remove every $/path = ... assignment. Query results are already in the data model at the paths the query reported; bind to them. Words about them — titles, labels, a reading — are literals.");
        }
        const held = session.results.list().map((result) => result.id);
        const stale = referencedResults(messages).filter((id) => !held.includes(id));
        if (stale.length > 0) {
          return refuse(submission, new Error(`it binds /results/${stale.join(", /results/")}, which this conversation has no result for`),
            held.length > 0
              ? `The results so far are ${held.map((id) => `$/results/${id}`).join(", ")}. Bind to those, or call queryFeatures for what you need.`
              : "No query has run yet, so there is nothing to bind. Call queryFeatures for the data first, or draw without bindings.");
        }
        const unknownPaths = unknownResultPaths(messages, (id) => session.results.get(id), catalog);
        if (unknownPaths.length > 0) {
          return refuse(submission, new Error(unknownPaths.join("; ")),
            "Inside a row template a path is relative to the row and must be one of its columns exactly, case included —"
            + ' the feature id is "objectId", whatever the layer calls its id field. One row\'s value is $/results/<id>/rows/<n>/<column>.');
        }
        const charts = chartProblems(messages, (id) => session.results.get(id));
        if (charts.length > 0) {
          return refuse(submission, new Error(charts.join("; ")),
            "Bind a chart's data to the rows a query returned — data: {values: $/results/<id>/rows} — and name their columns exactly as fields; call queryFeatures for rows a chart needs.");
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
      const bound = submission.accepted ? referencedResults(submission.accepted) : [];
      const earlier = bound.filter((id) => !submission.results.some((result) => result.id === id))
        .map((id) => session.results.get(id)).filter((result): result is MapResult => result !== undefined);
      return {
        text,
        surface: submission.accepted ?? [],
        results: [...submission.results, ...earlier],
        called: submission.called,
      };
    },
  };
}
