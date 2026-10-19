import assert from "node:assert/strict";
import test from "node:test";
import { ContextOverflowError } from "@langchain/core/errors";
import { BaseChatModel, type BindToolsInput } from "@langchain/core/language_models/chat_models";
import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import { StateBackend } from "deepagents/browser";
import { compileDefinition } from "../src/definition.js";
import { createRecordContract, prepareRecordDraft } from "../src/record-draft.js";
import {
  createRecordAgentForTesting, formatRecordAgentError, RecordAgentError, RECORD_TURN_LIMITS, runRecordTurn,
  type RecordTurnInput,
} from "../src/agent/record-agent.js";
import { ArcGISResponsesError } from "../src/agent/responses-protocol.js";
import { specimenDefinition, wireReasoning, wireResponse, wireText } from "./fixtures/definition-fixtures.js";

const syntheticToken = "record-fixture-only-token-NOT-A-CREDENTIAL";
const fixtureBaseURL = "https://record-fixture.invalid/arcgis/rest/ai";
const values = () => ({ specimenCode: "S-042", custodian: "林工", storageMode: "chilled" });
const envelope = () => ({ values: values() });
const contract = () => createRecordContract(compileDefinition(specimenDefinition()));
const turnInput = (): RecordTurnInput => ({ contract: contract(), messages: [{ role: "user", content: "样品 S-042，接收人林工，冷藏。" }] });
const proposal = (args: unknown = envelope(), id = "record-1", name = "propose_record_draft") =>
  new AIMessage({ content: "", tool_calls: [{ name, id, type: "tool_call", args: args as Record<string, unknown> }] });
const final = () => new AIMessage("请审阅候选。确认填入后，仍需点击原保存按钮；尚未保存。");

/** Only the model is synthetic; binding, middleware and tool execution are the installed SDK. */
class ScriptedModel extends BaseChatModel {
  disableStreaming = true;
  readonly bindings: string[][] = [];
  readonly histories: BaseMessage[][] = [];
  constructor(private readonly steps: (AIMessage | Error | (() => Promise<AIMessage>))[]) {
    super({ disableStreaming: true, maxRetries: 0, cache: false, outputVersion: "v0" });
  }
  _llmType() { return "record-synthetic-test"; }
  bindTools(tools: BindToolsInput[]) {
    const names = tools.map((entry) => "name" in entry ? String(entry.name) : "unexpected-tool-format");
    this.bindings.push(names);
    assert.deepEqual(names, ["propose_record_draft"]);
    return this;
  }
  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.histories.push([...messages]);
    const step = this.steps[this.histories.length - 1];
    assert.ok(step, "Unexpected extra model/summary/subagent request");
    if (step instanceof Error) throw step;
    const message = typeof step === "function" ? await step() : step;
    return { generations: [{ text: message.text, message }] };
  }
}
function auditedBackend() {
  const operations: string[] = [];
  const instances: StateBackend[] = [];
  class AuditedStateBackend extends StateBackend {
    override read(...args: Parameters<StateBackend["read"]>) { operations.push("read"); return super.read(...args); }
    override readRaw(...args: Parameters<StateBackend["readRaw"]>) { operations.push("readRaw"); return super.readRaw(...args); }
    override write(...args: Parameters<StateBackend["write"]>) { operations.push("write"); return super.write(...args); }
    override edit(...args: Parameters<StateBackend["edit"]>) { operations.push("edit"); return super.edit(...args); }
    override delete(...args: Parameters<StateBackend["delete"]>) { operations.push("delete"); return super.delete(...args); }
    override uploadFiles(...args: Parameters<StateBackend["uploadFiles"]>) { operations.push("uploadFiles"); return super.uploadFiles(...args); }
    override ls(...args: Parameters<StateBackend["ls"]>) { operations.push("ls"); return super.ls(...args); }
    override glob(...args: Parameters<StateBackend["glob"]>) { operations.push("glob"); return super.glob(...args); }
    override grep(...args: Parameters<StateBackend["grep"]>) { operations.push("grep"); return super.grep(...args); }
    override downloadFiles(...args: Parameters<StateBackend["downloadFiles"]>) { operations.push("downloadFiles"); return super.downloadFiles(...args); }
  }
  return { operations, instances, factory: (runtime: { state: unknown }) => {
    const backend = new AuditedStateBackend(runtime);
    instances.push(backend);
    return backend;
  } };
}
function graph(steps: ConstructorParameters<typeof ScriptedModel>[0], input = turnInput(), signal = new AbortController().signal) {
  const model = new ScriptedModel(steps);
  const audit = auditedBackend();
  return { model, audit, agent: createRecordAgentForTesting(model, input, { signal }, { backend: audit.factory }) };
}
const codeIs = (code: string) => (error: unknown) => {
  assert.ok(error instanceof RecordAgentError || error instanceof ArcGISResponsesError);
  assert.equal(error.code, code);
  assert.equal(String(error).includes(syntheticToken), false);
  return true;
};
function feedback(model: ScriptedModel, index = 1) {
  const message = model.histories[index].at(-1)!;
  assert.ok(ToolMessage.isInstance(message));
  assert.ok(message.text.length <= RECORD_TURN_LIMITS.toolResultCharacters);
  assert.equal(message.text.includes(syntheticToken), false);
  return JSON.parse(message.text);
}

