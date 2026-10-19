import test from "node:test";
import assert from "node:assert/strict";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, FunctionMessage } from "@langchain/core/messages";
import { convertToOpenAITool } from "@langchain/core/utils/function_calling";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { createFilesystemMiddleware, StateBackend } from "deepagents/browser";
import { ArcGISResponsesModel, ArcGISResponsesError } from "../src/arcgis-responses-model.ts";
import {
  SYNTHETIC_TOKEN, TEST_BASE_URL, completedResponse, textItem,
  functionCallItem, reasoningItem, makeProofResponses,
} from "./fixtures/responses.mjs";

const user = () => new HumanMessage("Use the offered file tools.");
const simpleTool = (name = "read_file") => ({
  type: "function", function: { name, description: "Synthetic tool", parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } },
});
const safeError = (code) => (error) => {
  assert.ok(error instanceof ArcGISResponsesError, `Expected safe error, got ${error?.name}`);
  assert.equal(error.code, code);
  assert.equal(error.cause, undefined);
  assert.ok(!String(error).includes(SYNTHETIC_TOKEN));
  assert.ok(!JSON.stringify(error).includes(SYNTHETIC_TOKEN));
  return true;
};
function stubFetch(queue = [completedResponse([textItem()])]) {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    const next = queue.shift();
    assert.notEqual(next, undefined, "unexpected request: retries are forbidden");
    if (typeof next === "function") return next(url, init);
    return new Response(JSON.stringify(next), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return { fetch, requests };
}
function createModel(overrides = {}) {
  return new ArcGISResponsesModel({ baseURL: TEST_BASE_URL, model: "fixture-model-id", getArcGISToken: () => SYNTHETIC_TOKEN, ...overrides });
}
function realFileTools() {
  return createFilesystemMiddleware({ backend: (runtime) => new StateBackend(runtime), tools: ["read_file", "write_file"] }).tools;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// Isolated fetch-stub / LangChain tests. No real service or browser claims.
test("native Responses HTTP contract, runtime token reads and safe model serialization", async () => {
  const { fetch, requests } = stubFetch([completedResponse([textItem("First")]), completedResponse([textItem("Second")])]);
  let reads = 0;
  const model = createModel({ baseURL: `${TEST_BASE_URL}/`, fetch, getArcGISToken: async () => `${SYNTHETIC_TOKEN}-${++reads}` });
  const before = JSON.stringify(model);
  assert.ok(!before.includes(SYNTHETIC_TOKEN));
  assert.ok(!before.includes("getArcGISToken"));
  assert.ok(!before.includes(TEST_BASE_URL));
  assert.equal(model.disableStreaming, true);
  const controller = new AbortController();
  const first = await model.invoke([new SystemMessage("Text system prompt."), user()], { signal: controller.signal, callbacks: [] });
  const second = await model.invoke([user()], { callbacks: [] });
  assert.ok(AIMessage.isInstance(first));
  assert.equal(first.text, "First");
  assert.equal(second.text, "Second");
  assert.equal(reads, 2);
  assert.equal(model.calls, 2);
  assert.deepEqual(model.requestedToolNames, []);
  for (const [index, request] of requests.entries()) {
    assert.equal(request.url, `${TEST_BASE_URL}/responses`);
    assert.equal(request.init.method, "POST");
    assert.equal(request.init.credentials, "omit");
    assert.equal(request.init.redirect, "error");
    assert.equal(request.init.referrerPolicy, "no-referrer");
    const headers = new Headers(request.init.headers);
    assert.equal(headers.get("x-Esri-Authorization"), `Bearer ${SYNTHETIC_TOKEN}-${index + 1}`);
    assert.equal(headers.get("content-type"), "application/json");
    assert.equal(headers.has("authorization"), false);
    assert.equal(headers.has("cookie"), false);
    assert.deepEqual(Object.keys(request.body).sort(), ["model", "input", "tools", "stream", "store", "parallel_tool_calls", "include"].sort());
    assert.deepEqual(request.body.include, ["reasoning.encrypted_content"]);
    assert.equal(request.body.stream, false);
    assert.equal(request.body.store, false);
    assert.equal(request.body.parallel_tool_calls, false);
    assert.equal(request.body.model, "fixture-model-id");
    assert.ok(!request.init.body.includes(SYNTHETIC_TOKEN));
  }
  assert.equal(requests[0].init.signal, controller.signal);
  assert.deepEqual(requests[0].body.input, [{ role: "system", content: "Text system prompt." }, { role: "user", content: user().text }]);
  assert.ok(!JSON.stringify(model.toJSON()).includes(SYNTHETIC_TOKEN));
});

test("immutable A/B bindings offer actual per-call tools, not shared instance state", async () => {
  const { fetch, requests } = stubFetch(Array.from({ length: 4 }, () => completedResponse([textItem()])));
  const model = createModel({ fetch });
  const read = simpleTool("read_file");
  read.function.strict = true;
  Object.freeze(read.function);
  const original = structuredClone(read);
  const a = model.bindTools([read]);
  const b = model.bindTools([simpleTool("write_file")], { tool_choice: "auto" });
  assert.notEqual(a, b);
  assert.notEqual(a, model);
  assert.deepEqual(model.requestedToolNames, []);
  await a.invoke([user()], { callbacks: [] });
  assert.deepEqual(model.requestedToolNames, ["read_file"]);
  const externalNames = model.requestedToolNames;
  externalNames.push("execute");
  assert.deepEqual(model.requestedToolNames, ["read_file"]);
  await b.invoke([user()], { callbacks: [] });
  assert.deepEqual(model.requestedToolNames, ["write_file"]);
  await a.invoke([user()], { callbacks: [] });
  await model.invoke([user()], { callbacks: [] });
  assert.deepEqual(requests.map((request) => request.body.tools.map((tool) => tool.name)), [["read_file"], ["write_file"], ["read_file"], []]);
  assert.deepEqual(read, original);
  assert.equal(requests[0].body.tools[0].strict, false);
  assert.equal(requests[0].body.tools[0].function, undefined);
  assert.equal(model.calls, 4);
  assert.deepEqual(model.requestedToolNames, []);
});

test("binding snapshots schema input instead of retaining mutable original parameters", async () => {
  const { fetch, requests } = stubFetch();
  const model = createModel({ fetch });
  const original = simpleTool();
  const bound = model.bindTools([original]);
  original.function.parameters.properties.file_path.type = "number";
  await bound.invoke([user()], { callbacks: [] });
  assert.equal(requests[0].body.tools[0].parameters.properties.file_path.type, "string");
});

test("real read_file/write_file public schemas keep optional pagination and original objects", async () => {
  const { fetch, requests } = stubFetch();
  const actualTools = realFileTools();
  const schemas = actualTools.map((tool) => tool.schema);
  const before = actualTools.map((tool) => convertToOpenAITool(tool));
  const model = createModel({ fetch });
  await model.bindTools(actualTools).invoke([user()], { callbacks: [] });
  assert.deepEqual(actualTools.map((tool) => convertToOpenAITool(tool)), before);
  assert.deepEqual(actualTools.map((tool) => tool.schema), schemas);
  const offered = requests[0].body.tools;
  assert.deepEqual(offered.map((tool) => tool.name).sort(), ["read_file", "write_file"]);
  const read = offered.find((tool) => tool.name === "read_file");
  assert.ok(read.parameters.properties.offset);
  assert.ok(read.parameters.properties.limit);
  assert.deepEqual(read.parameters.required, ["file_path"]);
  assert.equal(read.strict, false);
  const write = offered.find((tool) => tool.name === "write_file");
  assert.deepEqual([...write.parameters.required].sort(), ["content", "file_path"]);
  for (const tool of offered) {
    const original = actualTools.find((entry) => entry.name === tool.name);
    assert.deepEqual(tool.parameters, toJsonSchema(original.schema, { io: "input" }));
  }
  // The public converter defaults to the Zod output shape, where defaults are required.
  assert.ok(before.find((entry) => entry.function.name === "read_file").function.parameters.required.includes("offset"));
});

test("real messages retain exact reasoning replay over two tool turns without duplicate content", async () => {
  const fixture = makeProofResponses({ proofText: "Proof text" });
  const { fetch, requests } = stubFetch(structuredClone(fixture));
  const model = createModel({ fetch });
  const bound = model.bindTools(realFileTools());
  const messages = [new SystemMessage("Use file tools."), user()];
  const write = await bound.invoke(messages, { callbacks: [] });
  assert.equal(write.tool_calls[0].id, "call_write");
  assert.deepEqual(write.tool_calls[0].args, { file_path: "/browser-proof.txt", content: "Proof text" });
  assert.deepEqual(write.response_metadata.responsesReplay, fixture[0].output);
  assert.equal(write.content, "Writing the proof file.");
  // Constructor round-trip is the same message boundary used by graph state reducers.
  const copiedWrite = new AIMessage({ content: write.content, tool_calls: structuredClone(write.tool_calls), response_metadata: structuredClone(write.response_metadata) });
  messages.push(copiedWrite, new ToolMessage({ content: "Successfully wrote", tool_call_id: "call_write" }));
  const read = await bound.invoke(messages, { callbacks: [] });
  assert.equal(read.tool_calls[0].id, "call_read");
  messages.push(read, new ToolMessage({ content: [{ type: "text", text: "1: Proof text" }], tool_call_id: "call_read" }));
  const final = await bound.invoke(messages, { callbacks: [] });
  assert.equal(final.tool_calls.length, 0);
  assert.equal(model.calls, 3);
  assert.deepEqual(requests[1].body.input.slice(2), [...fixture[0].output, { type: "function_call_output", call_id: "call_write", output: "Successfully wrote" }]);
  assert.deepEqual(requests[2].body.input.slice(2), [
    ...fixture[0].output, { type: "function_call_output", call_id: "call_write", output: "Successfully wrote" },
    ...fixture[1].output, { type: "function_call_output", call_id: "call_read", output: "1: Proof text" },
  ]);
  assert.equal(requests[2].body.input.filter((item) => item.id === "rs_write").length, 1);
  assert.ok(!write.text.includes("Synthetic replay metadata"));
  assert.equal(requests[2].body.previous_response_id, undefined);
  assert.equal(requests[2].body.conversation, undefined);
});

test("different invocations and instances never inherit hidden model history", async () => {
  const { fetch, requests } = stubFetch([completedResponse([textItem("first")]), completedResponse([textItem("second")]), completedResponse([textItem("third")])]);
  const model = createModel({ fetch });
  const first = await model.invoke([new HumanMessage("history one")], { callbacks: [] });
  await model.invoke([new HumanMessage("history two")], { callbacks: [] });
  const independent = createModel({ fetch });
  await independent.invoke([new HumanMessage("history three")], { callbacks: [] });
  assert.deepEqual(requests.map((request) => request.body.input), [
    [{ role: "user", content: "history one" }], [{ role: "user", content: "history two" }], [{ role: "user", content: "history three" }],
  ]);
  assert.equal(first.response_metadata.responsesReplay.length, 1);
  assert.equal(independent.calls, 1);
});

test("validate base URL, model and token provider before any request", () => {
  const invalidURLs = ["", "   ", "not a URL", "http://service.invalid/api", "ftp://service.invalid/api", "https://user:pass@service.invalid/api", "https://service.invalid/api?key=fixture", "https://service.invalid/api#fragment", "https://service.invalid/api?", "https://service.invalid/api#", `${TEST_BASE_URL}/responses`, `${TEST_BASE_URL}/responses/`, `${TEST_BASE_URL}/responses/resp_id`, `${TEST_BASE_URL}/chat/completions`, `${TEST_BASE_URL}/%72esponses`, `${TEST_BASE_URL}/embeddings`];
  for (const baseURL of invalidURLs) assert.throws(() => createModel({ baseURL }), safeError("invalid_config"));
  for (const model of [undefined, null, "", "  ", 42]) assert.throws(() => createModel({ model }), safeError("invalid_config"));
  assert.throws(() => createModel({ getArcGISToken: undefined }), safeError("invalid_config"));
  assert.throws(() => createModel({ fetch: 42 }), safeError("invalid_config"));
  assert.throws(() => new ArcGISResponsesModel(undefined), safeError("invalid_config"));
});

test("HTTPS and loopback HTTP are accepted, with the exact responses suffix", async () => {
  for (const baseURL of ["https://service.invalid", "http://localhost:8080/v1", "http://127.0.0.1:8080/v1", "http://[::1]:8080/v1"]) {
    const { fetch, requests } = stubFetch();
    await createModel({ baseURL, fetch }).invoke([user()], { callbacks: [] });
    assert.equal(requests[0].url, `${baseURL}/responses`);
  }
});

test("missing tokens and getter exceptions never leak or make a request", async () => {
  for (const token of [undefined, null, "", " ", 42, "token\r\ninjected: value"]) {
    const { fetch, requests } = stubFetch();
    await assert.rejects(createModel({ fetch, getArcGISToken: () => token }).invoke([user()], { callbacks: [] }), safeError("missing_token"));
    assert.equal(requests.length, 0);
  }
  for (const getArcGISToken of [() => { throw new Error(SYNTHETIC_TOKEN); }, async () => { throw new Error(SYNTHETIC_TOKEN); }]) {
    const { fetch, requests } = stubFetch();
    await assert.rejects(createModel({ fetch, getArcGISToken }).invoke([user()], { callbacks: [] }), safeError("token_unavailable"));
    assert.equal(requests.length, 0);
  }
});

test("HTTP/authentication errors do not read or expose remote error bodies and never retry", async () => {
  for (const status of [401, 403, 498, 499, 400, 429, 500, 503, 302]) {
    let calls = 0;
    let bodyReads = 0;
    const fetch = async () => {
      calls += 1;
      return { ok: false, status, statusText: SYNTHETIC_TOKEN, json: async () => { bodyReads += 1; return { error: { message: SYNTHETIC_TOKEN } }; } };
    };
    const model = createModel({ fetch });
    await assert.rejects(model.invoke([user()], { callbacks: [] }), safeError([401, 403, 498, 499].includes(status) ? "authentication" : "http_error"));
    assert.equal(calls, 1);
    assert.equal(model.calls, 1);
    assert.equal(bodyReads, 0);
  }
});

test("network, CORS, redirect and JSON failures discard raw messages and causes", async () => {
  let calls = 0;
  const model = createModel({ fetch: async () => { calls += 1; throw new TypeError(`CORS/redirect ${SYNTHETIC_TOKEN}`, { cause: SYNTHETIC_TOKEN }); } });
  await assert.rejects(model.invoke([user()], { callbacks: [] }), safeError("network"));
  assert.equal(calls, 1);
  const badJSON = createModel({ fetch: async () => new Response(`not JSON ${SYNTHETIC_TOKEN}`) });
  await assert.rejects(badJSON.invoke([user()], { callbacks: [] }), safeError("invalid_json"));
});

test("HTTP 200 embedded error and refusal cannot become successful AI messages", async () => {
  const cases = [
    [{ error: { code: 498, message: SYNTHETIC_TOKEN } }, "authentication"],
    [{ error: { code: 500, message: SYNTHETIC_TOKEN } }, "service_error"],
    [completedResponse([{ ...textItem(), content: [{ type: "refusal", refusal: SYNTHETIC_TOKEN }] }]), "refusal"],
    [completedResponse([functionCallItem({ name: "execute" })]), "unknown_tool"],
    [completedResponse([functionCallItem(), functionCallItem({ callId: "another_call" })]), "parallel_tool_calls"],
  ];
  for (const [response, code] of cases) {
    const { fetch } = stubFetch([response]);
    await assert.rejects(createModel({ fetch }).bindTools([simpleTool()]).invoke([user()], { callbacks: [] }), safeError(code));
  }
});

test("unsupported options/tools/history are rejected before credentials or fetch", async () => {
  let reads = 0;
  const { fetch, requests } = stubFetch();
  const model = createModel({ fetch, getArcGISToken: () => { reads += 1; return SYNTHETIC_TOKEN; } });
  for (const options of [{ stream: true }, { store: true }, { previous_response_id: "id" }, { conversation: "id" }, { parallel_tool_calls: true }, { stop: ["stop"] }, { tool_choice: "any" }]) {
    await assert.rejects(model._generate([user()], options), safeError("unsupported_options"));
  }
  for (const tool of [{ type: "web_search" }, { type: "function", function: { name: "bad", parameters: null } }]) {
    assert.throws(() => model.bindTools([tool]), safeError("invalid_tools"));
  }
  const call = { type: "tool_call", name: "read_file", id: "call_read", args: { file_path: "/browser-proof.txt" } };
  const cases = [
    [new AIMessage({ content: "", tool_calls: [call] })],
    [new ToolMessage({ content: "orphan", tool_call_id: "call_read" })],
    [new AIMessage({ content: "legacy", additional_kwargs: { function_call: { name: "read_file", arguments: "{}" } } })],
    [new AIMessage({ content: "", invalid_tool_calls: [{ name: "read_file", args: "bad", id: "call_read" }] })],
  ];
  for (const messages of cases) await assert.rejects(model.bindTools([simpleTool()]).invoke(messages, { callbacks: [] }), safeError("invalid_history"));
  await assert.rejects(model.invoke([new FunctionMessage({ content: "legacy", name: "read_file" })], { callbacks: [] }), safeError("unsupported_content"));
  assert.equal(reads, 0);
  assert.equal(requests.length, 0);
});

test("pre-aborted calls count but cannot read tokens or fetch and suppress arbitrary reason", async () => {
  const controller = new AbortController();
  controller.abort(new Error(SYNTHETIC_TOKEN));
  let reads = 0;
  const { fetch, requests } = stubFetch();
  const model = createModel({ fetch, getArcGISToken: () => { reads += 1; return SYNTHETIC_TOKEN; } });
  await assert.rejects(model._generate([user()], { signal: controller.signal }), safeError("aborted"));
  assert.equal(model.calls, 1);
  assert.equal(reads, 0);
  assert.equal(requests.length, 0);
});

test("cancel during token await rejects before fetch even when getter resolves late", async () => {
  const token = deferred();
  const started = deferred();
  const controller = new AbortController();
  const { fetch, requests } = stubFetch();
  const model = createModel({ fetch, getArcGISToken: () => { started.resolve(); return token.promise; } });
  const pending = model._generate([user()], { signal: controller.signal });
  await started.promise;
  controller.abort(SYNTHETIC_TOKEN);
  token.resolve(SYNTHETIC_TOKEN);
  await assert.rejects(pending, safeError("aborted"));
  assert.equal(requests.length, 0);
});

test("late fetch response after cancellation cannot return executable calls or pollute a new run", async () => {
  const delayed = deferred();
  const started = deferred();
  const controller = new AbortController();
  const old = createModel({ fetch: async (_url, init) => { assert.equal(init.signal, controller.signal); started.resolve(); return delayed.promise; } });
  const oldBound = old.bindTools([simpleTool()]);
  const pending = oldBound.invoke([new HumanMessage("old run")], { signal: controller.signal, callbacks: [] });
  await started.promise;
  controller.abort(new Error(SYNTHETIC_TOKEN));
  const { fetch, requests } = stubFetch([completedResponse([textItem("New run result")])]);
  const fresh = createModel({ fetch });
  const newResult = await fresh.invoke([new HumanMessage("new run")], { callbacks: [] });
  delayed.resolve(new Response(JSON.stringify(completedResponse([reasoningItem(), functionCallItem()]))));
  await assert.rejects(pending, safeError("aborted"));
  assert.equal(newResult.text, "New run result");
  assert.deepEqual(requests[0].body.input, [{ role: "user", content: "new run" }]);
  assert.equal(old.calls, 1);
  assert.equal(fresh.calls, 1);
});

test("cancel during response.json await suppresses both late success and parser failure", async () => {
  for (const rejectBody of [false, true]) {
    const body = deferred();
    const started = deferred();
    const controller = new AbortController();
    const model = createModel({ fetch: async () => ({ ok: true, status: 200, json: () => { started.resolve(); return body.promise; } }) });
    const pending = model._generate([user()], { signal: controller.signal });
    await started.promise;
    controller.abort(SYNTHETIC_TOKEN);
    if (rejectBody) body.reject(new Error(SYNTHETIC_TOKEN));
    else body.resolve(completedResponse([textItem("Late result")]));
    await assert.rejects(pending, safeError("aborted"));
  }
});

test("native fetch abort rejection becomes a controlled cancellation summary", async () => {
  const controller = new AbortController();
  const model = createModel({ fetch: async () => { controller.abort(SYNTHETIC_TOKEN); throw new Error(SYNTHETIC_TOKEN); } });
  await assert.rejects(model._generate([user()], { signal: controller.signal }), safeError("aborted"));
});

test("stream() falls back to one non-streaming HTTP response", async () => {
  const { fetch, requests } = stubFetch();
  const model = createModel({ fetch });
  const stream = await model.stream([user()], { callbacks: [] });
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.equal(chunks.length, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.stream, false);
});
