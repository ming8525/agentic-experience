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

import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { createSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { createChatRunner } from "@agentic-workspace/runtime/agent/chat-runner.js";
import { createMapAgent } from "@agentic-workspace/app-agent/map-agent.js";
import { createSendUi } from "@agentic-workspace/a2ui/express.js";
import { APP_CATALOGS, type LayoutNode, type Widget } from "@agentic-workspace/definition/app-definition.js";
import { answerSendUi } from "@agentic-workspace/app-agent/answer-checks.js";
import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { openingSurface } from "@agentic-workspace/runtime/ui/opening.js";
import { createWorkspace, type Workspace } from "@agentic-workspace/runtime/ui/workspace.js";
import { createFakeMap, CRIMES, JUNE_6_2015, type FakeMap } from "./support/fake-map.js";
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

function setup(script: readonly ScriptStep[], connection: ConnectionSettings | null = CONNECTION, appCatalog = catalog, starters?: readonly string[],
  room?: {
    readonly workspace: Workspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>; canPlace(): boolean;
    readonly widgets?: { readonly widgets: readonly Widget[]; readonly layout?: LayoutNode };
    /** What the map answers, query by query, from the first: a widget opens before a test could set it. */
    readonly rows?: FakeMap["rows"];
  }) {
  const map = createFakeMap();
  map.rows = room?.rows ?? [[
    { FID: 4, Date: JUNE_6_2015, Primary_Ty: "ROBBERY" },
    { FID: 9, Date: Date.UTC(2015, 4, 2), Primary_Ty: "ROBBERY" },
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
    createSurface: () => {
      const surface = createHeadlessSurface(appCatalog.catalog);
      surfaces.push(surface);
      return { ingest: (messages) => { ingested.push([...messages]); surface.ingest(messages); }, dispose: () => surface.dispose() };
    },
    readConnection: () => connection,
    createAgent: (settings, hooks) => {
      built.push(settings.model);
      return createMapAgent({ catalog: appCatalog, session, intent: "芝加哥案件", model, ...hooks });
    },
    ...(starters ? { opening: openingSurface(createSendUi(appCatalog.catalog), { layers: [CRIMES], starters }) } : {}),
    ...(room ? { workspace: room.workspace, canPlace: room.canPlace } : {}),
    ...(room?.widgets ? { widgets: { ...room.widgets, sendUi: answerSendUi(appCatalog, session.results) } } : {}),
  });
  return { map, model, runner, surfaces, ingested, built };
}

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
    ["highlight", "crimes", [9]],
    ["goTo", "crimes", { objectIds: [9] }],
  ]);
  assert.equal(runner.getState().entries.at(-1)!.kind, "assistant", "a zoom is seen on the map, not said in the chat");
});

