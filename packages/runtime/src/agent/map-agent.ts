/**
 * Plays one turn of a conversation about a map: the model calls map tools,
 * then answers in a sentence, a surface, or both.
 *
 * Kept from the agent this replaces, because each was paid for in a live run:
 * the surface goes through one tool whose refusals the model can read and
 * repair inside the same turn; a refusal about `child`/`children` says what
 * the flattened schema drops (they hold another component's id, never text);
 * the model may not write the data model, because what it would write is a
 * copy of values the Host already put there.
 *
 * New, because a chat about a map is not one screen replaced each turn: every
 * turn gets its own surface, and binds only what this turn's queries produced.
 * A path into an earlier turn's result would render blank — that surface's
 * data model is not this one's — so it is refused here rather than drawn.
 * A button may only name an action something answers: a map action runs
 * directly, `ask` comes back as the user's next message. Anything else would
 * be a click that silently does nothing.
 */

import { createDeepAgent, createFilesystemMiddleware, StateBackend } from "deepagents/browser";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";

import type { ScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import {
  assertNoAgentDataWrites,
  assertReferencedComponentsExist,
  type ComponentDefinition,
} from "@agentic-workspace/core/a2ui/regions.js";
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
  readonly scoped: ScopedCatalog;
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
  /** The components to draw, without `createSurface`; empty when the turn answered in words. */
  readonly components: readonly SpecA2UIMessage[];
  /** Results this turn's queries produced, in order. The surface binds these. */
  readonly results: readonly MapResult[];
  readonly called: readonly string[];
}

export interface MapAgent {
  readonly systemPrompt: string;
  generate(turn: MapTurnContext, signal?: AbortSignal): Promise<MapTurnOutcome>;
}

interface Submission {
  accepted: SpecA2UIMessage[] | null;
  readonly rejections: string[];
  readonly results: MapResult[];
  readonly called: string[];
}

/** Absolute `/results/<id>` references anywhere in a component tree. */
function referencedResults(components: readonly ComponentDefinition[]): string[] {
  const text = JSON.stringify(components);
  return [...new Set([...text.matchAll(/"\/results\/([^/"]+)/g)].map((match) => match[1]!))];
}

/** Every `action.event.name` a component tree carries. */
function actionNames(components: readonly ComponentDefinition[]): string[] {
  const names: string[] = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const record = node as Record<string, unknown>;
    const event = (record["action"] as { event?: { name?: unknown } } | undefined)?.event;
    if (typeof event?.name === "string") names.push(event.name);
    Object.values(record).forEach(visit);
  };
  visit(components);
  return names;
}

/** The names a row-relative binding reads: `{ path: "<column>" }`, and `${<column>}` inside a formatString. */
function relativeNames(value: unknown, skip: ReadonlySet<string>, into: string[] = []): string[] {
  if (typeof value === "string") {
    for (const match of value.matchAll(/\$\{([A-Za-z_][^{}/()\s:]*)\}/g)) into.push(match[1]!.split("/")[0]!);
    return into;
  }
  if (!value || typeof value !== "object") return into;
  if (Array.isArray(value)) {
    value.forEach((item) => relativeNames(item, skip, into));
    return into;
  }
  const record = value as Record<string, unknown>;
  if (typeof record["path"] === "string" && !record["path"].startsWith("/") && !("componentId" in record)) {
    into.push(record["path"].split("/")[0]!);
  }
  for (const [key, inner] of Object.entries(record)) if (!skip.has(key)) relativeNames(inner, skip, into);
  return into;
}

/**
 * Inside a template over a result's rows, every relative binding names a
 * column of those rows. A name that is not one binds nothing, silently: a Text
 * renders blank, and a button's context arrives without the value — found
 * live as a locate button refused on click, after the surface was accepted.
 */
function unknownRowColumns(components: readonly ComponentDefinition[], results: readonly MapResult[], references: readonly string[]): string[] {
  const byId = new Map(components.map((component) => [String(component["id"]), component as Record<string, unknown>]));
  const skip = new Set(["id", "component", ...references]);
  const problems: string[] = [];
  for (const component of byId.values()) {
    const template = component["children"] as { componentId?: unknown; path?: unknown } | undefined;
    if (!template || Array.isArray(template) || typeof template.componentId !== "string" || typeof template.path !== "string") continue;
    const resultId = /^\/results\/([^/]+)\/rows$/.exec(template.path)?.[1];
    const result = results.find((entry) => entry.id === resultId);
    if (!result) continue;
    const seen = new Set<string>();
    const visit = (id: string) => {
      const node = byId.get(id);
      if (!node || seen.has(id)) return;
      seen.add(id);
      const unknown = [...new Set(relativeNames(node, skip))].filter((name) => !result.columns.includes(name));
      for (const name of unknown) {
        problems.push(`component "${id}" in the template over ${template.path} binds "${name}", which its rows do not have`
          + ` (each row has: ${result.columns.join(", ")})`);
      }
      for (const property of references) {
        const target = node[property];
        // A nested template starts its own scope; it is checked on its own.
        if (typeof target === "string") visit(target);
        else if (Array.isArray(target)) target.forEach((child) => typeof child === "string" && visit(child));
      }
    };
    visit(template.componentId);
  }
  return problems;
}

