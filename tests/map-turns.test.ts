/**
 * Turns of a map conversation, with a scripted model, a fake map and a
 * headless surface.
 *
 * What is under test is the runner and the agent together: what a turn
 * ingests and in which order, what the send tool refuses and whether the
 * refusal can be repaired, that a map action click never reaches the model,
 * and that every answer keeps its own surface.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { basicCatalog } from "@agentic-ui-experience/ui-runtime";
import { createScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { createInlineSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { createChatRunner } from "@agentic-workspace/runtime/agent/chat-runner.js";
import { createMapAgent } from "@agentic-workspace/runtime/agent/map-agent.js";
import { IconButtonApi } from "@agentic-workspace/runtime/ui/icon-button.js";
import { createFakeMap, CRIMES, JUNE_6_2015 } from "./support/fake-map.js";
import { createHeadlessSurface, type HeadlessSurface } from "./support/headless-surface.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

const CONNECTION = { baseURL: "https://models.example/v1", model: "scripted", token: "t" } as ConnectionSettings;
const CATALOG_ID = "map-app";
const scoped = createScopedCatalog({
  source: basicCatalog,
  id: CATALOG_ID,
  componentNames: ["Text", "Row", "Column", "List", "Card", "Divider", "Button"],
  customComponents: [IconButtonApi],
  functionNames: ["formatString", "formatNumber"],
});

const ROBBERIES: ScriptStep = {
  calls: "queryFeatures",
  args: { layer: "crimes", description: "2015 年的抢劫案", where: "Year = 2015 AND Primary_Ty = 'ROBBERY'" },
};

/** A surface listing a result's rows, each with a zoom button. */
function listSurface(surfaceId: string, resultId = "r1", actionName = "zoomTo"): ScriptStep {
  return {
    calls: "send_ui_to_client",
    args: {
      surfaceId,
      messages: [
        { version: "v0.9.1", createSurface: { surfaceId, catalogId: CATALOG_ID } },
        {
          version: "v0.9.1",
          updateComponents: {
            surfaceId,
            components: [
              { id: "root", component: "Column", children: ["title", "list"] },
              { id: "title", component: "Text", text: { path: `/results/${resultId}/description` } },
              { id: "list", component: "List", children: { componentId: "row", path: `/results/${resultId}/rows` } },
              { id: "row", component: "Row", children: ["date", "zoom"] },
              { id: "date", component: "Text", text: { path: "Date" } },
              {
                id: "zoom",
                component: "Button",
                child: "zoomLabel",
                action: { event: { name: actionName, context: { layer: "crimes", objectId: { path: "objectId" } } } },
              },
              { id: "zoomLabel", component: "Text", text: "定位" },
            ],
          },
        },
      ],
    },
  };
}

function setup(script: readonly ScriptStep[], connection: ConnectionSettings | null = CONNECTION) {
  const map = createFakeMap();
  map.rows = [[
    { FID: 4, Date: JUNE_6_2015, Primary_Ty: "ROBBERY" },
    { FID: 9, Date: Date.UTC(2015, 4, 2), Primary_Ty: "ROBBERY" },
  ]];
  map.counts["Year = 2015 AND Primary_Ty = 'ROBBERY'"] = 2;
  const session = createMapSession(map);
  const model = new ScriptedModel(script);
  const surfaces: HeadlessSurface[] = [];
  const ingested: SpecA2UIMessage[][] = [];
  const runner = createChatRunner({
    session,
    schema: createInlineSchemaIndex([CRIMES]),
    catalogId: CATALOG_ID,
    createSurface: () => {
      const surface = createHeadlessSurface(scoped.catalog);
      surfaces.push(surface);
      return { ingest: (messages) => { ingested.push([...messages]); surface.ingest(messages); } };
    },
    readConnection: () => connection,
    createAgent: (_settings, hooks) => createMapAgent({ scoped, session, intent: "芝加哥案件", model, ...hooks }),
  });
  return { map, model, runner, surfaces, ingested };
}

const kinds = (batch: readonly SpecA2UIMessage[]) => batch.map((message) => Object.keys(message).find((key) => key !== "version"));
const entryKinds = (runner: ReturnType<typeof setup>["runner"]) => runner.getState().entries.map((entry) => entry.kind);

