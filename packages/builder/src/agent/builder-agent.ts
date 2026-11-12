/**
 * One turn of the builder's conversation: the model reads the map and the
 * definition so far, and writes the definition with its tools.
 *
 * The harness is the app's (deepagents, the filesystem middleware narrowed to
 * `read_file`, the ArcGIS transport), not a hand-written loop. Two tools would
 * fit in twenty lines of loop, but the transport's quirks — no reasoning
 * replayed between rounds, the tool-call shapes it accepts — are handled and
 * tested once, there, and the builder is meant to grow into the same kind of
 * agent the app has.
 *
 * The tools are where the rules are kept: the limits are the ones a saved
 * definition is checked against (`checkIntent`, `checkTitle`, `checkCatalogs`, `checkStarters`), so nothing the
 * conversation writes can fail at save; and with no map open there is nothing
 * to write an intent about, so both refuse.
 */

import { createDeepAgent, createFilesystemMiddleware, StateBackend } from "deepagents/browser";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";

import { ArcGISResponsesModel } from "@agentic-workspace/core/model/arcgis-responses-model.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ANY_ARGUMENTS, ContractTool, lastText, reportActivity, type TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import {
  APP_CATALOGS, checkCatalogs, checkIntent, checkStarters, checkTitle,
  MAX_INTENT_CHARACTERS, MAX_STARTER_CHARACTERS, MAX_STARTERS, MAX_TITLE_CHARACTERS, type AppCatalogName,
} from "@agentic-workspace/definition/app-definition.js";
import { BUILDER_SYSTEM_PROMPT, buildBuilderTurnMessage, type BuilderMapContext, type BuilderTurnContext } from "./builder-prompt.js";

/** Low enough that nothing a tool says is evicted to a file; these replies are a sentence. */
const TOOL_RESULT_TOKEN_LIMIT = 1500;

/** The definition being built, as the tools see it. */
export interface BuilderDraft {
  map(): BuilderMapContext | null;
  title(): string;
  intent(): string;
  catalogs(): readonly AppCatalogName[];
  starters(): readonly string[];
  setTitle(title: string): void;
  setIntent(intent: string): void;
  setCatalogs(catalogs: readonly AppCatalogName[]): void;
  setStarters(starters: readonly string[]): void;
}

export interface BuilderAgentOptions {
  readonly draft: BuilderDraft;
  readonly connection?: ConnectionSettings;
  /** Overrides the transport. Tests pass a scripted model. */
  readonly model?: BaseLanguageModel;
  onCalled?(name: string, summary: string): void;
  /** Each model call and tool call as it starts. */
  onActivity?(activity: TurnActivity): void;
}

export interface BuilderTurnOutcome {
  readonly text: string;
  readonly called: readonly string[];
}

export interface BuilderAgent {
  readonly systemPrompt: string;
  generate(turn: Omit<BuilderTurnContext, "map" | "title" | "intent" | "catalogs" | "starters">, signal?: AbortSignal): Promise<BuilderTurnOutcome>;
}

const NO_MAP = "No web map is open, so there is nothing to describe yet. Tell the author to choose a web map with the Map button in the header; do not call this tool again until they have.";

export function createBuilderAgent(options: BuilderAgentOptions): BuilderAgent {
  const { draft } = options;
  const model = options.model ?? (() => {
    const { connection } = options;
    if (!connection) throw new Error("a builder agent needs a connection or an explicit model");
    return new ArcGISResponsesModel({ baseURL: connection.baseURL, model: connection.model, getArcGISToken: () => connection.getToken?.() ?? connection.token,
      onAuthenticationRejected: connection.onCredentialRejected });
  })();

  function tool(name: string, description: string, property: string, propertySchema: object, write: (value: unknown) => string, called: string[]) {
    return new ContractTool({
      name,
      description,
      schema: {
        type: "object",
        properties: { [property]: propertySchema },
        required: [property],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(name);
        let text: string;
        if (!draft.map()) {
          text = `${name} was refused: ${NO_MAP}`;
        } else {
          try {
            text = write((args as Record<string, unknown> | null)?.[property]);
          } catch (error) {
            text = `${name} was refused: ${error instanceof Error ? error.message : String(error)} Call ${name} again with a corrected ${property}.`;
          }
        }
        options.onCalled?.(name, text.split("\n")[0] ?? "");
        return text;
      },
    });
  }

  function buildAgent(called: string[]) {
    const tools = [
      tool("setIntent", `Writes the app's intent: what the app is for, addressed to the app's assistant. At most ${MAX_INTENT_CHARACTERS} characters.`, "intent", { type: "string", maxLength: MAX_INTENT_CHARACTERS }, (value) => {
        const intent = checkIntent(value);
        draft.setIntent(intent);
        return `The intent is now (${intent.length} characters): ${intent}`;
      }, called),
      tool("setTitle", `Writes the app's title. At most ${MAX_TITLE_CHARACTERS} characters.`, "title", { type: "string", maxLength: MAX_TITLE_CHARACTERS }, (value) => {
        const title = checkTitle(value);
        if (!title) throw new Error("title is empty; give the app a few words.");
        draft.setTitle(title);
        return `The title is now: ${title}`;
      }, called),
      tool("setCatalogs", "Writes which catalogs the app's answers may draw with, beyond layout and the map's buttons, which every app has. The whole list each time; [] for none.", "catalogs",
        { type: "array", items: { type: "string", enum: [...APP_CATALOGS] } }, (value) => {
          const catalogs = checkCatalogs(value);
          draft.setCatalogs(catalogs);
          return `The catalogs are now: ${catalogs.join(", ") || "none"}`;
        }, called),
      tool("setStarters", `Writes the questions the app opens with, shown to its users as buttons. The whole list each time; at most ${MAX_STARTERS}, each at most ${MAX_STARTER_CHARACTERS} characters.`, "starters",
        { type: "array", maxItems: MAX_STARTERS, items: { type: "string", maxLength: MAX_STARTER_CHARACTERS } }, (value) => {
          const starters = checkStarters(value);
          draft.setStarters(starters);
          return `The starters are now: ${starters.map((text) => JSON.stringify(text)).join(", ") || "none"}`;
        }, called),
    ];
    return createDeepAgent({
      model,
      systemPrompt: BUILDER_SYSTEM_PROMPT,
      tools,
      subagents: [],
      middleware: [
        reportActivity((activity) => options.onActivity?.(activity)),
        createFilesystemMiddleware({ tools: ["read_file"], backend: new StateBackend(), toolTokenLimitBeforeEvict: TOOL_RESULT_TOKEN_LIMIT }),
      ],
    });
  }

  return {
    systemPrompt: BUILDER_SYSTEM_PROMPT,
    async generate(turn, signal) {
      const called: string[] = [];
      const message = buildBuilderTurnMessage({ ...turn, map: draft.map(), title: draft.title(), intent: draft.intent(), catalogs: draft.catalogs(), starters: draft.starters() });
      const result = await buildAgent(called).invoke({ messages: [new HumanMessage(message)] }, signal ? { signal } : undefined);
      const text = lastText(result.messages as BaseMessage[]).trim();
      if (!text && called.length === 0) throw new Error("The turn ended with neither an answer nor a change.");
      return { text, called };
    },
  };
}
