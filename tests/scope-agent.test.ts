/**
 * The builder conversation, with the model replaced by a script.
 *
 * What is being checked is the one place the builder differs from the surface
 * agent, plus everything it keeps. It differs in that the tool is *not* forced,
 * so a turn may legitimately end on a question — a test that only ever scripted
 * a submission would pass against an agent that had the force left in and would
 * never notice. It keeps the in-turn repair loop, the attempt cap, and the rule
 * that nothing refused becomes the app.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createScopeBuilderAgent, MAX_SCOPE_ATTEMPTS } from "@agentic-workspace/builder/scope-agent.js";
import { BUILT_SCOPE_VERSION, SCOPE_TOOL_NAME } from "@agentic-workspace/builder/scope-tool.js";
import { SAMPLE_PROVIDERS } from "@agentic-workspace/providers/registry.js";
import { assertScopeCanRender } from "@agentic-workspace/core/scope/can-render.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

const CAFE_WALKS = {
  id: "cafe-walks",
  intent: "Find cafes nearby and keep one short walking route.",
  capabilities: ["findPlaces", "saveRoute"],
  componentNames: ["Text", "Column", "List", "Button", "CheckBox", "TextField"],
  functionNames: ["formatString", "pluralize"],
};

/** Legitimate but undrawable: /result/places is an array and nothing repeats it. */
const NO_REPEATER = { ...CAFE_WALKS, componentNames: ["Text", "Button", "CheckBox", "TextField"] };

function submits(args: unknown): ScriptStep {
  return { calls: SCOPE_TOOL_NAME, args };
}

function agentRunning(script: readonly ScriptStep[]) {
  const model = new ScriptedModel(script);
  const agent = createScopeBuilderAgent({ registry: SAMPLE_PROVIDERS.capabilities, model });
  return { agent, model };
}

test("a turn may end on a question, with no app and nothing refused", async () => {
  const { agent, model } = agentRunning([{ says: "What should the app help you do?" }]);
  const turn = await agent.converse([{ role: "user", text: "I want an app." }]);

  assert.equal(turn.text, "What should the app help you do?");
  assert.equal(turn.scope, undefined);
  assert.deepEqual(turn.rejections, []);
  // The whole difference from the surface agent: nothing was forced, so asking
  // was available. A forced tool choice here would make a question impossible.
  assert.deepEqual(model.toolChoices, [undefined]);
});

test("an accepted submission is an app the runner can serve", async () => {
  const { agent } = agentRunning([
    submits(CAFE_WALKS),
    { says: "Built it: it finds cafes and saves one walk. It cannot order anything." },
  ]);
  const turn = await agent.converse([{ role: "user", text: "An app for cafe walks." }]);

  assert.ok(turn.scope);
  const scope = turn.scope;
  assert.equal(scope.id, "cafe-walks");
  assert.equal(scope.version, BUILT_SCOPE_VERSION, "the app stamps the version, not the model");
  assert.deepEqual(scope.methods.map((method) => method.name), ["findPlaces", "saveRoute"]);
  assert.match(turn.text, /cannot order/);
  assert.doesNotThrow(() => assertScopeCanRender(scope));
  assert.deepEqual(
    SAMPLE_PROVIDERS.open(scope.methods).host.methods.map((method) => method.name),
    ["findPlaces", "saveRoute"],
  );
});

test("the builder sees the capability catalogue and the conversation so far", async () => {
  const { agent, model } = agentRunning([{ says: "Which of those?" }]);
  await agent.converse([
    { role: "user", text: "Something for lunch." },
    { role: "assistant", text: "Ordering, or finding somewhere?" },
    { role: "user", text: "Ordering." },
  ]);

  // History is resent, because the harness keeps none between invocations.
  const sent = model.seen[0]!;
  assert.match(sent, /Something for lunch/);
  assert.match(sent, /Ordering, or finding somewhere\?/);

  // And the catalogue is in the prompt rather than behind a tool: a builder
  // that has not read it cannot design.
  assert.match(agent.systemPrompt, /searchRestaurants\(query: string\)/);
  assert.match(agent.systemPrompt, /needs "places" first — established by findPlaces/);
  assert.match(agent.systemPrompt, /formatCurrency/);
});