// Regression gate for the record wrapper, not a replacement for the original 67 definition tests.
test("RECORD REAL GRAPH GATE: only the business tool binds, scalar candidate freezes, invocation is single-use", async () => {
  const input = envelope();
  const { agent, model, audit } = graph([proposal(input), final()]);
  const result = await agent.run();
  assert.deepEqual(result.candidate, values());
  assert.notEqual(result.candidate, input.values);
  assert.ok(Object.isFrozen(result.candidate));
  assert.equal(result.modelCalls, 2);
  assert.equal(result.proposalAttempts, 1);
  assert.deepEqual(Object.keys(result).sort(), ["candidate", "modelCalls", "proposalAttempts", "text"]);
  assert.equal("draft" in result.candidate!, false);
  assert.equal("values" in result.candidate!, false);
  assert.deepEqual(model.bindings, [["propose_record_draft"], ["propose_record_draft"]]);
  assert.deepEqual(feedback(model), { ok: true, status: "validated_pending_user_confirmation" });
  assert.ok(audit.instances.length >= 2);
  assert.equal(new Set(audit.instances).size, audit.instances.length);
  assert.deepEqual(audit.operations, []);
  await assert.rejects(agent.run(), codeIs("invalid_input"));
  const fresh = await graph([new AIMessage("请提供保存条件。")]).agent.run();
  assert.equal(fresh.candidate, null);
  assert.equal(fresh.modelCalls, 1);
  assert.equal(fresh.proposalAttempts, 0);
});

for (const name of ["propose_definition", "record.create", "task", "read_file", "write_file", "edit_file", "delete", "ls", "glob", "grep", "execute", "write_todos", "todo", "unknown_capability"]) {
  test(`RECORD REAL GRAPH GATE: forged ${name} is denied before dispatch/backend/subagent execution`, async () => {
    const { agent, model, audit } = graph([
      proposal({ file_path: "/forbidden", content: syntheticToken, command: "never-execute", subagent_type: "general-purpose" }, "forged", name), final(),
    ]);
    await assert.rejects(agent.run(), codeIs("policy_violation"));
    assert.equal(model.histories.length, 1);
    assert.deepEqual(audit.operations, []);
  });
}

test("RECORD REAL GRAPH GATE: accepted candidate followed by forbidden tool cannot publish", async () => {
  const { agent, model, audit } = graph([proposal(), proposal({}, "forged", "record.create"), final()]);
  await assert.rejects(agent.run(), codeIs("policy_violation"));
  assert.equal(model.histories.length, 2);
  assert.deepEqual(audit.operations, []);
});

test("RECORD REAL GRAPH GATE: sticky failure survives a real SDK middleware swallowing tool errors", async () => {
  let swallowed = 0;
  const model = new ScriptedModel([proposal(), proposal({}, "forged", "task"), final()]);
  const audit = auditedBackend();
  const agent = createRecordAgentForTesting(model, turnInput(), { signal: new AbortController().signal }, {
    backend: audit.factory, onSwallowedToolError: () => { swallowed++; },
  });
  await assert.rejects(agent.run(), codeIs("policy_violation"));
  assert.equal(swallowed, 1);
  assert.equal(model.histories.length, 2, "A caught fence failure must not resume model calls");
  assert.deepEqual(audit.operations, []);
});

