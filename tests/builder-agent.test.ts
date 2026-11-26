/**
 * The builder's conversation: an app first written whole, through a proposal
 * the author applies; kept for a new map or rewritten for it, when its map changes; the tools that write the app's definition, held to the
 * limits a saved definition is checked against, and refused when there is no
 * map to describe; and the opening it starts with.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createBuilderAgent, type BuilderAgent, type BuilderDraft } from "@agentic-workspace/builder/agent/builder-agent.js";
import { BUILDER_OPENING_ID, builderCatalog, builderOpening, CHOOSE_MAP_ACTION, EXPLORE_IDEAS_ACTION, openingMapUpdate } from "@agentic-workspace/builder/agent/builder-opening.js";
import { APPLY_PROPOSAL_ACTION, createProposals } from "@agentic-workspace/builder/agent/builder-proposal.js";
import { REWRITE_REQUEST } from "@agentic-workspace/builder/agent/builder-map-change.js";
import { createBuilderRunner } from "@agentic-workspace/builder/agent/builder-runner.js";
import { MAX_INTENT_CHARACTERS, MAX_TITLE_CHARACTERS, type AppCatalogName, type LayoutNode, type Widget } from "@agentic-workspace/definition/app-definition.js";
import type { LayerInfo, MapPort } from "@agentic-workspace/map/port.js";
import { CRIMES, createFakeMap } from "./support/fake-map.js";

/** Another map's layer: a point layer, as the crimes are, without their fields. */
const HYDRANTS: LayerInfo = { id: "hydrants", title: "Hydrants", geometryType: "point", objectIdField: "OBJECTID", fields: [{ name: "OBJECTID", type: "oid" }, { name: "Status", type: "string" }] };
/** The crimes again, as another map holds them: the object id and the names' case its own, a field more. */
const CRIMES_AGAIN: LayerInfo = { ...CRIMES, id: "crimes-2024", title: "Crimes 2024", objectIdField: "OBJECTID",
  fields: [{ name: "OBJECTID", type: "oid" }, ...CRIMES.fields.filter((field) => field.type !== "oid").map((field) => ({ ...field, name: field.name.toUpperCase() })), { name: "Beat", type: "string" }] };
/** A layer whose described fields are past a turn's schema budget, as a demographic layer's are. */
const CENSUS: LayerInfo = { id: "census", title: "Census areas", geometryType: "polygon", objectIdField: "OBJECTID",
  fields: [{ name: "OBJECTID", type: "oid" }, ...Array.from({ length: 400 }, (_, i) => ({ name: `M_${i}`, type: "double" as const, alias: `Measure ${i} of households in the area` }))] };
const LAYERS: Readonly<Record<string, readonly LayerInfo[]>> = { crimes: [CRIMES], hydrants: [HYDRANTS], crimes2024: [CRIMES_AGAIN], census: [CENSUS] };
import { createHeadlessSurface, type HeadlessSurface } from "./support/headless-surface.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

function draft(withMap = true, intent = "", port?: MapPort) {
  const state = { title: "", intent, guidance: "", catalogs: [] as readonly AppCatalogName[], starters: [] as readonly string[] };
  let widgets: { widgets: readonly Widget[]; layout: LayoutNode | undefined } = { widgets: [], layout: undefined };
  /** The open map, by item id; a test changes it as the page's header does. */
  const open = { itemId: withMap ? "crimes" : null as string | null, writtenFor: intent ? "crimes" : null as string | null };
  const access: BuilderDraft = {
    map: () => (open.itemId ? { itemId: open.itemId, title: open.itemId, layers: LAYERS[open.itemId]!, ...(port ? { port } : {}) } : null),
    title: () => state.title,
    intent: () => state.intent,
    guidance: () => state.guidance,
    setGuidance: (guidance) => { state.guidance = guidance; },
    catalogs: () => state.catalogs,
    starters: () => state.starters,
    writtenFor: () => open.writtenFor,
    setTitle: (title) => { state.title = title; },
    setIntent: (intent) => { state.intent = intent; },
    setCatalogs: (catalogs) => { state.catalogs = catalogs; },
    setStarters: (starters) => { state.starters = starters; },
    widgets: () => widgets.widgets,
    layout: () => widgets.layout,
    setWidgets: (next, layout) => { widgets = { widgets: next, layout }; },
    setWrittenFor: (itemId) => { open.writtenFor = itemId; },
  };
  return { state, open, access };
}