export function createMapAgent(options: MapAgentOptions): MapAgent {
  const { scoped, session, intent, connection } = options;
  const systemPrompt = buildMapSystemPrompt({ intent });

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
        ? `Call send_ui_to_client again with the whole corrected surface, changing only what this message names. ${remaining} attempt${remaining === 1 ? "" : "s"} left.`
        : "No attempts are left. Do not call send_ui_to_client again; answer in plain text.",
    ].join("\n");
  }

  const REFERENCE_ADVICE = `${scoped.referenceProperties.join(" and ")} hold the id of another component in the`
    + " same components array, never text. For a labelled button, define a Text component with its own id and"
    + ' point the button at it: { id: "zoomBtn", component: "Button", child: "zoomBtnLabel", action: ... } beside'
    + ' { id: "zoomBtnLabel", component: "Text", text: "..." }.';

  function referenceAdvice(error: unknown): string | undefined {
    const reason = error instanceof Error ? error.message : String(error);
    return scoped.referenceProperties.some((property) => reason.includes(`/${property}`) || reason.includes(`"${property}"`))
      ? REFERENCE_ADVICE
      : undefined;
  }

  function buildAgent(turn: MapTurnContext, submission: Submission) {
    const send = new ContractTool({
      name: scoped.sendTool.name,
      description: scoped.sendTool.description,
      schema: scoped.sendTool.parameters as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        let messages: SpecA2UIMessage[];
        try {
          messages = scoped.parseToolArguments(args, turn.surfaceId);
        } catch (error) {
          return refuse(submission, error, referenceAdvice(error));
        }
        const components = messages.flatMap((message) =>
          "updateComponents" in message ? message.updateComponents.components : []) as ComponentDefinition[];
        try {
          assertReferencedComponentsExist(components, scoped.referenceProperties);
        } catch (error) {
          return refuse(submission, error, REFERENCE_ADVICE);
        }
        try {
          assertNoAgentDataWrites(messages);
        } catch (error) {
          return refuse(submission, error,
            "Remove that updateDataModel message. Query results are already in the data model at the paths the query reported; bind to them, or write fixed wording as a literal.");
        }
        const available = submission.results.map((result) => result.id);
        const stale = referencedResults(components).filter((id) => !available.includes(id));
        if (stale.length > 0) {
          return refuse(submission, new Error(`it binds /results/${stale.join(", /results/")}, which this turn did not produce`),
            available.length > 0
              ? `This turn's data model holds only ${available.map((id) => `/results/${id}`).join(", ")}. Bind to those, or call queryFeatures again for what you need.`
              : "This turn has run no query, so its data model is empty. Call queryFeatures for the data first, or draw without bindings.");
        }
        const unknownColumns = unknownRowColumns(components, submission.results, scoped.referenceProperties);
        if (unknownColumns.length > 0) {
          return refuse(submission, new Error(unknownColumns.join("; ")),
            "Inside a row template a path is relative to the row and must be one of its columns exactly, case included —"
            + ' the feature id is "objectId", whatever the layer calls its id field.');
        }
        const unknownActions = actionNames(components).filter((name) => !CLICKABLE_ACTIONS.includes(name));
        if (unknownActions.length > 0) {
          return refuse(submission, new Error(`a button's action.event.name is ${unknownActions.map((name) => `"${name}"`).join(", ")}, which nothing answers`),
            `Use one of ${CLICKABLE_ACTIONS.join(", ")}. For anything else the user might want next, use "${ASK_ACTION}" with context { text: "<the request, as the user would say it>" }.`);
        }
        submission.accepted = messages;
        return "Surface accepted and ready to show. Do not call send_ui_to_client again; reply with one short sentence for the user.";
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
        components: (submission.accepted ?? []).filter((message) => !("createSurface" in message)),
        results: submission.results,
        called: submission.called,
      };
    },
  };
}
