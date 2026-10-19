import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { createUIRuntime, type UIAction, type UIRuntimeSurface } from "@agentic-ui-experience/ui-runtime";
import { copyPlainObject } from "./data-schema.js";
import { compileDefinition, object, validateDraft } from "./definition.js";
import { createHost, type HostSnapshot, type SubmitResult } from "./host.js";
import { createRecordContract, prepareRecordDraft, type PreparedRecordDraft } from "./record-draft.js";

interface SessionSnapshot {
  host: HostSnapshot;
  feedback: { kind: "ready" | "saved" | "error"; messages: string[] };
  projectionError: boolean;
}

/** Local-only freshness metadata. Never include a stamp in model input. */
export interface DraftStamp {
  readonly instanceId: string;
  readonly submissionId: string;
  readonly revision: number;
  readonly baseline: PreparedRecordDraft["draft"];
}
export interface DraftSnapshot {
  readonly revision: number;
  readonly reason: "initial" | "edit" | "apply" | "save" | "refresh" | "nonce" | "disposed";
  readonly available: boolean;
}
export type RecordDraftApplyResult =
  | { readonly status: "accepted"; readonly revision: number }
  | { readonly status: "stale"; readonly revision: number }
  | { readonly status: "failed"; readonly revision: number; readonly code: "invalid_candidate" | "projection_error" | "busy" | "transaction_rejected" };

type Draft = PreparedRecordDraft["draft"];
interface DraftOperation {
  kind: "apply" | "save" | "refresh";
  expected: Draft | null;
  nonce: string;
  revision: number;
  staged?: UIRuntimeSurface;
  observed: boolean;
  interference: boolean;
}
const sameDraft = (a: Draft | null, b: Draft | null) => a === b || (a !== null && b !== null
  && Object.keys(a).length === Object.keys(b).length
  && Object.keys(a).every((name) => Object.hasOwn(b, name) && (typeof a[name] === "string"
    ? a[name] === b[name]
    : Array.isArray(b[name]) && JSON.stringify(a[name]) === JSON.stringify(b[name]))));

