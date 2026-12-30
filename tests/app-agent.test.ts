/**
 * The send tool's refusals, as the model reads them.
 *
 * Each was found in a live run and none is about a particular map: the repair
 * loop, the compiler's wording it depends on, the surface being the Host's,
 * the current refusal of data writes, the cap on attempts, and the catalogs
 * an app names. Each refusal is also reported, with whose turn it was, to
 * whoever watches in development (`refusals.ts`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createMapSession } from "@agentic-workspace/map/session.js";
import { MAX_ATTEMPTS, TURN_STEP_LIMIT } from "@agentic-workspace/core/model/turn-agent.js";
import { watchRefusals, type Refusal } from "@agentic-workspace/core/model/refusals.js";
import { createAppAgent, TurnError } from "@agentic-workspace/app-agent/app-agent.js";
import type { AppTurnContext } from "@agentic-workspace/app-agent/app-prompt.js";
import { composeCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { iconButtonApi } from "@agentic-workspace/a2ui/icon-button.js";
import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { createFakeMap } from "./support/fake-map.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

const SURFACE_ID = "turn-1";
const catalog = answerCatalog();

const TURN: AppTurnContext = { userText: "一共多少起？", history: [], schema: "Layers: crimes", mapState: "Map view: …", surfaceId: SURFACE_ID };

const surface = (ui: string): ScriptStep => ({ calls: "send_ui", args: { ui } });

const GOOD: ScriptStep = { calls: "send_ui", args: { ui: 'root = Text("134 起")', say: "共 134 起。" } };
const SLIDER = surface("root = Slider(3)");

function agentRunning(script: readonly ScriptStep[]) {
  const model = new ScriptedModel(script);
  const agent = createAppAgent({ catalog, session: createMapSession(createFakeMap()), intent: "芝加哥案件", model });
  return { agent, model };
}

test("a rejected surface is repaired inside the same turn, on the upstream wording, with no tool forced; an accepted one ends the turn with the sentence it said", async () => {
  const { agent, model } = agentRunning([SLIDER, GOOD]);
  const refused: Refusal[] = [];
  const unwatch = watchRefusals((each) => refused.push(each));
  const result = await agent.generate(TURN).finally(unwatch);
  assert.equal(refused.length, 1);
  assert.deepEqual({ ...refused[0], reason: undefined }, { conversation: "app", agent: "app", tool: "send_ui", reason: undefined });
  assert.match(refused[0]!.reason, /Component 'Slider' is not defined in the catalog/);
  assert.doesNotMatch(refused[0]!.reason, /\n/, "one line, for a log");

  assert.equal(result.surface.length, 1, "only the accepted surface comes back");
  assert.equal(result.text, "共 134 起。");
  assert.equal(model.calls, 2, "no model call after the surface was accepted");
  const refusal = model.seen.at(-1)!;
  assert.match(refusal, /was not accepted \(attempt 1 of 3\)/);
  // The compiler's refusal is addressed to the model. If a later version of
  // @a2ui/agent regresses it, the repair loop has nothing to act on.
  assert.match(refusal, /Component 'Slider' is not defined in the catalog/);
  assert.doesNotMatch(refusal, /What to do:/);
  assert.match(refusal, /2 attempts left/);

  // The map's tools and the send tool, and nothing the harness adds. Forcing the send tool would end composition: a second query whose
  // argument comes out of the first could never be made.
  assert.deepEqual([...model.boundTools].sort(), [
    "clearLayerFilter", "getFieldValues", "markFeatures", "queryFeatures", "selectFeatures", "send_ui", "setLayerFilter", "setLayerVisibility", "showOnMap", "zoomTo",
  ]);
  assert.deepEqual(model.toolChoices.filter((choice) => choice !== undefined), []);
  // Our system prompt, every round, and nothing the harness adds to it.
  assert.deepEqual(model.systems, [[agent.systemPrompt], [agent.systemPrompt]]);
});

test("a label-shaped Button is told which properties Button takes", async () => {
  const { agent, model } = agentRunning([
    surface('root = Button(label="清除筛选", action=Event("clearLayerFilter", {layer: "crimes"}))'),
    GOOD,
  ]);
  await agent.generate(TURN);
  assert.match(model.seen[1]!, /Property 'label' is not a valid property of component 'Button'/);
  assert.match(model.seen[1]!, /accepts properties: action, checks, child, variant, weight/);
});

test("a surface that writes the data model is refused with what to do; the surface it names is replaced by the turn's", async () => {
  const { agent, model } = agentRunning([
    surface('$/results/r1 = {total: 134}\nroot = Text($/results/r1/total)'),
    surface('surface("elsewhere")\nroot = Text("134 起")'),
  ]);
  // Nor is it taught to: the contract keeps Express's rules for components, not those for writing data or deleting a surface.
  assert.match(agent.systemPrompt, /Data bindings: prefix absolute paths/);
  assert.doesNotMatch(agent.systemPrompt, /Data model population|deleteSurface/);
  const result = await agent.generate(TURN);
  assert.match(model.seen[1]!, /the surface writes the data model at \//);
  assert.match(model.seen[1]!, /Remove every \$\/path = \.\.\. assignment/);
  const created = (result.surface[0] as { createSurface: { surfaceId: string; catalogId: string } }).createSurface;
  assert.deepEqual([created.surfaceId, created.catalogId], [SURFACE_ID, "map-app"]);
});

test("repair attempts are capped, the cap is stated, and the turn fails rather than drawing nothing", async () => {
  const { agent, model } = agentRunning([SLIDER, SLIDER, SLIDER, { says: "画不出来。" }]);
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.ok(error instanceof TurnError);
    assert.match(error.message, new RegExp(`within ${MAX_ATTEMPTS} attempts`));
    return true;
  });
  assert.equal(model.calls, 4, "never asked for a fourth surface");
  assert.match(model.seen.at(-1)!, /attempt 3 of 3/);
  assert.match(model.seen.at(-1)!, /No attempts are left/);
});

test("a turn that keeps calling tools is stopped at the step limit, and fails saying so", async () => {
  const query: ScriptStep = { calls: "getFieldValues", args: { fields: [{ layer: "crimes", field: "Nope" }] } };
  const { agent, model } = agentRunning(Array.from({ length: 200 }, () => query));
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.ok(error instanceof TurnError);
    assert.match(error.message, new RegExp(`stopped after ${TURN_STEP_LIMIT} steps: the model kept calling tools \\(\\d+ calls\\)`));
    assert.equal(error.detail, "last called: getFieldValues");
    return true;
  });
  assert.ok(model.calls >= 25 && model.calls < 50, `${model.calls} rounds`);
});

test("an app's catalogs decide what the model is told and what compiles; the surface names the merged catalog", async () => {
  const dated = surface('root = Text(formatDate("2015-06-06", "MMM d"))');
  const plain = agentRunning([dated, GOOD]);
  assert.doesNotMatch(plain.agent.systemPrompt, /• formatDate\(/);
  await plain.agent.generate(TURN);
  assert.match(plain.model.seen[1]!, /Function 'formatDate' is not defined in the catalog/);

  const model = new ScriptedModel([dated]);
  const agent = createAppAgent({ catalog: answerCatalog(["format"]), session: createMapSession(createFakeMap()), intent: "芝加哥案件", model });
  assert.match(agent.systemPrompt, /• formatDate\(/);
  const result = await agent.generate(TURN);
  assert.equal((result.surface[0] as { createSurface: { catalogId: string } }).createSurface.catalogId, "map-app+format");

  // A part names what the basic catalog has, and brings nothing that would replace a basic entry.
  assert.throws(() => composeCatalog("c", [{ components: ["Chart"] }]), /the basic catalog has no component Chart/);
  assert.throws(() => composeCatalog("c", [{ components: [{ ...iconButtonApi({ x: { path: "", meaning: "" } }), name: "Button" }] }]), /components shadow basic ones: Button/);
});
