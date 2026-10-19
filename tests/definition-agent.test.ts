import assert from "node:assert/strict";
import test from "node:test";
import { componentSchemaToPromptJsonSchema } from "@agentic-ui-experience/ui-core";
import { basicCatalog } from "@agentic-ui-experience/ui-react";
import { ContextOverflowError } from "@langchain/core/errors";
import { BaseChatModel, type BindToolsInput } from "@langchain/core/language_models/chat_models";
import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import { StateBackend } from "deepagents/browser";
import { DATA_SCHEMA_META_SCHEMA } from "../src/data-schema.js";
import { catalogIdFor, compileDefinition, SUPPORTED_COMPONENTS } from "../src/definition.js";
import {
  createDefinitionAgentForTesting, DEFINITION_TURN_LIMITS, DefinitionAgentError, formatDefinitionAgentError, runDefinitionTurn,
  type DefinitionTurnInput,
} from "../src/agent/definition-agent.js";
import { ArcGISResponsesError } from "../src/agent/responses-protocol.js";
import {
  definitionIdentity, fixtureBaseURL, proposalMessage, specimenDefinition, syntheticToken,
  turnInput, wireProposal, wireReasoning, wireResponse, wireText,
} from "./fixtures/definition-fixtures.js";

/** Real SDK graph; only the model is synthetic, with no network/provider shortcuts. */
class ScriptedModel extends BaseChatModel {
  disableStreaming = true;
  readonly bindings: string[][] = [];
  readonly histories: BaseMessage[][] = [];
  constructor(private readonly steps: (AIMessage | Error | (() => Promise<AIMessage>))[]) {
    super({ disableStreaming: true, maxRetries: 0, cache: false, outputVersion: "v0" });
  }
  _llmType() { return "definition-synthetic-test"; }
  bindTools(tools: BindToolsInput[]) {
    const names = tools.map((entry) => "name" in entry ? String(entry.name) : "unexpected-tool-format");
    this.bindings.push(names);
    assert.deepEqual(names, ["propose_definition"]);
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
  return { model, audit, agent: createDefinitionAgentForTesting(model, input, { signal }, { backend: audit.factory }) };
}
const final = () => new AIMessage("Definition validated; review it before confirming activation.");
const codeIs = (code: string) => (error: unknown) => {
  assert.ok(error instanceof DefinitionAgentError || error instanceof ArcGISResponsesError);
  assert.equal(error.code, code);
  assert.equal(String(error).includes(syntheticToken), false);
  return true;
};
function assertFrozen(value: unknown) {
  if (!value || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value));
  Object.values(value).forEach(assertFrozen);
}
function components(definition: ReturnType<typeof specimenDefinition>) {
  const update = definition.uiMessages[1];
  assert.ok("updateComponents" in update);
  return update.updateComponents.components as Record<string, any>[];
}
const component = (definition: ReturnType<typeof specimenDefinition>, id: string) => components(definition).find((entry) => entry.id === id)!;
function draft(definition: ReturnType<typeof specimenDefinition>) {
  const message = definition.uiMessages[2];
  assert.ok("updateDataModel" in message);
  return message.updateDataModel.value as Record<string, any>;
}

// FIRST GATE: exercise the installed deepagents/browser implementation, not spike logic.
test("REAL GRAPH GATE: each actual binding is only propose_definition; sole candidate is frozen and invocation-local", async () => {
  const proposed = specimenDefinition();
  const { agent, model, audit } = graph([proposalMessage(proposed), final()]);
  const result = await agent.run();
  assert.equal(result.modelCalls, 2);
  assert.equal(result.proposalAttempts, 1);
  assert.deepEqual(result.candidate, compileDefinition(proposed).definition);
  assert.notEqual(result.candidate, proposed);
  assertFrozen(result.candidate);
  assert.deepEqual(model.bindings, [["propose_definition"], ["propose_definition"]]);
  assert.ok(audit.instances.length >= 2);
  assert.equal(new Set(audit.instances).size, audit.instances.length);
  assert.deepEqual(audit.operations, []);
  const resultMessage = model.histories[1].at(-1);
  assert.ok(ToolMessage.isInstance(resultMessage));
  assert.equal(resultMessage.tool_call_id, "proposal-1");
  assert.equal(JSON.parse(resultMessage.text).status, "validated_pending_user_confirmation");
  assert.ok(resultMessage.text.length <= DEFINITION_TURN_LIMITS.toolResultCharacters);
  assert.deepEqual(Object.keys(result).sort(), ["candidate", "modelCalls", "proposalAttempts", "text"]);
  await assert.rejects(agent.run(), codeIs("invalid_input"));
  const fresh = await graph([new AIMessage("Which fields should be required?")]).agent.run();
  assert.equal(fresh.candidate, null);
  assert.equal(fresh.modelCalls, 1);
  assert.equal(fresh.proposalAttempts, 0);
});

