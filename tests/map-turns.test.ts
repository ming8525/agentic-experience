/**
 * Turns of a map conversation, with a scripted model, a fake map and a
 * headless surface.
 *
 * What is under test is the runner and the agent together: what a turn
 * ingests and in which order, what the send tool refuses and whether the
 * refusal can be repaired, that a map action click never reaches the model,
 * and that every answer keeps its own surface.
 */

import type { ChatEntry } from "@agentic-workspace/chat/transcript.js";
import assert from "node:assert/strict";
import test from "node:test";

import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { LayerInfo } from "@agentic-workspace/map/port.js";
import { createSchemaIndex, describeLayer } from "@agentic-workspace/map/schema-index.js";
import { createMapSession, NO_VALUE } from "@agentic-workspace/map/session.js";
import { asksWith } from "@agentic-workspace/app-agent/surface-inputs.js";
import { createChatRunner } from "@agentic-workspace/runtime/agent/chat-runner.js";
import { movedFrom } from "@agentic-workspace/runtime/agent/surface-panels.js";
import { createAppAgent } from "@agentic-workspace/app-agent/app-agent.js";
import { createSurfaceAgent } from "@agentic-workspace/app-agent/surface-agent.js";
import { createSendUi } from "@agentic-workspace/a2ui/express.js";
import { APP_CATALOGS, checkSavedSurface, type LayoutNode, type SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import { answerSendUi } from "@agentic-workspace/app-agent/answer-checks.js";
import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { exampleQuestions } from "@agentic-workspace/runtime/ui/example-questions.js";
import { openingSurface } from "@agentic-workspace/runtime/ui/opening.js";
import { READING_ACTION, readingCard } from "@agentic-workspace/runtime/ui/reading-card.js";
import { createWorkspace, type Workspace } from "@agentic-workspace/runtime/ui/workspace.js";
import { describeLayout } from "@agentic-workspace/definition/layout.js";
import { createDesignView, type OnDemandChecks } from "@agentic-workspace/runtime/agent/design-view.js";
import { arcadeEngine, arcadeFunction } from "@agentic-workspace/a2ui/arcade.js";
import { followsSelection } from "@agentic-workspace/a2ui/check.js";
import { countShown } from "@agentic-workspace/a2ui/row-state.js";
import { columnFormat, decodedRows } from "@agentic-workspace/a2ui/field-text.js";
import { cellText, sortedOrder } from "@agentic-workspace/a2ui/table.js";
import { changeText, changeTone, meterShare, statChange } from "@agentic-workspace/a2ui/display.js";
import { webAddress } from "@agentic-workspace/a2ui/link.js";
import { captureSavedSurface, openSurface } from "@agentic-workspace/app-agent/surface-kernel.js";
import { compileArcade } from "@agentic-workspace/map/arcgis/arcade.js";
import { DataModel } from "@a2ui/web_core/state";
import { getValue, type Signal } from "@a2ui/web_core/reactivity";
import type { DataContext } from "@a2ui/web_core/v1_0";
import { createFakeMap, CRIMES, DRAWN_RECTANGLE, JUNE_6_2015 } from "./support/fake-map.js";
import { createHeadlessSurface, type HeadlessSurface } from "./support/headless-surface.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

const CONNECTION = { baseURL: "https://models.example/v1", model: "scripted", token: "t" } as ConnectionSettings;
const catalog = answerCatalog();

const ROBBERIES: ScriptStep = {
  calls: "queryFeatures",
  args: { layer: "crimes", description: "2015 年的抢劫案", where: "Year = 2015 AND Primary_Ty = 'ROBBERY'" },
};

/** A surface listing a result's rows, each with a zoom button. */
function listSurface(resultId = "r1", actionName = "zoomTo", say?: string): ScriptStep {
  return {
    calls: "send_ui",
    args: {
      ui: [
        `zoom = Button(Text("定位"), action=Event("${actionName}", {layer: "crimes", objectId: $objectId}))`,
        "row = Row([Text($Date), zoom])",
        `root = Column([Text($/results/${resultId}/description), List(_template($/results/${resultId}/rows, row))])`,
      ].join("\n"),
      ...(say ? { say } : {}),
    },
  };
}

function setup(script: readonly ScriptStep[], connection: ConnectionSettings | null | (() => ConnectionSettings) = CONNECTION, appCatalog = catalog, starters?: readonly string[],
  room?: {
    readonly workspace?: Workspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>;
    readonly saved?: { readonly surfaces: readonly SavedSurface[]; readonly layout?: LayoutNode };
    readonly onAsk?: () => void;
  }, layers: readonly LayerInfo[] = [CRIMES]) {
  const map = createFakeMap(layers);
  // Feature rows, with a count for a query grouped by type: a service answers only the columns asked.
  map.rows = [[
    { FID: 4, Date: JUNE_6_2015, Primary_Ty: "ROBBERY", count: 1 },
    { FID: 9, Date: Date.UTC(2015, 4, 2), Primary_Ty: "ROBBERY", count: 1 },
  ]];
  map.counts["Year = 2015 AND Primary_Ty = 'ROBBERY'"] = 2;
  const session = createMapSession(map);
  const model = new ScriptedModel(script);
  const surfaces: HeadlessSurface[] = [];
  const ingested: AgentToRendererMessage[][] = [];
  /** The model each agent was built for. */
  const built: string[] = [];
  const runner = createChatRunner({
    session,
    schema: createSchemaIndex([CRIMES]),
    captureExamples: true,
    createSurface: () => {
      const surface = createHeadlessSurface(appCatalog.catalog);
      surfaces.push(surface);
      return { ingest: (messages) => { ingested.push([...messages]); surface.ingest(messages); }, dispose: () => surface.dispose() };
    },
    readConnection: () => (typeof connection === "function" ? connection() : connection),
    createAgent: (settings, hooks) => {
      built.push(settings.model);
      return createAppAgent({ catalog: appCatalog, session, intent: "芝加哥案件", model, ...hooks });
    },
    ...(starters ? { opening: openingSurface(createSendUi(appCatalog.catalog), { layers: [CRIMES], starters }) } : {}),
    questionCard: (surfaceId, questions) => readingCard(createSendUi(appCatalog.catalog), surfaceId, questions),
    ...(room?.workspace ? { workspace: room.workspace } : {}),
    ...(room?.onAsk ? { onAsk: room.onAsk } : {}),
    ...(room?.saved ? { saved: { ...room.saved, sendUi: answerSendUi(appCatalog, session) } } : {}),
  });
  return { map, session, model, runner, surfaces, ingested, built };
}

/** The lines of what an answer counted that say what it kept from earlier (`keptLine`); undefined when it kept nothing. */
const keptOf = (entry: ChatEntry<unknown> | undefined) => {
  const kept = entry?.kind === "assistant" ? entry.conditions?.lines.filter((line) => line.startsWith("Kept from")) ?? [] : [];
  return kept.length > 0 ? kept : undefined;
};

const entryKinds = (runner: ReturnType<typeof setup>["runner"]) => runner.getState().entries.map((entry) => entry.kind);

test("a turn says what it is doing as it does it, lands its surface, its result and the components that bind it in one message, and a row's click runs on the map without the model", async () => {
  const { runner, map, model, surfaces, ingested } = setup([ROBBERIES, listSurface("r1", "zoomTo", "找到 2 起。")]);
  const doing: string[] = [];
  let last: unknown;
  runner.subscribe(() => {
    const { activity } = runner.getState();
    if (activity && activity !== last) doing.push(activity.kind === "tool" ? activity.name : activity.kind);
    last = activity;
  });
  await runner.ask("2015 年的抢劫案在哪？");
  assert.deepEqual(doing, ["model", "queryFeatures", "model", "send_ui"], "each round is reported as it starts");
  assert.equal(runner.getState().activity, undefined, "and ends with the turn");

  assert.equal(ingested.length, 1);
  assert.equal(ingested[0]!.length, 1, "createSurface carries the components and the data model");
  const created = (ingested[0]![0] as unknown as { createSurface: { surfaceId: string; dataModel: { results: Record<string, unknown> } } }).createSurface;
  assert.equal(created.surfaceId, "turn-1", "the Host names the surface");
  assert.deepEqual(Object.keys(created.dataModel.results), ["r1"]);
  assert.deepEqual(surfaces[0]!.errors, []);
  const texts = surfaces[0]!.nodes().filter((node) => node["type"] === "Text").map((node) => node["text"]);
  assert.deepEqual(texts, ["2015 年的抢劫案", "2015-06-06", "定位", "2015-05-02", "定位"]);
  assert.deepEqual(entryKinds(runner), ["user", "step", "assistant"]);
  const answer = runner.getState().entries.at(-1)!;
  assert.equal(answer.kind === "assistant" && answer.text, "找到 2 起。");

  const calls = model.calls;
  const zooms = surfaces[0]!.nodes().filter((node) => node.componentId === "zoom");
  await surfaces[0]!.click("zoom", zooms[1]!["dataPath"] as string);
  const action = surfaces[0]!.actions.at(-1)!;
  assert.deepEqual(action.context, { layer: "crimes", objectId: 9 }, "a row's button carries that row's id");

  await runner.click(action.name, action.context);
  assert.equal(model.calls, calls, "a map action is not a turn");
  assert.deepEqual(map.calls.slice(-2).map((entry) => [entry.method, ...entry.args]), [
    ["select", [["crimes", [9]]]],
    ["goTo", "crimes", { objectIds: [9] }],
  ]);
  assert.equal(runner.getState().entries.at(-1)!.kind, "assistant", "a zoom is seen on the map, not said in the chat");
});

test("binding a result the conversation does not hold, or anything but results, a button naming an action nothing answers, or a pop-up a layer lacks, is refused, and the repaired surface is the one drawn", async () => {
  const stale = listSurface("r7") as { calls: string; args: { ui: string } };
  const { runner, surfaces, model } = setup([
    ROBBERIES,
    { ...stale, args: { ui: stale.args.ui.replace("root = Column([", "root = Column([Text($/summary), ") } },
    listSurface("r1", "showDetails"),
    listSurface("r1", "showPopup"),
    listSurface("r1", "zoomTo", "好了。"),
  ]);
  await runner.ask("2015 年的抢劫案");
  assert.match(model.seen[2]!, /it binds \/summary, which the data model does not have: it holds only results, at \/results\/<id>/);
  assert.match(model.seen[2]!, /it binds \/results\/r7, which this conversation has no result for/);
  assert.match(model.seen[2]!, /The results so far are \$\/results\/r1\./);
  assert.match(model.seen[3]!, /a button's event is "showDetails", which nothing answers/);
  assert.match(model.seen[3]!, /Use one of zoomTo, panTo, showPopup, selectFeatures, markFeatures, showOnMap, setLayerFilter, clearLayerFilter, setLayerVisibility, ask/);
  assert.match(model.seen[4]!, /a "showPopup" button names "crimes", which has no pop-up/);
  assert.match(model.seen[4]!, /No layer of this map has a pop-up/);
  assert.equal(surfaces.length, 1);
  assert.ok(surfaces[0]!.nodes().some((node) => node["text"] === "2015 年的抢劫案"));
  assert.equal(runner.getState().entries.at(-1)!.kind, "assistant");
});

test("a turn may answer in words alone, and each turn carries the schema and the map as it stands", async () => {
  const { runner, model, map, surfaces } = setup([{ says: "这个图层有 105 个案件显示着。" }]);
  map.filters.set("crimes", { where: "Arrest = 'FALSE'" });
  map.counts["Arrest = 'FALSE'"] = 105;
  map.counts["1=1"] = 134;
  await runner.ask("现在显示的是什么？");
  assert.match(model.seen[0]!, /layer "crimes" — ChicagoCr/);
  assert.match(model.seen[0]!, /filtered to Arrest = 'FALSE' — 105 of 134 features drawn/);
  assert.equal(surfaces.length, 0);
  const answer = runner.getState().entries.at(-1)!;
  assert.ok(answer.kind === "assistant" && !answer.surface);
});

test("what an answer drew is what \"these\" refers to next, not a query it asked on the way", async () => {
  const { runner, model } = setup([
    ROBBERIES, { calls: "queryFeatures", args: { layer: "crimes", description: "2015 年的案件数", where: "Year = 2015", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } },
    listSurface("r1", "zoomTo", "找到 2 起。"),
    { says: "好的。" },
  ]);
  await runner.ask("2015 年的抢劫案");
  await runner.ask("其中有多少被逮捕");
  assert.match(model.seen.at(-1)!, /What "these" and "of them" refer to: r1 — 2015 年的抢劫案\. A query about them copies its definition below\./);
});

test("every answer keeps its own surface, a later one binds an earlier result without querying again, and the next turn is told what was said and, in the Host's words, what each answer drew, a surface alone too, its results listed with their columns, after a switch of model too", async () => {
  let connection = CONNECTION;
  const { runner, surfaces, model, ingested, built } = setup([
    ROBBERIES, listSurface("r1", "zoomTo", "找到 2 起。"),
    listSurface("r1", "zoomTo"),
    { says: "好的。" },
  ], () => connection);
  await runner.ask("2015 年的抢劫案");
  // The user picks another model: the next turn is answered by it, with the conversation and the results as they were.
  connection = { ...CONNECTION, model: "another" };
  await runner.ask("再列一次");
  assert.deepEqual(built, ["scripted", "another"]);

  const answers = runner.getState().entries.filter((entry) => entry.kind === "assistant");
  assert.deepEqual(answers.map((entry) => entry.kind === "assistant" && entry.surface?.id), ["turn-1", "turn-2"]);
  assert.equal(surfaces.length, 2);
  assert.ok(surfaces[0]!.nodes().length > 0, "the first answer still renders");
  const secondTurn = model.seen[2]!;
  assert.match(secondTurn, /User: 2015 年的抢劫案\nYou: \[Host: this answer drew r1 "2015 年的抢劫案"\]\n找到 2 起。\n/);
  assert.match(secondTurn, /r1 — 2015 年的抢劫案: 2 features; columns: objectId, [^\n]+; asked as \{"layer":"crimes"[^\n]*\}/, "the earlier result is listed in the map state, with its columns");
  // An answer that is a surface alone is in the history by what it drew.
  await runner.ask("好");
  assert.match(model.seen[3]!, /User: 再列一次\nYou: \[Host: this answer drew r1 "2015 年的抢劫案"\]\n\n/);
  const second = (ingested[1]![0] as unknown as { createSurface: { dataModel: { results: Record<string, unknown> } } }).createSurface;
  assert.deepEqual(Object.keys(second.dataModel.results), ["r1"], "the Host puts the earlier result it binds in its data model");
  assert.deepEqual(surfaces[1]!.nodes().filter((node) => node["type"] === "Text").map((node) => node["text"]).slice(0, 2), ["2015 年的抢劫案", "2015-06-06"]);
});

test("an answer reference belongs to its session and names the displayed result rather than intermediate queries or what \"these\" refers to", async () => {
  const { runner, model } = setup([
    ROBBERIES, { says: "Found two." },
    ROBBERIES, listSurface("r1", "zoomTo", "The earlier list."),
    { says: "I can explain the map." },
    listSurface("r2"), listSurface("r1"), // only the latter can be drawn in this reply
    { says: "What would you like explained?" },
  ]);
  async function askForQuote(text: string) {
    await runner.ask(text);
    const last = runner.getState().entries.at(-1);
    assert.ok(last?.kind === "assistant" && last.quote);
    return last.quote;
  }
  await askForQuote("Find two records.");
  const drawn = await askForQuote("Run another query but show the earlier list.");
  const words = await askForQuote("Can you explain this map?");
  await runner.ask("Show those again.", drawn);
  assert.match(model.seen[5]!, /Selected map handles: r1\./);
  assert.match(model.seen[6]!, /"r2" is not from the selected answer/);
  await runner.ask("Explain.", words);
  assert.match(model.seen[7]!, /Selected map handles: none\./);
  assert.doesNotMatch(model.seen[7]!, /What "these" and "of them" refer to/);

  const other = setup([ROBBERIES, { says: "Different records, also r1." }]);
  await other.runner.ask("Find records.");
  await other.runner.ask("Use this answer from another session.", drawn);
  assert.equal(other.model.calls, 2, "a recycled result id cannot carry an old reference into a new session");
  assert.equal(other.runner.getState().entries.at(-1)?.kind, "error");
});

test("the app opens with its map's layers and its starters, drawn without the model; a starter, like any ask button, is the user's next message; a click nothing answers is reported; without a connection nothing is generated", async () => {
  const { runner, model, surfaces } = setup([{ says: "按年份统计如下。" }], CONNECTION, catalog, ["按年份统计", "哪种案件最多？"]);
  assert.equal(model.calls, 0, "the opening is the Host's");
  assert.deepEqual(entryKinds(runner), ["assistant"]);
  assert.deepEqual(surfaces[0]!.errors, []);
  const texts = surfaces[0]!.nodes().filter((node) => node["type"] === "Text").map((node) => node["text"]);
  assert.deepEqual(texts, [`This map has one layer: ${CRIMES.title}.`, "Try asking", "按年份统计", "哪种案件最多？"]);

  const [first] = surfaces[0]!.nodes().filter((node) => node.componentId === "starter");
  await surfaces[0]!.click("starter", first!["dataPath"] as string);
  const action = surfaces[0]!.actions.at(-1)!;
  await runner.click(action.name, action.context);
  assert.equal(model.calls, 1);
  assert.deepEqual(entryKinds(runner), ["assistant", "user", "assistant"]);
  assert.match(model.seen[0]!, /User: 按年份统计/);
  assert.doesNotMatch(model.seen[0]!, /Earlier/, "the opening is not a sentence the turn carries");

  let asks = 0;
  const pressed = setup([], null, catalog, undefined, { onAsk: () => { asks++; } });
  await pressed.runner.click("zoomTo", { layer: "gone", objectId: 1 });
  const refused = pressed.runner.getState().entries.at(-1);
  assert.match(refused?.kind === "error" ? refused.failed! : "", /^The map did not move\. Its layer is no longer in this map$/);
  assert.equal(asks, 0, "a map action asks nothing");
  await pressed.runner.click("ask", { text: "你好" });
  assert.equal(asks, 1, "the page is told, to show the chat it is answered in");
  const offline = setup([], null);
  await offline.runner.click("showDetails", {});
  await offline.runner.ask("你好");
  assert.equal(offline.model.calls, 0);
  assert.deepEqual(entryKinds(offline.runner), ["error", "user", "error"]);
  assert.match((offline.runner.getState().entries[0] as { text: string }).text, /"showDetails" was clicked, but nothing in this app answers it/);
});

test("a new workspace's example questions rest on what the map says of its layers, a kind and a layer each while there are, never on a field that only might be a category, one ArcGIS keeps or one its scope may leave one value", () => {
  const layer = (title: string, rest: Partial<LayerInfo> = {}): LayerInfo => ({ id: title, title, geometryType: "point", objectIdField: "OID", fields: [{ name: "OID", type: "oid" }], ...rest });
  const codes = [{ code: 1, name: "Good" }, { code: 2, name: "Poor" }];
  assert.deepEqual(exampleQuestions([]), []);
  assert.deepEqual(exampleQuestions([CRIMES]), [
    `Show “${CRIMES.title}” over time by “Date”.`,
    `Give me an overview of “${CRIMES.title}”.`,
    `How many “${CRIMES.title}” features are in view?`,
  ], "a text field alone is no category, nor a whole number a measure");
  assert.deepEqual(exampleQuestions([
    layer("A", {
      fields: [{ name: "Kind", type: "string", alias: "Kind of thing" }, { name: "Opened", type: "date" }, { name: "Height", type: "double" }],
      drawnBy: { field: "Kind", kind: "category" }, popup: { fields: ["Opened", "Height"] },
    }),
    layer("B", { fields: [{ name: "Opened", type: "date" }] }),
    layer("C", { fields: [{ name: "Rate", type: "integer" }], drawnBy: { field: "Rate", kind: "number" } }),
  ]), [
    "Count “A” features by “Kind of thing”.",
    "Show “B” over time by “Opened”.",
    "Which “C” have the highest “Rate”?",
  ]);
  assert.deepEqual(exampleQuestions([layer("A", {
    scope: "Subtype = 1", popup: { fields: ["Subtype", "State", "CreationDate", "Longitude", "Shape__Area", "Height"] },
    fields: [{ name: "Subtype", type: "integer", codes }, { name: "Hidden", type: "date" }, { name: "State", type: "integer", codes }, { name: "CreationDate", type: "date" },
      { name: "Longitude", type: "double" }, { name: "Shape__Area", type: "double" }, { name: "Height", type: "double" }],
  })]), ["Count “A” features by “State”.", "Which “A” have the highest “Height”?", "Give me an overview of “A”."]);
});

/** The same list, with an IconButton per row whose label is bound from the row. */
function iconListSurface(icon = "locate", idPath = "objectId"): ScriptStep {
  return {
    calls: "send_ui",
    args: {
      ui: [
        `zoom = IconButton("${icon}", formatString("定位 \${Date}"), Event("zoomTo", {layer: "crimes", objectId: $${idPath}}))`,
        "row = Row([Text($Date), zoom])",
        "root = List(_template($/results/r1/rows, row))",
      ].join("\n"),
    },
  };
}

test("a binding into a result that names nothing it has is refused at submission, not discovered on click", async () => {
  // Found live: a locate button bound to the layer's own id field name, which
  // the rows carry as objectId; the surface was accepted and every click refused.
  const { runner, model, surfaces, map } = setup([
    { calls: "queryFeatures", args: { layer: "crimes", description: "2015 年的抢劫案", where: "Year = 2015 AND Primary_Ty = 'ROBBERY'", select: "none" } },
    { calls: "queryFeatures", args: { layer: "crimes", description: "选中的", selection: true } },
    iconListSurface("locate", "FID"),
    { calls: "send_ui", args: { ui: "root = Column([Text($/results/r1/rows/5/Date), Text($/results/r1/rows/0/Dates), Text($/results/r1/count), Text($/results/r2/rows/0/Date), Text($/results/r2/rows/1/Date)])" } },
    iconListSurface(),
  ]);
  map.rows = [map.rows[0]!, []];
  await runner.ask("2015 年的抢劫案在哪？");
  assert.match(model.seen[3]!, /component "zoom" reads "FID" from each row of \/results\/r1\/rows, which its rows do not have \("FID" is the layer's id field, which each row has as "objectId": read "objectId" instead\)/);
  assert.match(model.seen[3]!, /the feature id is "objectId"/);
  // A single row is bound by index; the row and the column must be there.
  assert.match(model.seen[4]!, /\/results\/r1\/rows\/5\/Date names row "5", but r1 kept rows 0 to 1;/);
  assert.match(model.seen[4]!, /\/results\/r1\/rows\/0\/Dates names "Dates", which r1's rows do not have/);
  assert.match(model.seen[4]!, /\/results\/r1\/count names "count", which a result does not have \(it has: description, total, shown, rows, filter\)/);
  // One asked on a selection that held nothing has its rows once the user selects: bound through a template, or its first
  // alone, where the Host says what to select until it comes.
  assert.match(model.seen[4]!, /\/results\/r2\/rows\/1\/Date names row "1", but r2 kept rows 0 to -1: it was asked on the selection, and nothing was selected\. .*bind them through a template, \$\/results\/r2\/rows in a List, or the first alone at \$\/results\/r2\/rows\/0/);
  assert.doesNotMatch(model.seen[4]!, /r2\/rows\/0\/Date names/);
  assert.equal(surfaces.length, 1, "only the repaired surface is drawn");
  const buttons = surfaces[0]!.nodes().filter((node) => node.componentId === "zoom");
  assert.deepEqual(buttons.map((node) => [node["type"], node["icon"], node["label"]]), [
    ["IconButton", "locate", "定位 2015-06-06"],
    ["IconButton", "locate", "定位 2015-05-02"],
  ]);
});

test("a chart draws a result's rows, bound, by their columns; rows written out or a column they lack is refused", async () => {
  const chart = (data: string, field: string): ScriptStep => ({ calls: "send_ui", args: { ui: `root = VegaChart({mark: "bar", title: "按类型", data: {values: ${data}}, encoding: {x: {field: "${field}", type: "nominal"}, y: {aggregate: "count", type: "quantitative"}}})` } });
  const { runner, model, surfaces } = setup([
    ROBBERIES,
    chart('[{Primary_Ty: "ROBBERY"}]', "Primary_Ty"),
    chart("$/results/r1/rows", "Type"),
    chart("$/results/r1/rows", "Primary_Ty"),
  ], CONNECTION, answerCatalog(["chart"]));
  await runner.ask("按类型画出来");
  assert.match(model.seen[2]!, /chart "root" has data that is not rows bound from the data model\nWhat to do: A chart's data is rows in the data model, bound — data: \{values: \$<path of the rows>\}/);
  assert.match(model.seen[3]!, /component "root" reads "Type" from each row of \/results\/r1\/rows, which its rows do not have \(each row has: objectId, /);
  assert.equal(surfaces.length, 1, "only the repaired chart is drawn");
  const spec = surfaces[0]!.nodes().find((node) => node["type"] === "VegaChart")!["spec"] as { data: { values: { Primary_Ty: string }[] } };
  assert.deepEqual(spec.data.values.map((row) => row.Primary_Ty), ["ROBBERY", "ROBBERY"]);
});

test("a table shows a result's rows, bound, by their columns; rows written out or a column they lack is refused; a row's click carries that row", async () => {
  const table = (rows: string, key: string): ScriptStep => ({
    calls: "send_ui",
    args: { ui: `root = Table(rows=${rows}, columns=[{key: "Date", label: "日期"}, {key: "${key}", label: "类型"}], action=Event("zoomTo", {layer: "crimes", objectId: $objectId}))` },
  });
  const { runner, model, map, surfaces } = setup([
    ROBBERIES,
    table('[{Date: "2015-06-06"}]', "Primary_Ty"),
    table("$/results/r1/rows", "Type"),
    { calls: "send_ui", args: { ui: 'root = Column([Text($/results/r1/none), Table(rows=$/results/r1/rows, columns=[{key: "Date", label: "日期"}])])' } },
    table("$/results/r1/rows", "Primary_Ty"),
  ]);
  await runner.ask("列成表");
  assert.match(model.seen[2]!, /table "root" has rows that are not bound from the data model/);
  assert.match(model.seen[3]!, /component "root" reads "Type" from each row of \/results\/r1\/rows, which its rows do not have/);
  assert.match(model.seen[4]!, /\/results\/r1\/none names "none", which a result does not have/, "what stands for no rows is the Host's");
  assert.equal(surfaces.length, 1, "only the repaired table is drawn");
  const drawn = surfaces[0]!.nodes().find((node) => node["type"] === "Table")!;
  assert.deepEqual((drawn["rows"] as { Date: string }[]).map((row) => row.Date), ["2015-06-06", "2015-05-02"]);

  await surfaces[0]!.clickRow("root_rows", 1);
  const action = surfaces[0]!.actions.at(-1)!;
  assert.deepEqual([action.name, action.context], ["zoomTo", { layer: "crimes", objectId: 9 }], "the second row's id, resolved against that row");
  await runner.click(action.name, action.context);
  assert.deepEqual(map.calls.at(-1), { method: "goTo", args: ["crimes", { objectIds: [9] }] });
});

test("a macro is expanded to primitives before the checks and the renderer see it: in a template it binds the row, and the model's own component at its end still acts on that row; a Section counts a result's rows, features or groups, refuses others, and leads with a rule where something is above it", async () => {
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const { runner, map, model, surfaces, ingested } = setup([
    ROBBERIES,
    { calls: "queryFeatures", args: { layer: "crimes", description: "各类型案件数", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } },
    { calls: "send_ui", args: { ui: "item = ListItem(title=$title)\nroot = Section(\"图层\", rows=$/layers/rows, item=item)" } },
    {
      calls: "send_ui",
      args: {
        ui: [
          'zoom = IconButton("locate", formatString("定位 ${Date}"), Event("zoomTo", {layer: "crimes", objectId: $objectId}))',
          "item = ListItem(leading=Glyph(\"date\"), title=$Primary_Ty, subtitle=$Date, badge=$Primary_Ty, trailing=zoom)",
          "group = ListItem(title=$Primary_Ty, value=formatNumber($count, 0, true))",
          "robberies = Section($/results/r1/description, rows=$/results/r1/rows, item=item, note=\"最新的在前\")",
          "root = Column([Heading(\"抢劫案\"), robberies, Section(\"各类型\", rows=$/results/r2/rows, item=group)])",
        ].join("\n"),
        place: { key: "robberies", title: "抢劫案" },
      },
    },
  ], CONNECTION, catalog, undefined, { workspace });
  map.rows = [map.rows[0]!, [{ Primary_Ty: "ROBBERY", count: 2 }]];
  await runner.ask("2015 年的抢劫案在哪？");
  assert.match(model.seen[3]!, /Section "root" has rows that are not a result's: bind \$\/results\/<id>\/rows/, "the layers have no count");

  const components = (ingested[0]![0] as unknown as { createSurface: { components: { component: string }[] } }).createSurface.components;
  assert.deepEqual(components.filter((component) => ["ListItem", "Glyph", "Section"].includes(component.component)), [], "no macro reaches the renderer");
  const node = (id: string) => surfaces[0]!.nodes().find((each) => each.componentId === id)!;
  const counted = (id: string) => [node(id)["shown"], node(id)["total"]];
  assert.deepEqual([node("robberies_title")["text"], counted("robberies_count"), node("robberies_note")["text"], counted("root_children_2_count")],
    ["2015 年的抢劫案", [2, 2], "最新的在前", [1, 1]], "each Section's count is its own result's, features or groups");
  assert.deepEqual([countShown(2, 2), countShown(10, 605)], [false, true], "said only where it shows fewer than matched");
  // Under a heading in the chat, the first Section's rule sets it apart; in the panel, whose header shows that heading, it is the first part.
  const rules = (surface: HeadlessSurface) => surface.nodes().filter((node) => node["type"] === "Divider").map((node) => node.componentId);
  assert.deepEqual([rules(surfaces[0]!), rules(surfaces[1]!)], [["robberies_rule", "root_children_2_rule"], ["root_children_2_rule"]]);
  assert.deepEqual(surfaces.map((surface) => surface.errors), [[], []]);
  assert.deepEqual(surfaces[0]!.nodes().filter((node) => ["group_title", "group_value"].includes(node.componentId as string)).map((node) => node["text"]), ["ROBBERY", "2"]);
  const icon = components.find((component) => component.component === "Icon") as unknown as { name: { svgPath: string } };
  assert.match(icon.name.svgPath, /^M/, "a glyph is the Host's path");
  assert.deepEqual(surfaces[0]!.errors, []);
  const titles = surfaces[0]!.nodes().filter((node) => node.componentId === "item_title").map((node) => node["text"]);
  assert.deepEqual(titles, ["ROBBERY", "ROBBERY"]);
  const zooms = surfaces[0]!.nodes().filter((node) => node.componentId === "zoom");
  await surfaces[0]!.click("zoom", zooms[1]!["dataPath"] as string);
  assert.deepEqual(surfaces[0]!.actions.at(-1)!.context, { layer: "crimes", objectId: 9 });
});

test("every shape the prompt shows compiles against the catalog that brings it, so the prompt never teaches a refused surface; Icon is drawn only from a Glyph, a rule never first, Details holds only Fields, and the numbers of a change or a share are bound", () => {
  const every = answerCatalog(APP_CATALOGS);
  const sendUi = createSendUi(every.catalog, every);
  assert.ok(every.examples.length > 0);
  for (const shape of every.examples) assert.doesNotThrow(() => sendUi.parse(shape.express, "shape"), shape.when);
  // The first of several Sections has nothing above it to set apart, so it has no rule; the next has.
  const several = sendUi.parse(every.examples.find((shape) => shape.express.split("Section(").length > 2)!.express, "shape");
  const rules = (several[0] as unknown as { createSurface: { components: { id: string; component: string }[] } }).createSurface.components
    .filter((component) => component.component === "Divider").map((component) => component.id);
  assert.deepEqual(rules, ["root_children_1_rule"]);
  // Icon is drawn, but only a Glyph writes it: the model neither picks a font's name nor draws a path.
  assert.throws(() => sendUi.parse('root = Icon({svgPath: "M0 0h24v24z"})', "shape"));
  // What the Host says of a result's rows, where they are drawn, is never written by a model.
  assert.throws(() => sendUi.parse("root = Count(shown=1, total=2)", "shape"));
  assert.throws(() => sendUi.parse('root = NoRows(child="t", line="Nothing yet.")\nt = Text("x")', "shape"));
  // Details lines up a label beside each value, so it holds Fields alone.
  assert.throws(() => sendUi.parse('root = Details([Field("a", "1"), Text("b")])', "shape"), /Details "root" holds "root_children_1", which is not a Field/);
  // A change or a share is worked out from a result's numbers, bound, never typed in; a Stat's own number is the Host's.
  assert.throws(() => sendUi.parse('root = Meter("m", $/results/r1/rows/0/a, 500)', "shape"), /Meter "root"'s max is written, not bound from a result/);
  assert.throws(() => sendUi.parse('root = Stat(formatNumber($/results/r1/rows/0/a), "s", before=$/results/r1/rows/0/b)', "shape"),
    /Stat "root" has before, but its value is not bound alone/);
  assert.throws(() => sendUi.parse('root = Stat($/results/r1/rows/0/a, "s", before=12)', "shape"), /Stat "root"'s before is written/);
  assert.throws(() => sendUi.parse('root = Stat($/results/r1/rows/0/a, "s", now=3, format="x")', "shape"), /Stat "root" sets now and format, which the app sets/);
  // A link goes to a web address, and a picture shows one, or the row's attachment, whose feature is the Host's to name.
  assert.throws(() => sendUi.parse('root = Link("Report", "javascript:alert(1)")', "shape"), /Link "root" goes to "javascript:alert\(1\)", which is no web address/);
  assert.throws(() => sendUi.parse('root = Picture(url="https://example.org/a.png", attachment=true)', "shape"), /Picture "root" has both url and attachment/);
  assert.throws(() => sendUi.parse('root = Picture(size="small")', "shape"), /Picture "root" has neither url nor attachment/);
  assert.throws(() => sendUi.parse('root = Picture(attachment=true, layer="x", feature=4)', "shape"), /Picture "root" sets layer and feature, which the app sets/);
  assert.deepEqual(["https://example.org/a?b=1#c", " http://example.org ", "https://example.org/a b", "see https://example.org", "ftp://example.org", "https://u:p@example.org", 4]
    .map(webAddress), ["https://example.org/a?b=1#c", "http://example.org/", undefined, undefined, undefined, undefined, undefined]);
});

test("under every answer the Host draws what its queries counted, in its own words: what a surface binds, or a text answer's every query; and what it keeps of an earlier question's condition, by a query or a filter, which one binding only a fresh result does not", async () => {
  const { runner, map } = setup([
    ROBBERIES, { says: "2 起。" },
    { calls: "queryFeatures", args: { layer: "crimes", description: "2015 年的盗窃", where: "Primary_Ty = 'THEFT' AND Year = 2015" } }, { says: "没有。" },
    { calls: "queryFeatures", args: { layer: "crimes", description: "2015 年的案件", where: "Year = 2015" } },
    { calls: "queryFeatures", args: { layer: "crimes", description: "全部案件", where: "1=1" } },
    listSurface("r4", "zoomTo", "全部。"),
    { calls: "setLayerFilter", args: { layer: "crimes", where: "Year = 2015 AND Primary_Ty = 'BATTERY'" } }, { says: "已切换。" },
  ]);
  map.counts["1=1"] = 2;
  await runner.ask("2015 年的抢劫案");
  await runner.ask("盗窃呢？");
  await runner.ask("列出案件");
  await runner.ask("那殴打呢");
  const answers = runner.getState().entries.filter((entry) => entry.kind === "assistant");
  // Field names where the layer gives no label, values quoted; never the model's descriptions.
  assert.deepEqual(answers.map((entry) => entry.kind === "assistant" ? entry.conditions : null), [
    { heading: "Asked this turn", lines: ["“ChicagoCr”: Year is 2015 and Primary_Ty is “ROBBERY”"] },
    { heading: "Asked this turn", lines: ["“ChicagoCr”: Primary_Ty is “THEFT” and Year is 2015", "Kept from an earlier question: “ChicagoCr” where Year is 2015"] },
    { heading: "Counted", lines: ["“ChicagoCr”: every feature"] },
    { heading: "Asked this turn", lines: ["Kept from an earlier question: “ChicagoCr” where Year is 2015"] },
  ]);
});

test("a surface the model places goes to a workspace panel under its key while it binds a result, where it asks once that is checked, less a heading repeating the title its header shows; each turn is told the panels, their arrangement and the ones the user closed, and the model moves open ones", async () => {
  const placed = (key: string, title: string, step = listSurface("r1", "zoomTo", "这是 2015 年的抢劫案。"), at?: object) =>
    ({ ...step, args: { ...(step as { args: object }).args, place: { key, title, ...(at ? { at } : {}) } } }) as ScriptStep;
  // Headed with the title it is placed under, case and spacing aside, then a heading of its own.
  const headed = listSurface("r1", "zoomTo", "这是 2015 年的抢劫案。") as { calls: string; args: { ui: string } };
  const titled = { ...headed, args: { ...headed.args, ui: headed.args.ui.replace("root = Column([", 'root = Column([Heading(" 2015  年的抢劫案"), Heading("抢劫案", level=2), ') } };
  // The same heading twice: dropped, it would leave one of them pointing at nothing.
  const twice = { ...headed, args: { ...headed.args, ui: headed.args.ui.replace("root = Column([", 'title = Heading("抢劫案（新）")\nroot = Column([title, Card(child=title), ') } };
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const { runner, model, surfaces } = setup([
    ROBBERIES, placed("Robbery List", "抢劫案"), placed("robberies", "2015 年的抢劫案", titled),
    placed("note", "说明", { calls: "send_ui", args: { ui: 'root = Text("没有更多了。")' } }),
    placed("robberies", "抢劫案（新）", twice),
    placed("robberies", "抢劫案"),
    placed("types", "类型", undefined, { side: "left", of: "nope" }),
    placed("types", "类型", undefined, { side: "left", of: "map", share: 30 }),
    { calls: "arrangePanels", args: { moves: [{ panel: "robberies", at: { side: "bottom", of: "gone" } }] } },
    { calls: "arrangePanels", args: { moves: [{ panel: "robberies", at: { side: "bottom", of: "map" } }] } },
    { says: "列表在地图下方。" },
    placed("year", "年份", undefined, { controller: "top-left" }),
    placed("more", "更多", undefined, { tabWith: "robberies", pane: true }),
    { calls: "arrangePanels", args: { moves: [{ panel: "types", at: { tabWith: "more" } }, { panel: "robberies", at: { tabWith: "year" } }] } },
    { calls: "arrangePanels", args: { moves: [{ panel: "types", at: { tabWith: "more" } }, { panel: "year", at: { side: "bottom", of: "map" } }] } },
    { says: "整理好了。" },
    { says: "都关了。" },
  ], CONNECTION, catalog, undefined, { workspace });

  await runner.ask("2015 年的抢劫案");
  assert.match(model.seen[0]!, /No panels are open beside the map\./);
  // A malformed key is refused with what to fix, and the repaired call is placed.
  assert.match(model.seen[2]!, /place\.key "Robbery List" is not a short lowercase slug/);
  const [panel] = workspace.getState().panels;
  assert.deepEqual({ key: panel!.key, title: panel!.title, from: panel!.from, shows: panel!.shows }, { key: "robberies", title: "2015 年的抢劫案", from: "turn-1", shows: ["r1"] });
  const placedFrom = (surfaceId: string) => workspace.getState().panels.some((each) => each.from === surfaceId);
  // The chat's surface and the panel's are two, given the same messages, but for the heading repeating the title the
  // panel's header shows; a heading of other words stays.
  assert.equal(surfaces.length, 2);
  const headings = (surface: HeadlessSurface) => surface.nodes().filter((node) => node["type"] === "Heading").map((node) => node["text"]);
  assert.deepEqual(headings(surfaces[0]!), [" 2015  年的抢劫案", "抢劫案"]);
  assert.deepEqual(headings(surfaces[1]!), ["抢劫案"]);
  const without = (surface: HeadlessSurface) => surface.nodes().filter((node) => node["text"] !== " 2015  年的抢劫案")
    .map(({ componentId: _id, children, ...node }) => (node["id"] === "root" ? { ...node, children: (children as unknown[]).length } : { ...node, children }));
  const [chatRoot, panelRoot] = [without(surfaces[0]!)[0], without(surfaces[1]!)[0]] as { children: number }[];
  assert.equal(panelRoot!.children, chatRoot!.children - 1);
  assert.deepEqual(without(surfaces[1]!).slice(1), without(surfaces[0]!).slice(1));

  // Words stay in the chat, placed or not; the turn was told the panel, never where it is, and the history says it was placed.
  await runner.ask("还有吗？");
  assert.match(model.seen[3]!, /Each key as it stands[^\n]*\n- key "robberies": "2015 年的抢劫案", a panel, showing r1/);
  assert.match(model.seen[3]!, /You: \[Host: this answer drew r1 "2015 年的抢劫案"; placed as panel "robberies"\]\n这是 2015 年的抢劫案。/);
  assert.equal(placedFrom("turn-2"), false);
  assert.equal(workspace.getState().panels.length, 1);
  // The chat says of a placed answer only that it was placed; one it draws, it draws.
  assert.equal(runner.placedAs("turn-1")?.title, "2015 年的抢劫案");
  assert.equal(runner.placedAs("turn-2"), undefined);

  // Placed again on its key, the answer replaces the panel where it is.
  await runner.ask("再列一次");
  assert.equal(workspace.getState().panels.length, 1);
  assert.equal(workspace.getState().panels[0]!.from, "turn-3");
  assert.deepEqual(headings(surfaces.at(-1)!), ["抢劫案（新）", "抢劫案（新）"], "referred to twice, it stays");

  // A panel the user closed is told as closed until something is placed on its key again.
  workspace.close("robberies");
  await runner.ask("再列一次");
  assert.match(model.seen[5]!, /No panels are open beside the map\.\nEach key as it stands[^\n]*\n- key "robberies": "抢劫案（新）", closed by the user, showing r1\n/);
  assert.deepEqual(workspace.getState().closed, []);
  assert.equal(workspace.getState().panels[0]!.from, "turn-4");
  // Replaced or closed, a placed answer stays out of the chat.
  assert.deepEqual(["turn-1", "turn-3", "turn-4"].map((id) => runner.placedAs(id)), [
    { key: "robberies", title: "2015 年的抢劫案" }, { key: "robberies", title: "抢劫案（新）" }, { key: "robberies", title: "抢劫案" },
  ]);

  // Where the model asks: a part that is not open is refused naming what is; the reply is the arrangement it makes.
  await runner.ask("把类型放在地图左边");
  assert.match(model.seen[6]!, /Arranged around the map: row\(map 60%, "robberies" 40%\)\./);
  assert.match(model.seen[7]!, /place\.at\.of "nope" is not open: give the map, an open panel: "robberies"; an edge of the app: left, right; or a launcher: top-left, top-right, bottom-center, bottom-left, bottom-right\./);
  assert.equal(describeLayout(workspace.getState().layout), 'row("types" 18%, map 42%, "robberies" 40%)');
  // Moved by the model with arrangePanels, all or none, its reply the arrangement that follows.
  await runner.ask("把列表移到地图下面");
  assert.match(model.seen[9]!, /Nothing was moved: moves\[0\]\.at\.of "gone" is not open: give the map, an open panel: "types"; an edge of the app: left, right; or a launcher: top-left, top-right, bottom-center, bottom-left, bottom-right\./);
  assert.match(model.seen[10]!, /Arranged: row\("types" 30%, column\(map 65%, "robberies" 35%\) 70%\)\. These are the shares asked; a panel is drawn at least 220×140 px.*panels with no room side by side are drawn as tabs of one group until there is; the next turn tells the arrangement as drawn\./);
  assert.equal(describeLayout(workspace.getState().layout), 'row("types" 30%, column(map 65%, "robberies" 35%) 70%)');

  // Into a controller on a corner, and a new pane; told them; moved into a pane and out of the controller, all or none,
  // a key in a controller named with its corner.
  await runner.ask("把年份放到左上角");
  await runner.ask("再放一个，放在面板组里");
  assert.equal(describeLayout(workspace.getState().layout), 'row("types" 30%, column(map 65% with launcher top-left("year"), dock("robberies", "more"; showing "robberies") 35%) 70%)');
  await runner.ask("整理一下");
  assert.match(model.seen.at(-3)!, /dock\(\.\.\.\) is one area showing one of its panels at a time.* A launcher is a row of icons on a corner of the map/);
  assert.match(model.seen.at(-2)!, /Nothing was moved: moves\[1\]\.at\.tabWith "year" is in the launcher on top-left, which takes no room: to join it give \{controller: "top-left"\}; else give the map, an open panel: "more", "types" \(in a dock: \("more", "types"\)\); an edge of the app: left, right; or a launcher: top-left \(holding "year"\), top-right, bottom-center, bottom-left, bottom-right\./);
  assert.equal(describeLayout(workspace.getState().layout), 'column(map 42%, "year" 23%, dock("robberies", "more", "types"; showing "robberies") 35%)');

  // Closed panels of the conversation's own are told to a bound, latest first, and the earlier ones counted.
  const still = (key: string) => ({ key, title: key, surface: { mode: "slice" as const, data: [], ui: "" }, view: { ingest() {}, dispose() {} }, from: key, surfaceId: key, boundAt: [], shows: [] });
  for (const key of ["c1", "c2", "c3"]) workspace.place(still(key));
  for (const key of ["c1", "c2", "c3", "year", "more", "types", "robberies"]) workspace.close(key);
  await runner.ask("都关掉");
  assert.match(model.seen.at(-1)!, /\n- key "robberies": [^\n]*, closed by the user, showing r\d+\n(- key "(types|more|year)": [^\n]*, closed by the user[^\n]*\n){3}- key "c3": "c3", closed by the user\n- and 2 earlier panels closed by the user\n/);
});

test("a panel placed to refresh on the filter asks its results again whenever the filter changes, saying under which; the chat's answer keeps what it showed; its buttons act on what it shows now, a follow-up replying to the panel by its title; one that would still state a number it saw, its query's limit as how many it shows, or keep a row's condition by handle, is refused", async () => {
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const placedOn = (result: string) => ({
    calls: "send_ui",
    args: {
      ui: [
        'pick = IconButton("locate", "选出", Event("selectFeatures", {how: "replace", ref: $ref}))',
        'row = Row([Text($Primary_Ty), pick])',
        `all = IconButton("locate", "全选", Event("selectFeatures", {how: "replace", result: "${result}"}))`,
        'more = Button(Text("哪个最多？"), action=Event("ask", {text: "这些里哪个最多？"}))',
        `root = Column([Text(formatString("案件 — \${/results/${result}/filter}")), all, more, List(_template($/results/${result}/rows, row))])`,
      ].join("\n"),
      place: { key: "types", title: "各类型案件", watch: ["layerFilter"] },
    },
  });
  const { runner, map, model, surfaces, session } = setup([
    { calls: "queryFeatures", args: { layer: "crimes", description: "各类型案件数", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], num: 10 } },
    { calls: "queryFeatures", args: { layer: "crimes", description: "所有年份", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], ignoreFilter: true } },
    { calls: "send_ui", args: { ui: 'row = Text($Primary_Ty)\nroot = List(_template($/results/r2/rows, row))', place: { key: "types", title: "各类型案件", watch: ["layerFilter"] } } },
    { calls: "send_ui", args: {
      ui: 'first = Button(Text("第一类"), action=Event("selectFeatures", {how: "replace", ref: "r1/1"}))\nrow = Text($Primary_Ty)\nroot = Column([Text("共 2 起"), Text("前 10 类"), first, List(_template($/results/r1/rows, row))])',
      place: { key: "types", title: "各类型案件", watch: ["layerFilter"] },
    } },
    placedOn("r1"),
    { says: "THEFT 最多。" },
    { says: "这是 2016 年的。" },
    { calls: "send_ui", args: { ui: 'row = Text($Primary_Ty)\nroot = List(_template($/results/r3/rows, row))' } },
  ], CONNECTION, catalog, undefined, { workspace });
  map.filters.set("crimes", { where: "Year = 2015" });
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 2 }]];
  await runner.ask("按类型看看案件");
  // A result that ignored the filter cannot follow it, which is refused with what to do.
  assert.match(model.seen[3]!, /place\.watch: r2 ran ignoring the layer's filter/);
  // Asked again with no model, it would still say what it saw, and a row's condition by handle would keep r1's filter.
  assert.match(model.seen[4]!, /a panel is asked again without you, at the latest when its user closes it and opens it again, and this one would then be wrong: a "selectFeatures" button names r1\/1, which keeps the filter and place r1 was asked under, so it would not follow this panel once that is asked again; bind it to the row \(\$ref inside the row's template\)\.; its words state 10 \(in “前 10 类”\), the most rows its query asks for \(num\), not how many it shows: bind \/results\/r1\/shown for how many it shows, and \/results\/r1\/total for how many matched\.; its words state 2 \(in “共 2 起”\), which its queries do not ask for: a number seen now/);
  const texts = (surface: HeadlessSurface) => surface.nodes().filter((node) => node["type"] === "Text").map((node) => node["text"]);
  const [chat, panel] = surfaces;
  assert.deepEqual(texts(panel!), ["案件 — Year = 2015", "哪个最多？", "ROBBERY"]);
  // Nothing of what it counted is drawn under it, its title says it; the filter it ran inside is said once over the map.
  assert.equal(workspace.getState().panels[0]!.note, undefined);
  assert.deepEqual(session.filters(), [{ layerId: "crimes", title: "ChicagoCr", words: "Year is 2015" }]);

  // A click sets the filter: no model, and the panel shows what the map draws now, as a new result.
  const calls = model.calls;
  map.counts["Year = 2016"] = 5;
  map.rows = [[{ Primary_Ty: "THEFT", count: 5 }]];
  await runner.click("setLayerFilter", { layer: "crimes", where: "Year = 2016", description: "2016 年的案件" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(model.calls, calls);
  assert.deepEqual(texts(panel!), ["案件 — Year = 2016", "哪个最多？", "THEFT"]);
  assert.deepEqual(texts(chat!), ["案件 — Year = 2015", "哪个最多？", "ROBBERY"], "the chat's answer is what it was answered with");
  const [now] = workspace.getState().panels;
  // Over the map, in the Host's words, never the description the click carried.
  assert.deepEqual({ shows: now!.shows, filters: session.filters() }, { shows: ["r3"], filters: [{ layerId: "crimes", title: "ChicagoCr", words: "Year is 2016" }] });

  // Its buttons act on what it shows now, the whole result's as the row's: the features of r3, all it matched, and its
  // row's, under the new filter.
  for (const [id, dataPath, where] of [
    ["all", undefined, "Year = 2016"],
    ["pick", panel!.nodes().find((node) => node.componentId === "pick")!["dataPath"] as string, "(Year = 2016) AND (Primary_Ty = 'THEFT')"],
  ] as const) {
    await panel!.click(id, dataPath);
    const action = panel!.actions.at(-1)!;
    await runner.click(action.name, action.context, action.surfaceId);
    assert.deepEqual(map.calls.filter((entry) => entry.method === "count").at(-1)!.args.slice(0, 2), ["crimes", where], id);
  }
  // A follow-up replies to the panel by its title, not the question it was first asked with, and with what it shows now.
  await panel!.click("more");
  const more = panel!.actions.at(-1)!;
  await runner.click(more.name, more.context, more.surfaceId);
  assert.match(model.seen.at(-1)!, /replying to this earlier answer[^\n]*\n\{"question":"各类型案件","answer":""\}\nSelected map handles: r3\.\n[^\n]*\n\nUser: 这些里哪个最多？/);
  const followUp = runner.getState().entries.filter((entry) => entry.kind === "user").at(-1);
  assert.deepEqual(followUp?.kind === "user" && followUp.replyTo, { question: "各类型案件", answer: "" });

  // The next turn is told what the panel shows now, and that it watches the filter.
  await runner.ask("2016 呢？");
  assert.match(model.seen.at(-1)!, /- key "types": "各类型案件", a panel, showing r3, asked again when the filter of layer "crimes" changes/);

  // An answer not placed is a slice the chat alone shows: the live panel is asked again, and nothing sets the slice out.
  await runner.ask("列出来");
  assert.equal(runner.placedAs("turn-3"), undefined);
  const shown = () => workspace.getState().panels.map(({ key, shows }) => [key, shows]);
  assert.deepEqual(shown(), [["types", ["r3"]]]);
  map.counts["Year = 2017"] = 1;
  map.rows = [[{ Primary_Ty: "BATTERY", count: 1 }]];
  await runner.click("setLayerFilter", { layer: "crimes", where: "Year = 2017" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(shown(), [["types", ["r4"]]]);
  assert.deepEqual(session.filters().map(({ words }) => words), ["Year is 2017"]);
  // A filter set by a row is said by what the row stands for.
  await runner.click("setLayerFilter", { ref: "r4/1" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(session.filters().map(({ words }) => words), ["Year is 2017 and Primary_Ty is “BATTERY”"]);
});

test("a turn changes a panel in the handles it sees: refused with what to fix, then a new answer on the panel's key, in place when only the data changed and drawn again when the Express did; every earlier answer reads as it was; a panel that watches nothing is held to its queries too, placed or changed, as it is asked again once closed and opened", async () => {
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const BY_TYPE = { layer: "crimes", description: "2015 年各类型案件数", where: "Year = 2015", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] };
  const ARRESTED = { ...BY_TYPE, description: "2015 年有逮捕的各类型案件数", where: "Year = 2015 AND Arrest = 'true'" };
  const LIST = (result: string) => `row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/${result}/rows, row))`;
  const change = (args: object): ScriptStep => ({ calls: "send_ui", args: { change: { panel: "types", ...args } } });
  const TOTAL = (first: string): ScriptStep => ({ calls: "send_ui", args: {
    ui: `first = ${first}\nrow = Text($Primary_Ty)\nroot = Column([first, List(_template($/results/r3/rows, row))])`, place: { key: "total", title: "合计" },
  } });
  const { runner, map, model, surfaces } = setup([
    { calls: "queryFeatures", args: BY_TYPE },
    { calls: "send_ui", args: { ui: LIST("r1"), place: { key: "types", title: "各类型案件", watch: ["layerFilter"] } } },
    change({ data: [{ id: "r9", query: ARRESTED }] }),
    change({ data: [{ id: "r1", query: { ...ARRESTED, ignoreFilter: true } }] }),
    { calls: "send_ui", args: { ui: LIST("r2"), change: { panel: "types", data: [{ id: "r1", query: ARRESTED }] } } },
    change({ data: [{ id: "r1", query: ARRESTED }], title: "有逮捕的各类型案件" }),
    { calls: "send_ui", args: { ui: `root = Column([Text($/results/r3/description), ${"List(_template($/results/r3/rows, Text($count)))"}])`, change: { panel: "types" } } },
    TOTAL('Text("共 4 起")'),
    TOTAL('Button(Text("第一类"), action=Event("selectFeatures", {how: "replace", ref: "r3/1"}))'),
    TOTAL('Column([Text(formatString("2015 年，占 ${formatNumber(value:${/results/r3/rows/0/count}, decimals:2)}%")), Glyph("date"),'
      + ' VegaChart(spec={"$schema": "https://vega.github.io/schema/vega-lite/v5.json", data: {values: $/results/r3/rows}, mark: {type: "bar", color: "#4c78a8"},'
      + ' encoding: {x: {field: "Primary_Ty", type: "nominal"}, y: {field: "count", type: "quantitative"}}})])'),
    { calls: "send_ui", args: { change: { panel: "total", data: [{ id: "r3", query: { ...BY_TYPE, description: "各类型案件数", where: "1=1" } }] } } },
    { says: "改不了。" },
  ], CONNECTION, answerCatalog(APP_CATALOGS), undefined, { workspace });
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 59 }], [{ Primary_Ty: "ROBBERY", count: 9 }], [{ Primary_Ty: "ROBBERY", count: 4 }]];
  const texts = (surface: HeadlessSurface) => surface.nodes().filter((node) => node["type"] === "Text").map((node) => node["text"]);
  await runner.ask("2015 年各类型案件");
  const [first, panel] = surfaces;
  const view = workspace.getState().panels[0]!.view;

  await runner.ask("只看有逮捕的");
  // The turn is told the panel's data and ui by the handles it shows.
  assert.match(model.seen[2]!, /- key "types": [^\n]*, a panel, showing r1, asked again when the filter of layer "crimes" changes\n {2}r1: \{"layer":"crimes","description":"2015 年各类型案件数","where":"Year = 2015"[^\n]*\n {2}ui:\n {4}row = Row/);
  // Refused in the handles the model wrote, naming what the panel has.
  assert.match(model.seen[3]!, /panel "types" was not changed: it changes r9, which the surface has no data for: its data is r1/);
  // A change keeps what the panel watches, and says so.
  assert.match(model.seen[4]!, /panel "types" was not changed: watch: r1 ran ignoring the layer's filter[^\n]*Bind results queried inside the layer's filter\. A change keeps what the surface watches; to watch something else, or nothing, draw a new surface\./);
  assert.doesNotMatch(model.seen[4]!, /leave watch out/);
  // r2 is the result the refused attempt just made, which neither this change nor the panel makes.
  assert.match(model.seen[5]!, /panel "types" was not changed: the ui names r2, bound or in a button, which neither the change nor the surface makes: name r1/);
  const changed = runner.getState().entries.at(-1)!;
  assert.ok(changed.kind === "assistant");
  assert.deepEqual(keptOf(changed), ["Kept from an earlier question: “ChicagoCr” where Year is 2015"], "what the changed query keeps is drawn under it");
  // Only the data changed: the same panel view, given the new answer's results; the chat holds both answers apart.
  const [now] = workspace.getState().panels;
  assert.deepEqual({ from: now!.from, title: now!.title, shows: now!.shows, same: now!.view === view }, { from: "turn-2", title: "有逮捕的各类型案件", shows: ["r3"], same: true });
  assert.equal(surfaces.length, 3, "no panel surface drawn again");
  assert.deepEqual(texts(panel!), ["ROBBERY", "4"]);
  assert.deepEqual(texts(surfaces[2]!), ["ROBBERY", "4"]);
  assert.deepEqual(texts(first!), ["ROBBERY", "59"], "the earlier answer is what it was answered with");

  // New Express keeping the data: the result the panel shows is kept, not asked again, and the panel is drawn again.
  const queries = map.queries().length;
  await runner.ask("换个样子");
  assert.equal(map.queries().length, queries);
  const [redrawn] = workspace.getState().panels;
  assert.deepEqual({ from: redrawn!.from, shows: redrawn!.shows, same: redrawn!.view === view }, { from: "turn-3", shows: ["r3"], same: false });
  assert.deepEqual(texts(surfaces.at(-1)!), ["2015 年有逮捕的各类型案件数", "4"]);
  assert.deepEqual([texts(first!), texts(surfaces[2]!)], [["ROBBERY", "59"], ["ROBBERY", "4"]], "both earlier answers read as they were");
  // Nothing of a change belongs to the app: the next turn is told the panel as it is now.
  assert.equal(workspace.getState().panels.length, 1);

  // One that watches nothing is asked again too, once closed and opened: a number it saw or a row by its handle is refused
  // as it is placed. What its queries ask it may say, and the digits of a
  // formatNumber, a glyph's path or a chart's colour are no words.
  const placing = model.seen.length;
  await runner.ask("合计放出来");
  const [, number, row] = model.seen.slice(placing);
  assert.match(number!, /a panel is asked again without you, at the latest when its user closes it and opens it again, and this one would then be wrong: its words state 4 \(in “共 4 起”\), which its queries do not ask for: a number seen now, which goes stale when this panel is asked again\. If the words should follow the results, bind the value from a result\. If they record what was seen now, say it in your reply in the chat, which never changes\. Otherwise leave it out\. Do not add a condition the user did not ask for to make the number asked\./);
  assert.match(row!, /would then be wrong: a "selectFeatures" button names r3\/1/);
  assert.deepEqual(workspace.getState().panels.map(({ key, shows }) => [key, shows]), [["types", ["r3"]], ["total", ["r3"]]]);
  await runner.ask("合计换成所有案件");
  // A change keeping its words for a query that no longer asks them is refused.
  assert.match(model.seen.at(-1)!, /would then be wrong: its words state 2015 \(in “2015 年/);
  assert.equal(workspace.getState().panels.find((each) => each.key === "total")!.from, "turn-4");
});

test("what an answer keeps is only an earlier question's, named as that question: never a query the app ran opening a surface, nor a surface's own condition; what an earlier turn asked and a change still shows is said", async () => {
  type Room = { ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void };
  const COUNT = { statisticType: "count", outStatisticFieldName: "count" };
  const TYPES = { layer: "crimes", description: "各类型案件数", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [COUNT] };
  const ARRESTED = { ...TYPES, description: "有逮捕的各类型案件数", where: "Arrest = 'true'" };
  const arrestsOf = (where: string, description: string) => ({ layer: "crimes", description, where, outStatistics: [COUNT] });
  const types: SavedSurface = {
    key: "types", title: "案件类型", purpose: "各类型的案件数", mode: "live", data: [{ id: "d1", query: TYPES }],
    ui: "root = List(_template($/results/d1/rows, Text($count)))",
  };
  const arrests: SavedSurface = {
    key: "arrests", title: "逮捕状态", purpose: "有无逮捕的案件数",
    mode: "live", data: [{ id: "d1", query: arrestsOf("Arrest = 'true'", "有逮捕的案件数") }, { id: "d2", query: arrestsOf("Arrest = 'false'", "无逮捕的案件数") }],
    ui: "root = Column([List(_template($/results/d1/rows, Text($count))), List(_template($/results/d2/rows, Text($count)))])",
  };
  const change = (panel: string, args: object): ScriptStep => ({ calls: "send_ui", args: { change: { panel, ...args } } });
  const room = createWorkspace<Room>();
  const layout: LayoutNode = { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["types", "arrests"], share: 40 }] };
  const { runner, map } = setup([
    change("types", { data: [{ id: "r1", query: ARRESTED }] }),
    change("arrests", {
      data: [{ id: "r2", query: arrestsOf("Arrest = 'true' AND Primary_Ty = 'ROBBERY'", "有逮捕的抢劫") }, { id: "r3", query: arrestsOf("Arrest = 'false' AND Primary_Ty = 'ROBBERY'", "无逮捕的抢劫") }],
    }),
    { calls: "send_ui", args: { ui: "root = Column([Text($/results/r4/description), List(_template($/results/r4/rows, Text($count)))])", change: { panel: "types" } } },
    change("types", { data: [{ id: "r4", query: { ...ARRESTED, description: "2015 年有逮捕的各类型案件数", where: "Arrest = 'true' AND Year = 2015" } }] }),
    { calls: "setLayerFilter", args: { ref: "r2/1" } }, { says: "已筛选。" },
  ], CONNECTION, catalog, undefined, { workspace: room, saved: { surfaces: [types, arrests], layout } });
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 3 }]];
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(room.getState().panels.map(({ key, shows }) => ({ key, shows })), [{ key: "types", shows: ["r1"] }, { key: "arrests", shows: ["r2", "r3"] }]);
  const caveats = () => keptOf(runner.getState().entries.at(-1));

  // The condition is this turn's, though a surface's opening query had it: that was no question.
  await runner.ask("只看有逮捕的");
  assert.deepEqual(caveats(), undefined);
  // The arrest conditions are the surface's own, though the turn before asked one of them.
  await runner.ask("逮捕状态只算抢劫");
  assert.deepEqual(caveats(), undefined);
  // What the panel still shows was asked a turn ago, and is named as that question; so is what a change keeps of it.
  await runner.ask("换个样子");
  assert.deepEqual(caveats(), ["Kept from an earlier question: “ChicagoCr” where Arrest is “true”"]);
  await runner.ask("只看 2015 年");
  assert.deepEqual(caveats(), ["Kept from an earlier question: “ChicagoCr” where Arrest is “true”"]);
  // Named by handle, by an action, what the app showed is still kept: said as the app's, not as a question.
  await runner.ask("地图上只显示那些有逮捕的");
  assert.deepEqual(caveats(), ["Kept from what the app showed: “ChicagoCr” where Arrest is “true”"]);
});

test("a table panel placed to refresh on the view asks again when the view comes to rest, one query at a time; it marks the rows selected, whether by its query, a row or the map, and a table whose selected the model wrote is refused", async () => {
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const tableOf = (result: string, selected = ""): ScriptStep => ({
    calls: "send_ui",
    args: {
      ui: `root = Table(rows=$/results/${result}/rows, columns=[{key: "Primary_Ty", label: "类型"}], action=Event("zoomTo", {layer: "crimes", objectId: $objectId})${selected})`,
      place: { key: "in-view", title: "视图内的案件", watch: ["view"] },
    },
  });
  const { runner, map, model, surfaces } = setup([
    ROBBERIES,
    { calls: "queryFeatures", args: { layer: "crimes", description: "视图内的案件", spatial: { view: true } } },
    tableOf("r1"),
    tableOf("r2", ", selected=[0]"),
    tableOf("r2"),
  ], CONNECTION, catalog, undefined, { workspace });
  await runner.ask("视图里有哪些案件");
  // A result that did not run in the view would never change with it, which is refused with what to do.
  assert.match(model.seen[3]!, /place\.watch: r1 did not run inside the view/);
  // Which rows show as selected is the app's.
  assert.match(model.seen[4]!, /table "[^"]+" sets selected, which the app sets/);
  const [chat, panel] = surfaces;
  const table = (surface: HeadlessSurface) => surface.nodes().find((node) => node["type"] === "Table")!;
  const selected = (surface: HeadlessSurface) => table(surface)["selected"];
  assert.deepEqual(selected(panel!), [0, 1], "the query selected its rows, as anyone's selection is marked");

  // Selected on the map, or by a row: the panel marks it; the chat's answer never changes.
  map.click({ layerId: "crimes", objectId: 9 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(selected(panel!), [1]);
  assert.equal(selected(chat!), undefined);
  assert.equal(runner.getState().entries.at(-1)!.kind, "assistant", "the panel shows the choice; the chat is not told it");
  // A row of a panel that watches the view selects without moving it, or the panel would be asked again on its own zoom.
  await panel!.clickRow("root_rows", 0);
  const action = panel!.actions.at(-1)!;
  map.calls.length = 0;
  await runner.click(action.name, action.context, action.surfaceId);
  assert.deepEqual(selected(panel!), [0]);
  assert.deepEqual(map.calls.map((call) => call.method), ["select"]);
  // A pan from it selects and leaves the view as well.
  map.calls.length = 0;
  await runner.click("panTo", { layer: "crimes", objectId: 9 }, action.surfaceId);
  assert.deepEqual(selected(panel!), [1]);
  assert.deepEqual(map.calls.map((call) => call.method), ["select"]);
  await runner.click(action.name, action.context, action.surfaceId);

  // Two pans while the first is asked: two queries, the last view's rows, still marked.
  const queries = map.queries().length;
  map.rows = [[{ FID: 4, Primary_Ty: "THEFT" }]];
  map.moveView({ ...map.viewExtent(), xmin: -87.8 });
  while (map.queries().length === queries) await new Promise((resolve) => setTimeout(resolve, 0));
  map.moveView({ ...map.viewExtent(), xmin: -87.7 });
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  const spatial = map.queries().at(-1)!.spatial;
  assert.deepEqual([map.queries().length - queries, spatial && "extent" in spatial.source ? spatial.source.extent.xmin : undefined], [2, -87.7]);
  assert.deepEqual((table(panel!)["rows"] as { Primary_Ty: string }[]).map((row) => row.Primary_Ty), ["THEFT"]);
  assert.deepEqual(selected(panel!), [0], "feature 4 is still the one selected");
  assert.deepEqual(workspace.getState().panels[0]!.shows, ["r4"]);
  assert.equal((table(chat!)["rows"] as unknown[]).length, 2, "the chat's answer is what it was answered with");
});

test("a row's checkbox is the map's selection: checked while the row's feature is selected, whoever selected it; a click adds the feature or takes it out, with no model; one in the chat, outside a template over feature rows or given what the app sets is refused", async () => {
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const list = (check: string, place = true): ScriptStep => ({
    calls: "send_ui",
    args: {
      ui: `item = ListItem(leading=${check}, title=$Primary_Ty)\nroot = List(_template($/results/r1/rows, item))`,
      ...(place ? { place: { key: "robberies", title: "抢劫案" } } : {}),
    },
  });
  const { runner, map, model, session, surfaces } = setup([
    { calls: "queryFeatures", args: { ...(ROBBERIES as { readonly args: Record<string, unknown> }).args, select: "none" } },
    list("Check()", false),
    list("Check(selected=[0])"),
    list("Check()"),
  ], CONNECTION, catalog, undefined, { workspace });
  await runner.ask("2015 年的抢劫案");
  // An answer in the chat never changes, so it could not show a click.
  assert.match(model.seen[2]!, /Check\(\) shows the map's selection or its layers, which only a panel beside the map follows: give place \{key, title\}/);
  assert.match(model.seen[3]!, /a check sets selected, which the app sets/);
  assert.throws(() => answerSendUi(catalog, session).parse({ ui: "root = Column([Check()])" }, "check"), /is not in a template over a result's feature rows/);

  const panel = surfaces.at(-1)!;
  const checks = () => panel.nodes().filter((node) => node["type"] === "Check");
  const checked = () => checks().map((node, index) => ((node["selected"] as number[] | undefined) ?? []).includes(index));
  assert.deepEqual(checked(), [false, false], "the query left the selection as it was");
  // The chat draws the answer too, once the panel shows another: the selection is not followed there, so it has no box.
  const inChat = surfaces.slice(0, -1).flatMap((surface) => surface.nodes()).filter((node) => node["type"] === "Check");
  assert.deepEqual([inChat.length, inChat.some((node) => followsSelection(node["selected"])), checks().every((node) => followsSelection(node["selected"]))], [2, false, true]);
  // Selected on the map: the panel's box follows.
  map.click({ layerId: "crimes", objectId: 9 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(checked(), [false, true]);

  // A click adds its row's feature to the selection, with no model; on a checked box it takes it out.
  const calls = model.calls;
  const click = async (index: number) => {
    const node = checks()[index]!;
    await panel.clickCheck(String(node["componentId"]), String(node["dataPath"]));
    const action = panel.actions.at(-1)!;
    await runner.click(action.name, action.context, action.surfaceId);
    return [action.name, action.context];
  };
  assert.deepEqual(await click(0), ["selectFeatures", { how: "add", layer: "crimes", objectId: 4 }]);
  assert.deepEqual([checked(), session.selection()[0]!.objectIds], [[true, true], [9, 4]]);
  assert.deepEqual(await click(1), ["selectFeatures", { how: "remove", layer: "crimes", objectId: 9 }]);
  assert.deepEqual([checked(), session.selection()[0]!.objectIds], [[true, false], [4]]);
  assert.equal(model.calls, calls, "a click is not a turn");
  assert.equal(runner.getState().entries.at(-1)!.kind, "assistant", "the panel shows the click; the chat is not told it");
});

test("the map's layers are a source: a layer list's Check shows and hides its layer with no model, and follows whoever shows or hides one, and a row's zoom moves to its layer; one reading what the layers lack is refused; saved, it asks no query", async () => {
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const SCHOOLS: LayerInfo = { ...CRIMES, id: "schools", title: "Schools", group: "Places" };
  const ui = (title: string) => `item = ListItem(leading=Check(), title=${title}, subtitle=$group, trailing=zoom)`
    + `\nzoom = IconButton("locate", "Zoom to ${title}", Event("zoomTo", {layer: $layer}))\nroot = List(_template($/layers/rows, item))`;
  const listed = (title: string): ScriptStep => ({ calls: "send_ui", args: { ui: ui(title), place: { key: "layers", title: "图层" } } });
  const { runner, map, model, session, surfaces } = setup([listed("$name"), listed("$title")], CONNECTION, catalog, undefined, { workspace }, [CRIMES, SCHOOLS]);
  await runner.ask("列出图层");
  assert.match(model.seen.join("\n"), /reads "name" from each of the map's layers, which have: layer, title, group, shown, legend/);

  const panel = surfaces.at(-1)!;
  const checked = () => panel.nodes().filter((node) => node["type"] === "Check").map((node, index) => ((node["selected"] as number[] | undefined) ?? []).includes(index));
  const words = panel.nodes().filter((node) => node["type"] === "Heading" || node["type"] === "Text").map((node) => node["text"]);
  assert.deepEqual(words, ["ChicagoCr", "", "Schools", "Places"]);
  assert.deepEqual(checked(), [true, true]);
  // The chat draws the answer too, with the layers as they were, but its checks do not follow them, so they have no box.
  const chat = surfaces[0]!;
  assert.deepEqual(chat.nodes().filter((node) => node["type"] === "Heading").map((node) => node["text"]), ["ChicagoCr", "Schools"]);
  assert.equal(chat.nodes().filter((node) => node["type"] === "Check").some((node) => followsSelection(node["selected"])), false);

  // A click hides or shows its row's layer, with no model; whoever hides one, the list follows.
  const calls = model.calls;
  const click = async (index: number) => {
    const node = panel.nodes().filter((each) => each["type"] === "Check")[index]!;
    await panel.clickCheck(String(node["componentId"]), String(node["dataPath"]));
    const action = panel.actions.at(-1)!;
    await runner.click(action.name, action.context, action.surfaceId);
    return [action.name, action.context];
  };
  assert.deepEqual(await click(0), ["setLayerVisibility", { layers: ["crimes"], visible: false }]);
  assert.deepEqual([checked(), map.isVisible("crimes")], [[false, true], false]);
  await session.act("setLayerVisibility", { layers: ["schools"], visible: false });
  assert.deepEqual(checked(), [false, false]);
  assert.deepEqual(await click(1), ["setLayerVisibility", { layers: ["schools"], visible: true }]);
  assert.deepEqual(checked(), [false, true]);
  // Its zoom moves to the layer as the map draws it, selecting nothing.
  await panel.click("zoom", "/layers/rows/1");
  const zoom = panel.actions.at(-1)!;
  map.calls.length = 0;
  await runner.click(zoom.name, zoom.context, zoom.surfaceId);
  assert.deepEqual(map.calls.map((call) => [call.method, ...call.args]), [["goTo", "schools", { where: "1=1" }]]);
  assert.equal(model.calls, calls, "a click is not a turn");

  // Saved, it asks nothing: the layers are the map's, read as it opens. A surface binding neither data nor layers shows nothing.
  const saved = checkSavedSurface({ key: "layers", title: "图层", purpose: "显示或隐藏图层", mode: "live", data: [], ui: ui("$title") });
  assert.throws(() => checkSavedSurface({ ...saved, ui: 'root = Text("图层")' }), /a surface shows what it asks, or the map's layers/);
  const opened = setup([{ calls: "send_ui", args: { saved: "layers", say: "图层。" } }], CONNECTION, catalog, undefined,
    { workspace: createWorkspace(), saved: { surfaces: [saved] } }, [CRIMES, SCHOOLS]);
  opened.map.hidden.add("crimes");
  await opened.runner.ask("图层");
  const shown = opened.surfaces.at(-1)!.nodes().filter((node) => node["type"] === "Check").map((node, index) => ((node["selected"] as number[] | undefined) ?? []).includes(index));
  assert.deepEqual([shown, opened.map.queries().length], [[false, true], 0]);

  // Each layer's legend: a template over it, inside one over the layers, draws the map's symbols, asking nothing. A swatch only
  // binds a legend's symbol, and a Check has nothing to turn on there.
  const RED = "data:image/svg+xml;charset=utf-8,%3Csvg%3Ered%3C%2Fsvg%3E";
  const BLUE = "data:image/png;base64,Ymx1ZQ==";
  const legend = (label: string) => `entry = Row([Swatch($symbol), Text(${label})])\nlayer = Column([Heading($title), List(_template($legend, entry))])`
    + "\nroot = List(_template($/layers/rows, layer))";
  const place = { key: "legend", title: "图例" };
  const drawn = setup([
    { calls: "send_ui", args: { ui: legend("$name"), place } },
    { calls: "send_ui", args: { ui: `root = Swatch("${BLUE}")`, place } },
    { calls: "send_ui", args: { ui: "item = ListItem(leading=Swatch($group), title=$title)\nroot = List(_template($/layers/rows, item))", place } },
    { calls: "send_ui", args: { ui: legend("$label").replace("Text($label)", "Check(label=$label)"), place } },
    { calls: "send_ui", args: { ui: legend("$label"), place } },
  ], CONNECTION, catalog, undefined, { workspace: createWorkspace() }, [CRIMES, SCHOOLS]);
  drawn.map.legends.set("crimes", [{ label: "Robbery", symbol: RED }, { label: "Battery", symbol: BLUE }]);
  await drawn.runner.ask("图例");
  const refusals = drawn.model.seen.join("\n");
  assert.match(refusals, /reads "name" from each entry of a layer's legend, which has: label, symbol/);
  assert.match(refusals, /swatch "root" writes its symbol, which only the app gives/);
  assert.match(refusals, /swatch "\w+" binds something other than a symbol of a layer's legend/);
  assert.match(refusals, /check "\w+" is not in a template over a result's feature rows/);
  const legendPanel = drawn.surfaces.at(-1)!.nodes();
  assert.deepEqual(legendPanel.filter((node) => node["type"] === "Heading").map((node) => node["text"]), ["ChicagoCr", "Schools"]);
  assert.deepEqual(legendPanel.filter((node) => node["type"] === "Swatch").map((node) => node["symbol"]), [RED, BLUE]);
  assert.deepEqual(legendPanel.filter((node) => node["type"] === "Text").map((node) => node["text"]), ["Robbery", "Battery"]);
  assert.equal(drawn.map.queries().length, 0);
});

test("a panel of what is selected watches the selection: asked again whenever it changes, whoever changed it, its own Check too, narrowing it; its own zoom leaving it as it was; one showing a result not on it is refused; what shows its rows, whole or one by its place, says what they wait on", async () => {
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const detail = (result: string): ScriptStep => ({
    calls: "send_ui",
    args: {
      ui: `root = Column([t, h, d])\nt = Table(rows=$/results/${result}/rows, columns=[{key: "Primary_Ty", label: "类型"}], action=Event("zoomTo", {layer: "crimes", objectId: $objectId}))`
        + `\nh = Heading("第一件")\nd = Details([f])\nf = Field("类型", $/results/${result}/rows/0/Primary_Ty)`,
      place: { key: "picked", title: "选中的案件", watch: ["selection"] },
    },
  });
  const { runner, map, model, session, surfaces } = setup([
    { calls: "queryFeatures", args: { ...(ROBBERIES as { readonly args: Record<string, unknown> }).args, select: "none" } },
    { calls: "send_ui", args: { ui: "item = ListItem(leading=Check(), title=$Primary_Ty)\nroot = List(_template($/results/r1/rows, item))", place: { key: "robberies", title: "抢劫案" } } },
    { calls: "queryFeatures", args: { layer: "crimes", description: "选中的案件", selection: true } },
    detail("r1"),
    { calls: "send_ui", args: { ui: 'root = Text($/results/r2/total)', place: { key: "picked", title: "选中的案件" } } },
    detail("r2"),
    { calls: "send_ui", args: { ui: "item = ListItem(leading=Check(), title=$Primary_Ty)\nroot = List(_template($/results/r3/rows, item))", place: { key: "picked", title: "选中的案件", watch: ["selection"] } } },
  ], CONNECTION, catalog, undefined, { workspace });
  await runner.ask("2015 年的抢劫案");
  map.rows = [[], [{ FID: 4, Primary_Ty: "ROBBERY" }]];
  map.counts["FID IN (4)"] = 1;
  await runner.ask("选中的详情");
  assert.match(model.seen[4]!, /place\.watch: r1 did not run on the map's selection/);
  // Nor one on the selection that nothing asks again: it would stay as it was placed. In the chat, asked once is right.
  assert.match(model.seen[5]!, /place\.watch: r2 ran on the map's selection, but nothing asks again when the selection changes[^\n]*Give place\.watch \["selection"\], or a Run/);
  // Referenced for the app, it takes what it watches with it.
  const shown = runner.getState().entries.filter((entry) => entry.kind === "assistant").at(-1);
  assert.deepEqual(shown?.kind === "assistant" && shown.example && runner.startOf(shown.example)?.watch, ["selection"]);
  const picked = surfaces.at(-1)!;
  const rows = () => (picked.nodes().find((node) => node["type"] === "Table")!["rows"] as { objectId: number }[]).map((row) => row.objectId);
  // Where its rows would be the Host says what they wait on, and says nothing once they come: in place of the table, and
  // of the details of its first row, under their heading.
  const lines = () => picked.nodes().filter((node) => node["type"] === "NoRows").map((node) => node["line"]);
  assert.deepEqual([rows(), lines()], [[], ["Select features of “ChicagoCr”.", "Select features of “ChicagoCr”."]], "nothing is selected yet");
  assert.ok(picked.nodes().some((node) => node["type"] === "Heading" && node["text"] === "第一件"));

  // A row's Check in the other panel selects its feature: the panel of what is selected is asked again, with no model.
  // Drawn in order: the first answer in the chat, then in its panel.
  const list = surfaces[1]!;
  const calls = model.calls;
  const check = list.nodes().find((node) => node["type"] === "Check")!;
  await list.clickCheck(String(check["componentId"]), String(check["dataPath"]));
  const selecting = list.actions.at(-1)!;
  await runner.click(selecting.name, selecting.context, selecting.surfaceId);
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([rows(), map.queries().at(-1)!.where, lines()], [[4], "FID IN (4)", ["", ""]]);
  assert.deepEqual(workspace.getState().panels.find((panel) => panel.key === "picked")!.shows, ["r3"]);

  // Its own zoom moves the view and leaves the selection, or it would be asked again on it.
  await picked.clickRow("t_rows", 0);
  const zoom = picked.actions.at(-1)!;
  map.calls.length = 0;
  await runner.click(zoom.name, zoom.context, zoom.surfaceId);
  assert.deepEqual([map.calls.map((call) => call.method), session.selection().map((entry) => entry.objectIds)], [["goTo"], [[4]]]);
  assert.equal(model.calls, calls, "no click is a turn");

  // What selects may sit in it too: its own Check, unticked, takes the feature out of the selection, and the panel narrows with it.
  await runner.ask("在这里取消勾选");
  const own = surfaces.at(-1)!;
  const boxes = () => own.nodes().filter((node) => node["type"] === "Check");
  assert.deepEqual(boxes().map((node) => node["selected"]), [[0]]);
  map.rows = [[]];
  await own.clickCheck(String(boxes()[0]!["componentId"]), String(boxes()[0]!["dataPath"]));
  const unselect = own.actions.at(-1)!;
  await runner.click(unselect.name, unselect.context, unselect.surfaceId);
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([unselect.context, session.selection(), boxes().length], [{ how: "remove", layer: "crimes", objectId: 4 }, [], 0]);
});

test("a filter control chooses which group of a breakdown the map draws, by what the app gives it, and in a panel marks the group the filter is set to or all, whoever set it", async () => {
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const filterOf = (result: string, extra = "", watch?: readonly string[]): ScriptStep => ({
    calls: "send_ui",
    args: {
      ui: `root = Filter(options=$/results/${result}/rows, key="Primary_Ty", ${result === "r2" ? 'detail="count", ' : ""}all="全部类型"${extra})`,
      place: { key: "types", title: "案件类型", ...(watch ? { watch } : {}) },
    },
  });
  const { runner, map, model, surfaces } = setup([
    ROBBERIES,
    { calls: "queryFeatures", args: { layer: "crimes", description: "各类型案件数", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } },
    filterOf("r1"),
    filterOf("r2", ', choose=Event("ask", {text: "x"})'),
    filterOf("r2", "", ["layerFilter"]),
    filterOf("r2"),
  ], CONNECTION, catalog, undefined, { workspace });
  map.rows = [[{ FID: 1, Primary_Ty: "ROBBERY" }], [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "THEFT", count: 5 }]];
  await runner.ask("按类型看");
  // Each refused with what to do: options of features, a click the model wrote, a panel its own click would ask again.
  assert.match(model.seen[3]!, /filter "root" binds options that are not the rows of a breakdown/);
  assert.match(model.seen[4]!, /a filter sets choose, which the app sets/);
  assert.match(model.seen[5]!, /place\.watch: the surface sets a layer's filter/);
  const [chat, panel] = surfaces;
  const state = (surface: HeadlessSurface) => {
    const node = surface.nodes().find((each) => each["type"] === "Filter")!;
    return { selected: node["selected"], unfiltered: node["unfiltered"] };
  };
  assert.deepEqual(state(panel!), { selected: [], unfiltered: true });

  // A group chosen in the panel: the filter is set with no model, the group marked, nothing said in the chat.
  const calls = model.calls;
  const click = async () => {
    const action = panel!.actions.at(-1)!;
    await runner.click(action.name, action.context, action.surfaceId);
  };
  await panel!.clickRow("root", 1, "options", "choose");
  await click();
  assert.equal(model.calls, calls);
  assert.deepEqual(map.filterOf("crimes"), { where: "Primary_Ty = 'THEFT'" });
  assert.deepEqual(state(panel!), { selected: [1], unfiltered: false });
  assert.deepEqual(state(chat!), { selected: undefined, unfiltered: undefined }, "the chat's answer never changes");
  assert.equal(runner.getState().entries.at(-1)!.kind, "assistant", "the panel shows the choice; the chat is not told it");

  // Set elsewhere to something that is no group: neither a group nor all. Then all, from the panel.
  await runner.click("setLayerFilter", { layer: "crimes", where: "Year = 2015" });
  assert.deepEqual(state(panel!), { selected: [], unfiltered: false });
  await panel!.clickAll("root");
  await click();
  assert.equal(map.filterOf("crimes"), null);
  assert.deepEqual(state(panel!), { selected: [], unfiltered: true });
});

test("a panel may let its user set what it is asked with: an AttributeInput a value of a field, picked from those the Host offers or typed, a Draw a shape drawn on the map, each asking the queries following it again as it is set, or all at Run, with what is set, with no model, saying what it was, starting at a query's initial; one in the chat, given what the app sets, or missing a part is refused; saved, it keeps the inputs and opens with none set", async () => {
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const place = { key: "by-type", title: "按类型" };
  const FOLLOWING = { layer: "crimes", description: "所选类型的案件", inputs: { type: { field: "Primary_Ty", operator: "is" } }, zoom: false, select: "none" };
  const PICK = 'AttributeInput(name="type", label="类型", none="全部类型")';
  const ui = (pick = PICK, list = "r2", run = 'Run(label="查询")') =>
    `pick = ${pick}\ngo = ${run}\nrow = Text($Primary_Ty)\nroot = Column([pick, go, List(_template($/results/${list}/rows, row))])`;
  const asking: ScriptStep[] = [ROBBERIES, { calls: "queryFeatures", args: FOLLOWING }];
  const OPTIONS = [{ Primary_Ty: "THEFT", count: 5 }, { Primary_Ty: "ROBBERY", count: 2 }];
  const answered = async (sends: readonly ScriptStep[]) => {
    const run = setup([...asking, ...sends], CONNECTION, catalog, undefined, { workspace });
    run.map.rows = [run.map.rows[0]!, [{ FID: 4, Primary_Ty: "ROBBERY" }, { FID: 7, Primary_Ty: "THEFT" }], OPTIONS];
    await run.runner.ask("选一类案件看看");
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    return run;
  };
  // Refused, each with what to do: the wrong control, a control for a name nothing follows and a name followed with none,
  // a Run drawn as an icon not the app's, a value the model wrote, and one in the chat.
  const refusals = [
    await answered([
      { calls: "send_ui", args: { ui: ui('Draw(name="type", none="未画")'), place } },
      { calls: "send_ui", args: { ui: ui(PICK.replace('name="type"', 'name="kind"')), place } },
      { calls: "send_ui", args: { ui: ui(PICK, "r2", 'Run(label="查询", icon="rocket")'), place } },
    ]),
    await answered([
      { calls: "send_ui", args: { ui: ui(PICK, "r1"), place } },
      { calls: "send_ui", args: { ui: ui(PICK.replace(")", ', value="THEFT")')), place } },
      { calls: "send_ui", args: { ui: ui() } },
    ]),
  ].map((run) => run.model.seen.join("\n")).join("\n");
  assert.match(refusals, /inputs\.type is a value of Primary_Ty a panel's user picks \(AttributeInput\(name="type"\)\); none is set now/);
  assert.match(refusals, /inputs\.type is a value of Primary_Ty, is, set with AttributeInput, not Draw/);
  assert.match(refusals, /the queries follow inputs\.type, but nothing sets it: add AttributeInput\(name="type"/);
  assert.match(refusals, /AttributeInput "pick" sets inputs\.kind, which no result the surface shows follows/);
  assert.match(refusals, /AttributeInput "pick" sets inputs\.type, which no result the surface shows follows/);
  assert.match(refusals, /rocket[^\n]*search[^\n]*filter/);
  assert.match(refusals, /the surface sets AttributeInput's value, which the app sets/);
  assert.match(refusals, /AttributeInput, Draw and Run ask the surface again with what the user sets or draws, which only a panel beside the map does: give place/);

  const { runner, map, model, surfaces, session } = await answered([{ calls: "send_ui", args: { ui: ui(), place } }]);
  const [chat, panel] = surfaces;
  const texts = (surface: HeadlessSurface) => surface.nodes().filter((node) => node["type"] === "Text").map((node) => node["text"]);
  const run = (surface: HeadlessSurface) => surface.nodes().find((node) => node["type"] === "Run")!["run"];
  const input = (surface: HeadlessSurface) => surface.nodes().find((node) => node["type"] === "AttributeInput")!;
  assert.deepEqual(texts(panel!), ["ROBBERY", "THEFT"]);
  assert.equal(run(chat!), undefined, "the chat's answer never changes, so its Run sends nothing and draws nothing");
  assert.equal(input(chat!)["kind"], undefined, "nor does it keep a value");
  assert.notEqual(run(panel!), undefined);
  // The values to pick are the Host's, its field's in the query's scope, each with how many hold it, in order of their words.
  assert.deepEqual([input(panel!)["kind"], input(panel!)["options"]], ["pick", [{ value: "ROBBERY", label: "ROBBERY", count: 2 }, { value: "THEFT", label: "THEFT", count: 5 }]]);
  assert.deepEqual(map.queries().at(-1)!.groupByFieldsForStatistics, ["Primary_Ty"]);
  const note = () => workspace.getState().panels[0]!.note ?? "";
  assert.equal(note(), "", "nothing set, nothing said");

  // A pick alone asks nothing; Run asks the queries following it with what is set, with no model, and says what it was.
  const calls = model.calls;
  const asked = map.queries().length;
  await panel!.choose("pick", "THEFT");
  assert.equal(map.queries().length, asked, "a pick alone changes nothing drawn");
  const press = async () => {
    await panel!.pressRun("go");
    const action = panel!.actions.at(-1)!;
    await runner.click(action.name, action.context, action.surfaceId);
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    return [action.name, action.context];
  };
  map.rows = [[{ FID: 7, Primary_Ty: "THEFT" }], OPTIONS];
  assert.deepEqual(await press(), ["run", { type: "THEFT" }]);
  assert.equal(map.queries().filter((query) => query.groupByFieldsForStatistics === undefined).at(-1)!.where, "Primary_Ty = 'THEFT'");
  assert.deepEqual([texts(panel!), texts(chat!)], [["THEFT"], ["ROBBERY", "THEFT"]]);
  assert.deepEqual([workspace.getState().panels[0]!.shows, note()], [["r3"], "Primary_Ty is “THEFT”"]);
  await panel!.choose("pick", "");
  map.rows = [[{ FID: 4, Primary_Ty: "ROBBERY" }, { FID: 7, Primary_Ty: "THEFT" }], OPTIONS];
  await press();
  assert.deepEqual([map.queries().filter((query) => query.groupByFieldsForStatistics === undefined).at(-1)!.where, note()], ["1=1", ""]);
  assert.equal(model.calls, calls, "a press is not a turn");
  // What Run asks again, as the Host's trial of a surface does: the results following an input it sets, and only those.
  assert.deepEqual(["r1", "r2"].map((id) => asksWith(session.results.get(id), new Map([["type", { values: ["THEFT"] }]]))), [false, true]);
  assert.equal(asksWith(session.results.get("r2"), new Map([["other", null]])), false, "an input it does not follow asks it nothing");

  // Saved, it keeps the inputs as the query named them, and opens with none set.
  const saved = checkSavedSurface({
    key: "by-type", title: "按类型", purpose: "选一类案件来看", mode: "live",
    data: [{ id: "d1", query: { layer: "crimes", description: "所选类型的案件", inputs: { type: { field: "Primary_Ty", operator: "is" } } } }],
    ui: ui(PICK, "d1"),
  });
  const opened = setup([{ calls: "send_ui", args: { saved: "by-type", say: "按类型。" } }], CONNECTION, catalog, undefined,
    { workspace: createWorkspace(), saved: { surfaces: [saved] } });
  opened.map.rows = [[{ FID: 4, Primary_Ty: "ROBBERY" }], OPTIONS];
  await opened.runner.ask("按类型");
  const reopened = opened.surfaces.at(-1)!;
  assert.deepEqual([opened.map.queries()[0]!.where, texts(reopened)], ["1=1", ["ROBBERY"]], "opened with none set");
  await reopened.choose("pick", "ROBBERY");
  await reopened.pressRun("go");
  const action = reopened.actions.at(-1)!;
  await opened.runner.click(action.name, action.context, action.surfaceId);
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(opened.map.queries().filter((query) => query.groupByFieldsForStatistics === undefined).at(-1)!.where, "Primary_Ty = 'ROBBERY'");
  opened.map.rows = [[{ FID: 4, Primary_Ty: "ROBBERY" }]];
  const drawn = await openSurface(saved, { session: opened.session, sendUi: answerSendUi(catalog, opened.session), surfaceId: "again" });
  const again = captureSavedSurface(drawn, { key: saved.key, title: saved.title, purpose: saved.purpose }, opened.session);
  assert.deepEqual("saved" in again && again.saved.data, saved.data);

  // With no Run, each input asks as it is set: a value picked sends what Run would, with no model. A query's initial starts
  // it, picked and said; a Draw asks once its shape is drawn or cleared.
  const atOnceWorkspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const atOnce = setup([
    ROBBERIES,
    { calls: "queryFeatures", args: { ...FOLLOWING, inputs: { type: { field: "Primary_Ty", operator: "is", initial: "THEFT" } } } },
    { calls: "queryFeatures", args: { layer: "crimes", description: "范围内的案件", inputs: { area: { spatial: { drawn: true } } }, zoom: false, select: "none" } },
    { calls: "send_ui", args: { ui: ui(PICK, "r2", 'Draw(name="area", none="未画范围")').replace("row = ", "rest = List(_template($/results/r3/rows, row))\nrow = ").replace(/\]\)$/, ", rest])"), place } },
  ], CONNECTION, catalog, undefined, { workspace: atOnceWorkspace });
  atOnce.map.rows = [atOnce.map.rows[0]!, [{ Primary_Ty: "THEFT", count: 5 }], [{ FID: 7, Primary_Ty: "THEFT" }], [{ FID: 4, Primary_Ty: "ROBBERY" }, { FID: 7, Primary_Ty: "THEFT" }], OPTIONS];
  await atOnce.runner.ask("选一类案件看看");
  const settled = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
  await settled();
  const atOncePanel = atOnce.surfaces.at(-1)!;
  const atOnceNote = () => atOnceWorkspace.getState().panels[0]!.note ?? "";
  assert.deepEqual([input(atOncePanel)["value"], input(atOncePanel)["atOnce"], texts(atOncePanel).slice(0, 1), atOnceNote()], ["THEFT", true, ["THEFT"], "Primary_Ty is “THEFT”"]);
  const asks = async (pressing: () => Promise<void>) => {
    await pressing();
    const action = atOncePanel.actions.at(-1)!;
    await atOnce.runner.click(action.name, action.context, action.surfaceId);
    await settled();
    return [action.name, action.context];
  };
  await atOncePanel.choose("pick", "ROBBERY");
  atOnce.map.rows = [[{ FID: 4, Primary_Ty: "ROBBERY" }], OPTIONS];
  assert.deepEqual(await asks(() => atOncePanel.pressRun("pick")), ["run", { type: "ROBBERY" }], "itself alone: the drawn one's query is left as it is");
  assert.deepEqual([atOnce.map.queries().filter((query) => query.groupByFieldsForStatistics === undefined).at(-1)!.where, atOnceNote()], ["Primary_Ty = 'ROBBERY'", "Primary_Ty is “ROBBERY”"]);
  atOnce.map.rows = [[{ FID: 7, Primary_Ty: "THEFT" }], OPTIONS];
  await asks(() => atOncePanel.pressDraw("go", "rectangle"));
  assert.deepEqual(atOnce.map.queries().filter((query) => query.groupByFieldsForStatistics === undefined).at(-1)!.spatial, { source: { drawn: DRAWN_RECTANGLE }, relation: "intersects" }, "drawn, asked at once");
  assert.equal(atOnceNote(), "Drawn: rectangle about 9.8 km across; Primary_Ty is “ROBBERY”");
  atOnce.map.rows = [[{ FID: 4, Primary_Ty: "ROBBERY" }, { FID: 7, Primary_Ty: "THEFT" }], OPTIONS];
  await asks(() => atOncePanel.pressDraw("go", ""));
  assert.deepEqual([atOnce.map.queries().filter((query) => query.groupByFieldsForStatistics === undefined).at(-1)!.spatial, atOnceNote()], [undefined, "Primary_Ty is “ROBBERY”"], "cleared, asked without it");

  // A shape the user draws: Draw lets them draw it on the map, with no model, and Run asks within it, as far from it as the
  // query names or the user sets; Clear lets it go.
  // Refused: a Draw for a name nothing follows, a name followed with no Draw, queries following one name at different distances.
  const drawnWithin = (distance: number, units: string) => ({ area: { spatial: { drawn: true, distance, units } } });
  const areaUi = (list: string, draw = 'area = Draw(name="area", label="范围", tools=["rectangle", "point"], none="未画范围")') =>
    `${draw}\ngo = Run(label="查询")\nrow = Text($Primary_Ty)\nroot = Column([area, go, List(_template($/results/${list}/rows, row))])`;
  const areaWorkspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const area = setup([
    ROBBERIES,
    { calls: "queryFeatures", args: { layer: "crimes", description: "范围内的案件", inputs: drawnWithin(1, "kilometers"), zoom: false, select: "none" } },
    { calls: "send_ui", args: { ui: areaUi("r1"), place: { key: "area", title: "范围" } } },
    { calls: "send_ui", args: { ui: areaUi("r2", 'area = Text("画一个范围")'), place: { key: "area", title: "范围" } } },
    { calls: "queryFeatures", args: { layer: "crimes", description: "范围附近的案件", inputs: drawnWithin(2, "miles"), zoom: false, select: "none" } },
    { calls: "send_ui", args: { ui: areaUi("r2").replace(/\]\)$/, ", List(_template($/results/r3/rows, row))])"), place: { key: "area", title: "范围" } } },
    { calls: "send_ui", args: { ui: areaUi("r2"), place: { key: "area", title: "范围" } } },
  ], CONNECTION, catalog, undefined, { workspace: areaWorkspace });
  area.map.rows = [area.map.rows[0]!, [{ FID: 4, Primary_Ty: "ROBBERY" }, { FID: 7, Primary_Ty: "THEFT" }]];
  await area.runner.ask("让我在地图上画个范围");
  const areaSeen = area.model.seen.join("\n");
  assert.match(areaSeen, /Draw "area" sets inputs\.area, which no result the surface shows follows/);
  assert.match(areaSeen, /the queries follow inputs\.area, but nothing sets it: add Draw\(name="area"/);
  assert.match(areaSeen, /inputs\.area is a shape drawn, within 1 kilometers in one query and a shape drawn, within 2 miles in r3: one input is set one way/);
  const areaPanel = area.surfaces.at(-1)!;
  const drawNode = () => areaPanel.nodes().find((node) => node["type"] === "Draw")!;
  const areaNote = () => areaWorkspace.getState().panels[0]!.note ?? "";
  assert.deepEqual([drawNode()["drawn"], drawNode()["none"], drawNode()["distance"], drawNode()["units"], areaNote()], ["", "未画范围", "1", "kilometers", ""]);
  assert.equal(area.surfaces[0]!.nodes().find((node) => node["type"] === "Draw")!["draw"], undefined, "the chat's answer draws nothing");
  const areaCalls = area.model.calls;
  const areaAsked = area.map.queries().length;
  const pressArea = async (pressing: () => Promise<void>) => {
    await pressing();
    const action = areaPanel.actions.at(-1)!;
    await area.runner.click(action.name, action.context, action.surfaceId);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return [action.name, action.context];
  };
  assert.deepEqual(await pressArea(() => areaPanel.pressDraw("area", "rectangle")), ["draw", { name: "area", tool: "rectangle" }]);
  assert.deepEqual([area.map.calls.filter((call) => call.method === "draw").at(-1)!.args, drawNode()["drawn"]], [["area#area", "rectangle"], "Rectangle about 9.8 km across"]);
  assert.equal(area.map.queries().length, areaAsked, "a shape alone asks nothing");
  area.map.rows = [[{ FID: 7, Primary_Ty: "THEFT" }]];
  assert.deepEqual(await pressArea(() => areaPanel.pressRun("go")), ["run", { area: "1" }]);
  assert.deepEqual(area.map.queries().at(-1)!.spatial, { source: { drawn: DRAWN_RECTANGLE }, relation: "intersects", distance: { value: 1, units: "kilometers" } });
  assert.deepEqual([texts(areaPanel), areaNote()], [["THEFT"], "Drawn: rectangle about 9.8 km across, within 1 kilometers"]);
  await areaPanel.choose("area", "2.5", "distance");
  assert.equal(area.map.queries().length, areaAsked + 1, "a distance alone asks nothing");
  await pressArea(() => areaPanel.pressRun("go"));
  assert.deepEqual([area.map.queries().at(-1)!.spatial?.distance, areaNote()], [{ value: 2.5, units: "kilometers" }, "Drawn: rectangle about 9.8 km across, within 2.5 kilometers"]);
  await pressArea(() => areaPanel.pressDraw("area", ""));
  assert.deepEqual([area.map.drawnShapes.size, drawNode()["drawn"]], [0, ""], "cleared: no longer drawn on the map");
  area.map.rows = [[{ FID: 4, Primary_Ty: "ROBBERY" }, { FID: 7, Primary_Ty: "THEFT" }]];
  await pressArea(() => areaPanel.pressRun("go"));
  assert.deepEqual([area.map.queries().at(-1)!.spatial, areaNote()], [undefined, ""]);
  assert.equal(area.model.calls, areaCalls, "neither a drawing nor a press is a turn");

  // A text the user types: Run, or Enter in the box, asks the queries matching it, with no model; as typing pauses, the box is
  // given the field's values for it. Refused: two controls for one name.
  const searchUi = (list: string, box = 'name = AttributeInput(name="place", label="地点", none="全部地点")') =>
    `${box}\ngo = Run(label="查询")\nrow = Text($Primary_Ty)\nroot = Column([name, go, List(_template($/results/${list}/rows, row))])`;
  const typedIn = { place: { field: "Location_D", operator: "contains" } };
  const searchWorkspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const search = setup([
    ROBBERIES,
    { calls: "queryFeatures", args: { layer: "crimes", description: "地点含所输文字的案件", inputs: typedIn, zoom: false, select: "none" } },
    { calls: "send_ui", args: { ui: searchUi("r2", 'name = Row([AttributeInput(name="place", none="a"), AttributeInput(name="place", none="b")])'), place: { key: "search", title: "地点" } } },
    { calls: "send_ui", args: { ui: searchUi("r2"), place: { key: "search", title: "地点" } } },
  ], CONNECTION, catalog, undefined, { workspace: searchWorkspace });
  search.map.rows = [search.map.rows[0]!, [{ FID: 4, Primary_Ty: "ROBBERY" }, { FID: 7, Primary_Ty: "THEFT" }]];
  await search.runner.ask("让我输入地点来查");
  assert.match(search.model.seen.join("\n"), /more than one control sets inputs\.place: one input, one control/);
  const searchPanel = search.surfaces.at(-1)!;
  const searchNote = () => searchWorkspace.getState().panels[0]!.note ?? "";
  const box = () => searchPanel.nodes().find((node) => node["type"] === "AttributeInput")!;
  assert.deepEqual([box()["kind"], box()["value"], searchNote()], ["text", "", ""]);
  assert.deepEqual(["value", "suggestions", "suggest"].map((name) => search.surfaces[0]!.nodes().find((node) => node["type"] === "AttributeInput")![name]),
    [undefined, undefined, undefined], "the chat's answer keeps no text, nor suggests any");
  const searchCalls = search.model.calls;
  const searchAsked = search.map.queries().length;
  await searchPanel.choose("name", "street");
  assert.equal(search.map.queries().length, searchAsked, "a text alone asks nothing");
  const pressSearch = async (componentId: string, property?: "run" | "suggest") => {
    await searchPanel.pressRun(componentId, property);
    const action = searchPanel.actions.at(-1)!;
    await search.runner.click(action.name, action.context, action.surfaceId);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return [action.name, action.context];
  };
  assert.deepEqual(box()["suggestions"], []);
  search.map.rows = [[{ Location_D: "STREET", count: 5 }, { Location_D: "PARKING LOT/GARAGE(NON.RESID.)", count: 1 }]];
  assert.deepEqual(await pressSearch("name", "suggest"), ["suggest", { name: "place", typed: "street" }]);
  assert.deepEqual([box()["suggestions"], search.map.queries().at(-1)!.where, search.map.queries().at(-1)!.groupByFieldsForStatistics],
    [["STREET", "PARKING LOT/GARAGE(NON.RESID.)"], "UPPER(Location_D) LIKE '%STREET%'", ["Location_D"]]);
  assert.equal(searchNote(), "", "suggesting asks nothing the panel shows");
  search.map.rows = [[{ FID: 7, Primary_Ty: "THEFT" }]];
  assert.deepEqual(await pressSearch("name"), ["run", { place: "street" }], "Enter in the box is a press of Run");
  assert.equal(search.map.queries().at(-1)!.where, "UPPER(Location_D) LIKE '%STREET%'");
  assert.deepEqual([texts(searchPanel), searchNote()], [["THEFT"], "Location description holds “street”"]);
  await searchPanel.choose("name", "  ");
  search.map.rows = [[{ FID: 4, Primary_Ty: "ROBBERY" }, { FID: 7, Primary_Ty: "THEFT" }]];
  await pressSearch("go");
  assert.deepEqual([search.map.queries().at(-1)!.where, searchNote()], ["1=1", ""]);
  assert.equal(search.model.calls, searchCalls, "neither typing nor a press is a turn");

  // The view and the selection as they are at Run: Run alone asks again, with no model, what took them, once either has
  // changed, and until then the panel says it has. Refused: a Run with nothing to ask again.
  const takenUi = (...lists: string[]) => `go = Run(label="查询")\nrow = Text($Primary_Ty)\n`
    + `root = Column([go, ${lists.map((list) => `List(_template($/results/${list}/rows, row))`).join(", ")}])`;
  const takenWorkspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const taken = setup([
    ROBBERIES,
    { calls: "queryFeatures", args: { layer: "crimes", description: "视图内的案件", spatial: { view: true }, zoom: false, select: "none" } },
    { calls: "queryFeatures", args: { layer: "crimes", description: "选中的案件", selection: true } },
    { calls: "send_ui", args: { ui: takenUi("r1"), place: { key: "taken", title: "视图内" } } },
    { calls: "send_ui", args: { ui: takenUi("r2", "r3"), place: { key: "taken", title: "视图内" } } },
  ], CONNECTION, catalog, undefined, { workspace: takenWorkspace });
  taken.map.rows = [taken.map.rows[0]!, [{ FID: 4, Primary_Ty: "ROBBERY" }], []];
  await taken.runner.ask("等我移好地图再查");
  assert.match(taken.model.seen.join("\n"), /Run has nothing set or drawn to ask with, nor a query within the view or on the selection to ask again/);
  const takenPanel = taken.surfaces.at(-1)!;
  const takenNote = () => takenWorkspace.getState().panels[0]!.note ?? "";
  const pressTaken = async () => {
    await takenPanel.pressRun("go");
    const action = takenPanel.actions.at(-1)!;
    await taken.runner.click(action.name, action.context, action.surfaceId);
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    return [action.name, action.context];
  };
  const takenCalls = taken.model.calls;
  const takenAsked = taken.map.queries().length;
  assert.deepEqual([await pressTaken(), taken.map.queries().length, takenNote()], [["run", {}], takenAsked, ""], "nothing has changed: nothing asked");
  // Given less room, as when panels are set out beside the map, its center and height kept: no one moved it, so it is asked again.
  const room = taken.map.viewExtent();
  taken.map.rows = [[{ FID: 4, Primary_Ty: "ROBBERY" }]];
  taken.map.moveView({ ...room, xmin: room.xmin + 0.05, xmax: room.xmax - 0.05 });
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([taken.map.queries().length - takenAsked, takenWorkspace.getState().panels[0]!.shows, takenNote()], [1, ["r4", "r3"], ""], "resized, not moved");
  // Given room both ways at once, as when a dock is set beside it and a panel taken from under it, it is still only
  // resized; zoomed, its center and shape kept and its size not, it has moved, as when panned.
  const [cx, cy, w, h] = [(room.xmin + room.xmax) / 2, (room.ymin + room.ymax) / 2, room.xmax - room.xmin, room.ymax - room.ymin];
  const around = (width: number, height: number) => ({ ...room, xmin: cx - width / 2, xmax: cx + width / 2, ymin: cy - height / 2, ymax: cy + height / 2 });
  assert.deepEqual([movedFrom(room, around(w * 0.8, h * 1.3)), movedFrom(room, around(w * 0.5, h * 0.5)), movedFrom(room, { ...room, xmin: room.xmin + 0.1, xmax: room.xmax + 0.1 })],
    [false, true, true], "resized both ways, zoomed, panned");
  taken.map.moveView({ ...taken.map.viewExtent(), xmin: -87.7 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([taken.map.queries().length - takenAsked, takenNote()], [1, "The view has moved since: Run asks within it"], "not followed");
  taken.map.rows = [[{ FID: 7, Primary_Ty: "THEFT" }]];
  await pressTaken();
  const takenSpatial = taken.map.queries().at(-1)!.spatial;
  assert.deepEqual([taken.map.queries().length - takenAsked, takenSpatial && "extent" in takenSpatial.source ? takenSpatial.source.extent.xmin : undefined], [2, -87.7]);
  assert.deepEqual([texts(takenPanel), takenWorkspace.getState().panels[0]!.shows, takenNote()], [["THEFT"], ["r5", "r3"], ""]);
  taken.map.click({ layerId: "crimes", objectId: 9 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(takenNote(), "The selection has changed since: Run asks on it");
  taken.map.rows = [[{ FID: 9, Primary_Ty: "BATTERY", count: 1 }]];
  await pressTaken();
  assert.deepEqual([texts(takenPanel), takenWorkspace.getState().panels[0]!.shows, takenNote()], [["THEFT", "BATTERY"], ["r5", "r6"], ""]);
  assert.equal(taken.model.calls, takenCalls, "a press is not a turn");
});

test("a surface is made by the surface agent in one call, its queries asked with its surface, from how it is made, never what it showed, and nothing true only that day; a query comparing a value the layer lacks is refused before it is asked, with the values it has; the app opens its layout's surfaces made again, with no model, leaving out one that no longer holds and telling the turn", async () => {
  type Room = { ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void };
  const surface = (key: string, title: string, ui: string, ...queries: object[]): ScriptStep => ({
    calls: "send_ui", args: { data: queries.map((query) => ({ query })), ui, key, title, purpose: `${title}，按类型` },
  });
  const purposed = (step: ScriptStep, purpose: string): ScriptStep => "args" in step ? { ...step, args: { ...step.args as object, purpose } } : step;
  // A number the question asked, said in its description, is not one the answer saw.
  const BY_TYPE = { layer: "crimes", description: "前 10 种案件类型的案件数", where: "Year BETWEEN 2015 AND 2016", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] };
  const map = createFakeMap();
  map.rows = [[{ FID: 4, Date: JUNE_6_2015, Primary_Ty: "ROBBERY", count: null }]];
  // A field's values are read once a session.
  map.values = { Primary_Ty: [{ Primary_Ty: "ROBBERY", count: 59 }] };
  const LIST = "row = Text($Primary_Ty)\nroot = List(_template($/results/d1/rows, row))";
  const PICKED = { layer: "crimes", description: "选中的案件", selection: true };
  const model = new ScriptedModel([
    // Its purpose describes it as made, so it may state its limit, but not a number seen.
    purposed(surface("robberies", "抢劫案", 'first = Button(Text("第一起"), action=Event("zoomTo", {layer: "crimes", objectId: 4}))\nrow = Text($Primary_Ty)\nroot = Column([Text("共 2 起，最多 10 起"), first, List(_template($/results/d1/rows, row))])',
      { ...(ROBBERIES as { readonly args: object }).args, num: 10 }), "抢劫案，最多 10 起，共 3 起"),
    // A day written in any form: a date literal was caught, '6/1/2015' was not.
    surface("recent", "六月以来", LIST, { layer: "crimes", description: "六月以来", where: "Date >= '6/1/2015'" }),
    // Data numbered out of order: the ui binds by position, so an id other than its own is refused.
    { calls: "send_ui", args: { data: [{ id: "d2", query: BY_TYPE }], ui: LIST, key: "types", title: "类型", purpose: "类型" } },
    // Found live: none, one, an asked year shortened ("2015–16"), and a chart's expressions and formats were refused as
    // numbers seen; they are not.
    purposed(surface("types", "前 10 种案件类型", 'pick = Button(Text("筛选"), action=Event("setLayerFilter", {ref: $ref}))\nrow = Row([Text($Primary_Ty), pick])\n'
      + 'chart = VegaChart({mark: "bar", data: {values: $/results/d1/rows}, transform: [{joinaggregate: [{op: "sum", field: "count", as: "total"}]}, {calculate: "datum.count * 100 / datum.total", as: "share"}],'
      + ' encoding: {x: {field: "Primary_Ty", type: "nominal", axis: {labelExpr: "slice(datum.label, 0, 12)"}}, y: {field: "share", type: "quantitative", axis: {format: ".2f"}}}})\n'
      + 'root = Column([Text("2015–16 年，0 起的类型不列，每类至少 1 起"), List(_template($/results/d1/rows, row)), chart])', { ...BY_TYPE, num: 15 }), "案件数最多的 15 种类型"),
    // Advised once that it holds one group, it is kept as sent with a sentence.
    { says: "这两年只有一种类型，照原样保留。" },
    // Another run: a value guessed in a where clause.
    surface("lower", "抢劫案", LIST, { ...BY_TYPE, description: "抢劫案", where: "Primary_Ty = 'robbery'" }),
    { says: "做不了。" },
    // Another: what the user selects, which follows the selection.
    { calls: "send_ui", args: { data: [{ query: PICKED }], ui: LIST, key: "picked", title: "选中的案件", purpose: "选中的案件", watch: ["selection"] } },
  ]);
  const charted = answerCatalog(["chart"]);
  const surfaceAgent = createSurfaceAgent({ catalog: charted, session: createMapSession(map, { still: true }), intent: "芝加哥案件", model });
  const outcome = await surfaceAgent.generate({ instructions: "各类型案件数，可筛选", schema: "", mapState: "", surfaceId: "w", have: [] });

  // The map is the app's users': not filtered, zoomed or moved, and no place is found.
  assert.equal(model.boundTools.some((name) => ["setLayerFilter", "clearLayerFilter", "zoomTo", "setLayerVisibility", "findPlace"].includes(name)), false);
  assert.equal(map.calls.some((call) => call.method === "goTo" || call.method === "select"), false);
  // What would be true only today is refused, each with what to do, and repaired in the run.
  const told = model.seen.join("\n");
  assert.match(told, /a "zoomTo" button names features by their ids/);
  // Said with the words it is in, so the model can find it.
  assert.match(told, /its words state 3 \(in “抢劫案，最多 10 起，共 3 起”\), 2 \(in “共 2 起，最多 10 起”\), which its queries do not ask for/);
  // A limit is the most it shows, not how many: the counts to bind are named by the surface's own ids.
  assert.match(told, /its words state 10 \(in “共 2 起，最多 10 起”\), the most rows its query asks for \(num\), not how many it shows: bind \/results\/d1\/shown for how many it shows, and \/results\/d1\/total for how many matched\./);
  assert.match(told, /"六月以来" compares a date to a fixed day \(Date >= '6\/1\/2015'\)/);
  assert.match(told, /data\[0\]\.id must be "d1": data is numbered in order/);
  // Kept: the query as the model called it and the Express as it sent it, its data numbered from d1.
  assert.ok(outcome.saved);
  assert.deepEqual([outcome.saved.mode, outcome.saved.data], ["live", [{ id: "d1", query: { ...BY_TYPE, num: 15 } }]]);
  assert.deepEqual([outcome.saved.key, outcome.saved.title, outcome.saved.purpose], ["types", "前 10 种案件类型", "案件数最多的 15 种类型"]);
  assert.match(outcome.saved.ui, /_template\(\$\/results\/d1\/rows, row\)/);
  // A thin surface is advice, once, never a refusal: by the surface's own id, never a value.
  assert.match(told, /The surface would hold, but it may show its users little:\n- d1 is a breakdown of one group\./);
  assert.equal(outcome.advised, undefined, "kept as sent, not sent again");
  // So are its words, the model's own, past about one short sentence, in any script.
  assert.match(told, /\nThe surface would hold, but it says more in words than a panel needs:\n- Its words bound to no data come to 14, more than 12: "2015–16 年，0 起的类型不列，每类至少 1 起"\.\nSend it again, changed, if a different query shows more \(another field, a wider condition, a column left out\), or fewer words say what is needed: /);
  assert.deepEqual(outcome.measure?.flags, ["single", "mostlyNull", "wordy"], "one group, its count null in the fake row, and 14 words");
  assert.equal(model.seen.length, 5, "each surface in one call, refused or accepted, and the advice answered");
  map.rows = [[], [{ FID: 4, Date: JUNE_6_2015, Primary_Ty: "ROBBERY", count: 1 }]];
  const guessed = await surfaceAgent.generate({ instructions: "抢劫案", schema: "", mapState: "", surfaceId: "w2", have: [outcome.saved] });
  assert.equal(guessed.saved, undefined);
  assert.match(model.seen.at(-1)!, /"抢劫案" could not be asked: queryFeatures was refused: No feature of "ChicagoCr" has Primary_Ty "robbery"; .* The layer has "ROBBERY"\.[^]*Nothing was asked/,
    "a model's query, refused before it is asked");
  // On the selection: no ids kept, only that it asks for what is selected; empty while drafting, as nothing is, which is no flag.
  map.rows = [[]];
  const picked = await surfaceAgent.generate({ instructions: "用户选中的案件", schema: "", mapState: "", surfaceId: "w3", have: [outcome.saved] });
  assert.deepEqual([picked.saved?.data, picked.saved?.watch, picked.measure?.flags], [[{ id: "d1", query: PICKED }], ["selection"], []]);

  // Opening: made again with no model and nothing moved on the map; a surface whose query fails is left out, and said.
  const gone: SavedSurface = { key: "gone", title: "旧组件", purpose: "已删除的图层", mode: "live", data: [{ id: "d1", query: { layer: "gone", description: "已删除的图层" } }], ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/d1/rows, row))" };
  const room = createWorkspace<Room>();
  const layout: LayoutNode = { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["types", "gone"], share: 40 }] };
  const opened = setup([{ says: "好的。" }, { calls: "send_ui", args: { saved: "types", say: "各类型的案件数。" } }], CONNECTION, charted, undefined, { workspace: room, saved: { surfaces: [outcome.saved, gone], layout } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Opened together, to be set out as the layout says.
  assert.deepEqual(room.getState().panels.map(({ key, from, shows }) => ({ key, from, shows })), [{ key: "types", from: "surface-1", shows: ["r1"] }]);
  assert.deepEqual(room.getState().layout, { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["types"], share: 40 }] });
  assert.deepEqual(opened.built, [], "no model was asked");
  assert.equal(opened.map.calls.some((call) => call.method === "goTo" || call.method === "select"), false);
  assert.deepEqual(opened.surfaces[0]!.errors, []);
  const note = opened.runner.getState().entries.find((entry) => entry.kind === "note");
  assert.match(note?.kind === "note" ? note.text : "", /The surface "旧组件" did not open: "已删除的图层" could not be asked/);
  // In its user's words too, for a page whose chat is folded: which panel and why, naming no tool.
  assert.match(note?.kind === "note" ? note.failed! : "", /^“旧组件” did not open\. "已删除的图层" could not be asked: its layer is no longer in this map$/);
  assert.equal(await opened.runner.noneOpened(), false, "one did");
  const none = setup([], CONNECTION, charted, undefined, { workspace: createWorkspace<Room>(), saved: { surfaces: [gone], layout: { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["gone"], share: 40 }] } } });
  assert.equal(await none.runner.noneOpened(), true);

  // Then its panel is the conversation's: the turn is told it, as the saved surface it draws, and the surface that did not open.
  await opened.runner.ask("这些是什么？");
  // Each key once: the slot, and the saved surface it draws.
  assert.match(opened.model.seen[0]!, /- key "types": "前 10 种案件类型", a panel, showing r1; from saved surface — 案件数最多的 15 种类型\n/);
  assert.equal(opened.model.seen[0]!.match(/- key "types"/g)?.length, 1);
  assert.match(opened.model.seen[0]!, /Arranged around the map: row\(map 60%, "types" 40%\)\./);
  assert.match(opened.model.seen[0]!, /- key "gone": "旧组件", did not open with the app: [^\n]*; saved surface — 已删除的图层\n/);

  // Closed, it is on demand: asked for, a turn opens it by key, made again from its data with no ui written.
  room.close("types");
  await opened.runner.ask("再看看各类型");
  // Closed, a saved surface is told with its purpose, to open again by key.
  assert.match(opened.model.seen[1]!, /- key "types": "前 10 种案件类型", closed by the user; from saved surface — 案件数最多的 15 种类型\n/);
  assert.deepEqual(room.getState().panels.map(({ key, from }) => ({ key, from })), [{ key: "types", from: "turn-2" }]);
});

test("a turn is told the app's saved surfaces and opens one by key, made again with no ui written; what a turn draws on a saved surface's key is that panel's latest, as on any key, and no longer told as the saved one; each saved surface is told how it stands; a panel the user closed opens again by its key, by the model or with none, a turn running or not, made anew on the map as it is", async () => {
  type Room = { ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void };
  const types: SavedSurface = {
    key: "types", title: "案件类型", purpose: "各类型的案件数",
    mode: "live", data: [{ id: "d1", query: { layer: "crimes", description: "各类型的案件数", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } }],
    ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/d1/rows, row))",
  };
  const room = createWorkspace<Room>();
  const { model, runner, map, session } = setup([
    { calls: "send_ui", args: { saved: "nope" } },
    { calls: "send_ui", args: { saved: "types", ui: 'root = Text("类型")' } },
    { calls: "send_ui", args: { saved: "types", say: "各类型的案件数。" } },
    ROBBERIES,
    { calls: "send_ui", args: { ...(listSurface("r2") as { readonly args: object }).args, place: { key: "types", title: "抢劫案" } } },
    { says: "这是抢劫案。" },
    { calls: "send_ui", args: { saved: "types" } },
    { calls: "queryFeatures", args: { layer: "crimes", description: "第一类的案件", where: "Primary_Ty = 'ROBBERY'" } },
    { calls: "send_ui", args: { ...(listSurface("r4") as { readonly args: object }).args, place: { key: "robberies", title: "第一类" } } },
    { calls: "send_ui", args: { reopen: "nope" } },
    { calls: "send_ui", args: { saved: "robberies" } },
    { calls: "send_ui", args: { reopen: "robberies", ui: 'root = Text("第一类")' } },
    { calls: "send_ui", args: { reopen: "robberies", say: "又打开了。", place: { at: { side: "left", of: "map" } } } },
    ROBBERIES,
    { says: "两起。" },
  ], CONNECTION, catalog, undefined, { workspace: room, saved: { surfaces: [types] } });
  const panel = () => room.getState().panels.map(({ key, from, title }) => ({ key, from, title }));

  // Told the saved surfaces and how to show one; a key that is none of them, or ui written too, is refused with what to do.
  await runner.ask("有哪些类型？");
  assert.match(model.seen[0]!, /- key "types": "案件类型", not opened; saved surface — 各类型的案件数\n/);
  assert.match(model.seen[0]!, /open it rather than drawing your own: send_ui with saved, its key/);
  assert.match(model.seen.join("\n"), /saved "nope" is not one of the app's saved surfaces: "types"/);
  assert.match(model.seen.join("\n"), /give either ui, to draw a surface, or saved/);
  // Opened by key, it is the answer, made again from its data and set out under its own key.
  assert.deepEqual(panel(), [{ key: "types", from: "turn-1", title: "案件类型" }]);
  const answered = runner.getState().entries.at(-1);
  assert.equal(answered?.kind === "assistant" ? answered.text : "", "各类型的案件数。");

  // A surface the conversation draws on the saved surface's key is that panel's latest.
  const drawn = model.seen.length;
  await runner.ask("只看抢劫案");
  assert.match(model.seen[drawn]!, /- key "types": "案件类型", a panel, showing r1; from saved surface — 各类型的案件数\n/);
  assert.deepEqual(panel(), [{ key: "types", from: "turn-2", title: "抢劫案" }]);
  // Told once: the slot as it is now, the conversation's own, and the saved surface whose key it is.
  const replaced = model.seen.length;
  await runner.ask("有几起？");
  assert.match(model.seen[replaced]!, /- key "types": "抢劫案", a panel, showing r2; on the key of saved surface "案件类型" — 各类型的案件数\n/);
  assert.equal(model.seen[replaced]!.match(/- key "types"/g)?.length, 1);

  // That panel closed was the model's, not the saved surface, told by the slots alone: its turn's answer in the chat is
  // not told. Opened by key, it is its author's again.
  room.close("types");
  const asked = model.seen.length;
  await runner.ask("还原");
  assert.match(model.seen[asked]!, /- key "types": "抢劫案", closed by the user, showing r2; on the key of saved surface "案件类型" — 各类型的案件数\n/);
  assert.equal(model.seen[asked]!.match(/- key "types"/g)?.length, 1);
  assert.doesNotMatch(model.seen[asked]!, /in the chat;/);
  assert.match(model.seen[asked]!, /When one answers what the user asks, open it/);
  assert.deepEqual(panel(), [{ key: "types", from: "turn-4", title: "案件类型" }]);

  // A panel of a row of another result, its condition copied, closed with the saved surface's: the turn is told how to open
  // each again, and a key in the wrong one, or ui too, is refused naming the other.
  await runner.ask("只看第一类");
  room.close("robberies");
  room.close("types");
  const reopening = model.seen.length;
  await runner.ask("都打开");
  assert.match(model.seen[reopening]!, /- key "types": "案件类型", closed by the user; from saved surface[^\n]*\n- key "robberies": "第一类", closed by the user, showing r4\n/);
  assert.match(model.seen[reopening]!, /A panel the user closed opens again as it was made, its data asked again on the map as it is now: send_ui with reopen, its key/);
  const refusals = model.seen.slice(reopening).join("\n");
  assert.match(refusals, /reopen "nope" is not a panel the user closed: "types", "robberies"; the app's saved surfaces open with saved: "types"/);
  assert.match(refusals, /saved "robberies" is not one of the app's saved surfaces: "types"; a panel the user closed opens again with reopen: "types", "robberies"/);
  assert.match(refusals, /give either ui, to draw a surface, or reopen, to open a closed panel again as it was made, not both/);
  // Made anew from how it was made, its query standing alone, where the model asked; nothing of what it counts is under it.
  const reopened = room.getState().panels.find((each) => each.key === "robberies")!;
  assert.deepEqual({ from: reopened.from, title: reopened.title, shows: reopened.shows }, { from: "turn-6", title: "第一类", shows: ["r5"] });
  assert.match(session.results.get("r5")!.description, /第一类的案件/);
  assert.equal(reopened.note, undefined);
  assert.match(describeLayout(room.getState().layout), /^row\("robberies" \d+%, map/);
  assert.equal(runner.placedAs("turn-6")?.key, "robberies");

  // With no model: one that drew the saved surface is made from its definition.
  const calls = model.calls;
  await runner.show("types");
  assert.deepEqual(panel().find((each) => each.key === "types"), { key: "types", from: "surface-1", title: "案件类型" });
  assert.equal(model.calls, calls, "no model request");
  // A turn running, it opens as Run asks, and the turn is told what the reopening answer drew.
  room.close("robberies");
  let release!: () => void;
  const out = new Promise<void>((resolve) => { release = resolve; });
  const query = map.query.bind(map);
  let held = true;
  map.query = async (...args) => { if (held) { held = false; await out; } return query(...args); };
  const turn = runner.ask("有几起？");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(runner.getState().busy, true);
  await runner.show("robberies");
  assert.deepEqual(panel().find((each) => each.key === "robberies"), { key: "robberies", from: "surface-2", title: "第一类" });
  release();
  await turn;
  assert.match(model.seen.at(-2)!, /You: \[Host: this answer drew r5 "第一类的案件"; placed as panel "robberies"\]\n又打开了。/);
  assert.deepEqual(panel().map(({ key, from }) => [key, from]), [["types", "surface-1"], ["robberies", "surface-2"]]);

  // Opened with the app where there is no workspace, as headless, it is an answer in the chat with no question of its own,
  // told so: a follow-up in it replies to it by its title, with the handles it shows.
  const asking: SavedSurface = {
    ...types,
    ui: 'row = Text($Primary_Ty)\nmore = Button(Text("哪个最多？"), action=Event("ask", {text: "哪个最多？"}))\nroot = Column([more, List(_template($/results/d1/rows, row))])',
  };
  const layout: LayoutNode = { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["types"], share: 40 }] };
  const opened = setup([{ says: "ROBBERY 最多。" }], CONNECTION, catalog, undefined, { saved: { surfaces: [asking], layout } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const inChat = opened.surfaces.find((surface) => surface.nodes().some((node) => node.componentId === "more"))!;
  await inChat.click("more");
  const more = inChat.actions.at(-1)!;
  await opened.runner.click(more.name, more.context, more.surfaceId);
  assert.deepEqual(entryKinds(opened.runner), ["assistant", "user", "assistant"]);
  assert.match(opened.model.seen[0]!, /Panels cannot be placed here[^\n]*\nEach key as it stands: the app.s saved surface on it, and where it is\.\n- key "types": "案件类型", in the chat; saved surface — 各类型的案件数\n/);
  assert.match(opened.model.seen[0]!, /\{"question":"案件类型","answer":""\}\nSelected map handles: r1\.\n/);
});

test("a conversation ended while a turn runs ends it at once: the turn's answer is never shown or set out, and nothing it would still do reaches the map", async () => {
  type Room = { ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void };
  const room = createWorkspace<Room>();
  const placed = { calls: "send_ui", args: { ...(listSurface("r1") as { readonly args: object }).args, place: { key: "robberies", title: "抢劫案" } } } as ScriptStep;
  const { map, session, runner } = setup([ROBBERIES, placed], CONNECTION, catalog, undefined, { workspace: room });
  // The turn's query is out when the conversation ends.
  let release!: () => void;
  const out = new Promise<void>((resolve) => { release = resolve; });
  const query = map.query.bind(map);
  map.query = async (...args) => { await out; return query(...args); };
  const turn = runner.ask("2015 年的抢劫案在哪？");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(runner.getState().busy, true);
  // As the page lets a stage go (`app-stage.ts`): the conversation, then its session.
  runner.dispose();
  session.dispose();
  await turn;
  assert.equal(runner.getState().busy, false, "ended before the query came back");
  const entries = runner.getState().entries.length;
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(runner.getState().entries.length, entries, "no answer and no error");
  await session.idle();
  assert.deepEqual(room.getState().panels, []);
  assert.deepEqual(map.calls.filter((call) => ["select", "goTo", "setFilter"].includes(call.method)), [], "nothing reached the map");
});

test("the builder's Design view sets the draft's surfaces out as the app opens them, with no model; written again, what is open and unchanged stays and is not asked again, the rest is made or taken away, and one that does not open is said; one outside the layout is on demand, listed with whether it still opens", async () => {
  type Room = { ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void };
  const made = (key: string, description: string, layer = "crimes"): SavedSurface => ({
    key, title: description, purpose: description,
    mode: "live", data: [{ id: "d1", query: { layer, description, groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } }],
    ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/d1/rows, row))",
  });
  const types = made("types", "各类型"), again = made("again", "再一次"), gone = made("gone", "旧组件", "deleted");
  const beside = (...tabs: string[]): LayoutNode => ({ split: "row", parts: [{ map: true, share: 60 }, { tabs, share: 40 }] });
  const map = createFakeMap();
  const session = createMapSession(map);
  const room = createWorkspace<Room>();
  const view = createDesignView({ session, workspace: room, sendUi: answerSendUi(catalog, session), createSurface: () => createHeadlessSurface(catalog.catalog) });
  const queries = () => map.calls.filter((call) => call.method === "query").length;
  const open = () => room.getState().panels.map(({ key, from }) => ({ key, from }));

  await view.show({ surfaces: [types], layout: beside("types") });
  await view.show({ surfaces: [types, again], layout: beside("types", "again") });
  assert.deepEqual(open(), [{ key: "types", from: "design-1" }, { key: "again", from: "design-2" }]);
  assert.equal(queries(), 2, "only the surface added was asked");
  assert.deepEqual(room.getState().layout, beside("types", "again"));

  const changed = { ...types, title: "案件类型" };
  await view.show({ surfaces: [changed, again], layout: beside("types", "again") });
  assert.deepEqual(open(), [{ key: "again", from: "design-2" }, { key: "types", from: "design-3" }], "a changed surface is made again");
  await view.show({ surfaces: [changed, gone], layout: beside("types", "gone") });
  assert.deepEqual(open(), [{ key: "types", from: "design-3" }]);
  assert.deepEqual(room.getState().closed, [], "taken away, not closed by the user");
  assert.deepEqual(view.failed().map(({ key }) => key), ["gone"]);
  assert.equal(queries(), 3);

  // What the author's hand arranged is already shown: not set out again.
  const arranged = room.getState().layout;
  const byHand: LayoutNode = { split: "column", parts: [{ map: true, share: 70 }, { tabs: ["types"], share: 30 }] };
  view.arranged(byHand);
  await view.show({ surfaces: [changed, gone], layout: byHand });
  assert.equal(room.getState().layout, arranged);
  assert.equal(queries(), 3);

  // Closed by hand, a surface is on demand: listed with whether it still opens, made as a turn would open it, never set out.
  assert.deepEqual(view.onDemand().map(({ key, opens }) => ({ key, opens })), [{ key: "gone", opens: false }]);
  assert.match(view.onDemand()[0]!.reason!, /could not be asked/);
  await view.show({ surfaces: [changed, again], layout: byHand });
  assert.deepEqual(view.onDemand(), [{ key: "again", title: "再一次", opens: true }]);
  assert.deepEqual(open(), [{ key: "types", from: "design-3" }]);
  assert.equal(queries(), 4);
  // Put back in the layout by hand, it is set out again.
  await view.show({ surfaces: [changed, again], layout: { split: "column", parts: [{ map: true, share: 70 }, { tabs: ["types", "again"], share: 30 }] } });
  assert.deepEqual(open().map(({ key }) => key), ["types", "again"]);
  assert.deepEqual(view.onDemand(), []);

  // Each entry to Design is a view of its own; a check an on-demand surface passed is the map's, so it is checked
  // again only once it changed. The layout's surfaces are set out each time.
  const checks: OnDemandChecks = new Map();
  const enter = async (surfaces: readonly SavedSurface[]) => {
    const entered = createMapSession(map);
    const design = createDesignView({ session: entered, workspace: createWorkspace<Room>(), sendUi: answerSendUi(catalog, entered), createSurface: () => createHeadlessSurface(catalog.catalog), checks });
    const before = queries();
    await design.show({ surfaces, layout: byHand });
    design.dispose();
    return { asked: queries() - before, onDemand: design.onDemand().map(({ key, opens }) => ({ key, opens })) };
  };
  assert.deepEqual(await enter([changed, again]), { asked: 2, onDemand: [{ key: "again", opens: true }] });
  assert.deepEqual(await enter([changed, again]), { asked: 1, onDemand: [{ key: "again", opens: true }] }, "unchanged, not checked again");
  assert.deepEqual(await enter([changed, { ...again, title: "又一次" }]), { asked: 2, onDemand: [{ key: "again", opens: true }] }, "changed, checked again");
  // A check that failed may pass next time (the network): it is not remembered, and the next entry checks again.
  const flaky = { ...again, title: "不稳" };
  map.failNext = new Error("offline");
  assert.deepEqual(await enter([flaky]), { asked: 1, onDemand: [{ key: "again", opens: false }] });
  assert.deepEqual(await enter([flaky]), { asked: 1, onDemand: [{ key: "again", opens: true }] }, "failed, checked again");
  assert.deepEqual(await enter([flaky]), { asked: 0, onDemand: [{ key: "again", opens: true }] }, "passed, not checked again");

  // Its buttons answer nothing here, so no panel says what its Run would take, however the view moves.
  const inView: SavedSurface = {
    key: "view", title: "视图内", purpose: "视图内的案件", mode: "live",
    data: [{ id: "d1", query: { layer: "crimes", description: "视图内的案件", spatial: { view: true }, zoom: false, select: "none" } }],
    ui: 'go = Run(label="查询")\nrow = Text($Primary_Ty)\nroot = Column([go, List(_template($/results/d1/rows, row))])',
  };
  const viewRoom = createWorkspace<Room>();
  const viewSession = createMapSession(map);
  const viewDesign = createDesignView({ session: viewSession, workspace: viewRoom, sendUi: answerSendUi(catalog, viewSession), createSurface: () => createHeadlessSurface(catalog.catalog) });
  await viewDesign.show({ surfaces: [inView], layout: beside("view") });
  assert.deepEqual([viewDesign.failed(), viewRoom.getState().panels.map(({ key }) => key)], [[], ["view"]]);
  map.moveView({ ...map.viewExtent(), xmin: -87.7 });
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(viewRoom.getState().panels[0]!.note ?? "", "", "moved, and no Run to take it");
  viewDesign.dispose();
});

test("a value is drawn as the map shows its field, with no model: a code by what it means, a number in its pop-up's format, a count grouped and an average with decimals; the rows keep the value itself, and one the model formats is its own; a Stat's change and a Meter's share are worked out from the numbers as they are; a model writing what draws them is refused", async () => {
  const CODED: LayerInfo = {
    ...CRIMES,
    fields: [
      ...CRIMES.fields.map((field) => (field.name === "Arrest" ? { ...field, codes: [{ code: "true", name: "Arrested" }, { code: "false", name: "Not arrested" }] } : field)),
      { name: "Area", type: "double", format: { places: 1, grouping: true } },
    ],
  };
  const ui = (written: string) => ({ calls: "send_ui", args: { ui: written } }) as ScriptStep;
  const ROW = "row = Row([Badge($Arrest), Text(formatString(\"${Arrest} · ${formatNumber(value:${Area}, decimals:0)}\")), Text($Area), Text($Year)])";
  const { runner, model, surfaces, ingested, map } = setup([
    { calls: "queryFeatures", args: { layer: "crimes", description: "2015 年的案件", where: "Year = 2015", outFields: ["Arrest", "Area", "Year"] } },
    { calls: "queryFeatures", args: { layer: "crimes", description: "按逮捕", where: "Year = 2015", groupByFieldsForStatistics: ["Arrest"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }, { statisticType: "avg", onStatisticField: "Area", outStatisticFieldName: "mean" }] } },
    ui("root = Text(fieldText($/results/r1/rows/0/Arrest, \"fmtx\"))"),
    ui("root = Table(rows=$/results/r1/rows, columns=[{key: \"Arrest\", label: \"A\"}], formats={Arrest: \"fmtx\"})"),
    ui([
      ROW,
      "group = Row([Text($Arrest), Text($count), Text($mean)])",
      "root = Column([List(_template($/results/r1/rows, row)), Table(rows=$/results/r1/rows, columns=[{key: \"Arrest\", label: \"A\"}, {key: \"Area\", label: \"B\", decimals: 2}]),"
        + " List(_template($/results/r2/rows, group)), Stat(formatNumber($/results/r2/rows/0/count, 1), \"n\"),"
        + " Stat($/results/r2/rows/0/count, \"c\", before=$/results/r2/rows/0/mean, since=\"since then\", rising=\"bad\", amount=true), Meter(\"m\", $/results/r2/rows/0/mean, $/results/r2/rows/0/count)])",
    ].join("\n")),
  ], CONNECTION, catalog, undefined, undefined, [CODED]);
  map.rows = [[{ FID: 4, Arrest: "true", Area: 12345.678, Year: 2015 }], [{ Arrest: "false", count: 12345, mean: 3.14159 }]];
  map.counts["Year = 2015"] = 1;
  await runner.ask("2015 年的案件");
  assert.match(model.seen[3]!, /Function 'fieldText' is not defined in the catalog/);
  assert.match(model.seen[4]!, /table "root" sets formats, which the app sets/);
  assert.doesNotMatch(model.seen[0]!, /fieldText|fieldRows/, "neither function is told to the model");
  const created = (ingested[0]![0] as unknown as { createSurface: { dataModel: { results: Record<string, { rows: Record<string, unknown>[] }> } } }).createSurface;
  assert.deepEqual(created.dataModel.results["r1"]!.rows[0], { objectId: 4, Arrest: "true", Area: 12345.678, Year: 2015 }, "the rows keep the values");
  const nodes = surfaces.at(-1)!.nodes();
  const shown = nodes.filter((node) => ["Badge", "Text", "Stat"].includes(String(node["type"]))).map((node) => node["text"] ?? node["value"]);
  // The row's code, in a formatString beside the model's own formatNumber, the pop-up's decimals, a number the pop-up does
  // not format grouped from five digits, so a year whole; the group's code, its count grouped, its average in at most its
  // field's decimals; a count the model formats itself.
  assert.deepEqual(shown, ["Arrested", "Arrested · 12,346", "12,345.7", "2015", "Not arrested", "12,345", "3.1", "12,345.0", "12,345"]);
  // A change and a share are worked out from the numbers as they are: a Stat's own, kept by the Host, never the model.
  const changed = nodes.filter((node) => node["type"] === "Stat").at(-1)!;
  const meter = nodes.find((node) => node["type"] === "Meter")!;
  assert.deepEqual([changed["now"], changed["before"], meter["value"], meter["max"]], [12345, 3.14159, 3.14159, 12345]);
  assert.deepEqual(statChange(changed["now"], changed["before"]), { direction: "up", share: (12345 - 3.14159) / 3.14159 });
  assert.equal(changeTone("up", changed["rising"]), "danger");
  assert.deepEqual([statChange(5, 0), statChange("5", 4), meterShare(3, 0), meterShare(-1, 4)], [{ direction: "up" }, undefined, undefined, 0]);
  // By how much, where amount asks, drawn as the figure's field is: a count grouped, with no decimals.
  assert.equal(changeText(changed["now"], changed["before"], changed, "en-US"), "+12,342 (+392,853.9%) since then");
  assert.deepEqual([changeText(203529, 185787, { amount: true }, "en-US"), changeText(5, 0, { amount: true }), changeText(3, 4, { since: "since x" }, "en-US"), changeText(3, "4", {})],
    ["+17,742 (+9.5%)", "+5", "-25% since x", ""]);
  const table = nodes.find((node) => node["type"] === "Table")!;
  const cell = (value: unknown, key: string, decimals?: number) => cellText(value, decimals === undefined ? {} : { decimals }, "en-US", columnFormat(table["formats"], key));
  assert.deepEqual([cell("true", "Arrest"), cell(12345.678, "Area"), cell(12345.678, "Area", 2)], ["Arrested", "12,345.7", "12,345.68"],
    "a table's cells too, a column's own decimals before the field's");
  assert.deepEqual(decodedRows([{ Arrest: "true", count: 2 }], { Arrest: (table["formats"] as Record<string, string>)["Arrest"]! }), [{ Arrest: "Arrested", count: 2 }],
    "a chart's rows by what their codes mean, its numbers numbers");
  // The reader's sort: numbers as numbers, a code by what it means, empty cells and a group of no value last either way, ties as they came.
  const rows = [{ Arrest: "false", n: 10 }, { Arrest: "true", n: 9 }, { Arrest: null, n: null }, { Arrest: "true", n: 100 }, { Arrest: NO_VALUE, n: 1 }];
  const arrest = (row: Record<string, unknown>) => cell(row["Arrest"], "Arrest");
  assert.deepEqual([sortedOrder(rows, "n", "ascending", () => ""), sortedOrder(rows, "n", "descending", () => "")], [[4, 1, 0, 3, 2], [3, 0, 1, 4, 2]]);
  assert.deepEqual([sortedOrder(rows, "Arrest", "ascending", arrest, "en-US", true), sortedOrder(rows, "Arrest", "descending", arrest, "en-US", true)], [[1, 3, 0, 2, 4], [0, 1, 3, 2, 4]],
    "a group of no value too");
});

test("a link goes where a result's column says and a picture is a row's own attachment, its feature put in by the Host, with no model: one bound to a column holding no address, an attachment outside a template over feature rows or of a layer holding none is refused; a layer holding attachments says so", async () => {
  const ATTACHED: LayerInfo = { ...CRIMES, attachments: true, fields: [...CRIMES.fields, { name: "Site", type: "string" }] };
  const ui = (written: string) => ({ calls: "send_ui", args: { ui: written } }) as ScriptStep;
  const { runner, model, surfaces, map } = setup([
    { calls: "queryFeatures", args: { layer: "crimes", description: "2015 年的案件", where: "Year = 2015", outFields: ["Primary_Ty", "Site"] } },
    ui("root = Picture(attachment=true)"),
    ui("item = Link(\"x\", $Primary_Ty)\nroot = List(_template($/results/r1/rows, item))"),
    ui("item = Row([Picture(attachment=true, size=\"small\"), Link($Primary_Ty, $Site), Field(\"Site\", $Site)])\nroot = List(_template($/results/r1/rows, item))"),
  ], CONNECTION, catalog, undefined, undefined, [ATTACHED]);
  map.rows = [[{ FID: 4, Primary_Ty: "ROBBERY", Site: "https://example.org/4" }, { FID: 9, Primary_Ty: "ROBBERY", Site: null }]];
  await runner.ask("2015 年的案件");
  assert.match(describeLayer(ATTACHED), /such as photos: it holds attachments/, "the schema says the layer holds attachments");
  assert.doesNotMatch(describeLayer(CRIMES), /attach/);
  assert.match(model.seen[2]!, /Picture "root" shows an attachment outside a List template over a result's feature rows/);
  assert.match(model.seen[3]!, /Link "item" binds its url to Primary_Ty, which holds no web address/);
  const nodes = surfaces.at(-1)!.nodes();
  const pictures = nodes.filter((node) => node["type"] === "Picture");
  assert.deepEqual(pictures.map((node) => [node["layer"], node["feature"], node["size"]]), [["crimes", 4, "small"], ["crimes", 9, "small"]],
    "each row's picture is its own feature's, put in by the Host");
  assert.deepEqual(nodes.filter((node) => node["type"] === "Link").map((node) => node["url"]), ["https://example.org/4", null], "a row with none draws no link");

  // A layer holding no attachments has no picture of a row's.
  const plain = setup([
    { calls: "queryFeatures", args: { layer: "crimes", description: "2015 年的案件", where: "Year = 2015", outFields: ["Primary_Ty"] } },
    ui("item = Picture(attachment=true)\nroot = List(_template($/results/r1/rows, item))"),
  ]);
  await plain.runner.ask("2015 年的案件");
  assert.match(plain.model.seen[2]!, /Picture "item" shows an attachment of "ChicagoCr", which holds none[\s\S]*none of the map's does/);
});

test("a tone is set for each row of a List or a Table by an Arcade expression, run on the rows it is drawn with, again as a row changes; one that gives no tone, reads what the rows lack, does not compile, reaches for data or stands anywhere but a tone in a row is refused with what to do; its threshold is the author's, not a number seen", async () => {
  const arcade = arcadeEngine(compileArcade);
  const toned = answerCatalog([], [], arcade);
  const list = (expression: string) => `item = ListItem(title=$Primary_Ty, value=formatNumber($objectId), valueTone=arcade("${expression}"))\nroot = List(_template($/results/r1/rows, item))`;
  const LATER = "IIf($feature.objectId > 5, 'danger', 'neutral')";
  const { runner, surfaces, session } = setup([ROBBERIES, { calls: "send_ui", args: { ui: list(LATER), say: "两起。" } }], CONNECTION, toned);
  await runner.ask("2015 年的抢劫案");
  assert.deepEqual(surfaces[0]!.errors, []);
  const tones = surfaces[0]!.nodes().filter((node) => node.componentId === "item_value").map((node) => node["tone"]);
  assert.deepEqual(tones, ["neutral", "danger"], "objectId 4, then 9");

  // Drawn, it follows its row: a refresh puts new rows in place.
  const data = new DataModel({ results: { r1: { rows: [{ objectId: 4 }] } } });
  const tone = arcadeFunction(arcade).execute({ expression: LATER }, { dataModel: data, path: "/results/r1/rows/0" } as unknown as DataContext) as Signal<unknown>;
  assert.equal(getValue(tone), "neutral");
  data.set("/results/r1/rows/0", { objectId: 9 });
  assert.equal(getValue(tone), "danger");

  const sendUi = answerSendUi(toned, session);
  const refusal = async (ui: string) => {
    await sendUi.prepare({ ui });
    try {
      sendUi.parse({ ui }, "check");
    } catch (error) {
      return (error as Error).message;
    }
    return "accepted";
  };
  // A colour is not a tone: the theme draws them, so a surface names none.
  assert.match(await refusal(list("IIf($feature.objectId > 5, '#ff0000', 'neutral')")),
    /component "item_value"'s Arcade expression gives "#ff0000" for row 1 of \/results\/r1\/rows, but its tone takes one of neutral, info, success, warning, danger/);
  assert.match(await refusal(list("IIf($feature.Population > 5, 'danger', 'neutral')")),
    /reads \$feature\.population, which the rows of \/results\/r1\/rows do not have \(each row has: .*objectId/);
  assert.match(await refusal(list("IIf($feature.objectId >, 'danger', 'neutral')")), /Arcade expression "IIf\(\$feature\.objectId >, 'danger', 'neutral'\)" does not compile: /);
  assert.match(await refusal(list("IIf(Count(FeatureSetByPortalItem(Portal('https://portal.example'), 'abc', 0)) > 0, 'danger', 'neutral')")), /reaches for data/);
  assert.match(await refusal("root = Badge(text=\"x\", tone=arcade(\"'danger'\"))"), /component "root" has arcade\(\.\.\.\) outside a template over a result's rows/);
  assert.match(await refusal("item = ListItem(title=arcade(\"'danger'\"))\nroot = List(_template($/results/r1/rows, item))"), /component "item_title" has arcade\(\.\.\.\) as its text, which takes no Arcade value: only a tone does/);
  // Inside a template it is found as the renderer reads it; words that only look like a call are words.
  const titled = (title: string) => `item = ListItem(title=formatString("${title}"), valueTone=arcade("${LATER}"))\nroot = List(_template($/results/r1/rows, item))`;
  assert.match(await refusal(titled("${arcade(expression: 'danger')}")), /component "item_title" has arcade\(\.\.\.\) inside another value/);
  assert.equal(await refusal(titled("${Primary_Ty} near an arcade (indoor)")), "accepted");
  assert.equal(await refusal(list(LATER)), "accepted");
  // A Table's column is toned for each of its own rows, held to the same; one bound reads a column of the rows.
  const table = (tone: string) => `root = Table(rows=$/results/r1/rows, columns=[{key: "Primary_Ty", label: "Type"}, {key: "objectId", label: "Id", tone: ${tone}}])`;
  assert.equal(await refusal(table(`arcade("${LATER}")`)), "accepted");
  assert.equal(await refusal(table("\"danger\"")), "accepted");
  assert.match(await refusal(table("arcade(\"IIf($feature.objectId > 5, 'red', 'neutral')\")")),
    /component "root"'s Arcade expression gives "red" for row 1 of \/results\/r1\/rows, but its columns\[\]\.tone takes one of neutral/);
  assert.match(await refusal(table("$Tone")), /component "root" reads "Tone" from each row of \/results\/r1\/rows, which its rows do not have/);
  // Where nothing can run it, it is refused rather than drawn as nothing.
  const plain = answerSendUi(answerCatalog(), session);
  assert.throws(() => plain.parse({ ui: list(LATER) }, "check"), /arcade\(\.\.\.\) cannot be run here/);

  // Saved, its threshold is the author's rule for a tone, not a number the surface saw.
  const drawn = await openSurface({ data: [{ id: "d1", query: (ROBBERIES as { readonly args: Record<string, unknown> }).args }], ui: list("IIf($feature.objectId > 100000, 'danger', 'neutral')").replace("/results/r1/", "/results/d1/"), mode: "live" },
    { session, sendUi, surfaceId: "saved" });
  const taken = captureSavedSurface(drawn, { key: "robberies", title: "抢劫案", purpose: "抢劫案" }, session);
  assert.ok("saved" in taken, "problems" in taken ? taken.problems.join("; ") : "");
});

test("a question whose compared value has other readings is not answered on one: the turn ends with the Host's card alone, no count, no words and nothing else drawn, what earlier rounds moved on the map staying; a choice is the user's next message in the Host's words, marked so, a reply to what the asking turn replied to or to nothing", async () => {
  const THEFTS: ScriptStep = { calls: "queryFeatures", args: { layer: "crimes", description: "盗窃", where: "Primary_Ty = 'THEFT'", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } };
  const { runner, map, model, surfaces } = setup([
    { calls: "setLayerFilter", args: { layer: "crimes", where: "Year = 2015", description: "2015 年" } }, THEFTS,
    // Asked again after the choice: the question was asked once, so it asks no one, whatever was chosen.
    THEFTS, { says: "共 9 起。" },
  ]);
  map.values = { Primary_Ty: [{ Primary_Ty: "THEFT", count: 40 }, { Primary_Ty: "MOTOR VEHICLE THEFT", count: 13 }] };
  map.counts["Year = 2015"] = 53;
  // One answer serves the query and the count of its other readings, whichever is asked first.
  map.rows = [[{ Primary_Ty: "MOTOR VEHICLE THEFT", count: 9 }]];
  await runner.ask("有多少起盗窃？");
  assert.equal(model.calls, 2, "no round after the question");
  const [, , , card] = runner.getState().entries;
  assert.deepEqual(entryKinds(runner), ["user", "step", "step", "assistant"]);
  assert.ok(card?.kind === "assistant" && card.text === "" && card.conditions === undefined && card.surface?.id === "turn-1");
  assert.equal(card.surface.dialogueText,
    "[Host: before answering, the user was asked which values of Primary_Ty they mean by “THEFT”: “THEFT” only, “MOTOR VEHICLE THEFT”, or all of these. Nothing was counted.]");
  const texts = surfaces.at(-1)!.nodes().filter((node) => node["type"] === "Text").map((node) => node["text"]);
  assert.deepEqual(texts, ["Which Primary_Ty do you mean by “THEFT”?", "“THEFT” only", "“MOTOR VEHICLE THEFT”", "All of these", ""]);
  assert.equal(map.filterOf("crimes")?.where, "Year = 2015", "what an earlier round moved stays");
  assert.equal(map.calls.filter((entry) => entry.method === "select").length, 0, "nothing selected");

  const options = surfaces.at(-1)!.nodes().filter((node) => node.componentId === "option");
  await surfaces.at(-1)!.click("option", options[1]!["dataPath"] as string);
  const chose = surfaces.at(-1)!.actions.at(-1)!;
  assert.equal(chose.name, READING_ACTION);
  await runner.click(chose.name, chose.context, "turn-1");
  const asked = runner.getState().entries.find((entry, index) => index > 3 && entry.kind === "user");
  assert.deepEqual(asked, {
    kind: "user", text: "Primary_Ty “MOTOR VEHICLE THEFT”",
    dialogueText: "[Host: the user chose, on the Host's question: Primary_Ty “MOTOR VEHICLE THEFT”. These are the Host's words for that choice, not the user's: answer in the language the user asked in.]",
  }, "no reply: the asking turn replied to nothing");
  const told = model.seen.at(-2)!;
  assert.match(told, /User: 有多少起盗窃？\nYou: \[Host: before answering, the user was asked which values of Primary_Ty/);
  assert.match(told, /\[Host: the user chose, on the Host's question: Primary_Ty “MOTOR VEHICLE THEFT”\. These are the Host's words/);
  assert.doesNotMatch(told, /replying to this earlier answer/);
  assert.equal(runner.getState().entries.at(-1)?.kind === "assistant" && runner.getState().entries.at(-1)!.text, "共 9 起。");
  assert.equal(surfaces.at(-1)!.nodes().filter((node) => node["type"] === "Text").at(-1)!["text"], "Chosen: “MOTOR VEHICLE THEFT”");
  // Answered, the card stands as it was: another choice sends nothing.
  const calls = model.calls;
  await runner.click(READING_ACTION, { q: 0, c: 0 }, "turn-1");
  assert.equal(model.calls, calls);

  // Asked in a reply, the choice is a reply to the same answer, narrowed to the same handles.
  const replied = setup([ROBBERIES, listSurface("r1"), THEFTS, THEFTS, { says: "共 9 起。" }]);
  replied.map.values = { Primary_Ty: [{ Primary_Ty: "THEFT", count: 40 }, { Primary_Ty: "MOTOR VEHICLE THEFT", count: 13 }, { Primary_Ty: "ROBBERY", count: 2 }] };
  await replied.runner.ask("2015 年的抢劫案在哪？");
  const answer = replied.runner.getState().entries.at(-1)!;
  assert.ok(answer.kind === "assistant" && answer.quote);
  replied.map.rows = [[{ Primary_Ty: "MOTOR VEHICLE THEFT", count: 9 }]];
  await replied.runner.ask("这附近有多少起盗窃？", answer.quote);
  await replied.runner.click(READING_ACTION, { q: 0, c: 2 }, "turn-2");
  const followed = replied.runner.getState().entries.filter((entry) => entry.kind === "user").at(-1);
  assert.deepEqual(followed?.kind === "user" && followed.replyTo, answer.quote);
  assert.match(replied.model.seen.at(-2)!, /replying to this earlier answer[^\n]*\n[^\n]*\nSelected map handles: r1\./);
  assert.match(replied.model.seen.at(-2)!, /Primary_Ty “THEFT” and “MOTOR VEHICLE THEFT”: all of these/);
});
