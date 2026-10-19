import { compileDefinition, type ScenarioDefinition } from "../definition.js";
import type { ArcGISResponsesConfig } from "./arcgis-responses-model.js";
import type { DefinitionTurnInput, DefinitionTurnResult, DialogueMessage } from "./definition-agent.js";

import { containsCredential, DialogueRunError, dialogueBytes as bytes, dialogueLimits, type ConnectionSettings } from "./dialogue-safety.js";
import { isCredentialRejection } from "./responses-protocol.js";
export { dialogueLimits, type ConnectionSettings } from "./dialogue-safety.js";
export interface PendingDefinition {
  readonly candidateId: string;
  readonly definition: ScenarioDefinition;
  readonly modelCalls: number;
  readonly proposalAttempts: number;
}
export interface DialogueSnapshot {
  readonly phase: "idle" | "generating" | "review" | "error" | "cancelled";
  readonly messages: readonly DialogueMessage[];
  readonly pending: PendingDefinition | null;
  readonly notice: string;
  readonly error: string | null;
}
export type DefinitionTurnRunner = (config: ArcGISResponsesConfig, input: DefinitionTurnInput, options: { signal: AbortSignal }) => Promise<DefinitionTurnResult>;

const newIdentity = () => `generated-${globalThis.crypto.randomUUID()}`;

const runDefault: DefinitionTurnRunner = async (config, input, options) => {
  const { runDefinitionTurn, formatDefinitionAgentError } = await import("./definition-agent.js");
  try {
    return await runDefinitionTurn(config, input, options);
  } catch (error) {
    throw new DialogueRunError(formatDefinitionAgentError(error), isCredentialRejection(error));
  }
};

