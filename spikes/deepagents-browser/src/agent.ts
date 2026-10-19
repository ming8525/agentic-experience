import { BaseChatModel, type BindToolsInput } from "@langchain/core/language_models/chat_models";
import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import { createDeepAgent, createFilesystemMiddleware, StateBackend } from "deepagents/browser";
import { createMiddleware } from "langchain";
import { ArcGISResponsesError, ArcGISResponsesModel, type ArcGISResponsesConfig } from "./arcgis-responses-model";

export const PROOF_PATH = "/browser-proof.txt";
export const PROOF_TEXT = "Hello from the real DeepAgents browser graph.";
const ALLOWED_TOOLS = new Set(["read_file", "write_file"]);

type SpikeConfig = { mode: "mock"; fail?: boolean } | ({ mode: "arcgis" } & ArcGISResponsesConfig);
type ToolName = "read_file" | "write_file";
interface ToolExecution {
  callId: string;
  name: ToolName;
  filePath: string;
  content?: string;
  started: number;
  completed?: number;
  failed?: boolean;
}

class SpikeRunError extends Error {}

export function formatRunError(error: unknown): string {
  // DeepAgents wraps failures in nested MiddlewareErrors; trust only our own leaf types.
  const seen = new Set<Error>();
  while (error instanceof Error && !seen.has(error) && seen.size < 32) {
    if (error instanceof ArcGISResponsesError || error instanceof SpikeRunError) return error.message;
    if (error.name === "AbortError") return "运行已取消。远端请求是否已执行无法由浏览器保证。";
    seen.add(error);
    error = error.cause;
  }
  return "SDK 或工具运行失败。请检查配置后重试；原始错误细节不会显示在页面。";
}

function checkAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Run cancelled", "AbortError");
}

/** Deterministic test adapter, NOT an LLM and NOT an ArcGIS transport. */
class BrowserMockModel extends BaseChatModel {
  disableStreaming = true;
  calls = 0;
  boundTools: string[] = [];
  private readonly fail: boolean;

  constructor(fail: boolean) {
    super({ disableStreaming: true, maxRetries: 0 });
    this.fail = fail;
  }

  _llmType() {
    return "browser-spike-mock";
  }

  bindTools(tools: BindToolsInput[]) {
    this.boundTools = tools.map((tool) => {
      if ("name" in tool && typeof tool.name === "string") return tool.name;
      throw new SpikeRunError("Mock 收到了无法识别的工具定义。");
    }).sort();
    if (this.boundTools.join(",") !== "read_file,write_file") {
      throw new SpikeRunError("Mock 工具白名单不匹配。");
    }
    return this;
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.calls += 1;
    if (this.fail) throw new SpikeRunError("Intentional mock model failure (no network request).");
    const last = messages.at(-1);
    let message: AIMessage;

    if (HumanMessage.isInstance(last)) {
      message = new AIMessage({
        content: "[MOCK] Requesting the real write_file tool.",
        tool_calls: [{ name: "write_file", id: "proof-write", type: "tool_call", args: { file_path: PROOF_PATH, content: PROOF_TEXT } }],
      });
    } else if (ToolMessage.isInstance(last) && last.tool_call_id === "proof-write") {
      if (last.status === "error" || !last.text.startsWith("Successfully wrote")) {
        throw new SpikeRunError("Mock 未取得成功的写入工具结果。");
      }
      message = new AIMessage({
        content: "[MOCK] Requesting the real read_file tool.",
        tool_calls: [{ name: "read_file", id: "proof-read", type: "tool_call", args: { file_path: PROOF_PATH } }],
      });
    } else if (ToolMessage.isInstance(last) && last.tool_call_id === "proof-read") {
      if (last.status === "error" || !last.text.includes(PROOF_TEXT)) {
        throw new SpikeRunError("Mock 未取得匹配的读回工具结果。");
      }
      message = new AIMessage(`[MOCK] Read back from the tool:\n${last.text}`);
    } else {
      throw new SpikeRunError("Mock 收到了非预期的 graph 消息顺序。");
    }
    return { generations: [{ text: message.text, message }] };
  }
}