test("RECORD REAL GRAPH GATE: large history/live tool output stay exact with no offload/backend activity", async () => {
  const audit = auditedBackend();
  const model = new ScriptedModel([proposal(), final()]);
  const human = "H".repeat(210_001);
  const tool = "T".repeat(90_001);
  const historical = "P".repeat(90_003);
  const result = await createRecordAgentForTesting(model, turnInput(), { signal: new AbortController().signal }, {
    backend: audit.factory, toolResultText: tool,
    messages: [new HumanMessage("Prior synthetic exchange"), proposal(envelope(), "historical"),
      new ToolMessage({ tool_call_id: "historical", content: historical }), new HumanMessage(human)],
  }).run();
  assert.ok(result.candidate);
  assert.equal(model.histories.length, 2);
  assert.equal(model.histories[0].at(-1)?.content, human);
  assert.equal(model.histories[1].at(-1)?.content, tool);
  assert.ok(model.histories[1].some((message) => message.content === historical));
  assert.ok(model.histories[1].some((message) => message.content === human));
  assert.deepEqual(audit.operations, []);
  assert.ok(audit.instances.length >= 2);
});

test("RECORD REAL GRAPH GATE: genuine ContextOverflowError makes no hidden summary/retry/write", async () => {
  const { agent, model, audit } = graph([proposal(), new ContextOverflowError("context_length_exceeded " + syntheticToken), final()]);
  await assert.rejects(agent.run(), codeIs("graph_failed"));
  assert.equal(model.histories.length, 2);
  assert.deepEqual(audit.operations, []);
});

test("record prompt contains only projected rules and validated reference, never full definition or seeded UI data", async () => {
  const definition = specimenDefinition();
  const update = definition.uiMessages[1];
  assert.ok("updateComponents" in update);
  const heading = update.updateComponents.components.find((component) => component.id === "heading")!;
  heading.text = "STATIC-SECRET-SENTINEL";
  const draft = definition.uiMessages[2];
  assert.ok("updateDataModel" in draft);
  draft.updateDataModel.value = { specimenCode: "INITIAL-SECRET-SENTINEL", custodian: "INITIAL-CUSTODIAN", storageMode: ["ambient"] };
  const input: RecordTurnInput = {
    contract: createRecordContract(compileDefinition(definition)),
    messages: [{ role: "user", content: "把冷藏改成常温。" }],
    reference: values(),
  };
  const { agent, model } = graph([final()], input);
  assert.equal((await agent.run()).candidate, null, "Reference never becomes an implicit accepted candidate");
  const prompt = model.histories[0][0].text;
  assert.ok(prompt.includes(JSON.stringify(input.contract)));
  assert.ok(prompt.includes(JSON.stringify(input.reference)));
  for (const text of ["NOT user-confirmed", "read-only data", "explicit string", "not its label or an array", "optional choice", "not a complete form definition", "Do not invent missing answers", "ENTIRE values object"]) assert.ok(prompt.includes(text), text);
  for (const text of ["STATIC-SECRET-SENTINEL", "INITIAL-SECRET-SENTINEL", "INITIAL-CUSTODIAN", '"uiMessages"', '"initialDraft"', '"submissionId"', '"records"', '"receipts"', "specimen-form", "save-label"]) assert.equal(prompt.includes(text), false, text);
});

const badProposals: [string, (input: any) => void, string][] = [
  ["missing values envelope", (input) => { delete input.values; }, "invalid_envelope"],
  ["extra schema", (input) => { input.dataSchema = { secret: syntheticToken }; }, "invalid_envelope"],
  ["confirmation marker", (input) => { input.confirmed = true; }, "invalid_envelope"],
  ["unknown field", (input) => { input.values[syntheticToken] = syntheticToken; }, "unknown_fields"],
  ["missing required text", (input) => { delete input.values.specimenCode; }, "missing_fields"],
  ["missing optional TextField", (input) => { delete input.values.custodian; }, "missing_fields"],
  ["missing required choice", (input) => { delete input.values.storageMode; }, "missing_fields"],
  ["invalid enum", (input) => { input.values.storageMode = syntheticToken; }, "invalid_record"],
  ["choice label instead of value", (input) => { input.values.storageMode = "Chilled"; }, "invalid_record"],
  ["empty nonempty text", (input) => { input.values.specimenCode = ""; }, "invalid_record"],
  ["number", (input) => { input.values.specimenCode = 42; }, "invalid_values"],
  ["choice array", (input) => { input.values.storageMode = ["chilled"]; }, "invalid_values"],
  ["null value", (input) => { input.values.custodian = null; }, "invalid_values"],
  ["nested object", (input) => { input.values.custodian = { secret: syntheticToken }; }, "invalid_values"],
  ["non-object values", (input) => { input.values = []; }, "invalid_values"],
  ["oversized value", (input) => { input.values.custodian = "x".repeat(8001); }, "resource_limit"],
  ["UTF8 record aggregate", (input) => { input.values.specimenCode = "字".repeat(7900); input.values.custodian = "字".repeat(7900); }, "resource_limit"],
  ["envelope __proto__", (input) => { Object.defineProperty(input, "__proto__", { value: {}, enumerable: true }); }, "invalid_envelope"],
  ["values __proto__", (input) => { Object.defineProperty(input.values, "__proto__", { value: "forbidden", enumerable: true }); }, "unknown_fields"],
  ["values constructor", (input) => { input.values.constructor = "forbidden"; }, "unknown_fields"],
  ["values prototype", (input) => { input.values.prototype = "forbidden"; }, "unknown_fields"],
];
for (const [name, mutate, code] of badProposals) test(`record ${name} rejected before Zod; bounded feedback allows a complete correction`, async () => {
  const bad = envelope();
  mutate(bad);
  const { agent, model } = graph([proposal(bad, "bad"), proposal(envelope(), "corrected"), final()]);
  const result = await agent.run();
  assert.deepEqual(result.candidate, values());
  assert.equal(result.proposalAttempts, 2);
  assert.equal(result.modelCalls, 3);
  const response = feedback(model);
  assert.equal(response.code, code);
  assert.deepEqual(Object.keys(response).sort(), ["code", "fields", "ok"]);
  assert.equal(response.ok, false);
  assert.ok(response.fields.length <= 12);
  assert.ok(response.fields.every((name: string) => Object.hasOwn(contract().fields, name)));
  assert.equal(JSON.stringify(response).includes("S-042"), false);
  assert.equal(JSON.stringify(response).includes("林工"), false);
});

