import { BaseChatModel, type BaseChatModelCallOptions, type BindToolsInput } from "@langchain/core/language_models/chat_models";
import { AIMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import { convertToOpenAITool, isLangChainTool } from "@langchain/core/utils/function_calling";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import {
  ArcGISResponsesError, assertNotAborted, isAuthenticationCode,
  parseResponsesResponse, toResponsesInput, toResponsesTools,
  type ResponsesFunctionTool, type ResponsesHistoryMessage,
} from "./responses-protocol";

export { ArcGISResponsesError } from "./responses-protocol";

export interface ArcGISResponsesConfig {
  baseURL: string;
  model: string;
  getArcGISToken: () => string | Promise<string>;
  fetch?: typeof globalThis.fetch;
}
export interface ArcGISResponsesCallOptions extends BaseChatModelCallOptions {
  tools?: ResponsesFunctionTool[];
}

function endpointFor(baseURL: unknown): string {
  if (typeof baseURL !== "string" || !baseURL.trim()) throw new ArcGISResponsesError("invalid_config");
  try {
    const url = new URL(baseURL.trim());
    const loopback = url.hostname === "localhost" || url.hostname === "[::1]" || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(url.hostname);
    const path = decodeURIComponent(url.pathname).replace(/\/+$/, "");
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
      url.username || url.password || url.search || url.hash || baseURL.includes("?") || baseURL.includes("#") ||
      /\/(?:responses|chat\/completions|completions|embeddings|messages)(?:\/|$)/i.test(path)) {
      throw new ArcGISResponsesError("invalid_config");
    }
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/responses`;
    return url.href;
  } catch {
    throw new ArcGISResponsesError("invalid_config");
  }
}

function historyFor(messages: BaseMessage[]): ResponsesHistoryMessage[] {
  return messages.map((message) => {
    // Do not silently discard legacy Chat Completions tool/function history.
    if (message.additional_kwargs?.function_call != null || message.additional_kwargs?.tool_calls != null) {
      throw new ArcGISResponsesError("invalid_history");
    }
    if (AIMessage.isInstance(message)) {
      if (message.invalid_tool_calls?.length) throw new ArcGISResponsesError("invalid_history");
      return {
        role: "assistant", content: message.content,
        toolCalls: message.tool_calls,
        replay: message.response_metadata?.responsesReplay,
      };
    }
    if (ToolMessage.isInstance(message)) return { role: "tool", content: message.content, toolCallId: message.tool_call_id };
    if (message.type === "human") return { role: "user", content: message.content };
    if (message.type === "system") return { role: "system", content: message.content };
    throw new ArcGISResponsesError("unsupported_content");
  });
}

export class ArcGISResponsesModel extends BaseChatModel<ArcGISResponsesCallOptions> {
  // core 1.2.17 declares this constructor option but does not assign the field.
  disableStreaming = true;
  calls = 0;
  // Private fields are not enumerable / included in model serialization or tracing.
  readonly #endpoint: string;
  readonly #model: string;
  readonly #getToken: ArcGISResponsesConfig["getArcGISToken"];
  readonly #fetch: typeof globalThis.fetch;
  #requestedToolNames: string[] = [];

  constructor(config: ArcGISResponsesConfig) {
    // Never forward config, the token getter or a request object to Serializable.
    super({ disableStreaming: true, maxRetries: 0, cache: false, outputVersion: "v0" });
    if (!config || typeof config.model !== "string" || !config.model.trim() || typeof config.getArcGISToken !== "function" ||
      (config.fetch !== undefined && typeof config.fetch !== "function")) throw new ArcGISResponsesError("invalid_config");
    this.#endpoint = endpointFor(config.baseURL);
    this.#model = config.model.trim();
    this.#getToken = config.getArcGISToken;
    this.#fetch = config.fetch ?? globalThis.fetch.bind(globalThis);
  }

  _llmType() { return "arcgis-responses"; }
  get requestedToolNames(): string[] { return [...this.#requestedToolNames]; }

  bindTools(tools: BindToolsInput[], kwargs?: Partial<ArcGISResponsesCallOptions>) {
    try {
      // The public converter's strict argument mutates nested tool definitions.
      // Convert without it, then copy parameters into a fresh Responses definition.
      const converted = toResponsesTools(tools.map((tool) => {
        const openAI = convertToOpenAITool(tool);
        // The converter defaults to Zod's output shape (defaulted fields required).
        // Public input conversion preserves what the actual tool accepts, including
        // read_file's optional offset/limit, without editing any shared schema.
        return isLangChainTool(tool) ? {
          ...openAI,
          function: { ...openAI.function, parameters: toJsonSchema(tool.schema, { io: "input" }) },
        } : openAI;
      }));
      return this.withConfig({ ...kwargs, tools: converted });
    } catch {
      throw new ArcGISResponsesError("invalid_tools");
    }
  }

  async _generate(messages: BaseMessage[], options: this["ParsedCallOptions"]): Promise<ChatResult> {
    this.calls += 1;
    this.#requestedToolNames = [];
    const signal = options.signal;
    assertNotAborted(signal);
    const raw = options as Record<string, unknown>;
    if ((options.stop?.length ?? 0) > 0 || (options.tool_choice !== undefined && options.tool_choice !== "auto") ||
      ["stream", "store", "parallel_tool_calls", "previous_response_id", "conversation", "include", "response_format"].some((key) => raw[key] !== undefined)) {
      throw new ArcGISResponsesError("unsupported_options");
    }
    let tools: ResponsesFunctionTool[];
    try {
      // Revalidate and copy the binding snapshot; request construction never mutates it.
      tools = toResponsesTools((options.tools ?? []).map((tool) => ({ type: tool.type, function: tool })));
    } catch {
      throw new ArcGISResponsesError("invalid_tools");
    }
    this.#requestedToolNames = tools.map((tool) => tool.name);
    const history = toResponsesInput(historyFor(messages), tools);
    const body = JSON.stringify({
      model: this.#model, input: history.input, tools,
      stream: false, store: false, parallel_tool_calls: false,
      include: ["reasoning.encrypted_content"],
    });
    assertNotAborted(signal);
    let token: string;
    try {
      token = await this.#getToken();
    } catch {
      assertNotAborted(signal);
      throw new ArcGISResponsesError("token_unavailable");
    }
    assertNotAborted(signal);
    if (typeof token !== "string" || !token.trim() || /[\r\n]/.test(token)) throw new ArcGISResponsesError("missing_token");
    let response: Response;
    try {
      response = await this.#fetch(this.#endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-Esri-Authorization": `Bearer ${token}` },
        body, signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      });
    } catch {
      assertNotAborted(signal);
      throw new ArcGISResponsesError("network");
    }
    assertNotAborted(signal);
    if (!response.ok) {
      // Do not read error bodies, statusText or the response URL into an error.
      throw new ArcGISResponsesError(isAuthenticationCode(response.status) ? "authentication" : "http_error");
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      assertNotAborted(signal);
      throw new ArcGISResponsesError("invalid_json");
    }
    assertNotAborted(signal);
    const parsed = parseResponsesResponse(payload, tools, history.callIds);
    const message = new AIMessage({
      content: parsed.text,
      tool_calls: parsed.toolCalls,
      response_metadata: { responsesReplay: parsed.output },
    });
    assertNotAborted(signal);
    return { generations: [{ text: parsed.text, message }] };
  }
}