export function initializeSpike(config: SpikeConfig = { mode: "mock" }) {
  const model = config.mode === "mock"
    ? new BrowserMockModel(config.fail ?? false)
    : new ArcGISResponsesModel(config);
  // Explicit runtime avoids the browser async-context issue. This public overload is deprecated.
  const backend = (runtime: { state: unknown }) => new StateBackend(runtime);
  const executions: ToolExecution[] = [];
  let sequence = 0;
  let runSignal: AbortSignal | undefined;
  let used = false;
  const agent = createDeepAgent({
    name: "browser-sdk-spike",
    model,
    backend,
    checkpointer: false,
    tools: [],
    systemPrompt: "Verify the browser SDK by writing the requested exact text to the permitted virtual file, then reading it back after the write succeeds. Use only the available tools. Finish with a brief text result after seeing the read result; do not claim success without it.",
    middleware: [
      createFilesystemMiddleware({ backend, tools: ["read_file", "write_file"] }),
      createMiddleware({
        name: "BrowserSpikeToolFence",
        wrapModelCall: (request, handler) => {
          checkAborted(runSignal);
          return handler({
            ...request,
            tools: request.tools.filter((tool) => typeof tool.name === "string" && ALLOWED_TOOLS.has(tool.name)),
          });
        },
        wrapToolCall: async (request, handler) => {
          checkAborted(runSignal);
          const { id, name, args } = request.toolCall;
          if (!ALLOWED_TOOLS.has(name) || args.file_path !== PROOF_PATH || typeof id !== "string" || !id) {
            throw new SpikeRunError("工具调用被拒绝：仅允许读写验证用的内存文件。");
          }
          const execution: ToolExecution = {
            callId: id,
            name: name as ToolName,
            filePath: PROOF_PATH,
            ...(typeof args.content === "string" ? { content: args.content } : {}),
            started: ++sequence,
          };
          executions.push(execution);
          try {
            const result = await handler(request);
            checkAborted(runSignal);
            execution.completed = ++sequence;
            return result;
          } catch {
            execution.failed = true;
            checkAborted(runSignal);
            throw new SpikeRunError("文件工具执行失败，验证未完成。");
          }
        },
      }),
    ],
  });

  return {
    async run(options: { signal?: AbortSignal } = {}) {
      if (used) throw new SpikeRunError("每次验证需要创建新的运行实例。");
      used = true;
      runSignal = options.signal;
      checkAborted(runSignal);
      const state = await agent.invoke({
        messages: [{ role: "user", content: `Write exactly "${PROOF_TEXT}" to ${PROOF_PATH}, then read it back. Perform the read only after the write tool succeeds.` }],
      }, { recursionLimit: 20, callbacks: [], signal: runSignal });
      checkAborted(runSignal);

      const responses = state.messages.filter(ToolMessage.isInstance);
      const byId = new Map(responses.map((message) => [message.tool_call_id, message]));
      const completed = (execution: ToolExecution) => execution.completed !== undefined && !execution.failed;
      const write = executions.find((execution) => {
        const result = byId.get(execution.callId);
        return execution.name === "write_file" && execution.content === PROOF_TEXT && completed(execution) &&
          result?.status !== "error" && result?.text.startsWith("Successfully wrote") && result.text.includes(PROOF_PATH);
      });
      const read = executions.find((execution) => {
        const result = byId.get(execution.callId);
        return execution.name === "read_file" && completed(execution) && write?.completed !== undefined &&
          execution.started > write.completed && result?.status !== "error" && result?.text.includes(PROOF_TEXT);
      });
      const file = state.files?.[PROOF_PATH];
      const final = state.messages.at(-1);
      const modelVisibleTools = [...(model instanceof BrowserMockModel ? model.boundTools : model.requestedToolNames)].sort();
      const mockMatches = config.mode !== "mock" || (model.calls === 3 && responses.length === 2 &&
        state.messages.length === 6 && executions.map((execution) => execution.name).join(",") === "write_file,read_file");
      if (!write || !read || byId.size !== responses.length || file?.content !== PROOF_TEXT ||
          !AIMessage.isInstance(final) || final.tool_calls?.length || !final.text.trim() || !mockMatches ||
          modelVisibleTools.join(",") !== "read_file,write_file") {
        throw new SpikeRunError("验证未通过：需要实际成功写入、随后读回匹配内容，并取得正确的内存文件状态和最终模型消息。");
      }

      // Deliberately exclude raw model metadata, replay reasoning, credentials and request objects.
      return {
        mode: config.mode === "mock" ? "DETERMINISTIC MOCK — not a real LLM" : "ARCGIS RESPONSES — configured endpoint",
        model: config.mode === "mock" ? "browser-spike-mock" : config.model.trim(),
        modelCalls: model.calls,
        modelVisibleTools,
        messageCount: state.messages.length,
        verifiedTools: [write, read].map((execution) => ({
          name: execution.name,
          callId: execution.callId,
          filePath: execution.filePath,
          result: byId.get(execution.callId)!.text,
        })),
        finalText: final.text,
        files: { [PROOF_PATH]: { content: file.content } },
      };
    },
  };
}