test("a refused app is repaired inside the same turn, and the refusal says what to change", async () => {
  const { agent, model } = agentRunning([
    submits(NO_REPEATER),
    submits(CAFE_WALKS),
    { says: "Added a list so the cafes can be shown." },
  ]);
  const turn = await agent.converse([{ role: "user", text: "An app for cafe walks." }]);

  assert.ok(turn.scope);
  assert.equal(model.calls, 3, "repair should not need a second converse()");
  assert.equal(turn.rejections.length, 1);

  const refusal = model.seen[1]!;
  assert.match(refusal, /was not accepted \(attempt 1 of 3\)/);
  assert.match(refusal, /\/result\/places/);
  assert.match(refusal, /List, Row, Column/);
  assert.match(refusal, /2 attempts left/);
});

test("a refused app is never what gets returned", async () => {
  const { agent } = agentRunning([
    submits({ ...CAFE_WALKS, capabilities: ["findPlaces", "bookTable"] }),
    submits(CAFE_WALKS),
    { says: "Fixed." },
  ]);
  const turn = await agent.converse([{ role: "user", text: "Cafe walks." }]);
  assert.equal(turn.scope?.id, "cafe-walks");
  assert.deepEqual(turn.scope?.methods.map((method) => method.name), ["findPlaces", "saveRoute"]);
  assert.match(turn.rejections[0]!, /bookTable/);
});

test("submissions are capped, and the cap is stated to the model", async () => {
  const { agent, model } = agentRunning([
    submits(NO_REPEATER),
    submits(NO_REPEATER),
    submits(NO_REPEATER),
    { says: "I could not build that." },
  ]);
  const turn = await agent.converse([{ role: "user", text: "Cafe walks." }]);

  assert.equal(turn.scope, undefined);
  assert.equal(turn.rejections.length, MAX_SCOPE_ATTEMPTS);
  assert.equal(model.calls, 4, "the model should not be asked for a fourth app");
  assert.match(model.seen[3]!, /attempt 3 of 3/);
  assert.match(model.seen[3]!, /No attempts are left/);
  assert.equal(turn.text, "I could not build that.");
});

test("'build it now' forces the submission for that one call, then releases", async () => {
  const { agent, model } = agentRunning([submits(CAFE_WALKS), { says: "Built it." }]);
  const turn = await agent.converse(
    [{ role: "user", text: "Cafe walks, just build something." }],
    { force: true },
  );

  assert.ok(turn.scope);
  // Forced while there is no app, released once there is — otherwise the model
  // could never answer with text and the loop would run to the recursion limit.
  assert.deepEqual(model.toolChoices, [SCOPE_TOOL_NAME, undefined]);
  assert.match(model.seen[0]!, /Build it now with what you know/);
});

test("forcing cannot make a bad app acceptable", async () => {
  const { agent } = agentRunning([
    submits(NO_REPEATER),
    submits(NO_REPEATER),
    submits(NO_REPEATER),
    { says: "That app cannot be drawn with those components." },
  ]);
  const turn = await agent.converse([{ role: "user", text: "Just build it." }], { force: true });
  assert.equal(turn.scope, undefined);
  assert.equal(turn.rejections.length, MAX_SCOPE_ATTEMPTS);
});

test("a later turn's app replaces the earlier one rather than patching it", async () => {
  const { agent } = agentRunning([
    submits(CAFE_WALKS),
    { says: "Built it." },
    submits({ ...CAFE_WALKS, capabilities: ["findPlaces", "focusPlace", "saveRoute"] }),
    { says: "It can centre the map now." },
  ]);
  const first = await agent.converse([{ role: "user", text: "Cafe walks." }]);
  const second = await agent.converse([
    { role: "user", text: "Cafe walks." },
    { role: "assistant", text: first.text },
    { role: "user", text: "Let it centre the map too." },
  ]);

  assert.deepEqual(first.scope?.methods.map((method) => method.name), ["findPlaces", "saveRoute"]);
  assert.deepEqual(
    second.scope?.methods.map((method) => method.name),
    ["findPlaces", "focusPlace", "saveRoute"],
  );
});

test("the builder's tool joins the two the harness refuses to drop", async () => {
  const { agent, model } = agentRunning([{ says: "What is it for?" }]);
  await agent.converse([{ role: "user", text: "An app." }]);
  assert.deepEqual(model.boundTools.sort(), ["read_file", SCOPE_TOOL_NAME, "task"].sort());
});

test("the builder is told to include both layout containers, in the prompt it always reads", () => {
  // Measured live on 2026-11-06: a scope without Row cost a refused surface on
  // six of seven drawing turns, because the screen model reaches for Row to
  // put a label beside its value. Nothing breaks without it — the repair loop
  // recovers — so this is advice rather than a check; it belongs where every
  // call sees it, not in a skill the model may never open.
  const { agent } = agentRunning([]);
  assert.match(agent.systemPrompt, /Row and Column are not presentation[^\n]*Include both\./);
});
