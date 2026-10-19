import { prepareRecordDraft, type PreparedRecordDraft } from "../record-draft.js";
import type { DemoSession, DraftStamp } from "../ui-bridge.js";
import type { ArcGISResponsesConfig } from "./arcgis-responses-model.js";
import type { DialogueMessage } from "./definition-contract.js";
import { containsCredential, DialogueRunError, dialogueBytes, dialogueLimits, type ConnectionSettings } from "./dialogue-safety.js";
import { isCredentialRejection } from "./responses-protocol.js";
import type { RecordTurnInput, RecordTurnResult } from "./record-agent.js";

export interface PendingRecordDraft {
  readonly candidateId: string;
  readonly values: PreparedRecordDraft["values"];
  readonly modelCalls: number;
  readonly proposalAttempts: number;
}
export interface RecordDialogueSnapshot {
  readonly phase: "idle" | "generating" | "review" | "filled" | "error" | "cancelled";
  readonly messages: readonly DialogueMessage[];
  readonly pending: PendingRecordDraft | null;
  readonly notice: string;
  readonly error: string | null;
  /** Lets the composer distinguish a later reset from a completed send. */
  readonly resetRevision: number;
}
export type RecordTurnRunner = (config: ArcGISResponsesConfig, input: RecordTurnInput, options: { signal: AbortSignal }) => Promise<RecordTurnResult>;

const runDefault: RecordTurnRunner = async (config, input, options) => {
  const { runRecordTurn, formatRecordAgentError } = await import("./record-agent.js");
  try { return await runRecordTurn(config, input, options); }
  catch (error) { throw new DialogueRunError(formatRecordAgentError(error), isCredentialRejection(error)); }
};
const emptyMessages: readonly DialogueMessage[] = Object.freeze([]);
const initialNotice = "描述这条记录。候选需经你确认填入原表单，再点击原保存按钮才会写入。";