export function createDefinitionDialogue(runTurn: DefinitionTurnRunner = runDefault) {
  const listeners = new Set<() => void>();
  let epoch = 0;
  let revision = 0;
  let definitionId = newIdentity();
  let controller: AbortController | undefined;
  let reference: ScenarioDefinition | undefined;
  let disposed = false;
  let activating = false;
  let state: DialogueSnapshot = Object.freeze({
    phase: "idle", messages: Object.freeze([]), pending: null, error: null,
    notice: "描述需要记录的内容。生成的定义需经你确认，才会替换“使用 Schema”页的表单。",
  });

  function publish(patch: Partial<DialogueSnapshot>) {
    if (disposed) return;
    state = Object.freeze({ ...state, ...patch });
    listeners.forEach((listener) => listener());
  }
  function invalidate() {
    epoch += 1;
    controller?.abort();
    controller = undefined;
  }
  function reject(message: string) {
    publish({ phase: "error", pending: null, error: message, notice: "当前已启用的表单和记录保持不变。" });
    return false;
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async send(requirement: string, connection: ConnectionSettings | null): Promise<boolean> {
      if (disposed || activating || state.phase === "generating") return false;
      if (!connection) return reject("模型连接不可用，请先登录 ArcGIS。");
      const text = requirement.trim();
      const { baseURL, model, token, onCredentialRejected } = connection;
      if (!text || text.length > dialogueLimits.userCharacters) return reject(`需求需要包含 1–${dialogueLimits.userCharacters} 个字符。`);
      if (!baseURL.trim() || !model.trim() || !token.trim() || token !== token.trim() || /[\r\n]/.test(token)) return reject("模型连接或短期凭据无效，请重新登录 ArcGIS。");
      if (state.messages.length >= dialogueLimits.turns * 2) return reject("本次对话已达到 6 轮上限，请开始新需求；已启用记录不会被清空。");
      const history = Object.freeze([...state.messages, Object.freeze({ role: "user" as const, content: text })]);
      if (bytes(history) > dialogueLimits.transcriptBytes) return reject("本次对话内容过长，请开始新需求。不会静默截断历史。");
      if (containsCredential({ history, reference, baseURL, model }, token)) return reject("检测到凭据出现在连接地址或需求内容中。未发送，请移除凭据后重试。");

      invalidate();
      const generation = epoch;
      const abort = new AbortController();
      controller = abort;
      const identity = Object.freeze({ id: definitionId, version: String(++revision) });
      const input: DefinitionTurnInput = Object.freeze({ identity, messages: history, ...(reference ? { reference } : {}) });
      const current = () => !disposed && generation === epoch && !abort.signal.aborted;
      publish({ phase: "generating", pending: null, error: null, notice: "正在生成候选定义；当前表单、草稿和记录不会改变。" });
      try {
        const result = await runTurn({ baseURL, model, getArcGISToken: () => token }, input, { signal: abort.signal });
        if (!current()) return false;
        if (typeof result.text !== "string" || !result.text.trim() || result.text.length > dialogueLimits.assistantCharacters) throw new Error();
        if (containsCredential(result, token)) return reject("模型响应包含凭据回显，本轮结果已丢弃，未生成可启用候选。");
        const messages = Object.freeze([...history, Object.freeze({ role: "assistant" as const, content: result.text })]);
        if (bytes(messages) > dialogueLimits.transcriptBytes) return reject("模型回复超出本次对话大小上限，本轮未保存。请开始新需求。");
        let pending: PendingDefinition | null = null;
        if (result.candidate) {
          const definition = compileDefinition(result.candidate).definition;
          if (definition.id !== identity.id || definition.version !== identity.version) throw new Error();
          pending = Object.freeze({ candidateId: globalThis.crypto.randomUUID(), definition, modelCalls: result.modelCalls, proposalAttempts: result.proposalAttempts });
          reference = definition;
        }
        publish({
          messages, pending, phase: pending ? "review" : "idle", error: null,
          notice: pending ? "候选已通过本地校验，尚未启用。请审阅字段和组件范围。" : "本轮仅有对话回复，未产生可启用定义。可继续补充需求。",
        });
        return true;
      } catch (error) {
        if (!current()) return false;
        if ((error instanceof DialogueRunError && error.credentialRejected) || isCredentialRejection(error)) {
          onCredentialRejected?.();
          if (!current()) return false;
        }
        const message = error instanceof DialogueRunError && !error.message.includes(token)
          ? error.message : "生成未完成，本轮候选已丢弃。请检查连接或修改需求后重试。";
        return reject(message);
      } finally {
        if (current()) controller = undefined;
      }
    },
    cancel() {
      if (disposed || activating || state.phase !== "generating") return;
      invalidate();
      publish({ phase: "cancelled", pending: null, error: null, notice: "已停止并丢弃本轮结果。远端请求是否已执行或计费无法由浏览器保证。" });
    },
    reset(notice = "已开始新需求；当前已启用的表单和记录保持不变。") {
      // Connection expiry can be discovered when native confirmation returns.
      // Revoke immediately even during activation; its old continuation is epoch-bound.
      if (disposed) return;
      invalidate();
      reference = undefined;
      definitionId = newIdentity();
      revision = 0;
      publish({ phase: "idle", messages: Object.freeze([]), pending: null, error: null, notice });
    },
    activate(candidateId: string, apply: (definition: ScenarioDefinition) => boolean): boolean {
      const candidate = state.pending;
      if (disposed || activating || state.phase !== "review" || !candidate || candidate.candidateId !== candidateId) return false;
      activating = true;
      const generation = epoch;
      const current = () => !disposed && generation === epoch && state.pending === candidate;
      try {
        const applied = apply(candidate.definition);
        // A reset/disposal during confirmation wins over all stale outcomes.
        if (!current()) return false;
        if (!applied) {
          publish({ notice: "未启用候选；当前表单和记录保持不变。" });
          return false;
        }
        invalidate();
        publish({ phase: "idle", pending: null, error: null, notice: "定义已启用。前往“使用 Schema”填写表单并保存后，才会创建记录。" });
        return true;
      } catch {
        if (current()) publish({ error: "候选无法启用；当前表单和记录保持不变。" });
        return false;
      } finally {
        activating = false;
      }
    },
    dispose() {
      if (disposed) return;
      invalidate();
      disposed = true;
      reference = undefined;
      state = Object.freeze({ phase: "idle", messages: Object.freeze([]), pending: null, error: null, notice: "" });
      listeners.clear();
    },
  };
}
export type DefinitionDialogue = ReturnType<typeof createDefinitionDialogue>;