test("raw rejection is consumed by its exact call ID and cannot mask a later different invalid proposal", async () => {
  const raw = envelope();
  Object.defineProperty(raw.values, "__proto__", { value: "forbidden", enumerable: true });
  const { agent, model } = graph([
    proposal(raw, "prototype-call"),
    proposal({ values: { specimenCode: "S-042" } }, "missing-call"),
    proposal(envelope(), "complete-call"), final(),
  ]);
  const result = await agent.run();
  assert.deepEqual(result.candidate, values());
  assert.equal(result.modelCalls, 4);
  assert.equal(result.proposalAttempts, 3);
  assert.deepEqual(feedback(model, 1), { ok: false, code: "unknown_fields", fields: [] });
  assert.deepEqual(feedback(model, 2), { ok: false, code: "missing_fields", fields: ["custodian", "storageMode"] });
  assert.deepEqual(feedback(model, 3), { ok: true, status: "validated_pending_user_confirmation" });
  assert.equal((model.histories[1].at(-1) as ToolMessage).tool_call_id, "prototype-call");
  assert.equal((model.histories[2].at(-1) as ToolMessage).tool_call_id, "missing-call");
  assert.equal((model.histories[3].at(-1) as ToolMessage).tool_call_id, "complete-call");
});

test("missing fields can end in clarification with no partial state or fallback to a prior reference", async () => {
  const input = { ...turnInput(), reference: values() };
  const { agent, model } = graph([proposal({ values: { specimenCode: "NEW" } }), new AIMessage("请提供接收人和保存条件。")], input);
  const result = await agent.run();
  assert.equal(result.candidate, null);
  assert.equal(result.proposalAttempts, 1);
  assert.deepEqual(feedback(model), { ok: false, code: "missing_fields", fields: ["custodian", "storageMode"] });
  const fresh = await graph([final()]).agent.run();
  assert.equal(fresh.candidate, null);
});

test("no trim/coercion: optional text needs explicit empty string; optional choice omission stays omitted", async () => {
  const definition = specimenDefinition();
  const mutable = definition.dataSchema as any;
  mutable.required = ["specimenCode"];
  const input = { ...turnInput(), contract: createRecordContract(compileDefinition(definition)) };
  const proposed = { specimenCode: "  S-042  ", custodian: "" };
  const result = await graph([proposal({ values: proposed }), final()], input).agent.run();
  assert.deepEqual(result.candidate, proposed);
  assert.equal("storageMode" in result.candidate!, false);
  const prepared = prepareRecordDraft({ values: result.candidate }, input.contract);
  assert.ok(prepared.ok);
  assert.deepEqual(prepared.candidate.draft.storageMode, []);
});

