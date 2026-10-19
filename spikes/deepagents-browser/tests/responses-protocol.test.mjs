import test from "node:test";
import assert from "node:assert/strict";
import {
  ArcGISResponsesError, copyJSON, toResponsesTools, toResponsesInput, parseResponsesResponse,
} from "../src/responses-protocol.ts";
import { completedResponse, textItem, functionCallItem, reasoningItem, makeProofResponses, SYNTHETIC_TOKEN } from "./fixtures/responses.mjs";

const tools = toResponsesTools(["read_file", "write_file"].map((name) => ({
  type: "function", function: { name, parameters: { type: "object", properties: {}, required: [] } },
})));
const safeError = (code) => (error) => {
  assert.ok(error instanceof ArcGISResponsesError);
  assert.equal(error.code, code);
  assert.ok(!String(error).includes(SYNTHETIC_TOKEN));
  assert.equal(error.cause, undefined);
  return true;
};
const parse = (output) => parseResponsesResponse(completedResponse(output), tools);
function assistant(parsed) { return { role: "assistant", content: parsed.text, toolCalls: parsed.toolCalls, replay: parsed.output }; }

// These tests are JSON protocol validation, not browser / ArcGIS integration.
test("extract every output_text block without an SDK convenience output_text", () => {
  const first = textItem("One", "msg_one");
  first.content.push({ type: "output_text", text: " two", annotations: [] });
  const response = completedResponse([reasoningItem(), first, textItem(" three.", "msg_two")]);
  assert.equal(Object.hasOwn(response, "output_text"), false);
  const parsed = parseResponsesResponse(response, tools);
  assert.equal(parsed.text, "One two three.");
  assert.deepEqual(parsed.output, response.output);
  assert.notEqual(parsed.output, response.output);
  assert.ok(!parsed.text.includes("Synthetic replay metadata"));
  parsed.output[0].summary[0].text = "changed";
  assert.equal(response.output[0].summary[0].text, "Synthetic replay metadata; never user-visible.");
});

test("function call id, not item id, matches exact ordered stateless replay", () => {
  const wire = makeProofResponses();
  const first = parseResponsesResponse(wire[0], tools);
  const second = parseResponsesResponse(wire[1], tools);
  assert.equal(first.toolCalls[0].id, "call_write");
  assert.notEqual(first.toolCalls[0].id, wire[0].output[2].id);
  const history = [
    { role: "system", content: "Use the tools." }, { role: "user", content: [{ type: "text", text: "Write and read." }] },
    assistant(first), { role: "tool", content: "Successfully wrote", toolCallId: "call_write" },
    assistant(second), { role: "tool", content: [{ type: "text", text: "Synthetic browser proof." }], toolCallId: "call_read" },
  ];
  const { input, callIds } = toResponsesInput(history, tools);
  assert.deepEqual(input, [
    { role: "system", content: "Use the tools." }, { role: "user", content: "Write and read." },
    ...wire[0].output, { type: "function_call_output", call_id: "call_write", output: "Successfully wrote" },
    ...wire[1].output, { type: "function_call_output", call_id: "call_read", output: "Synthetic browser proof." },
  ]);
  assert.deepEqual(callIds, ["call_write", "call_read"]);
  assert.equal(input.filter((item) => item.id === "msg_write").length, 1);
  assert.equal(input.filter((item) => item.role === "assistant").length, 2);
  assert.throws(() => parseResponsesResponse(wire[0], tools, callIds), safeError("invalid_call_id"));
});

test("normal text-only history remains supported without replay metadata", () => {
  assert.deepEqual(toResponsesInput([
    { role: "system", content: "system" }, { role: "user", content: "user" },
    { role: "assistant", content: [{ type: "text", text: "assistant" }] },
  ], []).input, [
    { role: "system", content: "system" }, { role: "user", content: "user" }, { role: "assistant", content: "assistant" },
  ]);
});

test("tool normalization is flat, strict:false and copies without mutation", () => {
  const schema = { type: "object", properties: { file_path: { type: "string" }, offset: { type: "integer", default: 0 }, limit: { type: "integer" } }, required: ["file_path"] };
  const original = { type: "function", function: { name: "read_file", description: "Read", parameters: schema, strict: true } };
  const before = structuredClone(original);
  const [tool] = toResponsesTools([original]);
  assert.deepEqual(original, before);
  assert.equal(tool.strict, false);
  assert.equal(Object.hasOwn(tool, "function"), false);
  assert.deepEqual(tool.parameters.required, ["file_path"]);
  tool.parameters.properties.offset.default = 99;
  assert.equal(schema.properties.offset.default, 0);
  assert.throws(() => toResponsesTools([original, original]), safeError("invalid_tools"));
  for (const invalid of [{ type: "web_search" }, { type: "function", function: { name: "x", parameters: [] } }, { type: "function", function: { name: "bad name", parameters: {} } }]) {
    assert.throws(() => toResponsesTools([invalid]), safeError("invalid_tools"));
  }
});

test("optional output item fields are not made mandatory", () => {
  const call = functionCallItem();
  delete call.status;
  const reason = { type: "reasoning", id: "rs_minimal", encrypted_content: "fixture-encrypted" };
  assert.equal(parse([reason, call]).toolCalls[0].id, "call_read");
  const message = { type: "message", id: "msg_minimal", status: "completed", role: "assistant", content: [{ type: "output_text", text: "Minimal." }] };
  assert.equal(parse([message]).text, "Minimal.");
  delete message.status;
  assert.throws(() => parse([message]), safeError("incomplete_response"));
});

