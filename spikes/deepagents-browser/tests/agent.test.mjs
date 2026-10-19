import assert from "node:assert/strict";
import { test } from "node:test";
import { initializeSpike, formatRunError, PROOF_PATH, PROOF_TEXT } from "../src/agent.ts";
import {
  SYNTHETIC_TOKEN, TEST_BASE_URL, completedResponse, textItem, functionCallItem, makeProofResponses,
} from "./fixtures/responses.mjs";

function graphWith(responses) {
  const requests = [];
  const spike = initializeSpike({
    mode: "arcgis", baseURL: TEST_BASE_URL, model: "synthetic-model",
    getArcGISToken: () => SYNTHETIC_TOKEN,
    fetch: async (url, init) => {
      requests.push({ url, init, body: JSON.parse(init.body) });
      const next = responses[requests.length - 1];
      assert.ok(next, "Graph sent an unexpected extra request");
      return Response.json(next);
    },
  });
  return { spike, requests };
}

function proofResponses() { return makeProofResponses({ proofPath: PROOF_PATH, proofText: PROOF_TEXT }); }

function assertProof(result) {
  assert.deepEqual(result.modelVisibleTools, ["read_file", "write_file"]);
  assert.deepEqual(result.verifiedTools.map((tool) => tool.name), ["write_file", "read_file"]);
  assert.equal(result.files[PROOF_PATH].content, PROOF_TEXT);
  assert.ok(result.verifiedTools[1].result.includes(PROOF_TEXT));
  assert.ok(result.finalText.trim());
  assert.equal(JSON.stringify(result).includes("responsesReplay"), false);
  assert.equal(JSON.stringify(result).includes("fixture-only-encrypted"), false);
  assert.equal(JSON.stringify(result).includes(SYNTHETIC_TOKEN), false);
}

test("mock executes the real graph and two file tools; fresh runs isolate state", async () => {
  for (let i = 0; i < 2; i++) {
    const result = await initializeSpike().run();
    assertProof(result);
    assert.equal(result.modelCalls, 3);
    assert.equal(result.messageCount, 6);
    assert.match(result.mode, /MOCK/);
  }
});

test("mock failure stays a failure and a fresh run recovers", async () => {
  await assert.rejects(initializeSpike({ mode: "mock", fail: true }).run(), /Intentional mock model failure/);
  assertProof(await initializeSpike().run());
});

test("a single run instance cannot retain history for a second invocation", async () => {
  const spike = initializeSpike();
  await spike.run();
  await assert.rejects(spike.run(), /新的运行实例/);
});