export function createRecordDialogue(session: DemoSession, runTurn: RecordTurnRunner = runDefault) {
  const listeners = new Set<() => void>();
  let epoch = 0;
  let controller: AbortController | undefined;
  let reference: PreparedRecordDraft["values"] | undefined;
  let pendingStamp: DraftStamp | undefined;
  let disposed = false;
  let applying = false;
  let deferredDraftChange = false;
  let observedDraft = session.getDraftSnapshot();
  let state: RecordDialogueSnapshot = Object.freeze({
    phase: "idle", messages: emptyMessages, pending: null, error: null, notice: initialNotice, resetRevision: 0,
  });

  function publish(patch: Partial<RecordDialogueSnapshot>) {
    if (disposed) return;
    state = Object.freeze({ ...state, ...patch });
    for (const listener of [...listeners]) { try { listener(); } catch { /* A view observer cannot undo a settled result. */ } }
  }
  function invalidate() {
    epoch += 1;
    controller?.abort();
    controller = undefined;
    pendingStamp = undefined;
  }
  function clear(notice: string) {
    if (disposed) return;
    invalidate();
    reference = undefined;
    publish({ phase: "idle", messages: emptyMessages, pending: null, error: null, notice, resetRevision: state.resetRevision + 1 });
  }
  function observeDraft() {
    const next = session.getDraftSnapshot();
    if (next === observedDraft || disposed) return;
    if (applying) { deferredDraftChange = true; return; }
    observedDraft = next;
    clear(next.reason === "save" || next.reason === "nonce"
      ? "提交状态已变化，业务对话和候选已清除。保存结果以 Host 记录和回执为准。"
      : next.reason === "disposed"
        ? "当前定义实例已关闭，业务对话和候选已清除。"
        : "表单草稿或视图已变化，旧业务对话和候选已清除；当前表单和记录保持不变。");
  }
  const unsubscribeDraft = session.subscribeDraft(observeDraft);
  function reject(message: string) {
    pendingStamp = undefined;
    publish({ phase: "error", pending: null, error: message, notice: "本轮没有填入表单，也没有保存记录。" });
    return false;
  }
  function stale() {
    observedDraft = session.getDraftSnapshot();
    deferredDraftChange = false;
    clear("候选所依据的表单已变化，旧业务对话和候选已清除。请重新描述；未执行保存。");
    return false;
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { if (!disposed) listeners.add(listener); return () => { listeners.delete(listener); }; },
    async send(requirement: string, connection: ConnectionSettings | null): Promise<boolean> {
      if (disposed || applying || state.phase === "generating") return false;
      // Even an invalid new send revokes the previous button's eligibility.
      pendingStamp = undefined;
      if (!connection) return reject("模型连接不可用，请先登录 ArcGIS，或直接手工填表。");
      const text = requirement.trim();
      const { baseURL, model, token, onCredentialRejected } = connection;
      if (!text || text.length > dialogueLimits.userCharacters) return reject(`记录描述需要包含 1–${dialogueLimits.userCharacters} 个字符。`);
      if (!baseURL.trim() || !model.trim() || !token.trim() || token !== token.trim() || /[\r\n]/.test(token)) return reject("模型连接或短期凭据无效，请重新登录 ArcGIS。");
      const stamp = session.captureDraft();
      if (!stamp) return reject("当前表单不可填入。请先恢复表单视图，或载入有效定义。");
      if (state.messages.length >= dialogueLimits.turns * 2) return reject("本次业务对话已达到 6 轮上限，请开始新记录；原表单和已保存记录不会被清空。");
      const history = Object.freeze([...state.messages, Object.freeze({ role: "user" as const, content: text })]);
      if (dialogueBytes(history) > dialogueLimits.transcriptBytes) return reject("本次业务对话内容过长，请开始新记录。不会静默截断历史。");
      const input: RecordTurnInput = Object.freeze({ contract: session.recordContract, messages: history, ...(reference ? { reference } : {}) });
      if (dialogueBytes(input) > 64 * 1024) return reject("字段规则、业务对话和候选参考超过本轮大小上限。请开始新记录或使用手工表单。");
      if (containsCredential({ input, baseURL, model }, token)) return reject("检测到凭据出现在连接地址、字段规则或业务对话中。未发送，请移除凭据后重试。");

      invalidate();
      const generation = epoch;
      const abort = new AbortController();
      controller = abort;
      const current = () => !disposed && generation === epoch && !abort.signal.aborted
        && session.isDraftCurrent(stamp) && generation === epoch;
      publish({ phase: "generating", pending: null, error: null, notice: "正在收集字段值；原表单和记录不会被模型修改。" });
      try {
        if (!current()) return false;
        const result = await runTurn({ baseURL, model, getArcGISToken: () => token }, input, { signal: abort.signal });
        if (!current()) return false;
        if (typeof result.text !== "string" || !result.text.trim() || result.text.length > dialogueLimits.assistantCharacters) throw new Error();
        if (containsCredential(result, token)) return reject("模型响应包含凭据回显，本轮结果已丢弃，未生成可填入候选。");
        const messages = Object.freeze([...history, Object.freeze({ role: "assistant" as const, content: result.text })]);
        if (dialogueBytes(messages) > dialogueLimits.transcriptBytes) return reject("模型回复超出本次业务对话大小上限，本轮未保存。请开始新记录。");
        let pending: PendingRecordDraft | null = null;
        if (result.candidate !== null) {
          const prepared = prepareRecordDraft({ values: result.candidate }, session.recordContract);
          if (!prepared.ok) throw new Error();
          if (!Number.isInteger(result.modelCalls) || result.modelCalls < 1 || result.modelCalls > 4
            || !Number.isInteger(result.proposalAttempts) || result.proposalAttempts < 1 || result.proposalAttempts > 3) throw new Error();
          pending = Object.freeze({ candidateId: globalThis.crypto.randomUUID(), values: prepared.candidate.values, modelCalls: result.modelCalls, proposalAttempts: result.proposalAttempts });
        }
        // Validation is not approval. The local baseline never enters the input.
        if (!current()) return false;
        if (pending) { pendingStamp = stamp; reference = pending.values; }
        publish({ messages, pending, phase: pending ? "review" : "idle", error: null,
          notice: pending ? "候选已通过本地校验，尚未填入、尚未保存。请核对每个字段。" : "本轮仅有对话回复，未产生可填入候选，也未保存记录。可继续补充。" });
        return true;
      } catch (error) {
        if (!current()) return false;
        if ((error instanceof DialogueRunError && error.credentialRejected) || isCredentialRejection(error)) {
          onCredentialRejected?.();
          if (!current()) return false;
        }
        return reject(error instanceof DialogueRunError && !error.message.includes(token)
          ? error.message : "业务对话未完成，本轮结果已丢弃。请检查连接或修改描述后重试。");
      } finally {
        if (generation === epoch) controller = undefined;
      }
    },
    cancel() {
      if (disposed || applying || state.phase !== "generating") return;
      invalidate();
      publish({ phase: "cancelled", pending: null, error: null, resetRevision: state.resetRevision + 1,
        notice: "已停止并丢弃本轮结果。远端请求是否已执行或计费无法由浏览器保证。" });
    },
    reset(notice = "已开始新记录对话；原表单草稿和已保存记录保持不变。") { clear(notice); },
    apply(candidateId: string): boolean {
      const candidate = state.pending;
      const stamp = pendingStamp;
      if (disposed || applying || state.phase !== "review" || !candidate || !stamp || candidate.candidateId !== candidateId) return false;
      if (!session.isDraftCurrent(stamp)) return stale();
      const generation = epoch;
      applying = true;
      deferredDraftChange = false;
      try {
        const outcome = session.applyRecordDraft(stamp, { values: candidate.values });
        if (disposed || generation !== epoch) return false;
        if (outcome.status === "accepted") {
          const next = session.captureDraft();
          const latest = session.getDraftSnapshot();
          if (!next || next.instanceId !== stamp.instanceId || next.submissionId !== stamp.submissionId
            || next.revision !== outcome.revision || latest.reason !== "apply" || latest.revision !== outcome.revision) return stale();
          observedDraft = latest;
          deferredDraftChange = false;
          invalidate();
          publish({ phase: "filled", pending: null, error: null, notice: "已填入表单，尚未保存。请核对或修改下方表单，再点击原保存按钮。" });
          return true;
        }
        if (outcome.status !== "failed" || !session.isDraftCurrent(stamp)) return stale();
        publish({ error: outcome.code === "projection_error"
          ? "表单视图尚未恢复，请先重建表单视图。未执行保存。"
          : "填入未被接受，原草稿未改变。此候选仍可审阅后重试；未执行保存。" });
        return false;
      } catch {
        if (disposed || generation !== epoch) return false;
        if (!session.isDraftCurrent(stamp)) return stale();
        publish({ error: "未能确认填入结果，请核对原表单后重试；未执行保存。" });
        return false;
      } finally {
        applying = false;
        if (deferredDraftChange) { deferredDraftChange = false; observeDraft(); }
      }
    },
    dispose() {
      if (disposed) return;
      invalidate();
      disposed = true;
      unsubscribeDraft();
      reference = undefined;
      state = Object.freeze({ phase: "idle", messages: emptyMessages, pending: null, error: null, notice: "", resetRevision: state.resetRevision + 1 });
      listeners.clear();
    },
  };
}
export type RecordDialogue = ReturnType<typeof createRecordDialogue>;
