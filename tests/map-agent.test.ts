/**
 * The send tool's refusals, as the model reads them.
 *
 * Carried over from the agent the map agent replaced, because each of these
 * was found in a live run and none of them is about food or maps: the repair
 * loop, the upstream wording it depends on, the one sentence about `child`
 * that the upstream refusal drops, the ban on writing the data model, and the
 * cap on attempts.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { basicCatalog } from "@agentic-ui-experience/ui-runtime";
import { createScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { createMapAgent, MAX_SURFACE_ATTEMPTS, TurnError } from "@agentic-workspace/runtime/agent/map-agent.js";
import type { MapTurnContext } from "@agentic-workspace/runtime/agent/map-prompt.js";
import { createFakeMap } from "./support/fake-map.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

const CATALOG_ID = "map-app";
const SURFACE_ID = "turn-1";
const scoped = createScopedCatalog({
  source: basicCatalog,
  id: CATALOG_ID,
  componentNames: ["Text", "Row", "Column", "List", "Card", "Divider", "Button"],
  functionNames: ["formatString", "formatNumber"],
});

const TURN: MapTurnContext = { userText: "一共多少起？", history: [], schema: "Layers: crimes", mapState: "Map view: …", surfaceId: SURFACE_ID };

function surface(components: unknown[]): ScriptStep {
  return {
    calls: "send_ui_to_client",
    args: {
      surfaceId: SURFACE_ID,
      messages: [
        { version: "v0.9.1", createSurface: { surfaceId: SURFACE_ID, catalogId: CATALOG_ID } },
        { version: "v0.9.1", updateComponents: { surfaceId: SURFACE_ID, components } },
      ],
    },
  };
}

const GOOD = surface([{ id: "root", component: "Text", text: "134 起" }]);
const SLIDER = surface([{ id: "root", component: "Slider", value: 3 }]);

function agentRunning(script: readonly ScriptStep[]) {
  const model = new ScriptedModel(script);
  const agent = createMapAgent({ scoped, session: createMapSession(createFakeMap()), intent: "芝加哥案件", model });
  return { agent, model };
}

test("the tools are the map's and the send tool, plus the two the harness refuses to drop, and none is forced", async () => {
  const { agent, model } = agentRunning([GOOD, { says: "共 134 起。" }]);
  await agent.generate(TURN);
  assert.deepEqual([...model.boundTools].sort(), [
    "clearLayerFilter", "getFieldValues", "queryFeatures", "read_file", "send_ui_to_client", "setLayerFilter", "task", "zoomTo",
  ]);
  // Forcing the send tool would end composition: a second query whose
  // argument comes out of the first could never be made.
  assert.deepEqual(model.toolChoices, [undefined, undefined]);
});

test("a rejected surface is repaired inside the same turn, on the upstream wording", async () => {
  const { agent, model } = agentRunning([SLIDER, GOOD, { says: "共 134 起。" }]);
  const result = await agent.generate(TURN);

  assert.equal(result.components.length, 1, "only the accepted surface's components come back");
  assert.equal(model.calls, 3);
  const refusal = model.seen.at(-1)!;
  assert.match(refusal, /was not accepted \(attempt 1 of 3\)/);
  // Since 0.0.1-beta.11 the catalog's refusal is addressed to the model. If a
  // later version regresses it, the repair loop has nothing to act on.
  assert.match(refusal, /Replace this component with an available component/);
  assert.doesNotMatch(refusal, /What to do:/);
  assert.match(refusal, /2 attempts left/);
});

test("a label-shaped Button is told that child holds an id, and a child that is its label text is refused", async () => {
  const { agent, model } = agentRunning([
    surface([
      { id: "root", component: "Column", children: ["btn"] },
      { id: "btn", component: "Button", label: "清除筛选", action: { event: { name: "clearLayerFilter", context: { layer: "crimes" } } } },
    ]),
    surface([
      { id: "root", component: "Column", children: ["btn"] },
      { id: "btn", component: "Button", child: "清除筛选", action: { event: { name: "clearLayerFilter", context: { layer: "crimes" } } } },
    ]),
    GOOD,
    { says: "好了。" },
  ]);
  await agent.generate(TURN);

  const first = model.seen[1]!;
  assert.match(first, /"child" \(required\): string/, "the upstream wording this advice completes");
  assert.match(first, /What to do: child and children hold the id of another component/);
  const second = model.seen[2]!;
  assert.match(second, /"btn" \(Button\) names "清除筛选" in its child/);
});

test("a surface that writes the data model is refused, and the refusal says what to do", async () => {
  const { agent, model } = agentRunning([
    {
      calls: "send_ui_to_client",
      args: {
        surfaceId: SURFACE_ID,
        messages: [
          { version: "v0.9.1", createSurface: { surfaceId: SURFACE_ID, catalogId: CATALOG_ID } },
          { version: "v0.9.1", updateDataModel: { surfaceId: SURFACE_ID, path: "/results/r1", value: { total: 134 } } },
          { version: "v0.9.1", updateComponents: { surfaceId: SURFACE_ID, components: [{ id: "root", component: "Text", text: { path: "/results/r1/total" } }] } },
        ],
      },
    },
    GOOD,
    { says: "共 134 起。" },
  ]);
  await agent.generate(TURN);
  assert.match(model.seen[1]!, /Remove that updateDataModel message/);
});

test("repair attempts are capped, the cap is stated, and the turn fails rather than drawing nothing", async () => {
  const { agent, model } = agentRunning([SLIDER, SLIDER, SLIDER, { says: "画不出来。" }]);
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.ok(error instanceof TurnError);
    assert.match(error.message, new RegExp(`within ${MAX_SURFACE_ATTEMPTS} attempts`));
    return true;
  });
  assert.equal(model.calls, 4, "never asked for a fourth surface");
  assert.match(model.seen.at(-1)!, /attempt 3 of 3/);
  assert.match(model.seen.at(-1)!, /No attempts are left/);
});

test("a surface targeting another catalog is refused with this app's catalog id", async () => {
  const { agent, model } = agentRunning([
    {
      calls: "send_ui_to_client",
      args: {
        surfaceId: SURFACE_ID,
        messages: [
          { version: "v0.9.1", createSurface: { surfaceId: SURFACE_ID, catalogId: "https://a2ui.org/specification/v0_9/basic_catalog.json" } },
          { version: "v0.9.1", updateComponents: { surfaceId: SURFACE_ID, components: [{ id: "root", component: "Text", text: "hi" }] } },
        ],
      },
    },
    GOOD,
    { says: "好。" },
  ]);
  await agent.generate(TURN);
  assert.match(model.seen[1]!, /createSurface\.catalogId must be 'map-app'/);
});