for (const name of ["task", "read_file", "write_file", "edit_file", "delete", "ls", "glob", "grep", "execute", "write_todos", "todo", "unknown_capability"]) {
  test(`REAL GRAPH GATE: forged ${name} denied before any backend/handler/subagent execution`, async () => {
    const { agent, model, audit } = graph([
      proposalMessage({ file_path: "/forbidden.txt", content: "never written", command: "not-executed", todos: [], description: "Do not execute", subagent_type: "general-purpose" }, "forged", name),
      final(),
    ]);
    await assert.rejects(agent.run(), codeIs("policy_violation"));
    assert.equal(model.histories.length, 1);
    assert.deepEqual(audit.operations, []);
  });
}

test("REAL GRAPH GATE: accepted candidate followed by forbidden tool cannot publish or continue", async () => {
  const { agent, model, audit } = graph([proposalMessage(), proposalMessage({}, "forbidden", "read_file"), final()]);
  await assert.rejects(agent.run(), codeIs("policy_violation"));
  assert.equal(model.histories.length, 2);
  assert.deepEqual(audit.operations, []);
});

test("REAL GRAPH GATE: sticky violation survives actual SDK middleware swallowing the tool error", async () => {
  let swallowed = 0;
  const audit = auditedBackend();
  const model = new ScriptedModel([proposalMessage(), proposalMessage({}, "forged", "task"), final()]);
  const agent = createDefinitionAgentForTesting(model, turnInput(), { signal: new AbortController().signal }, {
    backend: audit.factory, onSwallowedToolError: () => { swallowed++; },
  });
  await assert.rejects(agent.run(), codeIs("policy_violation"));
  assert.equal(swallowed, 1, "A real SDK wrapToolCall caught the thrown fence error and returned a ToolMessage");
  assert.equal(model.histories.length, 2, "Sticky failure stops the next call even though SDK tool dispatch recovered");
  assert.deepEqual(audit.operations, []);
});

test("REAL GRAPH GATE: >200k human history and >80k LIVE tool output stay exact, with zero backend writes", async () => {
  const audit = auditedBackend();
  const model = new ScriptedModel([proposalMessage(), final()]);
  const largeHuman = "H".repeat(210_001);
  const largeTool = "R".repeat(90_001);
  const historical = "P".repeat(90_003);
  const history = [
    new HumanMessage("Previous synthetic turn"), proposalMessage(specimenDefinition(), "historical-call"),
    new ToolMessage({ tool_call_id: "historical-call", content: historical }), new HumanMessage(largeHuman),
  ];
  const result = await createDefinitionAgentForTesting(model, turnInput(), { signal: new AbortController().signal }, {
    backend: audit.factory, messages: history, toolResultText: largeTool,
  }).run();
  assert.ok(result.candidate);
  assert.equal(result.modelCalls, 2);
  assert.equal(model.histories.length, 2);
  assert.equal(model.histories[0].at(-1)?.content, largeHuman);
  assert.equal(model.histories[1].at(-1)?.content, largeTool);
  assert.ok(model.histories[1].some((message) => message.content === historical));
  assert.ok(model.histories[1].some((message) => message.content === largeHuman));
  assert.deepEqual(audit.operations, [], "No offload read/write/edit/upload operation may run");
  assert.ok(audit.instances.length >= 2, "Audit the actual backend instances resolved by middleware");
});

test("REAL GRAPH GATE: genuine public ContextOverflowError never invokes an extra summary model or writes history", async () => {
  const input = turnInput();
  input.messages = Array.from({ length: 25 }, (_, index) => ({
    role: index % 2 ? "assistant" : "user", content: `Completed synthetic requirement/clarification ${index}`,
  }));
  const overflow = new ContextOverflowError("Synthetic context_length_exceeded " + syntheticToken);
  const { agent, model, audit } = graph([proposalMessage(), overflow, final()], input);
  await assert.rejects(agent.run(), codeIs("graph_failed"));
  assert.equal(model.histories.length, 2, "Only proposal call + failing call, not a summary/retry");
  assert.deepEqual(audit.operations, []);
});