test("a turn queries, then lands its surface, its result and the components that bind it in one ingestion", async () => {
  const { runner, surfaces, ingested } = setup([ROBBERIES, listSurface("turn-1"), { says: "找到 2 起。" }]);
  await runner.ask("2015 年的抢劫案在哪？");

  assert.equal(ingested.length, 1);
  assert.deepEqual(kinds(ingested[0]!), ["createSurface", "updateDataModel", "updateComponents"]);
  const texts = surfaces[0]!.nodes("turn-1").filter((node) => node["type"] === "Text").map((node) => node["text"]);
  assert.deepEqual(texts, ["2015 年的抢劫案", "2015-06-06", "定位", "2015-05-02", "定位"]);

  assert.deepEqual(entryKinds(runner), ["user", "note", "assistant"]);
  const answer = runner.getState().entries.at(-1)!;
  assert.equal(answer.kind === "assistant" && answer.text, "找到 2 起。");
  assert.equal(runner.getState().busy, false);
});

test("a row's button carries that row's id, and the click runs on the map without asking the model", async () => {
  const { runner, map, model, surfaces } = setup([ROBBERIES, listSurface("turn-1"), { says: "找到 2 起。" }]);
  await runner.ask("2015 年的抢劫案在哪？");
  const calls = model.calls;
  const zooms = surfaces[0]!.nodes("turn-1").filter((node) => node.componentId === "zoom");
  await surfaces[0]!.click("turn-1", "zoom", zooms[1]!["dataPath"] as string);
  const action = surfaces[0]!.actions.at(-1)!;
  assert.deepEqual(action.context, { layer: "crimes", objectId: 9 });

  await runner.click(action.name, action.context);
  assert.equal(model.calls, calls, "a map action is not a turn");
  assert.deepEqual(map.calls.slice(-2).map((entry) => [entry.method, ...entry.args]), [
    ["highlight", "crimes", [9]],
    ["goTo", "crimes", { objectIds: [9] }],
  ]);
  assert.match(String((runner.getState().entries.at(-1) as { text: string }).text), /Zoomed to and highlighted 1 feature/);
});