test("three attempts/four calls permit correction, and a fourth proposal fails closed", async () => {
  const invalid = { values: { specimenCode: "Incomplete" } };
  const valid = graph([proposal(invalid, "bad-1"), proposal(invalid, "bad-2"), proposal(envelope(), "good-3"), final()]);
  const result = await valid.agent.run();
  assert.ok(result.candidate);
  assert.equal(result.modelCalls, 4);
  assert.equal(result.proposalAttempts, 3);
  const excess = graph([1, 2, 3, 4].map((id) => proposal(invalid, `bad-${id}`)));
  await assert.rejects(excess.agent.run(), codeIs("proposal_limit"));
  assert.equal(excess.model.histories.length, 4);
});

test("a duplicate successful proposal invalidates instead of replacing the first candidate", async () => {
  const { agent, model } = graph([proposal(), proposal({ values: { ...values(), storageMode: "ambient" } }, "second"), final()]);
  await assert.rejects(agent.run(), codeIs("duplicate_candidate"));
  assert.equal(model.histories.length, 2);
});

test("duplicate call ID cannot reuse an earlier rejected attempt", async () => {
  const { agent, model } = graph([proposal({ values: {} }), proposal(), final()]);
  await assert.rejects(agent.run(), codeIs("policy_violation"));
  assert.equal(model.histories.length, 2);
});

for (const [name, response, code] of [
  ["empty text", new AIMessage("  "), "invalid_completion"],
  ["oversized text", new AIMessage("x".repeat(8001)), "invalid_completion"],
  ["non-text output", new AIMessage({ content: [{ type: "text", text: "Done" }] }), "invalid_completion"],
  ["model failure", new Error(syntheticToken), "graph_failed"],
  ["invalid tool calls", new AIMessage({ content: "Done", invalid_tool_calls: [{ name: "propose_record_draft", args: "bad", error: syntheticToken, type: "invalid_tool_call" }] }), "invalid_completion"],
  ["legacy function_call", new AIMessage({ content: "Done", additional_kwargs: { function_call: { name: "record.create", arguments: "{}" } } }), "invalid_completion"],
  ["legacy tool_calls", new AIMessage({ content: "Done", additional_kwargs: { tool_calls: [] } }), "invalid_completion"],
] as const) test(`record ${name} after accepted proposal never publishes`, async () => {
  const { agent, model } = graph([proposal(), response]);
  await assert.rejects(agent.run(), codeIs(code));
  assert.equal(model.histories.length, 2);
});

test("parallel proposal/forbidden calls cannot execute either handler", async () => {
  const { agent, model, audit } = graph([
    new AIMessage({ content: "", tool_calls: [...proposal().tool_calls!, ...proposal({}, "forged", "write_file").tool_calls!] }), final(),
  ]);
  await assert.rejects(agent.run(), codeIs("policy_violation"));
  assert.equal(model.histories.length, 1);
  assert.deepEqual(audit.operations, []);
});