test("public schemas and exact narrower guidance appear in the real graph model prompt", async () => {
  const { agent, model } = graph([new AIMessage("Which storage values do you need?")]);
  await agent.run();
  const prompt = model.histories[0][0].text;
  for (const name of SUPPORTED_COMPONENTS) assert.ok(prompt.includes(JSON.stringify(componentSchemaToPromptJsonSchema(basicCatalog.components.get(name)!.schema))));
  assert.ok(prompt.includes(JSON.stringify(DATA_SCHEMA_META_SCHEMA)));
  for (const text of ["required means", "NOT nonempty", "minLength:1", "string[]", "/draft/FIELD/0", "v0.9.1", "exactly THREE", "flat field_<name>", "no missing references", "No functions", "EXPLICIT variant", catalogIdFor(definitionIdentity.id, definitionIdentity.version)]) assert.ok(prompt.includes(text), text);
  assertFrozen(SUPPORTED_COMPONENTS);
  assertFrozen(DATA_SCHEMA_META_SCHEMA);
});

const mutations: [string, (definition: any) => void, string][] = [
  ["unsupported data schema", (d) => { d.dataSchema.properties.specimenCode.type = "number"; }, "consumer_validation"],
  ["unknown component", (d) => { component(d, "rule").component = "Image"; }, "consumer_validation"],
  ["unsupported action", (d) => { component(d, "save").action.event.name = "record.delete"; }, "consumer_validation"],
  ["bad binding", (d) => { component(d, "code").value.path = "/view/status"; }, "consumer_validation"],
  ["choice submits array", (d) => { component(d, "save").action.event.context.field_storageMode.path = "/draft/storageMode"; }, "consumer_validation"],
  ["nested context", (d) => { component(d, "save").action.event.context.fields = {}; }, "consumer_validation"],
  ["wrong identity", (d) => { d.id = "other"; d.uiMessages[0].createSurface.catalogId = catalogIdFor(d.id, d.version); }, "identity_mismatch"],
  ["wrong version", (d) => { d.version = "old"; d.uiMessages[0].createSurface.catalogId = catalogIdFor(d.id, d.version); }, "identity_mismatch"],
  ["wrong catalog", (d) => { d.uiMessages[0].createSurface.catalogId = "workspace/other/revision"; }, "consumer_validation"],
  ["nonempty text draft", (d) => { draft(d).specimenCode = "ABC"; }, "nonempty_draft"],
  ["nonempty choice draft", (d) => { draft(d).storageMode = ["ambient"]; }, "nonempty_draft"],
  ["literal body Text", (d) => { component(d, "heading").variant = "body"; }, "unsafe_text_variant"],
  ["missing literal variant", (d) => { delete component(d, "save-label").variant; }, "unsafe_text_variant"],
  ["function expression", (d) => { component(d, "code").value = { call: "readSecret", args: {} }; }, "consumer_validation"],
  ["cyclic graph", (d) => { component(d, "identity-row").children.push("root"); }, "consumer_validation"],
  ["duplicate child", (d) => { component(d, "root").children.push("code"); }, "consumer_validation"],
  ["unreachable component", (d) => { components(d).push({ id: "orphan", component: "Divider" }); }, "consumer_validation"],
  ["wrong wire version", (d) => { d.uiMessages[1].version = "v0.8"; }, "consumer_validation"],
  ["extra message", (d) => { d.uiMessages.push(d.uiMessages[2]); }, "consumer_validation"],
  ["extra top-level data", (d) => { d.records = [{ secret: syntheticToken }]; }, "consumer_validation"],
  ["prototype key in data schema", (d) => { Object.defineProperty(d.dataSchema, "__proto__", { value: {}, enumerable: true }); }, "consumer_validation"],
  ["prototype key in wire message", (d) => { Object.defineProperty(d.uiMessages[1], "__proto__", { value: {}, enumerable: true }); }, "consumer_validation"],
];
for (const [name, mutate, code] of mutations) test(`invalid ${name} gets bounded feedback and can be corrected in the real graph`, async () => {
  const invalid = specimenDefinition();
  mutate(invalid);
  const { agent, model } = graph([proposalMessage(invalid, "invalid"), proposalMessage(specimenDefinition(), "corrected"), final()]);
  const result = await agent.run();
  assert.ok(result.candidate);
  assert.equal(result.proposalAttempts, 2);
  assert.equal(result.modelCalls, 3);
  const feedback = model.histories[1].at(-1)!;
  assert.ok(ToolMessage.isInstance(feedback));
  assert.equal(JSON.parse(feedback.text).code, code);
  assert.ok(feedback.text.length <= DEFINITION_TURN_LIMITS.toolResultCharacters);
  assert.equal(feedback.text.includes(syntheticToken), false);
});