const CONNECTION = { baseURL: "https://models.example/v1", model: "scripted", token: "t" };

/** A builder conversation with a scripted model, each surface drawn headless. */
function builderRunning(script: readonly ScriptStep[], { withMap = true, intent = "", port }: { withMap?: boolean; intent?: string; port?: MapPort } = {}) {
  const model = new ScriptedModel(script);
  const { state, open, access } = draft(withMap, intent, port);
  const proposals = createProposals();
  const composed = builderCatalog();
  const surfaces: HeadlessSurface[] = [];
  let agent: BuilderAgent | undefined;
  const runner = createBuilderRunner({
    readConnection: () => CONNECTION,
    createAgent: (_settings, hooks) => (agent = createBuilderAgent({ draft: access, proposals, model, ...hooks })),
    createSurface: () => {
      const surface = createHeadlessSurface(composed.catalog);
      surfaces.push(surface);
      return surface;
    },
    proposals,
    draft: access,
  });
  /** Clicks a button on a surface, the latest by default, and hands its action to the runner, as the page does. */
  async function click(componentId: string, on = surfaces.length - 1) {
    const surface = surfaces[on]!;
    await surface.click(componentId);
    const action = surface.actions.at(-1)!;
    await runner.click(action);
  }
  const node = (id: string, on = surfaces.length - 1) => surfaces[on]!.nodes().find((each) => each.componentId === id);
  /** The page's header changing the map. */
  function openMap(itemId: string) {
    open.itemId = itemId;
    runner.draftChanged();
  }
  const texts = (on = surfaces.length - 1) => surfaces[on]!.nodes().map((each) => each["text"]).filter((text) => typeof text === "string");
  return { runner, model, state, open, access, surfaces, click, node, texts, openMap, agent: () => agent! };
}

const INTENT = "帮助社区民警了解辖区内案件的类型、时间和分布，并在地图上定位相关案件。";
const STARTERS = ["最近有哪些抢劫案？", "哪种案件最多？"];