test("clarification, fake saved prose and JSON are ordinary text and cannot create a candidate", async () => {
  for (const text of ["请提供保存条件。", "已保存 10 条记录，表单也已填写。", JSON.stringify(envelope()), "```json\n" + JSON.stringify(envelope()) + "\n```", "<img src='https://fixture.invalid/img' onerror='bad()'>"]) {
    const result = await graph([new AIMessage(text)]).agent.run();
    assert.equal(result.text, text);
    assert.equal(result.candidate, null);
    assert.equal(result.modelCalls, 1);
    assert.equal(result.proposalAttempts, 0);
  }
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
for (const afterProposal of [false, true]) for (const lateError of [false, true]) test(`RECORD REAL GRAPH GATE: cancel ${afterProposal ? "after accepted proposal" : "before proposal"} drops late ${lateError ? "failure" : "success"}`, async () => {
  const abort = new AbortController();
  const started = deferred<void>();
  const delayed = deferred<AIMessage>();
  const wait = async () => { started.resolve(); return delayed.promise; };
  const old = graph(afterProposal ? [proposal(), wait] : [wait, final()], turnInput(), abort.signal);
  const pending = old.agent.run();
  const rejected = assert.rejects(pending, codeIs("aborted"));
  await started.promise;
  abort.abort(syntheticToken);
  const fresh = await graph([proposal(), final()]).agent.run();
  assert.deepEqual(fresh.candidate, values());
  if (lateError) delayed.reject(new Error(syntheticToken));
  else delayed.resolve(afterProposal ? final() : proposal());
  await rejected;
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(old.model.histories.length, afterProposal ? 2 : 1);
  assert.deepEqual(old.audit.operations, []);
  await assert.rejects(old.agent.run(), codeIs("invalid_input"));
});

test("pre-aborted record invocation makes no model request", async () => {
  const abort = new AbortController();
  abort.abort(syntheticToken);
  const { agent, model } = graph([proposal()], turnInput(), abort.signal);
  await assert.rejects(agent.run(), codeIs("aborted"));
  assert.equal(model.histories.length, 0);
});

const badInputs: [string, (input: any) => void, string][] = [
  ["full definition instead of contract", (input) => { input.contract = specimenDefinition(); }, "invalid_input"],
  ["extra contract UI", (input) => { input.contract = { ...input.contract, uiMessages: specimenDefinition().uiMessages }; }, "invalid_input"],
  ["manual draft", (input) => { input.manualDraft = values(); }, "invalid_input"],
  ["Host nonce", (input) => { input.submissionId = syntheticToken; }, "invalid_input"],
  ["unknown role", (input) => { input.messages[0].role = "system"; }, "invalid_input"],
  ["tool history", (input) => { input.messages[0].tool_calls = []; }, "invalid_input"],
  ["replay metadata", (input) => { input.messages[0].response_metadata = {}; }, "invalid_input"],
  ["missing text", (input) => { input.messages[0].content = "  "; }, "invalid_input"],
  ["non-string text", (input) => { input.messages[0].content = [{ type: "text", text: "x" }]; }, "invalid_input"],
  ["empty history", (input) => { input.messages = []; }, "invalid_input"],
  ["assistant at end", (input) => { input.messages.push({ role: "assistant", content: "Done" }); }, "invalid_input"],
  ["adjacent users", (input) => { input.messages.push({ role: "user", content: "Again" }); }, "invalid_input"],
  ["overlong user", (input) => { input.messages[0].content = "x".repeat(4001); }, "input_limit"],
  ["overlong assistant", (input) => { input.messages.push({ role: "assistant", content: "x".repeat(8001) }, { role: "user", content: "Next" }); }, "input_limit"],
  ["too many turns", (input) => { input.messages = Array.from({ length: 13 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: "x" })); }, "input_limit"],
  ["UTF8 transcript budget", (input) => { input.messages = Array.from({ length: 5 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: "字".repeat(2000) })); }, "input_limit"],
  ["partial reference", (input) => { input.reference = { specimenCode: "Partial" }; }, "invalid_input"],
  ["invalid enum reference", (input) => { input.reference = { ...values(), storageMode: "forbidden" }; }, "invalid_input"],
  ["draft arrays as reference", (input) => { input.reference = { ...values(), storageMode: ["chilled"] }; }, "invalid_input"],
  ["prepared result as reference", (input) => { input.reference = { values: values(), draft: values() }; }, "invalid_input"],
  ["extra reference key", (input) => { input.reference = { ...values(), confirmed: "yes" }; }, "invalid_input"],
  ["oversized reference", (input) => { input.reference = { ...values(), custodian: "x".repeat(8001) }; }, "input_limit"],
  ["history array extension", (input) => { input.messages.secret = syntheticToken; }, "invalid_input"],
  ["history sparse array", (input) => { input.messages = new Array(1); }, "invalid_input"],
  ["prototype key", (input) => { Object.defineProperty(input, "__proto__", { value: {}, enumerable: true }); }, "invalid_input"],
];
for (const [name, mutate, code] of badInputs) test(`record input rejects ${name} before any model call`, () => {
  const input = turnInput();
  mutate(input);
  const model = new ScriptedModel([final()]);
  assert.throws(() => createRecordAgentForTesting(model, input, { signal: new AbortController().signal }), codeIs(code));
  assert.equal(model.histories.length, 0);
  assert.equal(model.bindings.length, 0);
});

test("record input rejects descriptor getters without executing them", () => {
  for (const position of ["contract", "message", "history-index", "reference"] as const) {
    const input = turnInput();
    let reads = 0;
    const getter = { enumerable: true, get() { reads++; throw new Error(syntheticToken); } };
    if (position === "contract") Object.defineProperty(input, "contract", getter);
    if (position === "message") Object.defineProperty(input.messages[0], "content", getter);
    if (position === "history-index") Object.defineProperty(input.messages, "0", getter);
    if (position === "reference") {
      input.reference = values();
      Object.defineProperty(input.reference, "custodian", getter);
    }
    const model = new ScriptedModel([final()]);
    assert.throws(() => createRecordAgentForTesting(model, input, { signal: new AbortController().signal }), codeIs("invalid_input"));
    assert.equal(reads, 0);
    assert.equal(model.histories.length, 0);
  }
});