test("binding a result this turn did not produce is refused, and the repaired surface is the one drawn", async () => {
  const { runner, surfaces, model } = setup([
    ROBBERIES,
    listSurface("turn-1", "r7"),
    listSurface("turn-1", "r1"),
    { says: "好了。" },
  ]);
  await runner.ask("2015 年的抢劫案");
  assert.match(model.seen[2]!, /it binds \/results\/r7, which this turn did not produce/);
  assert.match(model.seen[2]!, /This turn's data model holds only \/results\/r1/);
  assert.equal(surfaces.length, 1);
  assert.ok(surfaces[0]!.nodes("turn-1").some((node) => node["text"] === "2015 年的抢劫案"));
});

test("a button naming an action nothing answers is refused with the ones that exist", async () => {
  const { runner, model } = setup([ROBBERIES, listSurface("turn-1", "r1", "showDetails"), listSurface("turn-1"), { says: "好了。" }]);
  await runner.ask("2015 年的抢劫案");
  assert.match(model.seen[2]!, /action\.event\.name is "showDetails", which nothing answers/);
  assert.match(model.seen[2]!, /Use one of zoomTo, setLayerFilter, clearLayerFilter, ask/);
  assert.equal(runner.getState().entries.at(-1)!.kind, "assistant");
});

test("a turn may answer in words alone", async () => {
  const { runner, surfaces } = setup([{ says: "这个图层有 134 个案件。" }]);
  await runner.ask("一共有多少案件？");
  assert.equal(surfaces.length, 0);
  const answer = runner.getState().entries.at(-1)!;
  assert.ok(answer.kind === "assistant" && !answer.surface);
});

test("every answer keeps its own surface, and the next turn is told what was said", async () => {
  const { runner, surfaces, model } = setup([
    ROBBERIES, listSurface("turn-1"), { says: "找到 2 起。" },
    ROBBERIES, listSurface("turn-2", "r2"), { says: "还是 2 起。" },
  ]);
  await runner.ask("2015 年的抢劫案");
  await runner.ask("再查一次");

  const answers = runner.getState().entries.filter((entry) => entry.kind === "assistant");
  assert.deepEqual(answers.map((entry) => entry.kind === "assistant" && entry.surface?.id), ["turn-1", "turn-2"]);
  assert.equal(surfaces.length, 2);
  assert.ok(surfaces[0]!.nodes("turn-1").length > 0, "the first answer still renders");
  const secondTurn = model.seen.slice(3).join("\n");
  assert.match(secondTurn, /User: 2015 年的抢劫案\nYou: 找到 2 起。/);
  assert.match(secondTurn, /r1 — 2015 年的抢劫案: 2 features/, "the earlier result is listed in the map state");
});

test("each turn carries the schema and the map as it stands", async () => {
  const { runner, model, map } = setup([{ says: "好。" }]);
  map.filters.set("crimes", "Arrest = 'FALSE'");
  map.counts["Arrest = 'FALSE'"] = 105;
  map.counts["1=1"] = 134;
  await runner.ask("现在显示的是什么？");
  assert.match(model.seen[0]!, /layer "crimes" — ChicagoCr/);
  assert.match(model.seen[0]!, /filtered to Arrest = 'FALSE' — 105 of 134 features drawn/);
});

test("an ask button is the user's next message", async () => {
  const { runner, model } = setup([{ says: "按年份统计如下。" }]);
  await runner.click("ask", { text: "按年份统计" });
  assert.equal(model.calls, 1);
  assert.deepEqual(entryKinds(runner), ["user", "assistant"]);
  assert.match(model.seen[0]!, /User: 按年份统计/);
});

test("a click nothing answers is reported, and without a connection nothing is generated", async () => {
  const { runner, model } = setup([], null);
  await runner.click("showDetails", {});
  await runner.ask("你好");
  assert.equal(model.calls, 0);
  assert.deepEqual(entryKinds(runner), ["error", "user", "error"]);
  assert.match((runner.getState().entries[0] as { text: string }).text, /"showDetails" was clicked, but nothing in this app answers it/);
});

/** The same list, with an IconButton per row whose label is bound from the row. */
function iconListSurface(surfaceId: string, icon = "locate", idPath = "objectId"): ScriptStep {
  return {
    calls: "send_ui_to_client",
    args: {
      surfaceId,
      messages: [
        { version: "v0.9.1", createSurface: { surfaceId, catalogId: CATALOG_ID } },
        {
          version: "v0.9.1",
          updateComponents: {
            surfaceId,
            components: [
              { id: "root", component: "List", children: { componentId: "row", path: "/results/r1/rows" } },
              { id: "row", component: "Row", children: ["date", "zoom"] },
              { id: "date", component: "Text", text: { path: "Date" } },
              {
                id: "zoom",
                component: "IconButton",
                icon,
                label: { call: "formatString", args: { value: "定位 ${Date}" }, returnType: "string" },
                action: { event: { name: "zoomTo", context: { layer: "crimes", objectId: { path: idPath } } } },
              },
            ],
          },
        },
      ],
    },
  };
}

test("an IconButton per row is drawn with its row's label, and its click runs on the map", async () => {
  const { runner, map, surfaces } = setup([ROBBERIES, iconListSurface("turn-1"), { says: "找到 2 起。" }]);
  await runner.ask("2015 年的抢劫案在哪？");
  const buttons = surfaces[0]!.nodes("turn-1").filter((node) => node.componentId === "zoom");
  assert.deepEqual(buttons.map((node) => [node["type"], node["icon"], node["label"]]), [
    ["IconButton", "locate", "定位 2015-06-06"],
    ["IconButton", "locate", "定位 2015-05-02"],
  ]);

  await surfaces[0]!.click("turn-1", "zoom", buttons[0]!["dataPath"] as string);
  const action = surfaces[0]!.actions.at(-1)!;
  await runner.click(action.name, action.context);
  assert.deepEqual(map.calls.at(-1), { method: "goTo", args: ["crimes", { objectIds: [4] }] });
});

test("an icon outside the set is refused, and the repair lists the ones there are", async () => {
  const { runner, model } = setup([ROBBERIES, iconListSurface("turn-1", "pin"), iconListSurface("turn-1"), { says: "好。" }]);
  await runner.ask("2015 年的抢劫案在哪？");
  assert.match(model.seen[2]!, /\(id "zoom", "IconButton"\) failed validation: \/icon: Expected one of "locate", "filter", "clearFilter", "ask"/);
  assert.equal(runner.getState().entries.at(-1)!.kind, "assistant");
});

test("a row binding that names no column is refused at submission, not discovered on click", async () => {
  // Found live: a locate button bound to the layer's own id field name, which
  // the rows carry as objectId; the surface was accepted and every click refused.
  const { runner, model, surfaces } = setup([ROBBERIES, iconListSurface("turn-1", "locate", "FID"), iconListSurface("turn-1"), { says: "好。" }]);
  await runner.ask("2015 年的抢劫案在哪？");
  assert.match(model.seen[2]!, /component "zoom" in the template over \/results\/r1\/rows binds "FID", which its rows do not have \(each row has: objectId, /);
  assert.match(model.seen[2]!, /the feature id is "objectId"/);
  assert.equal(surfaces.length, 1, "only the repaired surface is drawn");
});