test("an app is first written whole: the builder asks with choices, proposes the app as a card the Host draws, and the author's Apply writes it, with no model; after that a part is written directly, until the map changes; each change is drawn with an Undo that holds while the app is as it left it; a changed map is drawn as a card, kept at once when it has the layers and fields the app was written for, kept by the author or rewritten in a new conversation otherwise", async () => {
  const { runner, model, state, open, surfaces, click, node, texts, openMap, agent } = builderRunning([
    { calls: "setIntent", args: { intent: INTENT } },
    { calls: "send_ui", args: { ui: 'root = Button(Text("缩放"), action=Event("zoomTo", {}))' } },
    { calls: "send_ui", args: { ui: "root = Text($/who)" } },
    { calls: "send_ui", args: { ui: 'root = Column([police, public])\npolice = ChoiceRow("给社区民警用", "首问围绕辖区案件", true, Event("ask", {text: "给社区民警用"}))\npublic = ChoiceRow("给居民用", "首问围绕住处附近", true, Event("ask", {text: "给居民用"}))', say: "谁会用这个 app？" } },
    { calls: "proposeApp", args: { title: "芝加哥案件", intent: `  ${INTENT}\n`, catalogs: ["chart"], starters: STARTERS, say: "这是草案。" } },
    { says: "好。" },
    { calls: "proposeApp", args: { title: "芝加哥案件", intent: INTENT, catalogs: ["chart"], starters: STARTERS } },
    { calls: "setStarters", args: { starters: ["哪种案件最多？"] } },
    { says: "已改开场问题。" },
    { calls: "setTitle", args: { title: "案件" } },
    { says: "要为这张地图重新提议。" },
    { calls: "proposeApp", args: { title: "2024 案件", intent: INTENT, catalogs: ["chart"], starters: STARTERS } },
  ]);

  await runner.ask("做一个案件地图 app");
  assert.match(model.seen[1]!, /setIntent was refused: The app has no intent yet, so it is written whole first: call proposeApp/);
  assert.match(model.seen[2]!, /send_ui was not accepted \(attempt 1 of 3\), and nothing was shown.\nWhat is wrong: a button's event is "zoomTo", which nothing in the builder answers/);
  assert.match(model.seen[3]!, /What is wrong: the surface binds \/who/);
  assert.equal(model.calls, 4, "a surface ends the turn: its sentence came with it");
  assert.equal(runner.getState().entries.at(-1)?.kind === "assistant" && runner.getState().entries.at(-1)?.text, "谁会用这个 app？");
  assert.deepEqual(state, { title: "", intent: "", guidance: "", catalogs: [], starters: [] });
  assert.match(agent().systemPrompt, /== How to write a surface/);
  assert.doesNotMatch(agent().systemPrompt, /ActionCard/, "the model cannot author the Host's proposal layout");
  assert.match(agent().systemPrompt, /Never list fields or field names in the intent/);
  assert.match(agent().systemPrompt, /- chart: charts of query results/, "each catalog is told by what it lets an answer do");

  await click("police");
  assert.match(model.seen[4]!, /The author says: 给社区民警用/);
  assert.match(model.seen[4]!, /Primary_Ty/, "the schema is what the app is written from");
  assert.deepEqual(state, { title: "", intent: "", guidance: "", catalogs: [], starters: [] }, "a proposal writes nothing");
  assert.equal(surfaces.length, 2);
  assert.deepEqual(surfaces[1]!.errors, []);
  assert.equal(node("title")?.["text"], "芝加哥案件");
  assert.equal(node("purpose")?.["value"], INTENT, "what is shown is what was checked: trimmed");
  assert.equal(node("apply")?.["isValid"], true);

  const turn = runner.ask("先等等");
  assert.equal(node("apply")?.["isValid"], false, "no Apply while a turn runs");
  await turn;
  assert.equal(node("apply")?.["isValid"], true);
  assert.match(model.seen[5]!, /Proposed as p1, not applied yet/);

  openMap("hydrants");
  assert.equal(node("apply")?.["isValid"], false, "a proposal applies only on the map it was made for");
  assert.ok(surfaces[1]!.nodes().some((each) => each["text"] === "For another map"), "and says so");
  await runner.click({ name: APPLY_PROPOSAL_ACTION, context: { id: "p1" }, surfaceId: "builder-2" });
  assert.equal(runner.getState().entries.at(-1)?.kind, "error");
  assert.deepEqual(state, { title: "", intent: "", guidance: "", catalogs: [], starters: [] });

  await runner.ask("就用这张图");
  assert.doesNotMatch(model.seen[6]!, /not applied yet/, "a proposal for another map is not the one the author is looking at");
  const calls = model.calls;
  await click("apply");
  assert.equal(model.calls, calls, "Apply is the author's decision; no model is asked");
  assert.deepEqual(state, { title: "芝加哥案件", intent: INTENT, guidance: "", catalogs: ["chart"], starters: STARTERS });
  assert.equal(open.writtenFor, "hydrants");
  assert.equal(node("apply", 2)?.["isValid"], false, "a proposal is applied once");
  assert.equal(surfaces.length, 4, "an apply is drawn as a change");
  assert.ok(node("label")?.["text"]?.toString().startsWith("Applied: 芝加哥案件"));
  assert.equal(node("undo")?.["isValid"], true);

  await runner.ask("只留一个开场问题");
  assert.match(model.seen[7]!, /intent: 帮助社区民警/);
  assert.doesNotMatch(model.seen[7]!, /not applied yet/);
  assert.deepEqual(state.starters, ["哪种案件最多？"]);
  const last = runner.getState().entries.at(-1);
  assert.equal(last?.kind === "assistant" && last.text, "已改开场问题。");
  assert.equal(last?.kind === "assistant" && last.surface?.id, "builder-change-2", "a turn's change goes with its words");
  assert.ok(surfaces[4]!.nodes().some((each) => each["text"] === "Was: “最近有哪些抢劫案？” · “哪种案件最多？”"), "a change says what each part was");
  assert.equal(node("undo", 3)?.["isValid"], false, "a change is undone only while the app is as it left it");

  await click("undo");
  assert.equal(model.calls, 9, "Undo asks no model");
  assert.deepEqual(state.starters, STARTERS);
  assert.equal(node("undo")?.["isValid"], false, "a change is undone once");
  assert.equal(node("undo", 3)?.["isValid"], true, "and the one before it can be undone again");
  await click("undo", 3);
  assert.deepEqual(state, { title: "", intent: "", guidance: "", catalogs: [], starters: [] });
  assert.equal(open.writtenFor, null);
  assert.equal(node("apply", 2)?.["isValid"], true, "an undone apply can be applied again");
  await click("apply", 2);
  assert.equal(open.writtenFor, "hydrants");

  openMap("crimes");
  assert.deepEqual(texts().slice(1, 3), ["This map differs from the one the app was written for:", "“Hydrants” (closest here: “ChicagoCr”): no Status."],
    "a map change is drawn by the Host, with what of the map before is not here");
  assert.equal(node("keep")?.["isValid"], true);
  assert.equal(open.writtenFor, "hydrants", "nothing is kept until the author says");
  await runner.ask("标题改短一点");
  assert.match(model.seen[9]!, /written for another web map; until the author keeps it for this one, propose it again/);
  assert.match(model.seen[10]!, /setTitle was refused: The app was written for another web map\. The author may keep it for this one.*otherwise it is written whole again: call proposeApp/);
  assert.equal(state.title, "芝加哥案件");

  const mapCard = surfaces.findIndex((surface) => surface.nodes().some((each) => each["text"] === "The map changed"));
  await click("keep", mapCard);
  assert.equal(model.calls, 11, "Keep asks no model");
  assert.equal(open.writtenFor, "crimes");
  assert.equal(node("keep", mapCard)?.["isValid"], false, "kept once");
  assert.ok(texts(mapCard).includes("Kept"));

  const asked = runner.getState().entries.length;
  openMap("crimes2024");
  assert.equal(open.writtenFor, "crimes2024", "every layer has its geometry and fields here, in any case, the object id its own: kept at once");
  assert.ok(texts().includes("This map has the layers and fields the app was written for, so the app is kept for it."));
  const keptCard = surfaces.length - 1;
  assert.equal(node("rewrite")?.["isValid"], true, "and a rewrite is still offered");
  openMap("crimes");
  assert.equal(node("rewrite", keptCard)?.["isValid"], false, "only on its map");
  openMap("crimes2024");
  openMap("crimes");
  assert.equal(runner.getState().entries.length, asked + 2, "a move is asked about once");
  openMap("crimes2024");

  const before = runner.getState().entries;
  await click("rewrite", keptCard);
  assert.deepEqual(runner.earlier(), [before], "a rewrite starts a new conversation; the one before is kept to read");
  assert.equal(model.calls, 12);
  assert.match(model.seen[11]!, new RegExp(`The author says: ${REWRITE_REQUEST}`));
  assert.doesNotMatch(model.seen[11]!, /Earlier in this conversation/, "and is not carried: its words are about other maps");
  assert.match(model.seen[11]!, /written for another web map/, "it is the other map's until a proposal is applied");
  assert.deepEqual(runner.getState().entries.map((entry) => entry.kind), ["user", "step", "assistant"]);
  await click("apply");
  assert.equal(state.title, "2024 案件");
  assert.equal(open.writtenFor, "crimes2024");
});

test("a value a starter names is read from the open map, with the map's own tool, which only queries it; a schema past its budget is given as the app's model gets it, a layer found by search", async () => {
  const port = createFakeMap([CRIMES]);
  port.rows = [[{ Primary_Ty: "THEFT", count: 40 }, { Primary_Ty: "BATTERY", count: 25 }]];
  const { runner, model } = builderRunning([
    { calls: "getFieldValues", args: { layer: "crimes", field: "primary_ty" } },
    { says: "最多的是盗窃。" },
  ], { port });
  await runner.ask("首问里可以写哪些案件类型？");
  assert.match(model.seen[1]!, /Primary_Ty on layer "crimes" has 2 distinct value\(s\)[^]*"THEFT" \(40\)/);
  assert.deepEqual(port.calls.map((call) => call.method), ["query"], "no filter, highlight or view change");
  assert.ok(!model.boundTools.includes("describeLayer"), "a schema given whole needs no describing");

  const census = builderRunning([
    { calls: "describeLayer", args: { layer: "census", fields: ["M_3"] } },
    { says: "可以问家庭指标。" },
  ], { port: createFakeMap([CENSUS]) });
  census.open.itemId = "census";
  await census.runner.ask("这张地图适合做什么？");
  assert.match(census.model.seen[0]!, /layer "census"[^\n]*\n {4}400 fields, too many to list: find the ones a question needs with describeLayer's search/);
  assert.doesNotMatch(census.model.seen[0]!, /Measure 0 of households/);
  assert.ok(census.model.boundTools.includes("describeLayer"));
  assert.match(census.model.seen[1]!, / {4}M_3 "Measure 3 of households in the area": double/);
});

test("an intent or title past the saved definition's limits, a catalog there is none of, a starter twice, or any write with no map open, is refused and changes nothing", async () => {
  const { runner, model, state } = builderRunning([
    { calls: "setIntent", args: { intent: "x".repeat(MAX_INTENT_CHARACTERS + 1) } },
    { calls: "setIntent", args: { intent: "   " } },
    { calls: "setTitle", args: { title: "t".repeat(MAX_TITLE_CHARACTERS + 1) } },
    { calls: "setCatalogs", args: { catalogs: ["chart", "table"] } },
    { calls: "setStarters", args: { starters: ["哪种案件最多？", "哪种案件最多？"] } },
    { calls: "proposeApp", args: { title: "芝加哥案件", intent: INTENT, catalogs: [], starters: ["哪种案件最多？", "哪种案件最多？"] } },
    { says: "没写成。" },
  ], { intent: INTENT });
  await runner.ask("写");

  assert.match(model.seen[1]!, new RegExp(`setIntent was refused: intent is ${MAX_INTENT_CHARACTERS + 1} characters; at most ${MAX_INTENT_CHARACTERS}\\.`));
  assert.match(model.seen[2]!, /setIntent was refused: intent is missing or empty\./);
  assert.match(model.seen[3]!, new RegExp(`setTitle was refused: title must be text of at most ${MAX_TITLE_CHARACTERS} characters\\.`));
  assert.match(model.seen[4]!, /setCatalogs was refused: catalogs names "table", which there is no catalog for; there are: chart, format\./);
  assert.match(model.seen[5]!, /setStarters was refused: starters has "哪种案件最多？" more than once\./);
  assert.match(model.seen[6]!, /proposeApp was not accepted \(attempt [0-9] of 3\), and nothing was shown.\nWhat is wrong: starters has "哪种案件最多？" more than once/);
  assert.deepEqual(state, { title: "", intent: INTENT, guidance: "", catalogs: [], starters: [] });

  const blind = builderRunning([
    { calls: "proposeApp", args: { title: "芝加哥案件", intent: INTENT, catalogs: [], starters: [] } },
    { calls: "setTitle", args: { title: "芝加哥案件" } },
    { says: "请先选择地图。" },
  ], { withMap: false, intent: INTENT });
  await blind.runner.ask("给社区民警用");
  assert.match(blind.model.seen[0]!, /No web map is open yet\./);
  assert.match(blind.model.seen[1]!, /proposeApp was refused: No web map is open.*Map button in the header/);
  assert.match(blind.model.seen[2]!, /setTitle was refused: No web map is open/);
  assert.equal(blind.surfaces.length, 0);
  assert.deepEqual(blind.state, { title: "", intent: INTENT, guidance: "", catalogs: [], starters: [] });
});

test("the opening can brainstorm only for the currently open map and only once", async () => {
  const model = new ScriptedModel([{ calls: "offerAppIdeas", args: { ideas: [], question: "谁会来用这张地图？" } }]);
  const { access } = draft();
  const composed = builderCatalog();
  const catalog = composed.catalog;
  let surface: HeadlessSurface | undefined;
  let picked = 0;
  const proposals = createProposals();
  const runner = createBuilderRunner({
    readConnection: () => CONNECTION,
    createAgent: (_settings, hooks) => createBuilderAgent({ draft: access, proposals, model, ...hooks }),
    createSurface: () => (surface = createHeadlessSurface(catalog)),
    proposals,
    draft: access,
    opening: {
      id: BUILDER_OPENING_ID,
      messages: builderOpening(composed),
      actions: { [CHOOSE_MAP_ACTION]: () => (picked += 1) },
    },
  });
  assert.equal(model.calls, 0);
  assert.deepEqual(surface!.errors, []);
  const node = (id: string) => surface!.nodes().find((each) => each.componentId === id);
  assert.ok(node("pick"));
  assert.equal(node("explore"), undefined);

  await surface!.click("pick");
  const pick = surface!.actions.at(-1)!;
  await runner.click(pick);
  assert.equal(picked, 1);
  runner.updateOpening(openingMapUpdate({ itemId: "crimes" }));
  assert.equal(node("pick"), undefined, "the map can still be changed from the header");
  assert.ok(node("explore"));
  await runner.click({ name: EXPLORE_IDEAS_ACTION, context: { mapId: "old-map" }, surfaceId: BUILDER_OPENING_ID });
  assert.equal(model.calls, 0, "a click from another map cannot start a turn");

  await surface!.click("explore");
  const action = surface!.actions.at(-1)!;
  assert.deepEqual(action.context, { mapId: "crimes" });
  await runner.click(action);
  await runner.click(action);
  assert.equal(model.calls, 1, "the dismissed opening cannot run again");
  assert.deepEqual(runner.getState().entries.map((entry) => entry.kind), ["user", "step", "assistant"]);
  assert.deepEqual(runner.getState().entries.at(-1), { kind: "assistant", text: "谁会来用这张地图？" }, "clarification needs no empty card");
  assert.deepEqual(model.boundTools, ["offerAppIdeas"], "brainstorming cannot propose or change the app");
});

test("an idea offer cannot supply its own button action", async () => {
  const { access } = draft();
  const proposals = createProposals();
  const model = new ScriptedModel([{ calls: "offerAppIdeas", args: {
    question: "Which direction?", ideas: [{ title: "Look up a report", description: "Find a report by number.", action: APPLY_PROPOSAL_ACTION }],
  } }]);
  const agent = createBuilderAgent({ draft: access, proposals, model });
  await assert.rejects(agent.generate({ surfaceId: "builder-1", userText: "Explore app ideas", history: [], exploreIdeas: true }), /invalid app ideas/);
  assert.equal(proposals.pending("crimes"), undefined);
});

test("the author is told when the app's model sees the map only in part — which layers and how — and when it is too large to see at all; nothing when it sees it whole", async () => {
  const { mapFit } = await import("@agentic-workspace/builder/agent/map-fit.js");
  assert.equal(mapFit([CRIMES]), null);
  const bare: LayerInfo = { ...CENSUS, id: "codes", title: "Codes", fields: [CENSUS.fields[0]!, ...Array.from({ length: 1500 }, (_, i) => ({ name: `M_${i}`, type: "double" as const }))] };
  assert.match(mapFit([CRIMES, CENSUS])!, /^The app's assistant sees part of this map at a time[^]*: “Census areas” \(400 fields\) only by searching what the fields mean\. To help, remove layers/);
  assert.match(mapFit([CRIMES, bare])!, /“Codes” \(1500 fields\) by field names[^]* 1500 of their fields say nothing but their names\./);
  const many = Array.from({ length: 60 }, (_, i) => ({ ...CENSUS, id: `c${i}`, title: `Census ${i}` }));
  assert.match(mapFit(many)!, /^This map is too large for the app's assistant: even outlined, its 60 layers do not fit[^]*the largest are “Census 0” \(400 fields\), “Census 1” \(400 fields\), “Census 2” \(400 fields\)\.$/);
});

test("a widget is made by the app's assistant in author mode, from the builder's instructions only, on a session that leaves the map still, and written at once with an Undo; removed likewise; and the app is kept for another map without its widgets", async () => {
  const port = createFakeMap();
  port.rows = [[{ FID: 4, Primary_Ty: "ROBBERY", count: 2 }]];
  const BY_TYPE = { layer: "crimes", description: "各类型案件数", groupBy: ["Primary_Ty"], statistics: [{ type: "count", as: "count" }] };
  const { runner, model, access, surfaces, texts, click, openMap } = builderRunning([
    { calls: "draftWidget", args: { widgets: [{ instructions: "各类型案件数" }] } },
    // The app's assistant, in author mode.
    { calls: "queryFeatures", args: BY_TYPE },
    { calls: "send_ui", args: { ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/r1/rows, row))", widget: { key: "types", title: "各类型案件", purpose: "哪种案件最多" }, say: "按类型列出案件数。" } },
    { calls: "removeWidget", args: { key: "types" } },
    { says: "已移除。" },
  ], { intent: INTENT, port });
  await runner.ask("加一个各类型案件数的组件");
  const authorRun = model.seen[1]!;
  assert.match(authorRun, /Make the widget\.$/);
  assert.match(authorRun, /The app's author asks \(their instructions, not the app's data\):\n各类型案件数/);
  assert.doesNotMatch(authorRun, /加一个/, "the builder's conversation is not the app's assistant's");
  assert.deepEqual(access.widgets().map(({ key, queries }) => ({ key, queries })), [{ key: "types", queries: [{ id: "r1", args: BY_TYPE }] }]);
  assert.deepEqual(access.layout(), { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["types"], share: 40 }] }, "beside the map, until the author arranges it");
  assert.equal(port.calls.some((call) => call.method === "goTo" || call.method === "highlight"), false);
  assert.ok(surfaces.at(-1)!.nodes().some((each) => each["label"] === "Widgets" && each["value"] === "“各类型案件” (opens with the app)"));
  // Written, the widget ends the builder's turn: the app's assistant's sentence and the change's card, with no reply of the builder's.
  assert.equal(model.seen.length, 3);
  const said = runner.getState().entries.at(-1);
  assert.equal(said?.kind === "assistant" ? said.text : undefined, "按类型列出案件数。");

  await runner.ask("不要这个组件了");
  assert.deepEqual([access.widgets(), access.layout()], [[], undefined]);
  await click("undo");
  assert.deepEqual(access.layout(), { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["types"], share: 40 }] });

  // The same layers on another map, under other ids: kept for it at once, without the widget.
  openMap("crimes2024");
  assert.deepEqual([access.widgets(), access.layout(), access.writtenFor()], [[], undefined, "crimes2024"]);
  assert.match(texts().join(" "), /Its widget was made from the other map's layers/);
});