test("Responses adapter traverses the real graph; exact output replay survives middleware", async () => {
  const responses = proofResponses();
  const { spike, requests } = graphWith(responses);
  const result = await spike.run();
  assertProof(result);
  assert.equal(result.modelCalls, 3);
  assert.equal(requests.length, 3);
  assert.deepEqual(result.verifiedTools.map((tool) => tool.callId), ["call_write", "call_read"]);
  for (const { url, init, body } of requests) {
    assert.equal(url, `${TEST_BASE_URL}/responses`);
    const headers = new Headers(init.headers);
    assert.equal(headers.get("x-Esri-Authorization"), `Bearer ${SYNTHETIC_TOKEN}`);
    assert.equal(headers.has("authorization"), false);
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(body.store, false);
    assert.equal(body.stream, false);
    assert.equal(body.parallel_tool_calls, false);
    assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
    assert.deepEqual(body.tools.map((tool) => tool.name).sort(), ["read_file", "write_file"]);
    assert.equal(body.tools.every((tool) => tool.strict === false && !tool.function), true);
    const read = body.tools.find((tool) => tool.name === "read_file");
    assert.equal(read.parameters.required.includes("offset"), false);
    assert.equal(read.parameters.required.includes("limit"), false);
    assert.equal(JSON.stringify(body).includes(SYNTHETIC_TOKEN), false);
    assert.equal("previous_response_id" in body, false);
    assert.equal("conversation" in body, false);
  }
  const initialInput = requests[0].body.input;
  const writeResult = requests[1].body.input.at(-1);
  assert.equal(writeResult.type, "function_call_output");
  assert.equal(writeResult.call_id, "call_write");
  assert.match(writeResult.output, /Successfully wrote/);
  assert.deepEqual(requests[1].body.input, [...initialInput, ...responses[0].output, writeResult]);
  const readResult = requests[2].body.input.at(-1);
  assert.equal(readResult.call_id, "call_read");
  assert.match(readResult.output, new RegExp(PROOF_TEXT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.deepEqual(requests[2].body.input, [...initialInput, ...responses[0].output, writeResult, ...responses[1].output, readResult]);

  const fresh = graphWith(proofResponses());
  assertProof(await fresh.spike.run());
  assert.deepEqual(fresh.requests[0].body.input, initialInput);
});

test("real mode can take more than three turns; a failed first read does not prove success", async () => {
  const first = completedResponse([functionCallItem({ callId: "call_early", itemId: "fc_early" })]);
  const { spike, requests } = graphWith([first, ...proofResponses()]);
  const result = await spike.run();
  assertProof(result);
  assert.equal(result.modelCalls, 4);
  assert.equal(requests.length, 4);
  assert.deepEqual(result.verifiedTools.map((tool) => tool.callId), ["call_write", "call_read"]);
});

test("model text claiming success cannot replace tool execution", async () => {
  const { spike, requests } = graphWith([completedResponse([textItem("Everything was successfully written and read.")])]);
  await assert.rejects(spike.run(), /验证未通过/);
  assert.equal(requests.length, 1);
});

test("a successful write without a later read fails proof", async () => {
  const responses = proofResponses();
  const { spike } = graphWith([responses[0], responses[2]]);
  await assert.rejects(spike.run(), /验证未通过/);
});

test("writing and reading the wrong content fails proof", async () => {
  const { spike } = graphWith(makeProofResponses({ proofText: "Not the requested proof." }));
  await assert.rejects(spike.run(), /验证未通过/);
});

test("a model-supplied path outside the proof file is fenced off", async () => {
  const response = completedResponse([functionCallItem({
    name: "write_file", callId: "outside", itemId: "fc_outside",
    args: { file_path: "/outside.txt", content: PROOF_TEXT },
  })]);
  const { spike } = graphWith([response, completedResponse([textItem("Done.")])]);
  await assert.rejects(spike.run());
});

test("unoffered tools never dispatch even if the model requests them", async () => {
  const { spike, requests } = graphWith([completedResponse([functionCallItem({ name: "execute", args: { command: "not-executed" } })])]);
  await assert.rejects(spike.run(), (error) => /tool that was not offered/.test(formatRunError(error)));
  assert.equal(requests.length, 1);
});

test("pre-aborted runs do not make a request", async () => {
  const { spike, requests } = graphWith(proofResponses());
  const controller = new AbortController();
  controller.abort(SYNTHETIC_TOKEN);
  await assert.rejects(spike.run({ signal: controller.signal }), (error) => !String(error).includes(SYNTHETIC_TOKEN));
  assert.equal(requests.length, 0);
});

test("cancellation rejects late responses, while a fresh run completes independently", async () => {
  const controller = new AbortController();
  let release;
  let started;
  let calls = 0;
  const requestStarted = new Promise((resolve) => { started = resolve; });
  const lateResponse = new Promise((resolve) => { release = resolve; });
  const old = initializeSpike({
    mode: "arcgis", baseURL: TEST_BASE_URL, model: "synthetic-model",
    getArcGISToken: () => SYNTHETIC_TOKEN,
    fetch: async () => { calls++; started(); return lateResponse; },
  }).run({ signal: controller.signal });
  const rejected = assert.rejects(old);
  await requestStarted;
  controller.abort();
  const fresh = graphWith(proofResponses());
  assertProof(await fresh.spike.run());
  release(Response.json(proofResponses()[0]));
  await rejected;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(calls, 1, "Late function call must not lead to a second model request");
});

test("safe authentication errors survive the real graph's middleware wrapping", async () => {
  const spike = initializeSpike({
    mode: "arcgis", baseURL: TEST_BASE_URL, model: "synthetic-model",
    getArcGISToken: () => SYNTHETIC_TOKEN,
    fetch: async () => new Response(SYNTHETIC_TOKEN, { status: 401, statusText: SYNTHETIC_TOKEN }),
  });
  await assert.rejects(spike.run(), (error) => {
    const summary = formatRunError(error);
    assert.match(summary, /authentication failed/);
    assert.equal(summary.includes(SYNTHETIC_TOKEN), false);
    return true;
  });
});

test("raw SDK errors and malicious rejection values are not displayed", () => {
  for (const cause of [new Error(SYNTHETIC_TOKEN), SYNTHETIC_TOKEN, { message: SYNTHETIC_TOKEN }]) {
    assert.equal(formatRunError(cause).includes(SYNTHETIC_TOKEN), false);
  }
});