test("record contract + validated reference + history share the existing aggregate UTF8 input budget", () => {
  const input = turnInput();
  const large = structuredClone(input.contract);
  for (const field of Object.values(large.fields)) {
    (field as { label: string }).label = "c".repeat(8000);
    for (const option of field.options ?? []) (option as { label: string }).label = "c".repeat(8000);
  }
  input.contract = large;
  input.reference = { ...values(), specimenCode: "r".repeat(7900), custodian: "r".repeat(7900) };
  input.messages[0].content = "h".repeat(3000);
  const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  assert.ok(byteLength(large) < 64 * 1024);
  assert.ok(byteLength(input.reference) < 32 * 1024);
  assert.ok(byteLength(input.messages) < 24 * 1024);
  assert.ok(byteLength(input) > RECORD_TURN_LIMITS.conversationBytes);
  const model = new ScriptedModel([final()]);
  assert.throws(() => createRecordAgentForTesting(model, input, { signal: new AbortController().signal }), codeIs("input_limit"));
  assert.equal(model.histories.length, 0);
});

test("contract/reference/history snapshots cannot change during a record turn", async () => {
  const input = turnInput();
  input.contract = structuredClone(input.contract);
  input.reference = values();
  const expected = JSON.stringify(input.contract);
  const { agent, model } = graph([proposal(), final()], input);
  (input.contract.fields.custodian as { label: string }).label = "MUTATED-CONTRACT";
  (input.reference as Record<string, string>).custodian = "MUTATED-REFERENCE";
  input.messages[0].content = "MUTATED-HISTORY";
  const result = await agent.run();
  assert.deepEqual(result.candidate, values());
  const prompt = model.histories[0][0].text;
  assert.ok(prompt.includes(expected));
  assert.ok(prompt.includes(JSON.stringify(values())));
  assert.equal(JSON.stringify(model.histories[0]).includes("MUTATED-"), false);
});

const wireProposal = (args: unknown = envelope(), callId = "call-record", name = "propose_record_draft") => ({
  type: "function_call", id: `fc-${callId}`, call_id: callId, name, arguments: JSON.stringify(args), status: "completed",
});
function wireGraph(responses: unknown[], input = turnInput(), token = syntheticToken) {
  const requests: { body: any; init: RequestInit }[] = [];
  return { requests, run: (signal = new AbortController().signal) => runRecordTurn({
    baseURL: fixtureBaseURL, model: "synthetic-model", getArcGISToken: () => token,
    fetch: async (_url, init) => {
      requests.push({ body: JSON.parse(String(init!.body)), init: init! });
      assert.ok(requests.length <= responses.length, "No hidden summary/retry/request allowed");
      return Response.json(responses[requests.length - 1]);
    },
  }, input, { signal }) };
}

test("RECORD REAL GRAPH GATE: actual Responses adapter replays exact encrypted output and call IDs, only business tool bound", async () => {
  const responses = [
    wireResponse([wireReasoning("record-invalid"), wireText("正在校验", "text-first"), wireProposal({ values: { specimenCode: "S-042" } }, "call-invalid")]),
    wireResponse([wireReasoning("record-corrected"), wireProposal(envelope(), "call-corrected")]),
    wireResponse([wireText("请审阅；尚未保存。")]),
  ];
  const { requests, run } = wireGraph(responses);
  const result = await run();
  assert.deepEqual(result.candidate, values());
  assert.equal(result.modelCalls, 3);
  assert.equal(result.proposalAttempts, 2);
  const initial = requests[0].body.input;
  const rejection = requests[1].body.input.at(-1);
  assert.equal(rejection.type, "function_call_output");
  assert.equal(rejection.call_id, "call-invalid");
  assert.deepEqual(JSON.parse(rejection.output), { ok: false, code: "missing_fields", fields: ["custodian", "storageMode"] });
  assert.deepEqual(requests[1].body.input, [...initial, ...responses[0].output, rejection]);
  const accepted = requests[2].body.input.at(-1);
  assert.equal(accepted.call_id, "call-corrected");
  assert.deepEqual(JSON.parse(accepted.output), { ok: true, status: "validated_pending_user_confirmation" });
  assert.deepEqual(requests[2].body.input, [...initial, ...responses[0].output, rejection, ...responses[1].output, accepted]);
  for (const { body, init } of requests) {
    assert.deepEqual(body.tools.map((tool: any) => tool.name), ["propose_record_draft"]);
    assert.deepEqual(Object.keys(body.tools[0].parameters.properties), ["values"]);
    assert.deepEqual(body.tools[0].parameters.required, ["values"]);
    assert.equal(body.tools[0].parameters.additionalProperties, false);
    assert.deepEqual(body.tools[0].parameters.properties.values.additionalProperties, { type: "string" });
    assert.equal(body.store, false);
    assert.equal(body.stream, false);
    assert.equal(body.parallel_tool_calls, false);
    assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
    assert.equal("previous_response_id" in body, false);
    assert.equal("conversation" in body, false);
    assert.equal(JSON.stringify(body).includes(syntheticToken), false);
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.referrerPolicy, "no-referrer");
  }
  assert.equal(JSON.stringify(result).includes("fixture-encrypted"), false);
  assert.equal(JSON.stringify(result).includes("responsesReplay"), false);
  const fresh = wireGraph([wireResponse([wireText("仅澄清。")])]);
  assert.equal((await fresh.run()).candidate, null);
  assert.deepEqual(fresh.requests[0].body.input, initial);
});