export function createDemoSession(input: unknown) {
  const compiled = compileDefinition(input);
  const { definition, surfaceId, fields } = compiled;
  const recordContract = createRecordContract(compiled);
  const host = createHost({ id: definition.id, version: definition.version, dataSchema: definition.dataSchema });
  const boundInstanceId = host.instanceId;
  const listeners = new Set<() => void>();
  const draftListeners = new Set<() => void>();
  const stamps = new WeakSet<DraftStamp>();
  let disposed = false;
  let state: SessionSnapshot = {
    host: host.getSnapshot(), feedback: { kind: "ready", messages: ["填写后点击保存；必填与枚举规则由 Host 校验。"] }, projectionError: false,
  };
  // A single business entry; UIAgentSurface does not register a second onAction.
  const runtime = createUIRuntime({ catalog: compiled.catalog, normalizeMode: "strict", onAction: (action) => handleAction(action) });
  let baseline: Draft | null = null;
  let observedNonce = state.host.submissionId;
  let draftState: DraftSnapshot = Object.freeze({ revision: 0, reason: "initial", available: false });
  let operation: DraftOperation | undefined;
  let settling = false;
  let draftNotification = false;
  let boundSurface: UIRuntimeSurface | undefined;
  let unsubscribeData = () => {};
  let unsubscribeRuntime = () => {};

  // A subscriber exception cannot undo an adopted transaction or a Host write.
  function notifySet(set: Set<() => void>) {
    for (const listener of [...set]) { try { listener(); } catch { /* Isolate observers, not business operations. */ } }
  }
  function notify() { notifySet(listeners); }
  function flushDraft() {
    if (operation || !draftNotification) return;
    draftNotification = false;
    notifySet(draftListeners);
  }
  function advance(reason: DraftSnapshot["reason"]) {
    draftState = Object.freeze({ revision: draftState.revision + 1, reason: disposed ? "disposed" : reason, available: !disposed && !state.projectionError && baseline !== null });
    draftNotification = true;
    flushDraft();
  }
  function updateAvailability() {
    const available = !disposed && !state.projectionError && baseline !== null;
    if (draftState.available !== available) {
      draftState = Object.freeze({ ...draftState, available });
      draftNotification = true;
      flushDraft();
    }
  }
  function currentSurface() { return runtime.getState().surfaces.find((surface) => surface.id === surfaceId); }
  function readDraft(surface = currentSurface()): Draft | null {
    try {
      const raw = copyPlainObject(surface?.dataModel.get("/draft"));
      const copied = Object.fromEntries(Object.entries(raw).map(([name, value]) => {
        if (typeof value === "string") return [name, value];
        if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > 1
          || Reflect.ownKeys(value).length !== value.length + 1) throw new Error();
        const choice = Array.from({ length: value.length }, (_, index) => {
          const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
          if (!descriptor?.enumerable || !("value" in descriptor) || typeof descriptor.value !== "string") throw new Error();
          return descriptor.value as string;
        });
        return [name, Object.freeze(choice)];
      }));
      validateDraft(copied, fields, definition.dataSchema);
      return Object.freeze(copied);
    } catch { return null; }
  }
  function observe() {
    if (disposed) return;
    const nonce = host.getSnapshot().submissionId;
    const next = readDraft();
    if (nonce !== observedNonce) {
      observedNonce = nonce;
      if (!(operation?.kind === "save" && operation.nonce === nonce && !operation.interference)) {
        if (operation) operation.interference = true;
        advance("nonce");
      }
    }
    // Only this exact staged processor/content/version is our own change.
    // Record adoption even for an identical draft. A later edit (including
    // ABA) during notification is never suppressed by this marker.
    const intentional = operation && !operation.observed && !operation.interference
      && operation.staged === currentSurface() && sameDraft(next, operation.expected)
      && nonce === operation.nonce && draftState.revision === operation.revision;
    if (intentional) operation!.observed = true;
    if (!sameDraft(baseline, next)) {
      baseline = next;
      if (!intentional) {
        if (operation) operation.interference = true;
        advance("edit");
      }
    }
    updateAvailability();
  }
  function rebind() {
    if (disposed) return;
    const surface = currentSurface();
    if (surface !== boundSurface) {
      unsubscribeData();
      boundSurface = surface;
      const subscription = surface?.dataModel.subscribe("/draft", observe);
      unsubscribeData = () => subscription?.unsubscribe();
    }
    // Subscription/rebind itself is not an edit. Compare independent snapshots.
    observe();
  }
  function current(stamp: DraftStamp) {
    return stamps.has(stamp) && !disposed && !state.projectionError && stamp.instanceId === boundInstanceId
      && stamp.submissionId === host.getSnapshot().submissionId && stamp.revision === draftState.revision
      && sameDraft(stamp.baseline, baseline);
  }
  function isDraftCurrent(stamp: DraftStamp) { if (!operation) rebind(); return !operation && current(stamp); }
  function captureDraft(): DraftStamp | null {
    if (operation) return null;
    rebind();
    if (disposed || state.projectionError || !baseline) return null;
    const stamp = Object.freeze({ instanceId: boundInstanceId, submissionId: observedNonce, revision: draftState.revision, baseline });
    stamps.add(stamp);
    return stamp;
  }
  function finishOperation() {
    operation = undefined;
    // Reads are available to the controller during settlement; new mutations
    // wait until every observer has seen this operation's immutable revision.
    settling = true;
    try {
      if (disposed) { unsubscribeData(); unsubscribeRuntime(); runtime.dispose(); host.dispose(); }
      flushDraft();
      if (disposed) { listeners.clear(); draftListeners.clear(); }
    } finally { settling = false; }
  }
  function projection(snapshot: HostSnapshot): SpecA2UIMessage {
    return { version: "v0.9.1", updateDataModel: { surfaceId, path: "/view", value: {
      submissionId: snapshot.submissionId,
      status: snapshot.records.length ? `Host 已保存 ${snapshot.records.length} 条记录` : "Host 尚无已保存记录",
    } } };
  }
  function publish(resetDraft: boolean) {
    const snapshot = host.getSnapshot();
    const messages = [projection(snapshot)];
    if (resetDraft) messages.push({ version: "v0.9.1", updateDataModel: { surfaceId, path: "/draft", value: structuredClone(compiled.initialDraft) } });
    let accepted = false;
    try {
      accepted = runtime.ingestTransaction(messages, () => {
        if (disposed) throw new Error("Closed session.");
        if (operation) operation.staged = currentSurface();
      });
    } catch {
      // Public subscribers run after adoption. Read back instead of pretending
      // that their exception rolled back the already committed Host record.
      accepted = !!operation?.staged && currentSurface() === operation.staged
        && currentSurface()?.dataModel.get("/view/submissionId") === snapshot.submissionId
        && (!resetDraft || sameDraft(readDraft(), operation.expected));
    }
    state = { ...state, host: snapshot, projectionError: !accepted };
    rebind();
    return accepted;
  }
  function reject(code: string, message: string): SubmitResult {
    const result: SubmitResult = { ok: false, code, issues: [message] };
    if (!disposed && !operation && !settling) {
      state = { ...state, feedback: { kind: "error", messages: result.issues } };
      notify();
    }
    return result;
  }
  function handleAction(inputAction: unknown): SubmitResult {
    if (disposed) return reject("disposed", "当前定义实例已关闭，未写入记录。");
    if (operation || settling) return reject("busy", "草稿操作尚未完成，未写入记录。");
    rebind();
    let action: UIAction;
    let context: Record<string, unknown>;
    try {
      const raw = object(inputAction);
      if (Object.keys(raw).some((key) => !["name", "context", "surfaceId", "sourceComponentId", "timestamp"].includes(key))) throw new Error();
      action = raw as unknown as UIAction;
      if (action.name !== "record.create" || action.surfaceId !== surfaceId || action.sourceComponentId !== compiled.submitterId) throw new Error();
      context = object(action.context);
      const keys = ["submissionId", ...Object.keys(fields).map((name) => `field_${name}`)];
      if (Object.keys(context).some((key) => !keys.includes(key)) || typeof context.submissionId !== "string") throw new Error();
      if (context.submissionId === host.getSnapshot().submissionId) {
        validateDraft(runtime.getClientDataModel()?.surfaces[surfaceId]?.draft, fields, definition.dataSchema);
      }
    } catch {
      return reject("invalid_action", "提交来源、草稿或字段绑定不合法，未写入记录。");
    }
    // ChoicePicker uses string[] even for single choice. The validated binding
    // reads /0; no coercion or arbitrary data-model merging occurs here.
    const data = Object.fromEntries(Object.keys(fields).filter((name) => context[`field_${name}`] !== undefined).map((name) => [name, context[`field_${name}`]]));
    operation = { kind: "save", expected: compiled.initialDraft as Draft, nonce: observedNonce, revision: draftState.revision, observed: false, interference: false };
    let result: SubmitResult;
    try {
      result = host.submit(boundInstanceId, { name: action.name, context: { submissionId: context.submissionId, data } });
      state = { ...state, host: host.getSnapshot(), feedback: result.ok
        ? { kind: "saved", messages: [result.duplicate ? "同一次提交已处理，未重复创建记录。" : "记录已保存。右侧展示的是从 Host 读回的数据。"] }
        : { kind: "error", messages: ["未保存，请检查字段：", ...result.issues] } };
      if (result.ok && !result.duplicate) {
        operation.nonce = state.host.submissionId;
        publish(true);
        advance("save");
      }
    } finally { finishOperation(); }
    notify();
    return result;
  }
  function applyRecordDraft(stamp: DraftStamp, inputCandidate: unknown): RecordDraftApplyResult {
    const outcome = (status: "accepted" | "stale"): RecordDraftApplyResult => Object.freeze({ status, revision: draftState.revision });
    const failed = (code: Extract<RecordDraftApplyResult, { status: "failed" }>["code"]): RecordDraftApplyResult => Object.freeze({ status: "failed", revision: draftState.revision, code });
    if (operation || settling) return failed("busy");
    rebind();
    if (state.projectionError && !disposed) return failed("projection_error");
    if (!current(stamp)) return outcome("stale");
    const prepared = prepareRecordDraft(inputCandidate, recordContract);
    if (!prepared.ok) return failed("invalid_candidate");
    // Recheck after all untrusted input inspection, before staging. Inside the
    // commit callback getState() already sees the candidate, not this baseline.
    rebind();
    if (!current(stamp)) return outcome("stale");
    const candidate = prepared.candidate;
    const mark: DraftOperation = { kind: "apply", expected: candidate.draft, nonce: stamp.submissionId, revision: stamp.revision, observed: false, interference: false };
    operation = mark;
    let acceptedByRuntime = false;
    try {
      try {
        acceptedByRuntime = runtime.ingestTransaction([{ version: "v0.9.1", updateDataModel: {
          surfaceId, path: "/draft", value: structuredClone(candidate.draft),
        } }], () => {
          if (disposed || state.projectionError || mark.interference || draftState.revision !== stamp.revision
            || host.getSnapshot().submissionId !== stamp.submissionId) throw new Error("Stale draft.");
          const staged = currentSurface();
          const draft = readDraft(staged);
          if (!sameDraft(draft, candidate.draft)) throw new Error("Unexpected draft.");
          const values = Object.fromEntries(Object.entries(draft!).flatMap(([name, value]) => typeof value === "string"
            ? [[name, value]] : value.length ? [[name, value[0]]] : []));
          const checked = prepareRecordDraft({ values }, recordContract);
          if (!checked.ok || !sameDraft(checked.candidate.values, candidate.values)) throw new Error("Unexpected record.");
          mark.staged = staged;
        });
      } catch { /* Read adoption below, including post-adoption notification exceptions. */ }
      rebind();
      const adopted = mark.staged !== undefined && currentSurface() === mark.staged;
      if (adopted && !disposed && !mark.interference && host.getSnapshot().submissionId === mark.nonce
        && draftState.revision === mark.revision && sameDraft(readDraft(), candidate.draft)) {
        advance("apply");
        return outcome("accepted");
      }
      if (adopted || mark.observed || acceptedByRuntime) {
        if (current(stamp)) advance("edit");
        return outcome("stale");
      }
      if (!current(stamp)) return outcome("stale");
      return failed("transaction_rejected");
    } finally { finishOperation(); }
  }

  if (!runtime.ingestTransaction([...structuredClone(definition.uiMessages), projection(state.host)])) {
    const errors = runtime.getState().errors;
    runtime.dispose();
    host.dispose();
    throw new Error(`UI 定义无法载入：${errors.map((error) => error.message).join("；").slice(0, 350)}`);
  }
  baseline = readDraft();
  draftState = Object.freeze({ ...draftState, available: baseline !== null });
  unsubscribeRuntime = runtime.subscribe(rebind);
  rebind();
  return {
    definition, host, runtime, title: compiled.title, recordContract,
    fieldLabels: Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.label])),
    getSnapshot: () => state,
    subscribe(listener: () => void) { if (!disposed) listeners.add(listener); return () => { listeners.delete(listener); }; },
    getDraftSnapshot: () => draftState,
    subscribeDraft(listener: () => void) { if (!disposed) draftListeners.add(listener); return () => { draftListeners.delete(listener); }; },
    captureDraft, isDraftCurrent, applyRecordDraft,
    handleAction,
    refresh() {
      if (disposed || operation || settling) return;
      rebind();
      operation = { kind: "refresh", expected: compiled.initialDraft as Draft, nonce: host.getSnapshot().submissionId, revision: draftState.revision, observed: false, interference: false };
      try { publish(true); advance("refresh"); } finally { finishOperation(); }
      notify();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      advance("disposed");
      if (!operation) finishOperation();
    },
  };
}

export type DemoSession = ReturnType<typeof createDemoSession>;