test("completion, refusal and supported output are enforced before any tool can execute", async (t) => {
  const cases = [
    ["absent status", { output: [textItem()] }, "incomplete_response"],
    ["failed", completedResponse([textItem()], { status: "failed" }), "incomplete_response"],
    ["incomplete", completedResponse([textItem()], { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }), "incomplete_response"],
    ["inconsistent incomplete_details", completedResponse([textItem()], { incomplete_details: { reason: "max_output_tokens" } }), "incomplete_response"],
    ["empty output", completedResponse([]), "invalid_response"],
    ["reasoning only", completedResponse([reasoningItem()]), "invalid_response"],
    ["text missing", completedResponse([{ ...textItem(), content: [{ type: "output_text" }] }]), "invalid_response"],
    ["wrong role", completedResponse([{ ...textItem(), role: "user" }]), "invalid_response"],
    ["in-progress message", completedResponse([{ ...textItem(), status: "in_progress" }]), "incomplete_response"],
    ["incomplete call", completedResponse([functionCallItem({ status: "incomplete" })]), "incomplete_response"],
    ["refusal plus executable call", completedResponse([functionCallItem(), { ...textItem(), content: [{ type: "refusal", refusal: SYNTHETIC_TOKEN }] }]), "refusal"],
    ["built-in tool", completedResponse([{ type: "web_search_call", status: "completed" }]), "unsupported_content"],
    ["multimodal", completedResponse([{ ...textItem(), content: [{ type: "output_audio", audio: "fixture" }] }]), "unsupported_content"],
    ["item_reference", completedResponse([{ type: "item_reference", id: "remote" }]), "unsupported_content"],
    ["reasoning missing ciphertext", completedResponse([{ type: "reasoning", summary: [] }, textItem()]), "missing_reasoning_replay"],
    ["reasoning empty ciphertext", completedResponse([{ ...reasoningItem(), encrypted_content: " " }, textItem()]), "missing_reasoning_replay"],
  ];
  for (const [name, response, code] of cases) await t.test(name, () => assert.throws(() => parseResponsesResponse(response, tools), safeError(code)));
});

test("function arguments must be valid JSON objects and tool/call IDs must be valid", async (t) => {
  for (const argumentsValue of ["{bad", "[]", "null", "42", '"string"', "true", {}, ""]) {
    await t.test(`arguments ${JSON.stringify(argumentsValue)}`, () => assert.throws(() => parse([functionCallItem({ arguments: argumentsValue })]), safeError("invalid_arguments")));
  }
  assert.throws(() => parse([functionCallItem({ name: "execute" })]), safeError("unknown_tool"));
  for (const call_id of [undefined, "", " ", 7]) {
    const call = functionCallItem();
    if (call_id === undefined) delete call.call_id;
    else call.call_id = call_id;
    assert.throws(() => parse([call]), safeError("invalid_call_id"));
  }
  assert.throws(() => parse([functionCallItem(), functionCallItem()]), safeError("invalid_call_id"));
  assert.throws(() => parse([functionCallItem(), functionCallItem({ callId: "call_another" })]), safeError("parallel_tool_calls"));
});

test("tool history fails closed on missing, orphaned, duplicated and inconsistent replay", () => {
  const parsed = parse([functionCallItem()]);
  const ai = assistant(parsed);
  const result = { role: "tool", content: "result", toolCallId: "call_read" };
  const cases = [
    [result], [ai], [ai, { ...result, toolCallId: "fc_read" }], [ai, result, result],
    [{ ...ai, replay: undefined }, result],
    [{ ...ai, toolCalls: [] }, result],
    [{ ...ai, content: "changed" }, result],
    [{ ...ai, toolCalls: [{ ...parsed.toolCalls[0], args: { file_path: "/other" } }] }, result],
    [ai, { role: "user", content: "interrupt" }, result],
  ];
  for (const history of cases) assert.throws(() => toResponsesInput(history, tools), safeError("invalid_history"));
  assert.throws(() => toResponsesInput([ai, result, ai, result], tools), safeError("invalid_call_id"));
  assert.throws(() => toResponsesInput([{ role: "user", content: [{ type: "image_url", image_url: "fixture" }] }], tools), safeError("unsupported_content"));
});

test("HTTP 200 error envelopes use only controlled summaries", () => {
  for (const code of [401, 403, 498, 499, "498", "invalid_token"]) {
    assert.throws(() => parseResponsesResponse({ error: { code, message: SYNTHETIC_TOKEN, details: [SYNTHETIC_TOKEN] } }, tools), safeError("authentication"));
  }
  assert.throws(() => parseResponsesResponse({ error: { code: 500, message: SYNTHETIC_TOKEN } }, tools), safeError("service_error"));
  assert.throws(() => parseResponsesResponse({ error: SYNTHETIC_TOKEN }, tools), safeError("service_error"));
  assert.ok(!new ArcGISResponsesError(SYNTHETIC_TOKEN).message.includes(SYNTHETIC_TOKEN));
});

test("JSON copying rejects executable/circular/non-JSON inputs without evaluation", () => {
  const circle = {}; circle.self = circle;
  const serializable = { toJSON() { throw new Error(SYNTHETIC_TOKEN); } };
  for (const value of [circle, serializable, undefined, { bad: () => 1 }, { bad: NaN }, new Date()]) {
    assert.throws(() => copyJSON(value, "invalid_response"), safeError("invalid_response"));
  }
  const data = JSON.parse('{"__proto__":{"polluted":true},"code":"throw new Error(1)"}');
  assert.deepEqual(copyJSON(data, "invalid_response"), data);
  assert.equal({}.polluted, undefined);
});