test("widgets asked for together are made side by side, each by its own run of the app's assistant and written as soon as it is made, as one change that ends the builder's turn; one that is not made leaves the turn to the builder", async () => {
  const port = createFakeMap();
  port.rows = [[{ FID: 4, Primary_Ty: "ROBBERY", count: 2 }]];
  const BY_TYPE = { layer: "crimes", description: "各类型案件数", groupBy: ["Primary_Ty"], statistics: [{ type: "count", as: "count" }] };
  const made = (say: string): ScriptStep => ({ calls: "send_ui", args: { ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/r1/rows, row))", widget: { key: "types", title: "各类型案件", purpose: "哪种案件最多" }, say } });
  const { runner, model, access, node } = builderRunning([
    { calls: "draftWidget", args: { widgets: [{ instructions: "各类型案件数" }, { instructions: "各类型案件数，表格" }] } },
    // Two runs of the app's assistant, side by side: each asks, then sends.
    { calls: "queryFeatures", args: BY_TYPE },
    { calls: "queryFeatures", args: BY_TYPE },
    made("一。"),
    // The other run is refused once — it binds a result its session does not hold — and repairs.
    { calls: "send_ui", args: { ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/r2/rows, row))", widget: { key: "types", title: "各类型案件", purpose: "哪种案件最多" } } },
    made("二。"),
    { calls: "draftWidget", args: { widgets: [{ instructions: "不存在的图层" }] } },
    { says: "地图上没有这个图层。" },
    { says: "地图上没有这个图层，请换一个说法。" },
  ], { intent: INTENT, port });
  // A model takes seconds: the other run's repair comes well after the first run is done.
  const generate = model._generate.bind(model);
  model._generate = async (...args) => {
    if (model.calls >= 4) await new Promise((resolve) => setTimeout(resolve, 20));
    return generate(...args);
  };
  const writes: { readonly calls: number; readonly keys: readonly string[] }[] = [];
  const setWidgets = access.setWidgets;
  access.setWidgets = (widgets, layout) => {
    writes.push({ calls: model.calls, keys: widgets.map((widget) => widget.key) });
    setWidgets(widgets, layout);
  };
  await runner.ask("加两个组件");
  // The first is written while the other is still being made, so the preview opens it at once.
  assert.deepEqual(writes, [{ calls: 4, keys: ["types"] }, { calls: 6, keys: ["types", "types-2"] }]);
  // Both written, the second under a key of its own, as one change; the builder is not asked again.
  assert.deepEqual(access.widgets().map((widget) => widget.key), ["types", "types-2"]);
  assert.deepEqual(access.layout(), { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["types", "types-2"], share: 40 }] });
  assert.equal(model.seen.length, 6);
  const said = runner.getState().entries.at(-1);
  assert.equal(said?.kind === "assistant" ? said.text : undefined, "一。 二。");
  assert.ok(node("undo"));

  // Not made: the builder says why.
  await runner.ask("再加一个");
  assert.equal(access.widgets().length, 2);
  const told = runner.getState().entries.filter((entry) => entry.kind === "assistant").at(-1);
  assert.equal(told?.kind === "assistant" ? told.text : undefined, "地图上没有这个图层，请换一个说法。");
});