test("tool envelope failures are safe bounded feedback rather than SDK payload echoes", async () => {
  const { agent, model } = graph([proposalMessage({ id: syntheticToken }), proposalMessage(specimenDefinition(), "fixed"), final()]);
  const result = await agent.run();
  assert.ok(result.candidate);
  assert.equal(result.proposalAttempts, 2);
  assert.equal(model.histories[1].at(-1)!.text.includes(syntheticToken), false);
});

test("three attempts/four model calls permit third-attempt correction but not a fourth proposal", async () => {
  const bad = specimenDefinition();
  component(bad, "heading").variant = "body";
  const valid = graph([proposalMessage(bad, "bad-1"), proposalMessage(bad, "bad-2"), proposalMessage(specimenDefinition(), "good-3"), final()]);
  const result = await valid.agent.run();
  assert.ok(result.candidate);
  assert.equal(result.modelCalls, 4);
  assert.equal(result.proposalAttempts, 3);
  const excess = graph([1, 2, 3, 4].map((id) => proposalMessage(bad, `bad-${id}`)));
  await assert.rejects(excess.agent.run(), codeIs("proposal_limit"));
  assert.equal(excess.model.histories.length, 4);
});

test("second successful proposal invalidates the first rather than replacing it", async () => {
  const { agent, model } = graph([proposalMessage(), proposalMessage(specimenDefinition(), "second"), final()]);
  await assert.rejects(agent.run(), codeIs("duplicate_candidate"));
  assert.equal(model.histories.length, 2);
});

for (const [name, response] of [
  ["empty final", new AIMessage("   ")],
  ["oversized final", new AIMessage("x".repeat(8001))],
  ["model failure", new Error(syntheticToken)],
  ["invalid calls", new AIMessage({ content: "Done", invalid_tool_calls: [{ name: "propose_definition", args: "bad", error: syntheticToken, type: "invalid_tool_call" }] })],
] as const) test(`${name} after a successful proposal never publishes the candidate`, async () => {
  const { agent, model } = graph([proposalMessage(), response]);
  await assert.rejects(agent.run(), codeIs(name === "model failure" ? "graph_failed" : "invalid_completion"));
  assert.equal(model.histories.length, 2);
});

test("parallel calls cannot create a candidate or execute either tool", async () => {
  const calls = [...proposalMessage().tool_calls!, ...proposalMessage({}, "forged", "write_file").tool_calls!];
  const { agent, model, audit } = graph([new AIMessage({ content: "", tool_calls: calls }), final()]);
  await assert.rejects(agent.run(), codeIs("policy_violation"));
  assert.equal(model.histories.length, 1);
  assert.deepEqual(audit.operations, []);
});

test("clarification/fake saved claims/JSON code blocks are text only, never candidates", async () => {
  for (const text of ["Which fields are required?", "I activated the form and saved 10 records.", `\`\`\`json\n${JSON.stringify(specimenDefinition())}\n\`\`\``]) {
    const result = await graph([new AIMessage(text)]).agent.run();
    assert.equal(result.text, text);
    assert.equal(result.candidate, null);
    assert.equal(result.proposalAttempts, 0);
  }
});

