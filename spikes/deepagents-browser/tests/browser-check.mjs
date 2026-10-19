import assert from "node:assert/strict";
import { SYNTHETIC_TOKEN, TEST_BASE_URL, completedResponse, textItem, functionCallItem, makeProofResponses } from "./fixtures/responses.mjs";

// Called with a Playwright Browser in a Node harness; MCP needs a self-contained bundle.
// No Playwright runtime dependency is added to the app; this never contacts ArcGIS.
export async function checkBrowser(browser, { url = "http://127.0.0.1:4173/", screenshots = {} } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, serviceWorkers: "block" });
  const page = await context.newPage();
  const origin = new URL(url).origin;
  const requests = [];
  const unexpectedRequests = [];
  const consoleMessages = [];
  const pageErrors = [];
  const cases = [];
  const pendingReleases = [];
  const proofPath = "/browser-proof.txt";
  const proofText = "Hello from the real DeepAgents browser graph.";
  const proof = () => {
    const responses = makeProofResponses({ proofPath, proofText });
    responses[2].output[0].content[0].text = "[HTTP FIXTURE — not a real model service] Written and read back.";
    return responses;
  };
  let scenario;
  function serve(name, responses = proof(), hold = false) {
    scenario = { name, responses, index: 0, hold, held: false, release: undefined };
    return scenario;
  }
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) consoleMessages.push({ type: message.type(), text: message.text(), url: message.location().url });
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (new URL(request.url()).origin === origin) return route.continue();
    if (request.url() !== `${TEST_BASE_URL}/responses`) {
      unexpectedRequests.push(request.url());
      return route.abort("blockedbyclient");
    }
    const headers = { "access-control-allow-origin": origin, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type,x-esri-authorization" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const current = scenario;
    if (!current) {
      unexpectedRequests.push(request.url());
      return route.abort("blockedbyclient");
    }
    requests.push({ scenario: current.name, method: request.method(), headers: await request.allHeaders(), body: request.postDataJSON() });
    const reply = current.responses[current.index++];
    if (!reply) {
      unexpectedRequests.push(`${request.url()} [extra turn]`);
      return route.abort("blockedbyclient");
    }
    if (current.hold && current.index === 1) {
      current.held = true;
      await new Promise((resolve) => { current.release = resolve; pendingReleases.push(resolve); });
    }
    try {
      await route.fulfill({
        status: reply.httpStatus ?? 200,
        contentType: "application/json",
        headers,
        body: reply.rawBody ?? JSON.stringify(reply),
      });
    } catch (error) {
      // An explicitly cancelled request can no longer accept its delayed fixture.
      if (!current.hold) throw error;
    }
  });

  const status = page.locator("#status");
  const evidence = page.locator("#evidence");
  const run = page.locator("#run");
  const cancel = page.locator("#cancel");
  async function waitState(state) {
    await page.waitForFunction((expected) => document.querySelector("#status")?.dataset.state === expected, state, { timeout: 10000 });
  }
  async function runTo(state) { await run.click(); await waitState(state); }
  async function fillConfig(model = "synthetic-browser-fixture", baseURL = TEST_BASE_URL) {
    await page.locator("#base-url").fill(baseURL);
    await page.locator("#model").fill(model);
    await page.locator("#token").fill(SYNTHETIC_TOKEN);
  }
  async function result() {
    const text = await evidence.innerText();
    assert.equal(text.includes(SYNTHETIC_TOKEN), false);
    assert.equal(text.includes("responsesReplay"), false);
    assert.equal(text.includes("fixture-only-encrypted"), false);
    const value = JSON.parse(text);
    assert.equal(value.files[proofPath].content, proofText);
    assert.deepEqual(value.verifiedTools.map((tool) => tool.name), ["write_file", "read_file"]);
    return value;
  }
  async function waitHeld(current) {
    for (let i = 0; i < 200; i++) {
      if (current.held) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`No held fixture request for ${current.name}`);
  }

  try {
    await page.goto(url);
    await page.waitForFunction(() => !document.querySelector("#run")?.disabled);
    assert.equal(await page.locator("#mode").inputValue(), "mock");
    assert.equal(requests.length, 0);
    cases.push("SDK loads without a model request");
    for (let i = 0; i < 2; i++) {
      await runTo("passed");
      const value = await result();
      assert.equal(value.modelCalls, 3);
      assert.equal(value.messageCount, 6);
    }
    await page.locator("#fail-model").check();
    await runTo("error");
    assert.match(await page.locator("#error").innerText(), /Intentional mock model failure/);
    await page.locator("#fail-model").uncheck();
    await runTo("passed");
    assert.equal(requests.length, 0);
    assert.deepEqual(consoleMessages, []);
    cases.push("mock: repeated success, failure and recovery; no network or console errors");

    await page.locator("#mode").selectOption("arcgis");
    assert.equal(await page.locator("#arcgis-config").isVisible(), true);
    assert.equal(await page.locator("#mock-config").isVisible(), false);
    await runTo("error");
    assert.equal(requests.length, 0);
    await fillConfig("synthetic-browser-fixture", `${TEST_BASE_URL}/responses`);
    await runTo("error");
    assert.equal(requests.length, 0);
    assert.equal((await page.locator("#error").innerText()).includes(SYNTHETIC_TOKEN), false);
    cases.push("missing config and full endpoint rejected before fetch");

    await fillConfig();
    for (let i = 0; i < 2; i++) {
      const current = serve(`proof-${i}`);
      await runTo("passed");
      assert.equal((await result()).modelCalls, 3);
      const sent = requests.filter((entry) => entry.scenario === current.name);
      assert.equal(sent.length, 3);
      const initialInput = sent[0].body.input;
      const writeOutput = sent[1].body.input.at(-1);
      const readOutput = sent[2].body.input.at(-1);
      assert.equal(writeOutput.call_id, "call_write");
      assert.equal(readOutput.call_id, "call_read");
      assert.deepEqual(sent[1].body.input, [...initialInput, ...current.responses[0].output, writeOutput]);
      assert.deepEqual(sent[2].body.input, [...initialInput, ...current.responses[0].output, writeOutput, ...current.responses[1].output, readOutput]);
    }
    cases.push("native fetch + adapter + real graph/tools; call_id and exact ordered reasoning replay; fresh runs");

    await page.locator("#model").fill("changed-model");
    assert.equal(await status.getAttribute("data-state"), "ready");
    assert.match(await evidence.innerText(), /尚未运行/);
    await page.locator("#base-url").fill(`${TEST_BASE_URL}/new`);
    assert.equal(await page.locator("#token").inputValue(), "");
    await fillConfig();
    cases.push("configuration changes clear results; target changes clear credentials");

    const failures = [
      ["authentication", [{ httpStatus: 401, rawBody: SYNTHETIC_TOKEN }], /authentication failed/],
      ["HTTP-200-auth-error", [{ error: { code: 498, message: SYNTHETIC_TOKEN } }], /authentication failed/],
      ["invalid-json", [{ rawBody: `${SYNTHETIC_TOKEN}{` }], /valid JSON/],
      ["incomplete", [{ status: "incomplete", output: proof()[0].output }], /did not complete/],
      ["bad-arguments", [completedResponse([functionCallItem({ arguments: "[]" })])], /invalid function arguments/],
      ["missing-reasoning", [completedResponse([{ type: "reasoning", id: "rs_missing", summary: [] }, functionCallItem()])], /encrypted stateless/],
      ["unoffered-tool", [completedResponse([functionCallItem({ name: "execute" })])], /not offered/],
      ["false-success", [completedResponse([textItem("The operation succeeded.")])], /验证未通过/],
    ];
    for (const [name, responses, expected] of failures) {
      serve(name, responses);
      await runTo("error");
      const summary = await page.locator("#error").innerText();
      assert.match(summary, expected);
      assert.equal(summary.includes(SYNTHETIC_TOKEN), false);
      assert.equal((await evidence.innerText()).includes(SYNTHETIC_TOKEN), false);
      assert.equal(await run.isDisabled(), false);
      cases.push(`${name}: safe failure, not success`);
    }
    serve("failure-recovery");
    await runTo("passed");
    await result();
    cases.push("Responses failure recovery starts a fresh run");

    for (const outcome of ["success", "error"]) {
      const old = serve(`cancel-old-${outcome}`, outcome === "success" ? proof() : [{ httpStatus: 401, rawBody: SYNTHETIC_TOKEN }], true);
      await run.click();
      await waitHeld(old);
      assert.equal(await page.locator("#model").isDisabled(), true);
      await cancel.click();
      await waitState("cancelled");
      assert.equal(await run.isDisabled(), false);
      const newModel = `fresh-after-${outcome}`;
      await page.locator("#model").fill(newModel);
      const fresh = serve(`cancel-new-${outcome}`, proof(), true);
      await run.click();
      await waitHeld(fresh);
      old.release();
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(await status.getAttribute("data-state"), "running");
      assert.equal(await run.isDisabled(), true);
      assert.equal(await page.locator("#model").isDisabled(), true);
      assert.equal(await cancel.isDisabled(), false);
      fresh.release();
      await waitState("passed");
      assert.equal((await result()).model, newModel);
      assert.equal(requests.filter((request) => request.scenario === old.name).length, 1);
      assert.equal(requests.filter((request) => request.scenario === fresh.name).length, 3);
      cases.push(`cancel then retry: late old ${outcome} cannot overwrite or unlock the new run`);
    }

    const echo = proof();
    echo[2].output[0].content[0].text += ` ${SYNTHETIC_TOKEN}`;
    serve("credential-echo", echo);
    await runTo("passed");
    await result();
    assert.match(await evidence.innerText(), /\[REDACTED\]/);
    cases.push("exact credential echo redacted from successful output");
    serve("final-fixture");
    await runTo("passed");
    await result();

    for (const request of requests) {
      assert.equal(request.method, "POST");
      assert.equal(request.headers["x-esri-authorization"], `Bearer ${SYNTHETIC_TOKEN}`);
      assert.equal(request.headers.authorization, undefined);
      assert.equal(request.headers.cookie, undefined);
      assert.equal(request.body.stream, false);
      assert.equal(request.body.store, false);
      assert.equal(request.body.parallel_tool_calls, false);
      assert.deepEqual(request.body.include, ["reasoning.encrypted_content"]);
      assert.equal("previous_response_id" in request.body, false);
      assert.equal("conversation" in request.body, false);
      assert.equal(JSON.stringify(request.body).includes(SYNTHETIC_TOKEN), false);
      assert.deepEqual(request.body.tools.map((tool) => tool.name).sort(), ["read_file", "write_file"]);
      assert.equal(request.body.tools.every((tool) => tool.strict === false && !tool.function), true);
    }
    const runtime = await page.evaluate(() => ({
      process: typeof globalThis.process, Buffer: typeof globalThis.Buffer, require: typeof globalThis.require,
      localStorage: localStorage.length, sessionStorage: sessionStorage.length,
      tokenType: document.querySelector("#token").type,
    }));
    assert.deepEqual(runtime, { process: "undefined", Buffer: "undefined", require: "undefined", localStorage: 0, sessionStorage: 0, tokenType: "password" });
    assert.deepEqual(unexpectedRequests, []);
    assert.deepEqual(pageErrors, []);
    const unexpectedConsole = consoleMessages.filter((message) => !(message.text.startsWith("Failed to load resource:") && message.url === `${TEST_BASE_URL}/responses`));
    assert.deepEqual(unexpectedConsole, []);
    cases.push("headers/body, no unexpected external requests, no storage or Node globals, no unexpected console errors");
    if (screenshots.desktop) await page.screenshot({ path: screenshots.desktop, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    if (screenshots.mobile) await page.screenshot({ path: screenshots.mobile, fullPage: true });
    cases.push("390px mobile layout has no horizontal overflow");
    return { browserVersion: browser.version(), cases, fixtureRequests: requests.length, unexpectedRequests, pageErrors, unexpectedConsole, expectedHTTPConsoleErrors: consoleMessages.length, runtime, screenshots };
  } finally {
    for (const release of pendingReleases) release();
    await context.close();
  }
}