test("binding a result the conversation does not hold, or anything but results, or a button naming an action nothing answers, is refused, and the repaired surface is the one drawn", async () => {
  const stale = listSurface("r7") as { calls: string; args: { ui: string } };
  const { runner, surfaces, model } = setup([
    ROBBERIES,
    { ...stale, args: { ui: stale.args.ui.replace("root = Column([", "root = Column([Text($/summary), ") } },
    listSurface("r1", "showDetails"),
    listSurface("r1", "zoomTo", "好了。"),
  ]);
  await runner.ask("2015 年的抢劫案");
  assert.match(model.seen[2]!, /it binds \/summary, which the data model does not have: it holds only results, at \/results\/<id>/);
  assert.match(model.seen[2]!, /it binds \/results\/r7, which this conversation has no result for/);
  assert.match(model.seen[2]!, /The results so far are \$\/results\/r1\./);
  assert.match(model.seen[3]!, /a button's event is "showDetails", which nothing answers/);
  assert.match(model.seen[3]!, /Use one of zoomTo, setLayerFilter, clearLayerFilter, setLayerVisibility, ask/);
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

test("every answer keeps its own surface, a later one binds an earlier result without querying again, and the next turn is told what was said, after a switch of model too", async () => {
  const connection = { ...CONNECTION };
  const { runner, surfaces, model, ingested, built } = setup([
    ROBBERIES, listSurface("r1", "zoomTo", "找到 2 起。"),
    listSurface("r1", "zoomTo", "还是这 2 起。"),
  ], connection);
  await runner.ask("2015 年的抢劫案");
  // The user picks another model: the next turn is answered by it, with the conversation and the results as they were.
  connection.model = "another";
  await runner.ask("再列一次");
  assert.deepEqual(built, ["scripted", "another"]);

  const answers = runner.getState().entries.filter((entry) => entry.kind === "assistant");
  assert.deepEqual(answers.map((entry) => entry.kind === "assistant" && entry.surface?.id), ["turn-1", "turn-2"]);
  assert.equal(surfaces.length, 2);
  assert.ok(surfaces[0]!.nodes().length > 0, "the first answer still renders");
  const secondTurn = model.seen.slice(2).join("\n");
  assert.match(secondTurn, /User: 2015 年的抢劫案\nYou: 找到 2 起。/);
  assert.match(secondTurn, /r1 — 2015 年的抢劫案: 2 features/, "the earlier result is listed in the map state");
  const second = (ingested[1]![0] as unknown as { createSurface: { dataModel: { results: Record<string, unknown> } } }).createSurface;
  assert.deepEqual(Object.keys(second.dataModel.results), ["r1"], "the Host puts the earlier result it binds in its data model");
  assert.deepEqual(surfaces[1]!.nodes().filter((node) => node["type"] === "Text").map((node) => node["text"]).slice(0, 2), ["2015 年的抢劫案", "2015-06-06"]);
});

test("an answer reference belongs to its session and names the displayed result rather than intermediate queries or unrelated focus", async () => {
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
  assert.doesNotMatch(model.seen[7]!, /Focus \("these"/);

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

  const offline = setup([], null);
  await offline.runner.click("showDetails", {});
  await offline.runner.ask("你好");
  assert.equal(offline.model.calls, 0);
  assert.deepEqual(entryKinds(offline.runner), ["error", "user", "error"]);
  assert.match((offline.runner.getState().entries[0] as { text: string }).text, /"showDetails" was clicked, but nothing in this app answers it/);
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
  const { runner, model, surfaces } = setup([
    ROBBERIES,
    iconListSurface("locate", "FID"),
    { calls: "send_ui", args: { ui: "root = Column([Text($/results/r1/rows/5/Date), Text($/results/r1/rows/0/Dates), Text($/results/r1/count)])" } },
    iconListSurface(),
  ]);
  await runner.ask("2015 年的抢劫案在哪？");
  assert.match(model.seen[2]!, /component "zoom" reads "FID" from each row of \/results\/r1\/rows, which its rows do not have \(each row has: objectId, /);
  assert.match(model.seen[2]!, /the feature id is "objectId"/);
  // A single row is bound by index; the row and the column must be there.
  assert.match(model.seen[3]!, /\/results\/r1\/rows\/5\/Date names row "5", but r1 kept rows 0 to 1/);
  assert.match(model.seen[3]!, /\/results\/r1\/rows\/0\/Dates names "Dates", which r1's rows do not have/);
  assert.match(model.seen[3]!, /\/results\/r1\/count names "count", which a result does not have \(it has: description, total, shown, rows, filter\)/);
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
    table("$/results/r1/rows", "Primary_Ty"),
  ]);
  await runner.ask("列成表");
  assert.match(model.seen[2]!, /table "root" has rows that are not bound from the data model/);
  assert.match(model.seen[3]!, /component "root" reads "Type" from each row of \/results\/r1\/rows, which its rows do not have/);
  assert.equal(surfaces.length, 1, "only the repaired table is drawn");
  const drawn = surfaces[0]!.nodes().find((node) => node["type"] === "Table")!;
  assert.deepEqual((drawn["rows"] as { Date: string }[]).map((row) => row.Date), ["2015-06-06", "2015-05-02"]);

  await surfaces[0]!.clickRow("root", 1);
  const action = surfaces[0]!.actions.at(-1)!;
  assert.deepEqual([action.name, action.context], ["zoomTo", { layer: "crimes", objectId: 9 }], "the second row's id, resolved against that row");
  await runner.click(action.name, action.context);
  assert.deepEqual(map.calls.at(-1), { method: "goTo", args: ["crimes", { objectIds: [9] }] });
});

test("a macro is expanded to primitives before the checks and the renderer see it: in a template it binds the row, and the model's own component at its end still acts on that row", async () => {
  const { runner, surfaces, ingested } = setup([
    ROBBERIES,
    {
      calls: "send_ui",
      args: {
        ui: [
          'zoom = IconButton("locate", formatString("定位 ${Date}"), Event("zoomTo", {layer: "crimes", objectId: $objectId}))',
          "item = ListItem(leading=Glyph(\"date\"), title=$Primary_Ty, subtitle=$Date, badge=$Primary_Ty, trailing=zoom)",
          "root = Column([Heading($/results/r1/description), List(_template($/results/r1/rows, item))])",
        ].join("\n"),
      },
    },
  ]);
  await runner.ask("2015 年的抢劫案在哪？");

  const components = (ingested[0]![0] as unknown as { createSurface: { components: { component: string }[] } }).createSurface.components;
  assert.deepEqual(components.filter((component) => ["ListItem", "Glyph"].includes(component.component)), [], "no macro reaches the renderer");
  const icon = components.find((component) => component.component === "Icon") as unknown as { name: { svgPath: string } };
  assert.match(icon.name.svgPath, /^M/, "a glyph is the Host's path");
  assert.deepEqual(surfaces[0]!.errors, []);
  const titles = surfaces[0]!.nodes().filter((node) => node.componentId === "item_title").map((node) => node["text"]);
  assert.deepEqual(titles, ["ROBBERY", "ROBBERY"]);
  const zooms = surfaces[0]!.nodes().filter((node) => node.componentId === "zoom");
  await surfaces[0]!.click("zoom", zooms[1]!["dataPath"] as string);
  assert.deepEqual(surfaces[0]!.actions.at(-1)!.context, { layer: "crimes", objectId: 9 });
});

test("every shape the prompt shows compiles against the catalog that brings it, so the prompt never teaches a refused surface; Icon is drawn only from a Glyph", () => {
  const every = answerCatalog(APP_CATALOGS);
  const sendUi = createSendUi(every.catalog, every);
  assert.ok(every.examples.length > 0);
  for (const shape of every.examples) assert.doesNotThrow(() => sendUi.parse(shape.express, "shape"), shape.when);
  // Icon is drawn, but only a Glyph writes it: the model neither picks a font's name nor draws a path.
  assert.throws(() => sendUi.parse('root = Icon({svgPath: "M0 0h24v24z"})', "shape"));
});

test("an answer that keeps an earlier question's condition, by a query or a filter, has it drawn under it by the Host; one whose surface binds only a fresh result does not", async () => {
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
  assert.deepEqual(answers.map((entry) => entry.kind === "assistant" ? entry.caveats : null), [
    undefined, ["Kept from an earlier question: “2015 年的抢劫案” (Year = 2015)"], undefined,
    ["Kept from an earlier question: “2015 年的案件” (Year = 2015)"],
  ]);
});

test("a surface the model places goes to a workspace panel under its key while the page has room and it binds a result; and each turn is told the panels and the ones the user closed", async () => {
  const placed = (key: string, title: string, step = listSurface("r1", "zoomTo", "这是 2015 年的抢劫案。")) =>
    ({ ...step, args: { ...(step as { args: object }).args, place: { key, title } } }) as ScriptStep;
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  let wide = true;
  const { runner, model, surfaces } = setup([
    ROBBERIES, placed("Robbery List", "抢劫案"), placed("robberies", "2015 年的抢劫案"),
    placed("note", "说明", { calls: "send_ui", args: { ui: 'root = Text("没有更多了。")' } }),
    placed("robberies", "抢劫案（新）"),
    placed("robberies", "抢劫案"),
  ], CONNECTION, catalog, undefined, { workspace, canPlace: () => wide });

  await runner.ask("2015 年的抢劫案");
  assert.match(model.seen[0]!, /The workspace beside the map has no panels\./);
  // A malformed key is refused with what to fix, and the repaired call is placed.
  assert.match(model.seen[2]!, /place\.key "Robbery List" is not a short lowercase slug/);
  const [panel] = workspace.getState().panels;
  assert.deepEqual({ key: panel!.key, title: panel!.title, from: panel!.from, shows: panel!.shows }, { key: "robberies", title: "2015 年的抢劫案", from: "turn-1", shows: ["r1"] });
  const placedFrom = (surfaceId: string) => workspace.getState().panels.some((each) => each.from === surfaceId);
  // The chat's surface and the panel's are two, given the same messages.
  assert.equal(surfaces.length, 2);
  assert.deepEqual(surfaces[1]!.tree(), surfaces[0]!.tree());

  // Words stay in the chat, placed or not; the turn was told the panel, never where it is.
  await runner.ask("还有吗？");
  assert.match(model.seen[3]!, /Workspace panels beside the map[^\n]*\n- key "robberies": "2015 年的抢劫案", showing r1/);
  assert.equal(placedFrom("turn-2"), false);
  assert.equal(workspace.getState().panels.length, 1);
  // Nor may the user set it out: an answer goes to the workspace only when it shows a result.
  assert.equal(runner.canPin("turn-2"), false);
  runner.pin("turn-2");
  assert.equal(placedFrom("turn-2"), false);
  assert.equal(runner.canPin("turn-1"), true);

  // Too narrow for a workspace: told so, and the answer stays in the chat.
  wide = false;
  await runner.ask("再列一次");
  assert.match(model.seen[4]!, /There is no workspace on this screen/);
  assert.equal(placedFrom("turn-3"), false);
  assert.equal(workspace.getState().panels[0]!.from, "turn-1");

  // A panel the user closed is told as closed until something is placed on its key again.
  wide = true;
  workspace.close("robberies");
  await runner.ask("再列一次");
  assert.match(model.seen[5]!, /no panels\.\nClosed by the user:\n- key "robberies": "2015 年的抢劫案", showing r1/);
  assert.deepEqual(workspace.getState().closed, []);
  assert.equal(workspace.getState().panels[0]!.from, "turn-4");

  // Pinning an earlier answer sets it out again under its key; pinning the one shown brings it forward.
  runner.pin("turn-1");
  assert.equal(workspace.getState().panels[0]!.from, "turn-1");
  const focus = workspace.getState().focus!.seq;
  runner.pin("turn-1");
  assert.equal(workspace.getState().focus!.seq, focus + 1);
  assert.equal(workspace.getState().panels.length, 1);
});

test("a panel placed to refresh on the filter asks its results again whenever the filter changes, saying under which; the chat's answer keeps what it showed", async () => {
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const placedOn = (result: string) => ({
    calls: "send_ui",
    args: {
      ui: ['row = Text($Primary_Ty)', `root = Column([Text(formatString("案件 — \${/results/${result}/filter}")), List(_template($/results/${result}/rows, row))])`].join("\n"),
      place: { key: "types", title: "各类型案件", refreshOn: ["filter"] },
    },
  });
  const { runner, map, model, surfaces } = setup([
    { calls: "queryFeatures", args: { layer: "crimes", description: "各类型案件数", groupBy: ["Primary_Ty"], statistics: [{ type: "count", as: "count" }] } },
    { calls: "queryFeatures", args: { layer: "crimes", description: "所有年份", groupBy: ["Primary_Ty"], statistics: [{ type: "count", as: "count" }], ignoreFilter: true } },
    { calls: "send_ui", args: { ui: 'row = Text($Primary_Ty)\nroot = List(_template($/results/r2/rows, row))', place: { key: "types", title: "各类型案件", refreshOn: ["filter"] } } },
    placedOn("r1"),
    { says: "这是 2016 年的。" },
  ], CONNECTION, catalog, undefined, { workspace, canPlace: () => true });
  map.filters.set("crimes", { where: "Year = 2015" });
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 2 }]];
  await runner.ask("各类型案件");
  // A result that ignored the filter cannot follow it, which is refused with what to do.
  assert.match(model.seen[3]!, /place\.refreshOn: r2 ran within a base or ignoring the layer's filter/);
  const texts = (surface: HeadlessSurface) => surface.nodes().filter((node) => node["type"] === "Text").map((node) => node["text"]);
  const [chat, panel] = surfaces;
  assert.deepEqual(texts(panel!), ["案件 — Year = 2015", "ROBBERY"]);
  assert.equal(workspace.getState().panels[0]!.note, 'Map filter on "ChicagoCr": Year = 2015');

  // A click sets the filter: no model, and the panel shows what the map draws now, as a new result.
  const calls = model.calls;
  map.counts["Year = 2016"] = 5;
  map.rows = [[{ Primary_Ty: "THEFT", count: 5 }]];
  await runner.click("setLayerFilter", { layer: "crimes", where: "Year = 2016" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(model.calls, calls);
  assert.deepEqual(texts(panel!), ["案件 — Year = 2016", "THEFT"]);
  assert.deepEqual(texts(chat!), ["案件 — Year = 2015", "ROBBERY"], "the chat's answer is what it was answered with");
  const [now] = workspace.getState().panels;
  assert.deepEqual({ shows: now!.shows, note: now!.note }, { shows: ["r3"], note: 'Map filter on "ChicagoCr": Year = 2016' });

  // The next turn is told what the panel shows now, and that it follows the filter.
  await runner.ask("2016 呢？");
  assert.match(model.seen.at(-1)!, /- key "types": "各类型案件", showing r3, asked again when the filter of layer "crimes" changes/);
});

test("a table panel placed to refresh on the view asks again when the view comes to rest, one query at a time; it marks the rows selected by a row or on the map, not those a query highlights", async () => {
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const tableOf = (result: string): ScriptStep => ({
    calls: "send_ui",
    args: {
      ui: `root = Table(rows=$/results/${result}/rows, columns=[{key: "Primary_Ty", label: "类型"}], action=Event("zoomTo", {layer: "crimes", objectId: $objectId}))`,
      place: { key: "in-view", title: "视图内的案件", refreshOn: ["view"] },
    },
  });
  const { runner, map, model, surfaces } = setup([
    ROBBERIES,
    { calls: "queryFeatures", args: { layer: "crimes", description: "视图内的案件", spatial: { view: true } } },
    tableOf("r1"),
    tableOf("r2"),
  ], CONNECTION, catalog, undefined, { workspace, canPlace: () => true });
  await runner.ask("视图里有哪些案件");
  // A result that did not run in the view would never change with it, which is refused with what to do.
  assert.match(model.seen[3]!, /place\.refreshOn: r1 did not run inside the view/);
  const [chat, panel] = surfaces;
  const table = (surface: HeadlessSurface) => surface.nodes().find((node) => node["type"] === "Table")!;
  const selected = (surface: HeadlessSurface) => table(surface)["selected"];
  assert.deepEqual(selected(panel!), [], "the query highlighted its rows, which selects none of them");

  // Selected on the map, or by a row: the panel marks it; the chat's answer never changes.
  map.click({ layerId: "crimes", objectId: 9 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(selected(panel!), [1]);
  assert.equal(selected(chat!), undefined);
  assert.equal(runner.getState().entries.at(-1)!.kind, "assistant", "the panel shows the choice; the chat is not told it");
  // A row of a panel that follows the view selects without moving it, or the panel would be asked again on its own zoom.
  await panel!.clickRow("root", 0);
  const action = panel!.actions.at(-1)!;
  map.calls.length = 0;
  await runner.click(action.name, action.context, action.surfaceId);
  assert.deepEqual(selected(panel!), [0]);
  assert.deepEqual(map.calls.map((call) => call.method), ["highlight"]);

  // Two pans while the first is asked: two queries, the last view's rows, still marked.
  const queries = map.queries().length;
  map.rows = [[{ FID: 4, Primary_Ty: "THEFT" }]];
  map.moveView({ ...map.viewExtent(), xmin: -87.8 });
  map.moveView({ ...map.viewExtent(), xmin: -87.7 });
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  const spatial = map.queries().at(-1)!.spatial;
  assert.deepEqual([map.queries().length - queries, spatial && "extent" in spatial.source ? spatial.source.extent.xmin : undefined], [2, -87.7]);
  assert.deepEqual((table(panel!)["rows"] as { Primary_Ty: string }[]).map((row) => row.Primary_Ty), ["THEFT"]);
  assert.deepEqual(selected(panel!), [0], "feature 4 is still the one highlighted");
  assert.deepEqual(workspace.getState().panels[0]!.shows, ["r4"]);
  assert.equal((table(chat!)["rows"] as unknown[]).length, 2, "the chat's answer is what it was answered with");
});

test("a filter control chooses which group of a breakdown the map draws, by what the app gives it, and in a panel marks the group the filter is set to or all, whoever set it", async () => {
  const workspace = createWorkspace<{ ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void }>();
  const filterOf = (result: string, extra = "", refreshOn?: readonly string[]): ScriptStep => ({
    calls: "send_ui",
    args: {
      ui: `root = Filter(options=$/results/${result}/rows, key="Primary_Ty", ${result === "r2" ? 'detail="count", ' : ""}all="全部类型"${extra})`,
      place: { key: "types", title: "案件类型", ...(refreshOn ? { refreshOn } : {}) },
    },
  });
  const { runner, map, model, surfaces } = setup([
    ROBBERIES,
    { calls: "queryFeatures", args: { layer: "crimes", description: "各类型案件数", groupBy: ["Primary_Ty"], statistics: [{ type: "count", as: "count" }] } },
    filterOf("r1"),
    filterOf("r2", ', choose=Event("ask", {text: "x"})'),
    filterOf("r2", "", ["filter"]),
    filterOf("r2"),
  ], CONNECTION, catalog, undefined, { workspace, canPlace: () => true });
  map.rows = [[{ FID: 1, Primary_Ty: "ROBBERY" }], [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "THEFT", count: 5 }]];
  await runner.ask("按类型看");
  // Each refused with what to do: options of features, a click the model wrote, a panel its own click would ask again.
  assert.match(model.seen[3]!, /filter "root" binds options that are not the rows of a breakdown/);
  assert.match(model.seen[4]!, /a filter sets choose, which the app sets/);
  assert.match(model.seen[5]!, /place\.refreshOn: the surface sets a layer's filter/);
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

test("a widget is made in author mode in one call, its queries asked with its surface, from how it is made, never what it showed, and nothing true only that day; a query matching nothing on a value the layer lacks is refused with the values it has; the app opens its layout's widgets made again, with no model, leaving out one that no longer holds and telling the turn", async () => {
  type Room = { ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void };
  const widget = (key: string, title: string, ui: string, ...queries: object[]): ScriptStep => ({ calls: "send_ui", args: { queries, ui, widget: { key, title, purpose: `${title}，按类型` } } });
  // A number the question asked, said in its description, is not one the answer saw.
  const BY_TYPE = { layer: "crimes", description: "前 10 种案件类型的案件数", groupBy: ["Primary_Ty"], statistics: [{ type: "count", as: "count" }] };
  const map = createFakeMap();
  map.rows = [[{ FID: 4, Date: JUNE_6_2015, Primary_Ty: "ROBBERY" }]];
  const LIST = "row = Text($Primary_Ty)\nroot = List(_template($/results/r1/rows, row))";
  const model = new ScriptedModel([
    widget("robberies", "抢劫案", 'first = Button(Text("第一起"), action=Event("zoomTo", {layer: "crimes", objectId: 4}))\nrow = Text($Primary_Ty)\nroot = Column([Text("共 2 起"), first, List(_template($/results/r1/rows, row))])',
      (ROBBERIES as { readonly args: object }).args),
    widget("recent", "六月以来", LIST, { layer: "crimes", description: "六月以来", where: "Date >= DATE '2015-06-01'" }),
    widget("types", "前 10 种案件类型", 'pick = Button(Text("筛选"), action=Event("setLayerFilter", {ref: $ref}))\nrow = Row([Text($Primary_Ty), pick])\nroot = List(_template($/results/r1/rows, row))', BY_TYPE),
    // Another run: a value guessed in a where clause.
    widget("lower", "抢劫案", LIST, { ...BY_TYPE, description: "抢劫案", where: "Primary_Ty = 'robbery'" }),
    { says: "做不了。" },
  ]);
  const author = createMapAgent({ mode: "author", catalog, session: createMapSession(map, { still: true }), intent: "芝加哥案件", model });
  const outcome = await author.generate({ userText: "各类型案件数，可筛选", history: [], schema: "", mapState: "", surfaceId: "w", widgets: { have: [] } });

  // The map is the app's users': not filtered, zoomed or moved, and no place is found.
  assert.equal(model.boundTools.some((name) => ["setLayerFilter", "clearLayerFilter", "zoomTo", "setLayerVisibility", "openMapTool", "findPlace"].includes(name)), false);
  assert.equal(map.calls.some((call) => call.method === "goTo" || call.method === "highlight"), false);
  // What would be true only today is refused, each with what to do, and repaired in the run.
  const told = model.seen.join("\n");
  assert.match(told, /a "zoomTo" button names features by their ids/);
  assert.match(told, /its words state 2, which its queries do not ask for/);
  assert.match(told, /"六月以来" compares a date to a fixed day \(Date >= DATE '2015-06-01'\)/);
  // Kept: the query as the model called it and the Express as it sent it, numbered from r1.
  assert.ok(outcome.widget);
  assert.deepEqual(outcome.widget.queries, [{ id: "r1", args: BY_TYPE }]);
  assert.deepEqual([outcome.widget.key, outcome.widget.title, outcome.widget.purpose], ["types", "前 10 种案件类型", "前 10 种案件类型，按类型"]);
  assert.match(outcome.widget.ui, /_template\(\$\/results\/r1\/rows, row\)/);
  assert.equal(model.seen.length, 3, "each widget in one call, refused or accepted");
  map.rows = [[], [{ Primary_Ty: "ROBBERY", count: 59 }], [{ FID: 4, Date: JUNE_6_2015, Primary_Ty: "ROBBERY" }]];
  const guessed = await author.generate({ userText: "抢劫案", history: [], schema: "", mapState: "", surfaceId: "w2", widgets: { have: [outcome.widget] } });
  assert.equal(guessed.widget, undefined);
  assert.match(model.seen.at(-1)!, /"抢劫案" could not be asked: it matched nothing\. No feature of "ChicagoCr" has Primary_Ty "robbery"; .* The layer has "ROBBERY"\./);

  // Opening: made again with no model and nothing moved on the map; a widget whose query fails is left out, and said.
  const gone: Widget = { key: "gone", title: "旧组件", purpose: "已删除的图层", queries: [{ id: "r1", args: { layer: "gone", description: "已删除的图层" } }], ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/r1/rows, row))" };
  const room = createWorkspace<Room>();
  const layout: LayoutNode = { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["types", "gone"], share: 40 }] };
  const opened = setup([{ says: "好的。" }], CONNECTION, catalog, undefined, { workspace: room, canPlace: () => true, widgets: { widgets: [outcome.widget, gone], layout } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Opened together, to be set out as the layout says.
  assert.deepEqual(room.getState().panels.map(({ key, from, shows }) => ({ key, from, shows })), [{ key: "types", from: "widget-1", shows: ["r1"] }]);
  assert.deepEqual(room.getState().arrangement?.layout, layout);
  assert.deepEqual(opened.built, [], "no model was asked");
  assert.equal(opened.map.calls.some((call) => call.method === "goTo" || call.method === "highlight"), false);
  assert.deepEqual(opened.surfaces[0]!.errors, []);
  const note = opened.runner.getState().entries.find((entry) => entry.kind === "note");
  assert.match(note?.kind === "note" ? note.text : "", /The widget "旧组件" did not open: "已删除的图层" could not be asked/);

  // Then its panel is the conversation's: the turn is told it, and the widget that did not open.
  await opened.runner.ask("这些是什么？");
  assert.match(opened.model.seen[0]!, /- key "types": "前 10 种案件类型", showing r1/);
  assert.match(opened.model.seen[0]!, /- key "gone": "旧组件" — 已删除的图层 \(it did not open with the app: /);

  // Closed, it opens again from the Widgets menu, made again with no model.
  room.close("types");
  await opened.runner.openWidget("types");
  assert.deepEqual(room.getState().panels.map(({ key, from }) => ({ key, from })), [{ key: "types", from: "widget-3" }]);
  assert.equal(opened.model.seen.length, 1);
});

test("a widget may ask which one: its later queries are asked within the row its Choice chose, inside the layer's filter, over all until then, and a click makes it again within it or all, with no model and nothing done to the map; a Choice outside a widget is refused", async () => {
  type Room = { ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void };
  const BY_TYPE = { layer: "crimes", description: "各类型的案件数", groupBy: ["Primary_Ty"], statistics: [{ type: "count", as: "count" }] };
  const PER_YEAR = { layer: "crimes", description: "所选类型每年的案件数", base: "r1/chosen", groupBy: ["Year"], statistics: [{ type: "count", as: "count" }] };
  const YEARS = "row = Row([Text($Year), Text($count)])\nroot = List(_template($/results/r2/rows, row))";
  const UI = 'row = Row([Text($Year), Text($count)])\npick = Choice(options=$/results/r1/rows, key="Primary_Ty", all="全部类型")'
    + "\nroot = Column([pick, List(_template($/results/r2/rows, row))])";
  const types = [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "THEFT", count: 5 }];
  const years = [{ Year: 2015, count: 7 }];
  const draft = (queries: object[], ui: string, follows = ["filter"]): ScriptStep => ({ calls: "send_ui", args: { queries, ui, widget: { key: "years", title: "每年", purpose: "所选类型每年的案件数", follows } } });

  // Made in author mode: a row fixed by its position, or a choice with nothing to choose it, is refused with what to do.
  const map = createFakeMap();
  map.rows = [types, years, types, years, types, years];
  const model = new ScriptedModel([
    draft([BY_TYPE, { ...PER_YEAR, base: "r1/2" }], YEARS, []),
    draft([BY_TYPE, PER_YEAR], YEARS),
    draft([BY_TYPE, PER_YEAR], UI),
  ]);
  const author = createMapAgent({ mode: "author", catalog, session: createMapSession(map, { still: true }), intent: "芝加哥案件", model });
  const { widget } = await author.generate({ userText: "所选类型每年的案件数", history: [], schema: "", mapState: "", surfaceId: "w", widgets: { have: [] } });
  const told = model.seen.join("\n");
  assert.match(told, /chosen by its position\..*or let the user choose the row: base <id>\/chosen, with a Choice/);
  assert.match(told, /the queries are asked within r1\/chosen, so the surface has one Choice\(options=\$\/results\/r1\/rows/);
  // Kept as it chooses, and asked over all while nothing is chosen.
  assert.deepEqual(widget?.queries, [{ id: "r1", args: BY_TYPE }, { id: "r2", args: PER_YEAR }]);
  assert.equal(map.queries().at(-1)!.where, "1=1");

  const room = createWorkspace<Room>();
  const { runner, model: asked, map: opened, surfaces } = setup([
    { calls: "send_ui", args: { ui: 'root = Choice(options=$/results/r1/rows, key="Primary_Ty", all="全部")' } }, { says: "好的。" },
  ], CONNECTION, catalog, undefined, {
    workspace: room, canPlace: () => true, rows: [types, years, types, years, types, years],
    widgets: { widgets: [widget!], layout: { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["years"], share: 40 }] } },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const choice = () => {
    const node = surfaces.at(-1)!.nodes().find((each) => each["type"] === "Choice")!;
    return { selected: node["selected"], unfiltered: node["unfiltered"] };
  };
  assert.deepEqual(choice(), { selected: [], unfiltered: true });

  // A group chosen: the widget is made again within it and set out under its key; no model, and the map is left alone.
  const panel = surfaces.at(-1)!;
  await panel.clickRow("pick", 1, "options", "choose");
  const action = panel.actions.at(-1)!;
  assert.deepEqual([action.name, action.context], ["chooseInWidget", { ref: "r1/2" }]);
  await runner.click(action.name, action.context, action.surfaceId);
  // The group chosen, inside the layer's filter as all of them were: a widget that follows the filter still can.
  assert.equal(opened.queries().at(-1)!.where, "Primary_Ty = 'THEFT'");
  assert.deepEqual(room.getState().panels.map(({ key, from }) => ({ key, from })), [{ key: "years", from: "widget-2" }]);
  assert.deepEqual(choice(), { selected: [1], unfiltered: false });
  assert.equal(asked.calls, 0);
  assert.equal(opened.calls.some((call) => ["goTo", "highlight", "setFilter"].includes(call.method)), false);

  // All of them again.
  await surfaces.at(-1)!.clickAll("pick");
  const all = surfaces.at(-1)!.actions.at(-1)!;
  await runner.click(all.name, all.context, all.surfaceId);
  assert.equal(opened.queries().at(-1)!.where, "1=1");
  assert.deepEqual(choice(), { selected: [], unfiltered: true });

  // A Choice outside a widget would choose for nothing.
  await runner.ask("按类型选");
  assert.match(asked.seen.join("\n"), /a Choice belongs only in one of the app's widgets/);
});

test("a turn is told the app's widgets and opens one by key, made again with no ui written; what a turn draws on a widget's key is what it shows for the rest of the conversation, the Widgets menu included, until the widget is opened by key again", async () => {
  type Room = { ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void };
  const types: Widget = {
    key: "types", title: "案件类型", purpose: "各类型的案件数",
    queries: [{ id: "r1", args: { layer: "crimes", description: "各类型的案件数", groupBy: ["Primary_Ty"], statistics: [{ type: "count", as: "count" }] } }],
    ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/r1/rows, row))",
  };
  const room = createWorkspace<Room>();
  const { model, runner } = setup([
    { calls: "send_ui", args: { widget: "nope" } },
    { calls: "send_ui", args: { widget: "types", ui: 'root = Text("类型")' } },
    { calls: "send_ui", args: { widget: "types", say: "各类型的案件数。" } },
    ROBBERIES,
    { calls: "send_ui", args: { ...(listSurface("r2") as { readonly args: object }).args, place: { key: "types", title: "抢劫案" } } },
    { calls: "send_ui", args: { widget: "types" } },
  ], CONNECTION, catalog, undefined, { workspace: room, canPlace: () => true, widgets: { widgets: [types] } });
  const panel = () => room.getState().panels.map(({ key, from, title }) => ({ key, from, title }));

  // Told the widgets and how to show one; a key that is none of them, or ui written too, is refused with what to do.
  await runner.ask("有哪些类型？");
  assert.match(model.seen[0]!, /- key "types": "案件类型" — 各类型的案件数\n.*send_ui with widget, its key/);
  assert.match(model.seen.join("\n"), /widget "nope" is not one of the app's widgets: "types"/);
  assert.match(model.seen.join("\n"), /give either ui, to draw a surface, or widget/);
  // Opened by key, it is the answer, made again from its queries and set out under its own key.
  assert.deepEqual(panel(), [{ key: "types", from: "turn-1", title: "案件类型" }]);
  const answered = runner.getState().entries.at(-1);
  assert.equal(answered?.kind === "assistant" ? answered.text : "", "各类型的案件数。");

  // A surface the conversation draws on the widget's key is what the widget shows, and the Widgets menu brings it back, with no model.
  await runner.ask("只看抢劫案");
  assert.deepEqual(panel(), [{ key: "types", from: "turn-2", title: "抢劫案" }]);
  room.close("types");
  const asked = model.seen.length;
  await runner.openWidget("types");
  assert.deepEqual(panel(), [{ key: "types", from: "turn-2", title: "抢劫案" }]);
  assert.equal(model.seen.length, asked);

  // The turn is told so; opened by key, the widget is its author's again, and so is what the menu opens.
  await runner.ask("还原");
  assert.match(model.seen[asked]!, /- key "types": "案件类型" — 各类型的案件数 \(in this conversation it shows one you drew: "抢劫案"\)/);
  assert.deepEqual(panel(), [{ key: "types", from: "turn-3", title: "案件类型" }]);
  room.close("types");
  await runner.openWidget("types");
  assert.deepEqual(panel(), [{ key: "types", from: "widget-1", title: "案件类型" }]);
});

test("widgets written again before anyone asks revise the conversation: what is open and unchanged stays and is not asked again, the rest is made or taken away; once something was asked, only a new conversation takes them", async () => {
  type Room = { ingest(messages: readonly AgentToRendererMessage[]): void; dispose(): void };
  const made = (key: string, description: string): Widget => ({
    key, title: description, purpose: description,
    queries: [{ id: "r1", args: { layer: "crimes", description, groupBy: ["Primary_Ty"], statistics: [{ type: "count", as: "count" }] } }],
    ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/r1/rows, row))",
  });
  const types = made("types", "各类型"), again = made("again", "再一次");
  const beside = (...tabs: string[]): LayoutNode => ({ split: "row", parts: [{ map: true, share: 60 }, { tabs, share: 40 }] });
  const room = createWorkspace<Room>();
  const { map, runner } = setup([{ says: "好的。" }], CONNECTION, catalog, undefined, { workspace: room, canPlace: () => true, widgets: { widgets: [types], layout: beside("types") } });
  const queries = () => map.calls.filter((call) => call.method === "query").length;
  const open = () => room.getState().panels.map(({ key, from }) => ({ key, from }));

  assert.equal(await runner.revise({ widgets: [types, again], layout: beside("types", "again") }), true);
  assert.deepEqual(open(), [{ key: "types", from: "widget-1" }, { key: "again", from: "widget-2" }]);
  assert.equal(queries(), 2, "only the widget added was asked");
  assert.deepEqual(room.getState().arrangement?.layout, beside("types", "again"));

  const changed = { ...types, title: "案件类型" };
  assert.equal(await runner.revise({ widgets: [changed, again], layout: beside("types", "again") }), true);
  assert.deepEqual(open(), [{ key: "again", from: "widget-2" }, { key: "types", from: "widget-3" }], "a changed widget is made again");
  assert.equal(await runner.revise({ widgets: [changed], layout: beside("types") }), true);
  assert.deepEqual(open(), [{ key: "types", from: "widget-3" }]);
  assert.deepEqual(room.getState().closed, [], "taken away, not closed by the user");
  assert.equal(queries(), 3);

  await runner.ask("这些是什么？");
  assert.equal(await runner.revise({ widgets: [changed, again], layout: beside("types", "again") }), false);
  assert.deepEqual(open(), [{ key: "types", from: "widget-3" }]);
});