test("safe literal Text variants permit resource-shaped text without converting it to markdown/body", async () => {
  const definition = specimenDefinition();
  const text = "![image](https://fixture.invalid/image) <img src='https://fixture.invalid/raw' onerror='bad()'>";
  component(definition, "heading").text = text;
  component(definition, "heading").variant = "h3";
  const result = await graph([proposalMessage(definition), final()]).agent.run();
  assert.equal(component(result.candidate!, "heading").text, text);
  assert.equal(component(result.candidate!, "heading").variant, "h3");
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
for (const afterProposal of [false, true]) test(`REAL GRAPH GATE: cancellation ${afterProposal ? "after accepted proposal" : "before late tool call"} prevents acceptance and fresh turn remains independent`, async () => {
  const signal = new AbortController();
  const started = deferred<void>();
  const delayed = deferred<AIMessage>();
  const wait = async () => { started.resolve(); return delayed.promise; };
  const old = graph(afterProposal ? [proposalMessage(), wait] : [wait, final()], turnInput(), signal.signal);
  const pending = old.agent.run();
  const rejection = assert.rejects(pending, codeIs("aborted"));
  await started.promise;
  signal.abort(syntheticToken);
  const fresh = await graph([proposalMessage(), final()]).agent.run();
  assert.ok(fresh.candidate);
  delayed.resolve(afterProposal ? final() : proposalMessage());
  await rejection;
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(old.model.histories.length, afterProposal ? 2 : 1);
  assert.deepEqual(old.audit.operations, []);
});

test("pre-aborted invocation makes no model request", async () => {
  const signal = new AbortController();
  signal.abort(syntheticToken);
  const { agent, model } = graph([proposalMessage()], turnInput(), signal.signal);
  await assert.rejects(agent.run(), codeIs("aborted"));
  assert.equal(model.histories.length, 0);
});

const badInputs: [string, (input: any) => void, string][] = [
  ["wrong role", (input) => { input.messages[0].role = "system"; }, "invalid_input"],
  ["tool history", (input) => { input.messages[0].tool_calls = []; }, "invalid_input"],
  ["raw replay", (input) => { input.messages[0].response_metadata = {}; }, "invalid_input"],
  ["empty history", (input) => { input.messages = []; }, "invalid_input"],
  ["assistant at end", (input) => { input.messages.push({ role: "assistant", content: "Done" }); }, "invalid_input"],
  ["oversized text", (input) => { input.messages[0].content = "a".repeat(8001); }, "input_limit"],
  ["too many messages", (input) => { input.messages = Array.from({ length: 27 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: "a" })); }, "input_limit"],
  ["aggregate size", (input) => { input.messages = Array.from({ length: 25 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: "a".repeat(3000) })); }, "input_limit"],
  ["invalid identity", (input) => { input.identity.id = "/../bad"; }, "invalid_input"],
  ["invalid reference", (input) => { input.reference = {}; }, "invalid_input"],
];
for (const [name, mutate, code] of badInputs) test(`reject ${name} before model construction/invocation`, () => {
  const input = turnInput();
  mutate(input);
  const model = new ScriptedModel([final()]);
  assert.throws(() => createDefinitionAgentForTesting(model, input, { signal: new AbortController().signal }), codeIs(code));
  assert.equal(model.histories.length, 0);
});

test("input/reference snapshot cannot change during a turn; new revision uses app identity", async () => {
  const reference = compileDefinition(specimenDefinition()).definition;
  const identity = { ...definitionIdentity, version: "r2" };
  const input: DefinitionTurnInput = { ...turnInput(identity), reference };
  const { agent, model } = graph([proposalMessage(specimenDefinition(identity)), final()], input);
  identity.version = "mutated";
  input.messages[0].content = "mutated";
  const result = await agent.run();
  assert.equal(result.candidate?.version, "r2");
  assert.equal(model.histories[0].at(-1)?.text.includes("mutated"), false);
  assert.ok(model.histories[0][0].text.includes(JSON.stringify(reference)));
  assert.equal(reference.version, "r1");
});

function wireGraph(responses: unknown[], input = turnInput()) {
  const requests: { body: any; init: RequestInit }[] = [];
  return { requests, run: () => runDefinitionTurn({
    baseURL: fixtureBaseURL, model: "synthetic-model", getArcGISToken: () => syntheticToken,
    fetch: async (_url, init) => {
      requests.push({ body: JSON.parse(String(init!.body)), init: init! });
      assert.ok(requests.length <= responses.length, "No extra summary/retry/request allowed");
      return Response.json(responses[requests.length - 1]);
    },
  }, input, { signal: new AbortController().signal }) };
}