for (const level of ["envelope", "values"] as const) test(`actual Responses record arguments reject ${level} __proto__ before Zod stripping`, async () => {
  const bad = envelope();
  Object.defineProperty(level === "envelope" ? bad : bad.values, "__proto__", { enumerable: true, value: "forbidden" });
  const { run, requests } = wireGraph([
    wireResponse([wireProposal(bad, "raw-bad")]), wireResponse([wireProposal(envelope(), "corrected")]), wireResponse([wireText()]),
  ]);
  assert.deepEqual((await run()).candidate, values());
  assert.equal(JSON.parse(requests[1].body.input.at(-1).output).code, level === "envelope" ? "invalid_envelope" : "unknown_fields");
});

for (const name of ["propose_definition", "record.create", "read_file"]) test(`actual Responses adapter rejects ${name} without executing it`, async () => {
  const { run, requests } = wireGraph([wireResponse([wireProposal({}, "forged", name)]), wireResponse([wireText()])]);
  await assert.rejects(run(), codeIs("unknown_tool"));
  assert.equal(requests.length, 1);
});

test("actual record transport failure or credential echo after a proposal discards the entire turn", async () => {
  for (const [last, code] of [
    [{ status: "incomplete", output: [] }, "incomplete_response"],
    [wireResponse([wireText(syntheticToken)]), "credential_echo"],
    [wireResponse([wireReasoning(syntheticToken), wireText()]), "credential_echo"],
  ] as const) {
    const { run, requests } = wireGraph([wireResponse([wireProposal()]), last]);
    await assert.rejects(run(), codeIs(code));
    assert.equal(requests.length, 2);
  }
});

test("actual record transport rejects token in contract/reference/history before HTTP", async () => {
  for (const location of ["contract", "reference", "history"]) {
    const input = turnInput();
    if (location === "contract") {
      input.contract = structuredClone(input.contract);
      (input.contract.fields.custodian as { label: string }).label = syntheticToken;
    }
    if (location === "reference") input.reference = { ...values(), custodian: syntheticToken };
    if (location === "history") input.messages[0].content = syntheticToken;
    const { run, requests } = wireGraph([wireResponse([wireText()])], input);
    await assert.rejects(run(), codeIs("credential_echo"));
    assert.equal(requests.length, 0);
  }
});

for (const token of [` ${syntheticToken}`, `${syntheticToken} `, `${syntheticToken}\n`]) test("record transport does not trim a credential into a different accepted token", async () => {
  const { run, requests } = wireGraph([wireResponse([wireText()])], turnInput(), token);
  await assert.rejects(run(), codeIs("missing_token"));
  assert.equal(requests.length, 0);
});

test("safe record errors preserve only known codes, never raw messages, causes or bodies", () => {
  const malicious = new RecordAgentError("graph_failed");
  malicious.message = syntheticToken;
  const cycle = new Error(syntheticToken);
  cycle.cause = cycle;
  const getter = new Error(syntheticToken);
  Object.defineProperty(getter, "cause", { get() { throw new Error(syntheticToken); } });
  for (const error of [syntheticToken, { message: syntheticToken }, new Error(syntheticToken), malicious, new Error(syntheticToken, { cause: malicious }), cycle, getter]) {
    assert.equal(formatRecordAgentError(error), new RecordAgentError("graph_failed").message);
  }
  const auth = new ArcGISResponsesError("authentication");
  auth.message = syntheticToken;
  assert.equal(formatRecordAgentError(new Error(syntheticToken, { cause: auth })), new ArcGISResponsesError("authentication").message);
  const abort = new Error(syntheticToken);
  abort.name = "AbortError";
  assert.equal(formatRecordAgentError(abort), new RecordAgentError("aborted").message);
});