test("REAL GRAPH GATE: actual Responses adapter preserves exact encrypted output/call-id replay and fresh-turn isolation", async () => {
  const invalid = specimenDefinition();
  component(invalid, "heading").variant = "body";
  const responses = [
    wireResponse([wireReasoning("reason-invalid"), wireText("Preparing proposal", "text-invalid"), wireProposal(invalid, "call-invalid")]),
    wireResponse([wireReasoning("reason-corrected"), wireProposal(specimenDefinition(), "call-corrected")]),
    wireResponse([wireText()]),
  ];
  const { requests, run } = wireGraph(responses);
  const result = await run();
  assert.ok(result.candidate);
  assert.equal(result.modelCalls, 3);
  const initial = requests[0].body.input;
  const feedback = requests[1].body.input.at(-1);
  assert.equal(feedback.type, "function_call_output");
  assert.equal(feedback.call_id, "call-invalid");
  assert.deepEqual(requests[1].body.input, [...initial, ...responses[0].output, feedback]);
  const accepted = requests[2].body.input.at(-1);
  assert.equal(accepted.call_id, "call-corrected");
  assert.deepEqual(requests[2].body.input, [...initial, ...responses[0].output, feedback, ...responses[1].output, accepted]);
  for (const { body, init } of requests) {
    assert.deepEqual(body.tools.map((entry: any) => entry.name), ["propose_definition"]);
    assert.equal(body.store, false);
    assert.equal(body.stream, false);
    assert.equal(body.parallel_tool_calls, false);
    assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
    assert.equal("conversation" in body, false);
    assert.equal("previous_response_id" in body, false);
    assert.equal(JSON.stringify(body).includes(syntheticToken), false);
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.referrerPolicy, "no-referrer");
  }
  assert.equal(JSON.stringify(result).includes("fixture-encrypted"), false);
  assert.equal(JSON.stringify(result).includes("responsesReplay"), false);
  const fresh = wireGraph([wireResponse([wireText("Clarification only")])]);
  assert.equal((await fresh.run()).candidate, null);
  assert.deepEqual(fresh.requests[0].body.input, initial);
});

test("actual transport error/credential echo after proposal rejects rather than accepting a partial turn", async () => {
  for (const last of [{ status: "incomplete", output: [] }, wireResponse([wireText(syntheticToken)])]) {
    const { run, requests } = wireGraph([wireResponse([wireProposal(specimenDefinition())]), last]);
    await assert.rejects(run());
    assert.equal(requests.length, 2);
  }
});

test("safe graph error formatting survives wrapper causes and does not trust arbitrary messages", () => {
  const malicious = new DefinitionAgentError("graph_failed");
  malicious.message = syntheticToken;
  for (const error of [new Error(syntheticToken), { message: syntheticToken }, syntheticToken, malicious, new Error(syntheticToken, { cause: malicious })]) {
    assert.equal(formatDefinitionAgentError(error).includes(syntheticToken), false);
  }
  const authentication = new ArcGISResponsesError("authentication");
  assert.equal(formatDefinitionAgentError(new Error("outer", { cause: authentication })), authentication.message);
  const cycle = new Error("cycle");
  cycle.cause = cycle;
  assert.equal(formatDefinitionAgentError(cycle), new DefinitionAgentError("graph_failed").message);
});

// Scalar prototype values can be normalized away by SDK state parsing before
// dispatch. Keep the original 67 tests and extend their raw-argument gate.
for (const location of ["envelope", "dataSchema", "wireMessage"] as const) test(`actual Responses definition rejects scalar __proto__ in ${location} without rewriting replay`, async () => {
  const invalid = specimenDefinition();
  const target = location === "envelope" ? invalid : location === "dataSchema" ? invalid.dataSchema : invalid.uiMessages[1];
  Object.defineProperty(target, "__proto__", { value: "forbidden", enumerable: true });
  const responses = [
    wireResponse([wireReasoning("raw-prototype"), wireProposal(invalid, "raw-invalid")]),
    wireResponse([wireProposal(specimenDefinition(), "corrected")]),
    wireResponse([wireText()]),
  ];
  const { run, requests } = wireGraph(responses);
  const result = await run();
  assert.ok(result.candidate);
  assert.equal(result.proposalAttempts, 2);
  const feedback = requests[1].body.input.at(-1);
  assert.equal(JSON.parse(feedback.output).code, "consumer_validation");
  assert.deepEqual(requests[1].body.input, [...requests[0].body.input, ...responses[0].output, feedback]);
});
