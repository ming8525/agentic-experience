/**
 * The builder's conversation: an app first written whole, with its surfaces, as
 * a change the author can undo; kept for a new map or rewritten for it, when its map changes; the tools that write the app's definition, held to the
 * limits a saved definition is checked against, and refused when there is no
 * map to describe; and the opening it starts with.
 */

import assert from "node:assert/strict";
import { describeLayout } from "@agentic-workspace/definition/layout.js";
import test from "node:test";

import { createBuilderAgent, type BuilderAgent, type BuilderDraft } from "@agentic-workspace/builder/agent/builder-agent.js";
import { BUILDER_OPENING_ID, builderCatalog, builderOpening, CHOOSE_MAP_ACTION, EXPLORE_IDEAS_ACTION, openingMapUpdate } from "@agentic-workspace/builder/agent/builder-opening.js";
import { buildCard, UNDO_CHANGE_ACTION, type DraftParts } from "@agentic-workspace/builder/agent/builder-changes.js";
import { REWRITE_REQUEST } from "@agentic-workspace/builder/agent/builder-map-change.js";
import { checkQuestions, questionsCard } from "@agentic-workspace/builder/agent/builder-ask.js";
import { appCard, appCardUpdate, appSummary, type AppCardState } from "@agentic-workspace/builder/agent/builder-app-card.js";
import { EDIT_PLAN_ACTION, MAX_PLAN_SHOWS } from "@agentic-workspace/builder/agent/builder-plan.js";
import { createBuilderRunner } from "@agentic-workspace/builder/agent/builder-runner.js";
import type { ChatEntry } from "@agentic-workspace/chat/transcript.js";
import { watchRefusals, type Refusal } from "@agentic-workspace/core/model/refusals.js";
import { checkLayout, MAX_INTENT_CHARACTERS, MAX_OPEN_SURFACES, MAX_TITLE_CHARACTERS, type LayoutNode, type SavedSurface } from "@agentic-workspace/definition/app-definition.js";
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
import { coverageOf, missingKinds } from "@agentic-workspace/app-agent/surface-interactions.js";

function draft(withMap = true, intent = "", port?: MapPort) {
  const state: { -readonly [part in keyof DraftParts]: DraftParts[part] } = {
    title: "", intent, guidance: "", catalogs: [], starters: [], surfaces: [], layout: undefined, writtenFor: intent ? "crimes" : null,
  };
  /** The open map, by item id; a test changes it as the page's header does. */
  const open = { itemId: withMap ? "crimes" : null as string | null };
  const access: BuilderDraft = {
    map: () => (open.itemId ? { itemId: open.itemId, title: open.itemId, layers: LAYERS[open.itemId]!, ...(port ? { port } : {}) } : null),
    get: () => ({ ...state }),
    update: (next) => { Object.assign(state, next); },
  };
  return { state, open, access };
}

/** The parts a tool writes one at a time. */
const onePartWrites = ({ title, intent, guidance, catalogs, starters }: DraftParts) => ({ title, intent, guidance, catalogs, starters });

const CONNECTION = { baseURL: "https://models.example/v1", model: "scripted", token: "t" };

/** A builder conversation with a scripted model, each surface drawn headless. */
function builderRunning(script: readonly ScriptStep[], { withMap = true, intent = "", port, onAnswerOther, onShowSurface }: { withMap?: boolean; intent?: string; port?: MapPort; onAnswerOther?: () => void; onShowSurface?: (key: string) => void } = {}) {
  const model = new ScriptedModel(script);
  const { state, open, access } = draft(withMap, intent, port);
  const composed = builderCatalog();
  const surfaces: HeadlessSurface[] = [];
  let agent: BuilderAgent | undefined;
  const runner = createBuilderRunner({
    readConnection: () => CONNECTION,
    createAgent: (_settings, hooks) => (agent = createBuilderAgent({ draft: access, model, ...hooks })),
    createSurface: () => {
      const surface = createHeadlessSurface(composed.catalog);
      surfaces.push(surface);
      return surface;
    },
    draft: access,
    ...(onAnswerOther ? { onAnswerOther } : {}),
    ...(onShowSurface ? { onShowSurface } : {}),
  });
  /** Clicks a button on a surface, the latest by default, and hands its action to the runner, as the page does. */
  async function click(componentId: string, dataPath?: string, on = surfaces.length - 1) {
    const surface = surfaces[on]!;
    await surface.click(componentId, dataPath);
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

/** The surface agent, sending a saved surface whole: a breakdown of `layer` by `field`, a ui binding it, and its names. */
const surfaceMade = (layer: string, field: string, key: string, say?: string): ScriptStep => ({ calls: "send_ui", args: {
  data: [{ query: { layer, description: `各${field}数`, groupByFieldsForStatistics: [field], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } }],
  ui: `row = Text($${field})\nroot = List(_template($/results/d1/rows, row))`,
  key, title: `各${field}`, purpose: "哪种最多", ...(say ? { say } : {}),
} });
/** The builder, in its one round on what the app's surfaces do not let its users do, doing without `kinds`. */
const doneWithout = (...kinds: readonly string[]): ScriptStep => ({ calls: "declineInteractions", args: { declined: kinds.map((kind) => ({ kind, why: "这个应用用不到。" })) } });
const ALL_KINDS = ["find", "narrow", "inspect", "orient"] as const;

/** The surface agent, sending a breakdown of crimes by type under a sentence of its own, the same each time. */
const noted = (key: string): ScriptStep => ({ calls: "send_ui", args: {
  data: [{ query: { layer: "crimes", description: "各Primary_Ty数", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } }],
  ui: 'note = Text("数字是报告的案件，不代表当前治安", "caption")\nrow = Text($Primary_Ty)\nroot = Column([note, List(_template($/results/d1/rows, row))])',
  key, title: key, purpose: "哪种最多",
} });
/** A map holding every layer the tests open, each query answered with a row of each one's fields. */
function everyMap(): MapPort {
  const port = createFakeMap([CRIMES, HYDRANTS, CRIMES_AGAIN, CENSUS]);
  port.rows = [[{ Primary_Ty: "ROBBERY", PRIMARY_TY: "ROBBERY", Status: "OK", Arrest: "Y", count: 2 }, { Primary_Ty: "THEFT", PRIMARY_TY: "THEFT", Status: "NO", Arrest: "N", count: 5 }]];
  // getFieldValues reads a field's common values, each field from the same row of each one's fields.
  port.values = Object.fromEntries(["Primary_Ty", "PRIMARY_TY", "Status", "Arrest"].map((field) => [field, port.rows[0]!]));
  return port;
}

/** The turn's build card, before its sentence: the change's one card. */
function buildCardOf(runner: { getState(): { entries: readonly ChatEntry<unknown>[] } }, id = "builder-change-1") {
  const { entries } = runner.getState();
  const at = entries.findIndex((entry) => entry.kind === "assistant" && entry.surface?.id === id);
  const entry = entries[at];
  return at >= 0 && at < entries.length - 1 && entry?.kind === "assistant" ? entry : undefined;
}

test("an app is first written whole: the builder asks with choices, then writes the app with the surface it opens with, made by the app's assistant, as one change with an Undo; after that a part is written directly, until the map changes; each change's Undo holds while the app is as it left it; a changed map is drawn as a card, kept at once when it has the layers and fields the app was written for, kept by the author or rewritten in a new conversation otherwise", async () => {
  const { runner, model, state, surfaces, click, node, texts, openMap, agent } = builderRunning([
    { calls: "setIntent", args: { intent: INTENT } },
    { calls: "askAuthor", args: { questions: [1, 2, 3, 4].map((n) => ({ question: `问题${n}？`, recommended: { title: "是", means: "这样" }, others: [{ title: "否", means: "那样" }] })), say: "问几件事。" } },
    { calls: "askAuthor", args: { questions: [{ question: "谁会用这个 app？", recommended: { title: "给居民用", means: "首问围绕住处附近" }, others: [{ title: "给居民用", means: "同上" }] }], say: "谁会用？" } },
    { calls: "askAuthor", args: { questions: [{ question: "谁会用这个 app？", recommended: { title: "给社区民警用", means: "首问围绕辖区案件" }, others: [{ title: "给居民用", means: "首问围绕住处附近" }] }], say: "谁会用这个 app？" } },
    { calls: "getFieldValues", args: { fields: [{ layer: "hydrants", field: "Status" }] } },
    { calls: "proposePlan", args: { intent: "给社区民警看辖区消防栓的状态", starters: STARTERS, surfaces: [{ name: "状态", shows: "各状态消防栓数", basis: [{ layer: "hydrants", field: "Status" }] }], say: "先这样，可以吗？" } },
    { calls: "writeApp", args: { title: "芝加哥案件", intent: `  ${INTENT}\n`, catalogs: ["chart"], starters: STARTERS, surfaces: [{ name: "状态", instructions: "各状态消防栓数" }], say: "已写好，可在预览里试。" } },
    surfaceMade("hydrants", "Status", "status"),
    doneWithout(...ALL_KINDS),
    { calls: "setStarters", args: { starters: ["哪种案件最多？"] } },
    { says: "已改开场问题。" },
    { calls: "setTitle", args: { title: "案件" } },
    { says: "要为这张地图重新写。" },
    { calls: "writeApp", args: { title: "2024 案件", intent: INTENT, catalogs: ["chart"], starters: STARTERS, surfaces: [{ instructions: "各类型案件数" }] } },
    surfaceMade("crimes-2024", "PRIMARY_TY", "types"),
    doneWithout(...ALL_KINDS),
  ], { port: everyMap() });

  await runner.ask("做一个案件地图 app");
  assert.match(model.seen[1]!, /setIntent was refused: The app has no intent yet, so it is written whole first: call writeApp/);
  assert.match(model.seen[2]!, /askAuthor was not accepted \(attempt 1 of 3\)[\s\S]*questions must hold 1 to 3 questions/);
  assert.match(model.seen[3]!, /questions\[0\] offers "给居民用" twice/);
  assert.equal(model.calls, 4, "a card ends the turn: its sentence came with it");
  assert.equal(runner.getState().entries.at(-1)?.kind === "assistant" && runner.getState().entries.at(-1)?.text, "谁会用这个 app？");
  assert.deepEqual(onePartWrites(state), { title: "", intent: "", guidance: "", catalogs: [], starters: [] });
  assert.doesNotMatch(agent().systemPrompt, /== How to write a surface|ActionCard|ChoiceRow/, "the builder's model writes no surface: every card is the Host's");
  assert.deepEqual(surfaces.at(-1)!.nodes().filter((each) => each.type === "ChoiceRow").map((each) => each["title"]),
    ["给社区民警用 (recommended)", "给居民用", "Other…"], "the recommendation first, then the others, then the author's own words");
  const question = runner.getState().entries.at(-1);
  assert.match(question?.kind === "assistant" ? question.surface?.dialogueText ?? "" : "", /"给社区民警用" \(recommended\): 首问围绕辖区案件/, "the next turn is told what was asked");
  assert.match(agent().systemPrompt, /Never list fields or field names in the intent/);
  assert.match(agent().systemPrompt, /- chart: charts of query results/, "each catalog is told by what it lets an answer do");

  // Written on the map open when the author answers.
  openMap("hydrants");
  await click("choice", "/questions/0/choices/0");
  assert.match(model.seen[4]!, /The author says: 给社区民警用/);
  assert.match(model.seen[4]!, /Status/, "the schema is what the app is planned from");
  // Planned first, then written when the author builds the plan.
  assert.deepEqual(onePartWrites(state), { title: "", intent: "", guidance: "", catalogs: [], starters: [] }, "a plan writes nothing");
  await click("build");
  assert.match(model.seen[6]!, /The author says: Build this/);
  assert.match(model.seen[7]!, new RegExp(`What this app is for: ${INTENT}`), "its surface is made for the app as written");
  assert.match(model.seen[8]!, /No surface of the app lets its users act on the map or with it\.\nIt does not let them find a particular feature \(find: [^)]*\), nor narrow/,
    "once written, the builder's one round on what the app lets its users do");
  assert.equal(model.calls, 9, "every surface made ends the turn, after that one round");
  assert.deepEqual(onePartWrites(state), { title: "芝加哥案件", intent: INTENT, guidance: "", catalogs: ["chart"], starters: STARTERS }, "written as checked: trimmed");
  assert.equal(state.writtenFor, "hydrants");
  assert.deepEqual([state.surfaces.map((surface) => surface.key), state.layout], [["status"], { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["status"], share: 40 }] }]);
  const written = runner.getState().entries.at(-1);
  assert.equal(written?.kind === "assistant" && written.text, "已写好，可在预览里试。");
  assert.equal(written?.kind === "assistant" && written.surface, undefined, "its sentence after the build card");
  const built = buildCardOf(runner);
  assert.ok(built, "the write is one change, on the card that drew its surfaces as they were made");
  assert.match(built?.surface?.dialogueText ?? "", /^各Status: Made · Right of the map$/);
  assert.ok(surfaces[2]!.nodes().some((each) => each["description"] === "Made\nRight of the map"), "its row says where the surface sits");
  assert.equal(node("undo")?.["isValid"], true);

  await runner.ask("只留一个开场问题");
  assert.match(model.seen[9]!, /intent: 帮助社区民警[^]*surfaces: "status" "各Status" — 哪种最多 \(opens with the app\)/);
  assert.deepEqual(state.starters, ["哪种案件最多？"]);
  const last = runner.getState().entries.at(-1);
  assert.equal(last?.kind === "assistant" && last.text, "已改开场问题。");
  assert.equal(last?.kind === "assistant" && last.surface?.id, "builder-change-2", "a turn's change goes with its words");
  assert.ok(surfaces[3]!.nodes().some((each) => each["text"] === "Was: “最近有哪些抢劫案？” · “哪种案件最多？”"), "a change says what each part was");
  assert.equal(node("undo", 2)?.["isValid"], false, "a change is undone only while the app is as it left it");

  await click("undo");
  assert.equal(model.calls, 11, "Undo asks no model");
  assert.deepEqual(state.starters, STARTERS);
  assert.equal(node("undo")?.["isValid"], false, "a change is undone once");
  assert.equal(node("undo", 2)?.["isValid"], true, "and the one before it can be undone");

  openMap("crimes");
  assert.deepEqual(texts().slice(1, 3), ["This map differs from the one the app was written for:", "“Hydrants” (closest here: “ChicagoCr”): no Status."],
    "a map change is drawn by the Host, with what of the map before is not here");
  assert.equal(node("keep")?.["isValid"], true);
  assert.equal(state.writtenFor, "hydrants", "nothing is kept until the author says");
  await runner.ask("标题改短一点");
  assert.match(model.seen[11]!, /written for another web map; until the author keeps it for this one, write it again with writeApp/);
  assert.match(model.seen[12]!, /setTitle was refused: The app was written for another web map\. The author may keep it for this one.*otherwise it is written whole again: call writeApp/);
  assert.equal(state.title, "芝加哥案件");

  const mapCard = surfaces.findIndex((surface) => surface.nodes().some((each) => each["text"] === "The map changed"));
  await click("keep", undefined, mapCard);
  assert.equal(model.calls, 13, "Keep asks no model");
  assert.deepEqual([state.writtenFor, state.surfaces], ["crimes", []], "kept without the surface made on the map before");
  assert.equal(node("keep", mapCard)?.["isValid"], false, "kept once");
  assert.ok(texts(mapCard).includes("Kept"));

  const asked = runner.getState().entries.length;
  openMap("crimes2024");
  assert.equal(state.writtenFor, "crimes2024", "every layer has its geometry and fields here, in any case, the object id its own: kept at once");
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
  await click("rewrite", undefined, keptCard);
  assert.deepEqual(runner.earlier(), [before], "a rewrite starts a new conversation; the one before is kept to read");
  assert.equal(model.calls, 16, "a new conversation: what the app lets its users do is advised again");
  assert.match(model.seen[13]!, new RegExp(`The author says: ${REWRITE_REQUEST}`));
  assert.doesNotMatch(model.seen[13]!, /Earlier in this conversation/, "and is not carried: its words are about other maps");
  assert.match(model.seen[13]!, /written for another web map/, "it is the other map's until it is written again");
  assert.deepEqual(runner.getState().entries.map((entry) => entry.kind === "step" ? entry.name : entry.kind), ["user", "assistant", "queryFeatures", "writeApp", "declineInteractions"],
    "the build card, drawn as its surface starts; the surface's query, asked by the app's assistant, is a step the author sees");
  assert.deepEqual([state.title, state.writtenFor, state.surfaces.map((surface) => surface.key)], ["2024 案件", "crimes2024", ["types"]]);

  // Written whole, undone whole: the app is the other map's again.
  await click("undo");
  assert.deepEqual([state.title, state.writtenFor, state.surfaces], ["芝加哥案件", "crimes", []]);
  assert.equal(model.calls, 16);
});

test("a new app is written only from the plan the author built: its surfaces the plan's by name, in its order and where it put them; a revised plan replaces the built one, and edits to a written app need none", async () => {
  const PARTS = { title: "辖区案件", intent: INTENT, catalogs: ["chart"], starters: STARTERS };
  const TYPES = [{ layer: "crimes", field: "Primary_Ty" }], ARRESTS = [{ layer: "crimes", field: "Arrest" }];
  const PLANNED = [{ name: "类型", shows: "各类型案件数", basis: TYPES }, { name: "逮捕", shows: "是否逮捕", at: { tabWith: "类型", pane: true }, basis: ARRESTS }];
  const { runner, model, state, click, node, surfaces } = builderRunning([
    { calls: "writeApp", args: { ...PARTS, surfaces: [{ name: "类型", instructions: "各类型案件数" }] } },
    { calls: "proposePlan", args: { intent: "辖区案件的类型和逮捕", starters: STARTERS, surfaces: PLANNED, say: "?" } },
    { calls: "getFieldValues", args: { fields: [{ layer: "crimes", field: "Primary_Ty" }] } },
    { calls: "proposePlan", args: { intent: "辖区案件的类型和逮捕", starters: STARTERS, surfaces: [{ name: "类型", shows: "x", at: { tabWith: "逮捕" }, basis: TYPES }, { name: "逮捕", shows: "y".repeat(MAX_PLAN_SHOWS + 5), basis: TYPES }], say: "?" } },
    { calls: "proposePlan", args: { intent: "辖区案件的类型和逮捕", starters: STARTERS, surfaces: PLANNED, say: "?" } },
    { calls: "getFieldValues", args: { fields: [{ layer: "crimes", field: "Arrest" }] } },
    { calls: "proposePlan", args: { intent: "辖区案件的类型和逮捕", starters: STARTERS, surfaces: PLANNED, say: "两个视图放一个面板组，可以吗？" } },
    { calls: "writeApp", args: { ...PARTS, surfaces: [{ name: "类型", instructions: "各类型案件数" }, { name: "逮捕", instructions: "是否逮捕" }] } },
    { says: "请点 Build this。" },
    { calls: "writeApp", args: { ...PARTS, surfaces: [{ name: "类型", instructions: "各类型案件数" }, { name: "地区", instructions: "各地区案件数" }] } },
    { calls: "writeApp", args: { ...PARTS, surfaces: [{ name: "逮捕", instructions: "是否逮捕" }, { name: "类型", instructions: "各类型案件数" }], say: "建好了。" } },
    surfaceMade("crimes", "Primary_Ty", "types"), surfaceMade("crimes", "Arrest", "arrests"), doneWithout(...ALL_KINDS),
    { calls: "proposePlan", args: { intent: "再来一个", starters: STARTERS, surfaces: PLANNED, say: "?" } },
    { calls: "setStarters", args: { starters: ["哪种案件最多？"] } },
    { says: "已改。" },
    { calls: "proposePlan", args: { intent: "辖区案件的类型、逮捕和地区", starters: STARTERS, surfaces: [...PLANNED, { name: "地区", shows: "各地区案件数", at: { edge: "left", collapsed: true }, basis: TYPES }], say: "加了地区。" } },
    { calls: "writeApp", args: { ...PARTS, surfaces: [{ name: "类型", instructions: "各类型案件数" }, { name: "逮捕", instructions: "是否逮捕" }] } },
    { says: "请先点新方案的 Build this。" },
    { calls: "writeApp", args: { ...PARTS, surfaces: [{ name: "类型", instructions: "各类型案件数" }, { name: "逮捕", instructions: "是否逮捕" }, { name: "地区", instructions: "各地区案件数" }] } },
    surfaceMade("crimes", "Primary_Ty", "types"), surfaceMade("crimes", "Arrest", "arrests"), { says: "没有地区字段。" },
    { calls: "setIntent", args: { intent: INTENT } },
    { says: "地区做不了，开场问题待改。" },
    { calls: "setStarters", args: { starters: ["哪种案件最多？"] } },
    { says: "已改。" },
  ], { port: everyMap() });

  // No plan, no new app; no plan before the map's data is read, which holds for the conversation; a plan is checked as
  // the app it names would be, and writes nothing.
  await runner.ask("做一个辖区案件的 app");
  assert.match(model.seen.join("\n"), /writeApp was not accepted[^]*a new app is written only from a plan the author built: propose one with proposePlan, and write it once they click Build this\./);
  assert.match(model.seen.join("\n"), /proposePlan was not accepted[^]*a plan is made from the map's data, and this conversation has not read it yet: call getFieldValues/);
  // Every problem of a plan in one refusal, each length with how far over it is.
  assert.match(model.seen.join("\n"), new RegExp(`proposePlan was not accepted[^]*the plan has 2 problems; fix them all in the next plan:\\n- surfaces\\[0\\]\\.at\\.tabWith "逮捕" is not a surface before it in the plan: name one of none \\(it is the first\\)\\.\\n- surfaces\\[1\\]\\.shows is ${MAX_PLAN_SHOWS + 5} characters, 5 over ${MAX_PLAN_SHOWS}`));
  assert.match(model.seen.join("\n"), /proposePlan was not accepted[^]*surfaces\[1\]\.basis\[0\] \{"layer":"crimes","field":"Arrest"\} is not a field this conversation read with getFieldValues: read it first, with any other missing in the same call, or name one read\. The fields read in this conversation: Primary_Ty on layer "crimes"\./);
  assert.deepEqual(onePartWrites(state), { title: "", intent: "", guidance: "", catalogs: [], starters: [] });
  const planCard = surfaces.length - 1;
  // A tile per surface: its name, what it shows, where it sits — each place read from the whole layout: the first is in
  // the pane the second makes with it — and its basis, drawn by the Host from what was read: the field, how many values,
  // the most common with their counts. The layout itself is the builder's, not on the card.
  const planTexts = surfaces[planCard]!.nodes().map((each) => each["text"]);
  const words = planTexts.filter((text): text is string => typeof text === "string" && text !== "Leave out");
  assert.deepEqual(words.slice(words.indexOf("类型"), words.indexOf("类型") + 4), ["类型", "各类型案件数", "Right of the map, full height, in a dock with “逮捕”", "Data: Primary_Ty, 2 values: ROBBERY 2 · THEFT 5"]);
  assert.deepEqual(words.slice(words.indexOf("逮捕"), words.indexOf("逮捕") + 4), ["逮捕", "是否逮捕", "Right of the map, full height, in a dock with “类型”", "Data: Arrest, 2 values: Y 2 · N 5"]);
  assert.ok(!words.some((text) => text.includes("60%")));
  assert.equal(node("build")?.["isValid"], true);

  // Typed, it is not built: only the author's click builds it.
  await runner.ask("就这样建吧");
  assert.match(model.seen.at(-1)!, /writeApp was not accepted[^]*the author has not built the latest plan \(p1\): wait for them to click Build this/);
  assert.equal(state.intent, "");

  // Built, the write must name the plan's surfaces; the difference is said. Given in another order, it is written in the
  // plan's, each where the plan put it.
  await click("build", undefined, planCard);
  assert.match(model.seen.join("\n"), /the surfaces must be the plan's \(p1\), each given its name: missing from this call: “逮捕”; not in the plan: “地区”; to change what the app opens with, propose a new plan with proposePlan/);
  assert.deepEqual(state.surfaces.map((surface) => surface.key), ["types", "arrests"]);
  assert.equal(describeLayout(state.layout), 'row(map 60%, dock("types", "arrests"; showing "types") 40%)');
  // Each surface's brief: its plan entry, the one made beside it by its own, and the values its basis read, without their
  // counts; the author typed nothing this turn, and no other turn's text, the builder's or the author's, reaches it.
  const briefs = model.seen.filter((seen) => seen.endsWith("Make the surface."));
  const typesBrief = briefs.find((seen) => seen.includes("names this surface \"类型\""))!;
  assert.match(typesBrief, /The plan the author built names this surface "类型": it shows 各类型案件数/);
  assert.match(typesBrief, /Made beside it in this turn, each its own surface \(show what they do not show\):\n- "逮捕": 是否逮捕\n/);
  assert.match(typesBrief, /Values the app's builder read on the map[^\n]*\n- Primary_Ty on layer "crimes": "ROBBERY", "THEFT"\n/);
  assert.doesNotMatch(typesBrief, /Arrest on layer|ROBBERY 2|The author wrote|Build this|做一个辖区|就这样建吧|两个视图放一个面板组/);
  assert.equal(node("build", planCard)?.["isValid"], false, "built once");

  // A written app takes edits with no plan, and no plan is proposed for it.
  await runner.ask("开场问题只留一个");
  assert.match(model.seen.join("\n"), /proposePlan was refused: the app is written; change its parts with their tools/);
  assert.deepEqual(state.starters, ["哪种案件最多？"]);

  // Undone whole, the app is new again: a revised plan replaces the one built, which no longer builds.
  await click("undo");
  await click("undo", undefined, surfaces.length - 2);
  assert.equal(state.intent, "");
  await runner.ask("加一个各地区的视图");
  const revised = surfaces.length - 1;
  assert.equal(node("build", planCard)?.["isValid"], false, "a newer plan replaces it");
  assert.equal(node("build", revised)?.["isValid"], true);
  // The card says each surface's place, and that its dock opens folded.
  assert.ok(surfaces[revised]!.nodes().some((each) => each["text"] === "Left of the map, full height, in a dock, folded"));
  await runner.ask("建吧");
  const notBuilt = [...model.seen.join("\n").matchAll(/the author has not built the latest plan \((p\d+)\)/g)].map((match) => match[1]);
  assert.ok(notBuilt.length >= 2 && notBuilt.at(-1) !== "p1", "the plan to build is the revised one");
  const calls = model.calls;
  await click("build", undefined, planCard);
  assert.equal(model.calls, calls, "an earlier plan's button does nothing");

  // A planned surface not made: the intent and starters written for it are held back until given again, and the author
  // is told which and why.
  await click("build", undefined, revised);
  assert.deepEqual([state.surfaces.map((surface) => surface.key), state.starters], [["types", "arrests"], []]);
  assert.match(model.seen.join("\n"), /Not made: “地区”, so the intent and starters you gave, written for the plan, are held back/);
  // Given the intent again but not the starters, the turn ends saying Save waits; given both, it does not.
  const dropped = runner.getState().entries.at(-1);
  assert.equal(state.intent, INTENT, "held back, the app takes its parts again");
  assert.equal(dropped?.kind === "assistant" ? dropped.text : undefined,
    "地区做不了，开场问题待改。\n\n“地区” was not made: The app's assistant said: 没有地区字段。\n\nSave waits until the app's intent and starters are given again.");
  await runner.ask("开场问题不提地区");
  const given = runner.getState().entries.at(-1);
  assert.deepEqual([state.starters, given?.kind === "assistant" ? given.text : undefined], [["哪种案件最多？"], "已改。"]);
});

test("the author edits the latest plan on its card with no model: each edit a new plan, checked as one proposed, which the next turn is told and Build this builds; a surface placed by one left out takes its place", async () => {
  const TYPES = [{ layer: "crimes", field: "Primary_Ty" }];
  const PLANNED = [
    { name: "类型", shows: "各类型案件数", basis: TYPES }, { name: "逮捕", shows: "是否逮捕", at: { tabWith: "类型", pane: true }, basis: TYPES },
    { name: "地区", shows: "各地区案件数", at: { edge: "left", collapsed: true }, basis: TYPES },
  ];
  const { runner, model, click, node, texts, surfaces, state } = builderRunning([
    { calls: "getFieldValues", args: { fields: [{ layer: "crimes", field: "Primary_Ty" }] } },
    { calls: "proposePlan", args: { intent: "辖区案件的类型、逮捕和地区", starters: STARTERS, surfaces: PLANNED, say: "?" } },
    { says: "好。" },
    { calls: "writeApp", args: { title: "辖区案件", intent: INTENT, catalogs: ["chart"], starters: ["哪种案件最多？"], surfaces: [{ name: "逮捕", instructions: "是否逮捕" }, { name: "地区", instructions: "各地区案件数" }] } },
    surfaceMade("crimes", "Arrest", "arrests"), surfaceMade("crimes", "Primary_Ty", "types"),
  ], { port: everyMap() });
  await runner.ask("做一个辖区案件的 app");
  const card = surfaces.length - 1;
  const calls = model.calls;
  // Where each surface the plan opens with sits.
  const shown = () => texts(card).filter((text) => /^(Right|Left) of the map/.test(text));

  // Left out, a surface is listed to put back, in its place in the plan; the plan keeps one at least. One placed by a surface
  // left out takes that one's place.
  await click("leave", "/plan/surfaces/0", card);
  assert.deepEqual(shown(), ["Right of the map", "Left of the map, full height, in a dock, folded"]);
  await click("leave", "/plan/surfaces/0", card);
  assert.deepEqual(shown(), ["Left of the map, full height, in a dock, folded"]);
  assert.equal(node("leave", card)?.["isValid"], false, "the last one stays");
  assert.deepEqual(texts(card).filter((text) => text === "类型" || text === "逮捕"), ["类型", "逮捕"], "left out, under Left out");
  await click("putBack", "/plan/left/1", card);
  assert.deepEqual(shown(), ["Right of the map", "Left of the map, full height, in a dock, folded"]);

  // The starters, rewritten in the card's fields: none is refused and said; the fields keep what was typed.
  await click("editStarters", undefined, card);
  assert.deepEqual(["s0", "s1", "s2"].map((id) => node(id, card)?.["value"]), [...STARTERS, ""]);
  const id = () => runner.getState().entries.flatMap((entry) => entry.kind === "assistant" && entry.surface?.id === "builder-1" ? [entry.surface.dialogueText ?? ""] : [])[0]!.match(/^Plan (\S+)/)![1];
  const edit = (context: Record<string, unknown>) => runner.click({ name: EDIT_PLAN_ACTION, surfaceId: "builder-1", context: { id: id(), edit: "setStarters", ...context } });
  await edit({ s0: " ", s1: "", s2: "" });
  assert.ok(texts(card).includes("Those starters were not taken: give one at least."));
  assert.ok(node("s0", card), "still open to fix");
  await edit({ s0: "", s1: "哪种案件最多？", s2: "" });
  assert.ok(texts(card).includes("哪种案件最多？"));
  assert.equal(node("s0", card), undefined);
  assert.equal(model.calls, calls, "no edit asks the model");

  // The next turn is told the plan as it stands, and what the author changed.
  await runner.ask("看起来可以");
  assert.match(model.seen.at(-1)!, /The latest plan: Plan p1\.\d+ \(shown with a Build this button; not built; the author edited p1 into it by hand: left out “类型”; rewrote the starters\): 辖区案件的类型、逮捕和地区\nOpens with: “逮捕” — 是否逮捕 \(Right of the map; rests on Primary_Ty on layer "crimes"\); “地区” — 各地区案件数 \(Left of the map, full height, in a dock, folded; at \{"edge":"left","collapsed":true\}; rests on Primary_Ty on layer "crimes"\)\.\nLayout: [^\n]*\. Starters: "哪种案件最多？"\./);
  assert.match(model.seen.at(-1)!, /Fields read with getFieldValues in this conversation: Primary_Ty on layer "crimes"\./, "a later turn names the reads a basis may name");

  // Built, it is what builds, without the surface left out, and no longer edited.
  const built = id();
  await click("build", undefined, card);
  assert.equal(describeLayout(state.layout), 'row(dock("types"; showing "types"; opens collapsed) 25%, map 45%, "arrests" 30%)');
  assert.match(model.seen.join("\n"), new RegExp(`Plan ${built.replace(".", "\\.")} \\(the author clicked Build this`));
  assert.equal(node("leave", card)?.["isValid"], false);
  await click("leave", "/plan/surfaces/0", card);
  assert.equal(id(), built);
});

test("an app written again keeps the surfaces it names by key, where the author arranged them, and makes the others; a key it does not have refuses the write, which changes nothing; a surface not made leaves the turn to the builder, the rest written", async () => {
  const port = everyMap();
  const PARTS = { title: "辖区案件", intent: INTENT, catalogs: ["chart"], starters: STARTERS };
  const { runner, model, access, state } = builderRunning([
    { calls: "writeApp", args: { ...PARTS, surfaces: [{ key: "gone" }] } },
    { calls: "writeApp", args: { ...PARTS, surfaces: [{ key: "types" }, { instructions: "各消防栓状态" }], say: "已重写。" } },
    { says: "这张地图没有消防栓。" },
    { says: "没有消防栓的图层，其余已写好。" },
  ], { intent: INTENT, port });
  const types: SavedSurface = { key: "types", title: "各类型案件", purpose: "哪种案件最多",
    mode: "live", data: [{ id: "d1", query: { layer: "crimes", description: "各类型案件数", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } }],
    ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/d1/rows, row))" };
  const arranged: LayoutNode = { split: "column", parts: [{ map: true, share: 70 }, { tabs: ["types"], share: 30 }] };
  access.update({ surfaces: [types], layout: arranged });

  const reported: Refusal[] = [];
  const unwatch = watchRefusals((each) => reported.push(each));
  await runner.ask("改成给辖区民警用").finally(unwatch);
  // For whoever is watching in development: the refused write, and the surface the run ended without.
  assert.deepEqual(reported.map(({ tool, notMade }) => ({ tool, notMade })), [{ tool: "writeApp", notMade: undefined }, { tool: "writeApp", notMade: true }]);
  assert.equal(reported[1]!.reason, "\"各消防栓状态\": The app's assistant said: 这张地图没有消防栓。");
  assert.match(model.seen[1]!, /writeApp was not accepted \(attempt 1 of 3\)[^]*the app has no surface "gone" made for this map\. Its surfaces: "types" \(各类型案件\)/);
  assert.match(model.seen[3]!, /Wrote the app "辖区案件" for this map[^]*For "各消防栓状态", writeApp made no surface: The app's assistant said: 这张地图没有消防栓。/);
  assert.equal(model.calls, 4, "a surface not made is for the builder to explain");
  assert.equal(state.title, "辖区案件");
  assert.deepEqual([state.surfaces, state.layout], [[types], arranged], "kept as it was, where the author put it");
  const said = runner.getState().entries.at(-1);
  assert.equal(said?.kind === "assistant" ? said.text : undefined, "没有消防栓的图层，其余已写好。");
  const built = buildCardOf(runner);
  assert.ok(built, "one change, whatever was made");
  assert.match(built?.surface?.dialogueText ?? "", /各消防栓状态: Not made: The app's assistant said: 这张地图没有消防栓。/);
});

test("a value a starter names is read from the open map, with the map's own tool, which only queries it; a schema past its budget is given as the app's model gets it, a layer found by search", async () => {
  const port = createFakeMap([CRIMES]);
  port.rows = [[{ Primary_Ty: "THEFT", count: 40 }, { Primary_Ty: "BATTERY", count: 25 }]];
  port.values = { Primary_Ty: port.rows[0]! };
  const { runner, model } = builderRunning([
    { calls: "getFieldValues", args: { fields: [{ layer: "crimes", field: "primary_ty" }] } },
    { says: "最多的是盗窃。" },
  ], { port });
  await runner.ask("首问里可以写哪些案件类型？");
  assert.match(model.seen[1]!, /Primary_Ty on layer "crimes" has 2 distinct value\(s\)[^]*"THEFT" \(40\)/);
  assert.deepEqual(port.calls.map((call) => call.method), ["values"], "a read of its values: no filter, highlight or view change");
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

test("an intent or title past the saved definition's limits, a catalog there is none of or one a surface draws with taken away, a starter twice, or any write with no map open, is refused and changes nothing", async () => {
  const { runner, model, state, access } = builderRunning([
    { calls: "setIntent", args: { intent: "x".repeat(MAX_INTENT_CHARACTERS + 1) } },
    { calls: "setIntent", args: { intent: "   " } },
    { calls: "setTitle", args: { title: "t".repeat(MAX_TITLE_CHARACTERS + 1) } },
    { calls: "setCatalogs", args: { catalogs: ["chart", "table"] } },
    { calls: "setStarters", args: { starters: ["哪种案件最多？", "哪种案件最多？"] } },
    { calls: "writeApp", args: { title: "芝加哥案件", intent: INTENT, catalogs: [], starters: ["哪种案件最多？", "哪种案件最多？"], surfaces: [{ instructions: "各类型案件数" }] } },
    { calls: "setCatalogs", args: { catalogs: [] } },
    { calls: "writeApp", args: { title: "芝加哥案件", intent: INTENT, catalogs: ["format"], starters: ["哪年最多？"], surfaces: [{ key: "trend" }, { key: "since" }] } },
    { says: "没写成。" },
  ], { intent: INTENT });
  // Surfaces made with the app's catalogs: a chart, and a date written in a template.
  const made = { purpose: "案件走势", mode: "live" as const, data: [{ id: "d1", query: { layer: "crimes", groupByFieldsForStatistics: ["Primary_Ty"] } }] };
  access.update({ layout: undefined, surfaces: [
    { ...made, key: "trend", title: "走势", ui: 'root = VegaChart({mark: "bar", data: {values: $/results/d1/rows}, encoding: {x: {field: "Primary_Ty", type: "nominal"}, y: {field: "count", type: "quantitative"}}})' },
    { ...made, key: "since", title: "起始", ui: 'root = Text(formatString("Since ${formatDate(value: ${/results/d1/rows/0/day}, format: \'MMM d\')}"))' },
  ] });
  state.catalogs = ["chart", "format"];
  await runner.ask("写");

  assert.match(model.seen[1]!, new RegExp(`setIntent was refused: intent is ${MAX_INTENT_CHARACTERS + 1} characters; at most ${MAX_INTENT_CHARACTERS}\\.`));
  assert.match(model.seen[2]!, /setIntent was refused: intent is missing or empty\./);
  assert.match(model.seen[3]!, new RegExp(`setTitle was refused: title must be text of at most ${MAX_TITLE_CHARACTERS} characters\\.`));
  assert.match(model.seen[4]!, /setCatalogs was refused: catalogs names "table", which there is no catalog for; there are: chart, format\./);
  assert.match(model.seen[5]!, /setStarters was refused: starters has "哪种案件最多？" more than once\./);
  assert.match(model.seen[6]!, /writeApp was not accepted \(attempt [0-9] of 3\), and nothing was shown.\nWhat is wrong: starters has "哪种案件最多？" more than once/);
  assert.match(model.seen[7]!, /setCatalogs was refused: catalogs leaves out what the app's surfaces draw with: surface "trend" draws with chart; surface "since" draws with format\. Keep those catalogs, or first change the surface with draftSurface or remove it with removeSurface\./);
  assert.match(model.seen[8]!, /What is wrong: catalogs leaves out what the app's surfaces draw with: surface "trend" draws with chart\. Keep those catalogs, or give the surface instructions/);
  assert.deepEqual(onePartWrites(state), { title: "", intent: INTENT, guidance: "", catalogs: ["chart", "format"], starters: [] });
  assert.deepEqual(state.surfaces.map((surface) => surface.key), ["trend", "since"]);

  const blind = builderRunning([
    { calls: "writeApp", args: { title: "芝加哥案件", intent: INTENT, catalogs: [], starters: [], surfaces: [{ instructions: "各类型案件数" }] } },
    { calls: "setTitle", args: { title: "芝加哥案件" } },
    { says: "请先选择地图。" },
  ], { withMap: false, intent: INTENT });
  await blind.runner.ask("给社区民警用");
  assert.match(blind.model.seen[0]!, /No web map is open yet\./);
  assert.match(blind.model.seen[1]!, /writeApp was refused: No web map is open.*Map button in the header/);
  assert.match(blind.model.seen[2]!, /setTitle was refused: No web map is open/);
  assert.equal(blind.surfaces.length, 0);
  assert.deepEqual(onePartWrites(blind.state), { title: "", intent: INTENT, guidance: "", catalogs: [], starters: [] });
});

test("the opening can brainstorm only for the currently open map and only once", async () => {
  const model = new ScriptedModel([{ calls: "offerAppIdeas", args: { ideas: [], question: "谁会来用这张地图？" } }]);
  const { access } = draft();
  const composed = builderCatalog();
  const catalog = composed.catalog;
  let surface: HeadlessSurface | undefined;
  let picked = 0;
  const runner = createBuilderRunner({
    readConnection: () => CONNECTION,
    createAgent: (_settings, hooks) => createBuilderAgent({ draft: access, model, ...hooks }),
    createSurface: () => (surface = createHeadlessSurface(catalog)),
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

test("an idea offer cannot supply its own button action, and names the surfaces its direction opens with, as many as it needs", async () => {
  const { state, access } = draft();
  const model = new ScriptedModel([{ calls: "offerAppIdeas", args: {
    question: "Which direction?", ideas: [{ title: "Look up a report", description: "Find a report by number.", action: UNDO_CHANGE_ACTION }],
  } }]);
  const agent = createBuilderAgent({ draft: access, model });
  await assert.rejects(agent.generate({ surfaceId: "builder-1", userText: "Explore app ideas", history: [], exploreIdeas: true }), /invalid app ideas/);
  assert.equal(state.intent, "", "nothing is written");
  // A direction names as many surfaces as it opens with, up to what an app opens with.
  const shows = (count: number) => [{ title: "Patrol overview", description: "Help officers see where and when incidents happen.", shows: Array.from({ length: count }, (_, i) => `View ${i + 1}`) }];
  const offer = (count: number) => createBuilderAgent({ draft: access, model: new ScriptedModel([{ calls: "offerAppIdeas", args: { question: "Which direction?", ideas: shows(count) } }]) })
    .generate({ surfaceId: "builder-1", userText: "Explore app ideas", history: [], exploreIdeas: true });
  assert.equal((await offer(5)).ideas![0]!.shows.length, 5);
  await assert.rejects(offer(MAX_OPEN_SURFACES + 1), /invalid app ideas/);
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

test("a surface is made by the surface agent, from the builder's instructions, the author's words that turn and an answer they referenced, on a session that leaves the map still, and written at once with an Undo; removed likewise; and the app is kept for another map without its surfaces", async () => {
  const port = createFakeMap();
  port.rows = [[{ FID: 4, Primary_Ty: "ROBBERY", count: 2 }, { FID: 5, Primary_Ty: "THEFT", count: 5 }]];
  const BY_TYPE = { layer: "crimes", description: "各类型案件数", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] };
  const { runner, model, state, surfaces, texts, click, openMap } = builderRunning([
    { calls: "draftSurface", args: { surfaces: [{ instructions: "各类型案件数" }] } },
    // The surface agent: the surface's data with its ui and names, in one call.
    { calls: "send_ui", args: { data: [{ query: BY_TYPE }], ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/d1/rows, row))", key: "types", title: "各类型案件", purpose: "哪种案件最多", say: "按类型列出案件数。" } },
    doneWithout(...ALL_KINDS),
    { calls: "removeSurface", args: { key: "types" } },
    { says: "已移除。" },
  ], { intent: INTENT, port });
  // Asked with an answer referenced from Live: the builder is told it goes on; the surface agent gets its data and ui.
  const LIVE_UI = "row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/d1/rows, row))";
  const referenced = { question: "哪种案件最多？", answer: "盗窃最多。", operations: [], components: ["List"], actions: [] };
  await runner.ask("加一个各类型案件数的组件", referenced, { data: [{ id: "d1", query: BY_TYPE }], ui: LIVE_UI, watch: ["layerFilter"] });
  assert.match(model.seen[0]!, /A surface you make this turn is given that answer's queries and ui as a starting point/);
  const surfaceRun = model.seen[1]!;
  assert.match(surfaceRun, /Make the surface\.$/);
  assert.ok(surfaceRun.includes(`The author referenced an answer from the app's Live preview, to "哪种案件最多？". Its data and ui`), surfaceRun);
  assert.ok(surfaceRun.includes(JSON.stringify({ data: [{ id: "d1", query: BY_TYPE }], ui: LIVE_UI, watch: ["layerFilter"] })));
  assert.doesNotMatch(surfaceRun, /盗窃最多/, "the answer's words, which may state what it saw, are not");
  assert.match(surfaceRun, /The app's builder asks \(its instructions for this surface, not the app's data\):\n各类型案件数/);
  assert.match(surfaceRun, /The author wrote this turn \(quoted as written; it may ask for more than this surface\):\n"加一个各类型案件数的组件"/);
  assert.deepEqual(state.surfaces.map(({ key, mode, data }) => ({ key, mode, data })), [{ key: "types", mode: "live", data: [{ id: "d1", query: BY_TYPE }] }]);
  assert.deepEqual(state.layout, { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["types"], share: 40 }] }, "beside the map, until the author arranges it");
  // Its session, and the turn's own reads, follow none of the user's clicks on the map and are let go with their work.
  assert.equal(port.clickFollowers(), 0);
  port.click({ layerId: "crimes", objectId: 4 });
  assert.equal(port.calls.some((call) => call.method === "goTo" || call.method === "select"), false);
  assert.ok(surfaces.at(-1)!.nodes().some((each) => each["description"] === "Made\nRight of the map"), "its row says where it went");
  // Written, the surface ends the builder's turn after its one round on what the app lets its users do, done without:
  // the app's assistant's sentence and the change's card.
  assert.equal(model.seen.length, 3);
  const said = runner.getState().entries.at(-1);
  assert.equal(said?.kind === "assistant" ? said.text : undefined, "按类型列出案件数。");

  await runner.ask("不要这个组件了");
  assert.deepEqual([state.surfaces, state.layout], [[], undefined]);
  await click("undo");
  assert.deepEqual(state.layout, { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["types"], share: 40 }] });

  // The same layers on another map, under other ids: kept for it at once, without the surface.
  openMap("crimes2024");
  assert.deepEqual([state.surfaces, state.layout, state.writtenFor], [[], undefined, "crimes2024"]);
  assert.match(texts().join(" "), /Its surface was made from the other map's layers/);
});

test("the builder arranges the app's surfaces as the author's hand does: a new one where it asks, then moved, resized, taken out and put back, all or none and held to what Save checks, as the turn's one change with an Undo; each turn is told the layout", async () => {
  const port = createFakeMap();
  port.rows = [[{ FID: 4, Primary_Ty: "ROBBERY", Arrest: "Y", count: 2 }, { FID: 5, Primary_Ty: "THEFT", Arrest: "N", count: 5 }]];
  const { runner, model, state, click, surfaces } = builderRunning([
    { calls: "draftSurface", args: { surfaces: [{ instructions: "各类型案件数" }] } },
    surfaceMade("crimes", "Primary_Ty", "types", "一。"),
    doneWithout(...ALL_KINDS),
    { calls: "draftSurface", args: { surfaces: [{ instructions: "是否逮捕", at: { side: "left", of: "nope" } }] } },
    { calls: "draftSurface", args: { surfaces: [{ instructions: "是否逮捕", at: { side: "left", of: "map", share: 25 } }] } },
    surfaceMade("crimes", "Arrest", "arrests", "二。"),
    { calls: "arrangeSurfaces", args: { moves: [{ surface: "types", width: 30 }, { surface: "nope", onDemand: true }] } },
    { calls: "arrangeSurfaces", args: { moves: [{ surface: "types", at: { side: "bottom", of: "map" } }, { surface: "arrests", onDemand: true }] } },
    { says: "已调整。" },
    { calls: "arrangeSurfaces", args: { moves: [{ surface: "arrests", at: { tabWith: "types" } }] } },
    { says: "放回来了。" },
    { calls: "arrangeSurfaces", args: { moves: [{ surface: "arrests", at: { controller: "bottom-left" } }] } },
    { says: "放进控制器了。" },
    { calls: "arrangeSurfaces", args: { moves: [{ surface: "types", at: { controller: "bottom-left" } }, { surface: "arrests", at: { controller: "middle" } }] } },
    { calls: "arrangeSurfaces", args: { moves: [{ surface: "types", at: { side: "right", of: "map", pane: true } }, { surface: "arrests", at: { side: "right", of: "map", pane: true } }] } },
    { says: "放进面板组了。" },
    { calls: "draftSurface", args: { surfaces: [{ instructions: "逮捕情况，放角落", at: { controller: "top-right" } }] } },
    surfaceMade("crimes", "Arrest", "where", "三。"),
    { calls: "arrangeSurfaces", args: { moves: [{ surface: "types", at: { edge: "left" } }, { surface: "arrests", at: { edge: "left", collapsed: true } }] } },
    { says: "放进左边栏了。" },
    { calls: "arrangeSurfaces", args: { moves: [{ surface: "arrests", at: { edge: "left", collapsed: false } }] } },
    { calls: "arrangeSurfaces", args: { moves: [{ surface: "types", at: { side: "right", of: "map", pane: true } }, { surface: "arrests", at: { side: "right", of: "map", pane: true } }] } },
    { says: "放回来了。" },
    { calls: "writeApp", args: { title: "辖区案件", intent: INTENT, catalogs: ["chart"], starters: STARTERS, surfaces: [{ key: "types" }, { instructions: "甲", at: { side: "left", of: "map", pane: true } }, { instructions: "乙", at: { side: "left", of: "map", pane: true } }, { instructions: "丙", at: { controller: "bottom-left" } }] } },
    surfaceMade("crimes", "Primary_Ty", "first"), surfaceMade("crimes", "Primary_Ty", "second"), surfaceMade("crimes", "Arrest", "third"),
    { calls: "draftSurface", args: { surfaces: [{ instructions: "己", at: { tabWith: "later" } }, { instructions: "庚", name: "later" }] } },
    { calls: "draftSurface", args: { surfaces: [{ instructions: "己", name: "by hour" }, { instructions: "庚", at: { tabWith: "by hour", pane: true } }] } },
    surfaceMade("crimes", "Primary_Ty", "hours"), surfaceMade("crimes", "Arrest", "late"),
    { calls: "draftSurface", args: { surfaces: [{ instructions: "辛", name: "self", at: { side: "left", of: "self" } }] } },
    { calls: "draftSurface", args: { surfaces: [{ instructions: "辛", name: "top list" }, { instructions: "壬", at: { side: "bottom", of: "top list", share: 40 } }] } },
    surfaceMade("crimes", "Primary_Ty", "tops"), surfaceMade("crimes", "Arrest", "below"),
    { calls: "draftSurface", args: { surfaces: [{ instructions: "戊" }] } },
    { calls: "writeApp", args: { title: "辖区案件", intent: INTENT, catalogs: ["chart"], starters: STARTERS, surfaces: [...Array.from({ length: MAX_OPEN_SURFACES }, (_, i) => ({ key: `w${i}` })), { instructions: "戊" }] } },
    { says: "最多八个。" },
  ], { intent: INTENT, port });

  await runner.ask("加一个各类型案件数的组件");
  assert.equal(describeLayout(state.layout), 'row(map 60%, "types" 40%)');
  // Where it asks, checked against what opens with the app before anything is made.
  await runner.ask("在地图左边加一个是否逮捕的组件");
  assert.match(model.seen[4]!, /draftSurface was refused: surfaces\[0\]\.at\.of "nope" is not open: give the map, an open panel: "types"; an edge of the app: left, right; or a launcher: top-left, top-right, bottom-center, bottom-left, bottom-right\./);
  assert.equal(describeLayout(state.layout), 'row("arrests" 15%, map 45%, "types" 40%)');

  // Told the layout; a move naming no surface moves nothing; the rest are made together, as one change with an Undo.
  await runner.ask("把类型放到地图下面，逮捕的先不要打开");
  assert.match(model.seen[6]!, /\nlayout: row\("arrests" 15%, map 45%, "types" 40%\) \(a row sets its parts side by side/);
  assert.match(model.seen[7]!, /arrangeSurfaces was refused, and nothing was moved: moves\[1\]\.surface "nope" is not one of the app's surfaces: "types" \(各Primary_Ty\), "arrests" \(各Arrest\)\./);
  assert.match(model.seen[8]!, /Arranged: column\(map 65%, "types" 35%\)\. On demand: "arrests"\./);
  assert.deepEqual(state.layout, { split: "column", parts: [{ map: true, share: 65 }, { tabs: ["types"], share: 35 }] });
  const moved = surfaces.at(-1)!.nodes().map((each) => each["text"]);
  assert.ok(moved.includes("Moved · Below the map") && moved.includes("Now on demand"), "each surface moved, in words");

  // One on demand is put back where it is asked; Undo takes the change back, with no model.
  await runner.ask("把逮捕的放回来，和类型放一起");
  assert.equal(describeLayout(state.layout), 'column(map 65%, tabs("types", "arrests") 35%)');
  const asked = model.seen.length;
  await click("undo");
  assert.equal(describeLayout(state.layout), 'column(map 65%, "types" 35%)');
  assert.equal(model.seen.length, asked);

  // Into a controller on a corner, made there; then out of it into a new pane, all or none, a corner that is none
  // refused naming the corners, two given the same new pane in one call sharing it; a new surface made into a controller.
  await runner.ask("把逮捕的放到左下角");
  assert.equal(describeLayout(state.layout), 'column(map 65% with launcher bottom-left("arrests"), "types" 35%)');
  await runner.ask("两个放在一个面板组里，在地图右边");
  assert.match(model.seen.at(-2)!, /arrangeSurfaces was refused, and nothing was moved: moves\[1\]\.at\.controller must be a place on the map for a launcher: top-left, top-right, bottom-center, bottom-left, bottom-right\./);
  assert.equal(describeLayout(state.layout), 'row(map 60%, dock("types", "arrests"; showing "types") 40%)');
  await runner.ask("再加一个逮捕情况，放右上角");
  assert.equal(describeLayout(state.layout), 'row(map 60% with launcher top-right("where"), dock("types", "arrests"; showing "types") 40%)');
  assert.deepEqual(checkLayout(state.layout, state.surfaces), state.layout, "held to what Save checks");
  // Into the dock at the left edge, full height, opening collapsed or expanded as asked: saved with the app.
  await runner.ask("两个放到左边栏，收起来");
  assert.equal(describeLayout(state.layout), 'row(dock("types", "arrests"; showing "arrests"; opens collapsed) 36%, map 64% with launcher top-right("where"))');
  assert.deepEqual(checkLayout(state.layout, state.surfaces), state.layout, "a dock at the edge and how it opens are saved");
  await runner.ask("展开，再放回右边");
  assert.match(model.seen.join("\n"), /Arranged: row\(dock\("types", "arrests"; showing "arrests"\) 36%, map 64% with launcher top-right\("where"\)\)\./);
  assert.equal(describeLayout(state.layout), 'row(map 59% with launcher top-right("where"), dock("types", "arrests"; showing "types") 41%)');

  // Written whole: new surfaces asked together with one new pane share it, and one goes to a controller.
  await runner.ask("重写，左边放一个面板组");
  assert.equal(describeLayout(state.layout), 'row(dock("first", "second"; showing "first") 24%, map 35% with launcher bottom-left("third"), dock("types"; showing "types") 41%)', "the dock left with one by the rewrite is still a dock");

  // Beside one asked earlier in the same call, by the name it was given before its key was known; one asked later is refused.
  await runner.ask("加两个，放在一个面板组");
  assert.match(model.seen.join("\n"), /draftSurface was refused: surfaces\[0\]\.at\.tabWith "later" is asked after this one: name one asked before it in this call\./);
  assert.match(describeLayout(state.layout), /dock\("hours", "late"; showing "hours"\)/);
  // of names one likewise: on that side of it, once it is written; a surface naming itself is refused.
  await runner.ask("再加两个，一个放在另一个下面");
  assert.match(model.seen.join("\n"), /draftSurface was refused: surfaces\[0\]\.at\.of "self" is this surface: name one asked before it in this call\./);
  assert.match(describeLayout(state.layout), /"tops" 30%, "below" 20%\)/, "below it, taking 40% of its part");

  // An app opens with at most MAX_OPEN_SURFACES: one more is refused before any is made, naming the limit.
  state.surfaces = Array.from({ length: MAX_OPEN_SURFACES }, (_, i) => ({ ...state.surfaces[0]!, key: `w${i}`, title: `W${i}` }));
  state.layout = { split: "row", parts: [{ map: true, share: 60 }, { tabs: state.surfaces.map((surface) => surface.key), share: 40 }] };
  const was = structuredClone(state.layout);
  await runner.ask("再加一个");
  const limit = `the app would open with ${MAX_OPEN_SURFACES + 1} surfaces; it opens with at most ${MAX_OPEN_SURFACES}\\. Ask for fewer, or take some out of the opening layout to on demand`;
  assert.match(model.seen.join("\n"), new RegExp(`draftSurface was refused: ${limit}`));
  assert.match(model.seen.join("\n"), new RegExp(`writeApp was not accepted[^]*What is wrong: ${limit}`));
  assert.deepEqual(state.layout, was, "nothing made, nothing moved");
});

test("surfaces asked for together are made side by side, each by its own run of the app's assistant and written as soon as it is made, as one change that ends the builder's turn; one that is not made leaves the turn to the builder", async () => {
  const port = createFakeMap();
  port.rows = [[{ FID: 4, Primary_Ty: "ROBBERY", count: 2 }, { FID: 5, Primary_Ty: "THEFT", count: 5 }]];
  const BY_TYPE = { layer: "crimes", description: "各类型案件数", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] };
  const made = (say: string): ScriptStep => ({ calls: "send_ui", args: { data: [{ query: BY_TYPE }], ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/d1/rows, row))", key: "types", title: "各类型案件", purpose: "哪种案件最多", say } });
  const { runner, model, state, access, node } = builderRunning([
    { calls: "draftSurface", args: { surfaces: [{ instructions: "各类型案件数" }, { instructions: "各类型案件数，表格" }] } },
    // Two runs of the app's assistant, side by side, each sending its surface whole.
    made("一。"),
    // The other run is refused once — it reads a column its query does not give — and repairs.
    { calls: "send_ui", args: { data: [{ query: BY_TYPE }], ui: "row = Text($Arrest)\nroot = List(_template($/results/d1/rows, row))", key: "types", title: "各类型案件", purpose: "哪种案件最多" } },
    made("二。"),
    doneWithout(...ALL_KINDS),
    { calls: "draftSurface", args: { surfaces: [{ instructions: "不存在的图层" }] } },
    { says: "地图上没有这个图层。" },
    { says: "地图上没有这个图层，请换一个说法。" },
  ], { intent: INTENT, port });
  // A model takes seconds: the other run's repair comes well after the first run is done.
  const generate = model._generate.bind(model);
  model._generate = async (...args) => {
    if (model.calls >= 3) await new Promise((resolve) => setTimeout(resolve, 20));
    return generate(...args);
  };
  const writes: { readonly calls: number; readonly keys: readonly string[] }[] = [];
  const update = access.update;
  access.update = (next) => {
    if (next.surfaces) writes.push({ calls: model.calls, keys: next.surfaces.map((surface) => surface.key) });
    update(next);
  };
  await runner.ask("加两个组件");
  // The first is written while the other is still being made, so the Design view opens it at once.
  assert.deepEqual(writes, [{ calls: 3, keys: ["types"] }, { calls: 4, keys: ["types", "types-2"] }]);
  // Both written, the second under a key of its own, as one change; the builder is asked again only on what the app lets
  // its users do, and does without.
  assert.deepEqual(state.surfaces.map((surface) => surface.key), ["types", "types-2"]);
  assert.deepEqual(state.layout, { split: "row", parts: [{ map: true, share: 60 }, { split: "column", share: 40, parts: [{ tabs: ["types"], share: 50 }, { tabs: ["types-2"], share: 50 }] }] });
  assert.equal(model.seen.length, 5);
  // Told by the surface's own ids, as the run wrote them, never the session's results they were asked as.
  const refused = model.seen.flatMap((each) => each.split("\n")).find((line) => line.includes('reads "Arrest"'));
  assert.match(refused ?? "", /reads "Arrest" from each row of \/results\/d1\/rows, which its rows do not have/);
  assert.doesNotMatch(refused ?? "", /\br\d+\b/);
  const said = runner.getState().entries.at(-1);
  assert.equal(said?.kind === "assistant" ? said.text : undefined, "一。 二。");
  assert.ok(node("undo"));

  // Not made: the builder says why.
  await runner.ask("再加一个");
  assert.equal(state.surfaces.length, 2);
  const told = runner.getState().entries.filter((entry) => entry.kind === "assistant").at(-1);
  assert.equal(told?.kind === "assistant" ? told.text : undefined, "地图上没有这个图层，请换一个说法。");
});

test("the build card is the Host's: a row per surface, Making… until its making ends, then what it returned — made, fixed after the one advice, still flagged, or not made — and once the turn ends, the turn's change with its Undo, and what the app's surfaces let its users do; a row of a surface that opens shows it in Design, with no model; one still flagged, or a kind of use the app lacks, gives the builder one round, a kind once a conversation, which it may answer with a surface, a question to the author or why it does without, shown on the card; then a surface still flagged is the author's, with Try again and Remove; a surface's inputs the Host tries once it is made, what fails or matches nothing where it should being on its row alone", async () => {
  const port = createFakeMap();
  const ONE = [{ Primary_Ty: "ROBBERY", count: 2 }];
  // The first surface's query holds one group, and again sent, two; every one after holds one.
  port.rows = [ONE, [...ONE, { Primary_Ty: "THEFT", count: 5 }], ONE];
  const shown: string[] = [];
  const { runner, model, state, surfaces, click, node } = builderRunning([
    { calls: "draftSurface", args: { surfaces: [{ instructions: "各类型案件数" }] } },
    surfaceMade("crimes", "Primary_Ty", "types"),
    surfaceMade("crimes", "Primary_Ty", "types", "按类型分组了。"),
    // Its round on what the app lets its users do: a surface the author did not ask for is refused, so the author is asked.
    { calls: "draftSurface", args: { surfaces: [{ instructions: "案件列表，点行定位" }] } },
    { calls: "askAuthor", args: { questions: [{ question: "民警要在地图上找到单个案件吗？", recommended: { title: "要", means: "加一个能定位案件的视图" }, others: [{ title: "不要", means: "只看统计" }] }], say: "还缺查找单个案件，要加吗？" } },
    // Answered, the surface it asked about is the author's: made, with one the map cannot hold.
    { calls: "draftSurface", args: { surfaces: [{ instructions: "案件列表，点行定位" }, { instructions: "不存在的图层" }] } },
    surfaceMade("crimes", "Primary_Ty", "robbery"),
    { says: "地图上没有这个图层。" },
    { says: "这两年只有抢劫一种，照原样保留。" },
    { says: "另一个做不了：没有这个图层。" },
    // Try again: the builder changes it, and it holds two groups.
    { calls: "draftSurface", args: { surfaces: [{ key: "robbery", instructions: "各类型案件数" }] } },
    surfaceMade("crimes", "Primary_Ty", "robbery"),
    // Flagged, kept, given its round, changed, and still flagged: the turn ends.
    { calls: "draftSurface", args: { surfaces: [{ instructions: "各状态案件数" }] } },
    surfaceMade("crimes", "Primary_Ty", "status"),
    { says: "只有一种。" },
    { calls: "draftSurface", args: { surfaces: [{ key: "status", instructions: "各类型案件数，所有年份" }] } },
    surfaceMade("crimes", "Primary_Ty", "status"),
    { says: "还是只有一种。" },
    // Two made side by side, the later saying what the earlier says.
    { calls: "draftSurface", args: { surfaces: [{ instructions: "各类型，附说明" }, { instructions: "各类型排行，附说明" }] } },
    noted("noted"), noted("ranked"),
    { says: "两处说明不同，都保留。" },
    // A query whose compared value other values hold: on its still session, a model's question all the same.
    { calls: "draftSurface", args: { surfaces: [{ instructions: "盗窃案按逮捕" }] } },
    { calls: "send_ui", args: {
      data: [{ query: { layer: "crimes", description: "盗窃案按逮捕", where: "Primary_Ty = 'THEFT'", groupByFieldsForStatistics: ["Arrest"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } }],
      ui: 'root = Table($/results/d1/rows, [{key: "Arrest", label: "逮捕"}], action=Event("zoomTo", {ref: $ref}))', key: "thefts", title: "盗窃", purpose: "逮捕多少",
    } },
    // Doing without what it was advised of: not what the app offers, and then with why.
    { calls: "declineInteractions", args: { declined: [{ kind: "orient", why: "不需要。" }] } },
    { calls: "declineInteractions", args: { declined: [{ kind: "narrow", why: "民警只看全辖区。" }, { kind: "inspect", why: "不看选中的案件。" }] } },
    { calls: "draftSurface", args: { surfaces: [{ instructions: "各逮捕状态案件数" }] } },
    surfaceMade("crimes", "Arrest", "arrests"),
    // A surface with a value to pick, whose query with each value it offers the Host's trial finds matching nothing.
    { calls: "draftSurface", args: { surfaces: [{ instructions: "选一类看案件" }] } },
    { calls: "send_ui", args: {
      data: [{ query: { layer: "crimes", description: "所选类型的案件", inputs: { type: { field: "Primary_Ty", operator: "is" } }, outFields: ["Primary_Ty"] } }],
      ui: 'pick = AttributeInput(name="type", label="类型", none="全部类型")\ngo = Run(label="查询")\nrow = Text($Primary_Ty)'
        + "\nroot = Column([pick, go, List(_template($/results/d1/rows, row))])",
      key: "picked", title: "按类型", purpose: "选一类来看",
    } },
  ], { intent: INTENT, port, onShowSurface: (key) => shown.push(key) });
  /** What a card says the app's surfaces let its users do, a line each. */
  const coverageOn = (view: number) => surfaces[view]!.nodes().filter((each) => each.componentId === "coverageLine").map((each) => each["text"]);
  // Drawn as the surface starts, before the app's assistant is asked.
  const generate = model._generate.bind(model);
  const making: string[] = [];
  model._generate = async (...args) => {
    if (model.calls === 1) making.push(...surfaces.flatMap((surface) => surface.nodes()).filter((each) => each.type === "ChoiceRow").map((each) => `${each["title"]}: ${each["description"]}`));
    return generate(...args);
  };
  await runner.ask("加一个各类型的组件");
  assert.deepEqual(making, ["各类型案件数: Making…"], "the row is the Host's, named by the instructions until the surface is made");
  assert.match(model.seen[2]!, /The surface would hold, but it may show its users little:\n- d1 is a breakdown of one group\./, "the advice, once, to the app's assistant, by the surface's own id");
  const card = buildCardOf(runner);
  assert.equal(card?.surface?.dialogueText, "各Primary_Ty: Made · Right of the map; fixed: a single value");
  // Fixed, the builder's one round is on what the app's surfaces let its users do, read by the Host from how they are
  // made: by kind, with what would offer each, and the three ways to answer.
  assert.equal(model.seen.length, 5);
  assert.match(model.seen[3]!, /No surface of the app lets its users act on the map or with it\.\nIt does not let them find a particular feature \(find: a box to type part of a name in, or a list of features whose rows zoom to or select their feature\), nor narrow what is counted \(narrow: [^)]+\), nor inspect what they pick on the map \(inspect: [^)]+\), nor relate the panels to the map \(orient: [^)]+\)\.\nThe author has not asked for them: where the intent calls for one, ask the author with askAuthor, recommending the surface you would add or the change you would make; where it does not, say so with declineInteractions, a sentence for each\. Until the author answers, draftSurface is refused\./);
  // Not asked for, a surface is the author's to decide: refused, naming the two answers, and nothing is made.
  assert.match(model.seen[4]!, /draftSurface was refused: the author has not asked for a surface to be added or changed for a kind of use the app lacks\. Ask the author with askAuthor, recommending the surface you would add or the change you would make, or say why the app does without it with declineInteractions\./);
  assert.equal(state.surfaces.length, 1);
  const asked = runner.getState().entries.at(-1);
  assert.equal(asked?.kind === "assistant" ? asked.text : undefined, "还缺查找单个案件，要加吗？", "the round asked the author, on the Host's question card");
  assert.ok(asked?.kind === "assistant" && asked.surface?.dialogueText?.includes("民警要在地图上找到单个案件吗？"));
  const firstCard = surfaces.indexOf(card!.surface!.view as HeadlessSurface);
  assert.equal(node("undo", firstCard)?.["isValid"], true, "the change's Undo, on the build card");
  assert.deepEqual(coverageOn(firstCard), ["Lets its users none of find, narrow, inspect, orient"], "the author's line, whether or not the builder was advised");

  // The author answers on the card: the next turn writes what they asked for, with no round on what the app lacks.
  await click("choice", "/questions/0/choices/0", surfaces.indexOf((asked?.kind === "assistant" ? asked.surface?.view : undefined) as HeadlessSurface));
  assert.match(model.seen[5]!, /Asked the author[^]*民警要在地图上找到单个案件吗？[^]*The author says: 要$/);
  assert.doesNotMatch(model.seen.slice(5).join("\n"), /It does not let them|was refused/, "a kind is advised once a conversation, and what the author answered is not refused");
  const second = buildCardOf(runner, "builder-change-2");
  assert.match(second?.surface?.dialogueText ?? "", /^各Primary_Ty: Made · Right of the map, below “各Primary_Ty”; may show little: a single value\n不存在的图层: Not made: /,
    "kept as sent after the advice, it stays flagged; one not made says why");
  const view = surfaces.indexOf(second!.surface!.view as HeadlessSurface);
  await click("buildRow", "/build/0", view);
  await click("buildRow", "/build/1", view);
  assert.deepEqual(shown, ["robbery"], "a surface made is shown in Design; one not made has nothing to show");
  // Still flagged once made, the builder had one round, told the measure and what the app's assistant did with the advice.
  assert.match(model.seen.find((seen) => seen.includes("You have one round")) ?? "", /"robbery" \(各Primary_Ty\):\n- d1 is a breakdown of one group\.\nThe app's assistant was advised and kept it, answering: 这两年只有抢劫一种，照原样保留。[^]*You have one round for it/);

  // The turn ended with it flagged: the author's, with Try again and Remove, while the app holds it as made.
  const fixes = () => surfaces[view]!.nodes().filter((each) => each.componentId === "fixLabel").map((each) => each["text"]);
  assert.deepEqual(fixes(), ["“各Primary_Ty” may show little: a single value."]);
  await click("remove", "/fixes/0", view);
  assert.equal(model.calls, 10, "Remove asks no model");
  assert.ok(!state.surfaces.some((surface) => surface.key === "robbery"));
  assert.deepEqual(fixes(), []);
  await click("undo");
  assert.ok(state.surfaces.some((surface) => surface.key === "robbery"), "a change of its own, undone with its card");
  assert.deepEqual(fixes(), ["“各Primary_Ty” may show little: a single value."]);
  port.rows = [[...ONE, { Primary_Ty: "THEFT", count: 5 }]];
  await click("tryAgain", "/fixes/0", view);
  assert.match(model.seen[10]!, /Try “各Primary_Ty” \(robbery\) again: it may show little: a single value\./, "a turn, in the Host's words");
  assert.deepEqual(fixes(), [], "changed, it is no longer the card's to fix");

  // Changed in its round and still flagged: the turn ends, its row kept, with no third round of the builder's.
  port.rows = [ONE];
  await runner.ask("再加一个各状态的");
  assert.equal(model.calls, 18);
  assert.equal(buildCardOf(runner, "builder-change-5")?.surface?.dialogueText, "各Primary_Ty: Made · Right of the map, below “各Primary_Ty”; may show little: a single value");
  const told = runner.getState().entries.at(-1);
  assert.equal(told?.kind === "assistant" ? told.text : undefined, "还是只有一种。");

  // Measured alone as each is made, the words the later says as the earlier does flag it once both are written: the
  // builder's round, and its row.
  port.rows = [[...ONE, { Primary_Ty: "THEFT", count: 5 }]];
  await runner.ask("再加两个，附说明");
  assert.match(model.seen.at(-1)!, /\n"ranked" \(ranked\):\n- It says "数字是报告的…" as "noted" does: say it in one surface, or none\.\nMade side by side with the others, the app's assistant was not advised\.\n[^]*or for fewer words, naming those to leave out/);
  assert.equal(buildCardOf(runner, "builder-change-6")?.surface?.dialogueText,
    "noted: Made · Right of the map, below “各Primary_Ty”, a tab with “ranked”\nranked: Made · Right of the map, below “各Primary_Ty”, a tab with “noted”; says much: words another surface says");

  // A query whose compared value other values hold, in its scope: held out of the app, its author asked on its row which
  // they mean, with the Host's options, the same as a user's in the chat; no model is told the question, and Save waits.
  port.values = { Primary_Ty: [{ Primary_Ty: "THEFT", count: 40 }, { Primary_Ty: "MOTOR VEHICLE THEFT", count: 13 }] };
  // One answer serves the query and the count of its other readings, whichever is asked first.
  port.rows = [[{ Arrest: "Y", Primary_Ty: "MOTOR VEHICLE THEFT", count: 3 }, { Arrest: "N", Primary_Ty: "THEFT", count: 4 }]];
  await runner.ask("再加一个盗窃的");
  const thefts = buildCardOf(runner, "builder-change-7");
  assert.equal(thefts?.surface?.dialogueText, "盗窃: Held until you choose; Which Primary_Ty do you mean by “THEFT”?");
  assert.ok(!state.surfaces.some((surface) => surface.key === "thefts"), "not in the app");
  assert.deepEqual(runner.held(), ["盗窃"]);
  const heldSaid = runner.getState().entries.at(-1);
  assert.match(heldSaid?.kind === "assistant" ? heldSaid.text : "", /Save waits until you choose, on the build card, what “盗窃” compares\.$/);
  assert.doesNotMatch(model.seen.at(-1)!, /MOTOR VEHICLE THEFT/, "the app's assistant is not told");
  const theftsCard = surfaces.indexOf(thefts!.surface!.view as HeadlessSurface);
  assert.deepEqual(surfaces[theftsCard]!.nodes().filter((each) => each.componentId === "heldWords").map((each) => each["text"]), ["Which Primary_Ty do you mean by “THEFT”?"]);
  // What it compares, chosen: written as it was made, a change of its own with no model; Save no longer waits.
  const calls0 = model.calls;
  const options = surfaces[theftsCard]!.nodes().filter((each) => each.componentId === "heldOption");
  assert.equal(options.length, 3);
  await click("heldOption", options[0]!["dataPath"] as string, theftsCard);
  assert.equal(model.calls, calls0);
  assert.ok(state.surfaces.some((surface) => surface.key === "thefts"));
  assert.deepEqual(runner.held(), []);
  // Its rows zoom to what each counted: the app now lets its users relate its panels to the map.
  assert.deepEqual(coverageOn(surfaces.length - 1), ["Lets its users orient", "Not find, narrow, inspect"]);

  // Done without, by the builder's word, only what it was advised of and the app lacks; the Host says it, with why.
  const calls = model.calls;
  await runner.ask("筛选和选中的都不用");
  assert.match(model.seen.at(-1)!, /declineInteractions was not accepted[^]*the app lets its users orient already \(“盗窃”\)\./);
  assert.equal(model.calls, calls + 2);
  const note = runner.getState().entries.at(-1);
  assert.deepEqual(note?.kind === "note" ? note.text.split("\n") : undefined,
    ["Lets its users orient", "Not find", "Not narrow: the builder says 民警只看全辖区。", "Not inspect: the builder says 不看选中的案件。"]);

  // A later surface turn is not advised again on any kind, whether asked of the author or done without; its card keeps why.
  port.rows = [[{ Arrest: "Y", count: 3 }, { Arrest: "N", count: 4 }]];
  await runner.ask("再加一个各逮捕状态的");
  assert.equal(model.calls, calls + 4, "the builder's call and the app's assistant's: no round");
  const last = runner.getState().entries.find((entry) => entry.kind === "assistant" && entry.surface?.id === "builder-change-9");
  assert.deepEqual(coverageOn(surfaces.indexOf((last?.kind === "assistant" ? last.surface?.view : undefined) as HeadlessSurface)),
    ["Lets its users orient", "Not find", "Not narrow: the builder says 民警只看全辖区。", "Not inspect: the builder says 不看选中的案件。"]);

  // Its inputs tried once it is made, by the Host alone: a value it offers of the query's own field matching nothing is the
  // author's, on its row, and no model is told it.
  const GROUPS = [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "THEFT", count: 5 }];
  const FEATURES = [{ FID: 4, Primary_Ty: "ROBBERY" }, { FID: 7, Primary_Ty: "THEFT" }];
  port.rows = [FEATURES, FEATURES, GROUPS, []];
  port.counts["1=1"] = FEATURES.length;
  await runner.ask("再加一个能选类型的");
  assert.equal(model.calls, calls + 6, "the trial asks no model");
  const tried = runner.getState().entries.find((entry) => entry.kind === "assistant" && entry.surface?.id === "builder-change-10");
  const triedCard = surfaces.indexOf((tried?.kind === "assistant" ? tried.surface?.view : undefined) as HeadlessSurface);
  const rowLines = surfaces[triedCard]!.nodes().filter((each) => each.type === "ChoiceRow").map((each) => String(each["description"]));
  assert.deepEqual(rowLines.map((lines) => lines.split("\n").filter((line) => line.startsWith("Tried"))), [[
    "Tried picking \"ROBBERY\": 所选类型的案件 matched nothing", "Tried picking \"THEFT\": 所选类型的案件 matched nothing",
  ]]);
  assert.doesNotMatch(tried?.kind === "assistant" ? tried.surface?.dialogueText ?? "" : "", /Tried/, "the turns read the row without it");
  assert.ok(!model.seen.some((seen) => seen.includes("Tried picking")), "no model is told what the trial found");

  // What the Host reads, each signal one kind's: a crime app's three surfaces, as a live build made them, offer narrowing
  // (a value picked) and orienting (rows zooming to what a group counted), not finding nor inspecting.
  const saved = (key: string, ui: string, data: readonly Record<string, unknown>[] = [{}], watch?: SavedSurface["watch"]): SavedSurface => ({
    key, title: key, purpose: "", mode: "live", ui, data: data.map((query, i) => ({ id: `d${i + 1}`, query })), ...(watch ? { watch } : {}),
  });
  const crime = coverageOf([
    saved("types", "item = ListItem(title=$Primary_Ty, value=$count)\nroot = List(_template($/results/d1/rows, item))", [{}], ["layerFilter"]),
    saved("arrests", 'root = Table($/results/d1/rows, [{key: "Primary_Ty", label: "Type"}], action=Event("zoomTo", {ref: $ref}))', [{}], ["layerFilter"]),
    saved("profile", 'chooser = AttributeInput(name="area", label="Area", none="All")\nrun = Run("Show")\nlocate = IconButton("locate", "Zoom", Event("zoomTo", {ref: $ref}))'
      + "\nitem = ListItem(title=$Primary_Ty, trailing=locate)\nroot = Column([chooser, run, List(_template($/results/d2/rows, item))])", [{}, { inputs: { area: { spatial: { layer: "areas", field: "community", relation: "inside" } } } }]),
  ]);
  assert.deepEqual(crime, {
    find: [], narrow: [{ title: "profile", by: ["a value picked"] }], inspect: [],
    orient: [{ title: "arrests", by: ["rows that zoom to what they counted"] }, { title: "profile", by: ["rows that zoom to what they counted"] }],
  });
  assert.deepEqual(missingKinds(crime), ["find", "inspect"]);
  const others = coverageOf([
    saved("search", 'name = AttributeInput(name="name", label="Name", none="Any")\nrun = Run("Find")\nitem = ListItem(title=$Primary_Ty, trailing=IconButton("locate", "Zoom", Event("zoomTo", {layer: "crimes", objectId: $objectId})))'
      + "\nroot = Column([name, run, List(_template($/results/d1/rows, item))])", [{ inputs: { name: { field: "Primary_Ty", operator: "contains" } } }]),
    saved("picked", "item = ListItem(leading=Check(), title=$Primary_Ty)\nroot = List(_template($/results/d1/rows, item))", [{ selection: true }], ["selection"]),
    saved("near", 'draw = Draw(name="area", label="Area", none="None")\nrun = Run("Count")\nroot = Column([draw, run, Text($/results/d1/rows/0/count)])', [{ inputs: { area: { spatial: { drawn: true } } } }]),
    saved("legend", "item = ListItem(leading=Check(), title=$title)\nroot = List(_template($/layers/rows, item))", []),
    saved("in view", "root = Text($/results/d1/total)", [{ spatial: { view: true } }], ["view"]),
  ]);
  assert.deepEqual(others, {
    find: [{ title: "search", by: ["a box to type in", "rows that zoom to their feature"] }, { title: "picked", by: ["rows that select their feature"] }],
    narrow: [{ title: "near", by: ["an area drawn"] }],
    inspect: [{ title: "picked", by: ["asked on the selection", "keeps up with the selection"] }],
    orient: [{ title: "legend", by: ["the map's layers"] }, { title: "in view", by: ["asked in the view", "keeps up with the view"] }],
  });
});

test("the author's questions are the Host's card: several are answered one choice each and sent together in the Host's words, Other… is the page's, and a card takes answers only until the next turn", async () => {
  const QUESTIONS = [
    { question: "谁会用这个 app？", recommended: { title: "社区民警", means: "首问围绕辖区案件" }, others: [{ title: "居民", means: "首问围绕住处附近" }] },
    { question: "先看什么？", recommended: { title: "各类型案件数", means: "开场是分类统计" }, others: [{ title: "最近的案件", means: "开场是列表" }, { title: "逐年趋势", means: "开场是图表" }] },
  ];
  let others = 0;
  const { runner, model, surfaces, click } = builderRunning([
    { calls: "askAuthor", args: { questions: QUESTIONS, say: "有两件事要你定。" } },
    { says: "好的。" },
  ], { onAnswerOther: () => { others += 1; } });
  await runner.ask("做一个案件地图 app");
  const card = surfaces.length - 1;
  const send = () => surfaces[card]!.nodes().find((each) => each.componentId === "send");
  assert.deepEqual(surfaces[card]!.nodes().filter((each) => each.type === "ChoiceRow").map((each) => each["title"]),
    ["社区民警 (recommended)", "居民", "各类型案件数 (recommended)", "最近的案件", "逐年趋势", "Other…"]);

  await click("other", undefined, card);
  assert.equal(others, 1, "Other… focuses the composer, with no model");
  await click("choice", "/questions/0/choices/1", card);
  await click("send", undefined, card);
  assert.equal(model.calls, 1, "Send answers waits for an answer to each question");
  assert.ok(surfaces[card]!.nodes().some((each) => each["text"] === "Your answer: 居民"));
  await click("choice", "/questions/1/choices/0", card);
  assert.ok(send(), "the card has its send button");
  await click("send", undefined, card);
  assert.equal(model.calls, 2);
  assert.match(model.seen[1]!, /The author says: 谁会用这个 app？ 居民\n先看什么？ 各类型案件数/, "one message, in the Host's words");
  assert.match(model.seen[1]!, /assistant: Asked the author[\s\S]*"社区民警" \(recommended\)/, "the next turn is told what was asked");

  // Answered: the card takes no more.
  await click("choice", "/questions/0/choices/0", card);
  await click("send", undefined, card);
  await click("other", undefined, card);
  assert.equal(model.calls, 2);
  assert.equal(others, 1);
  assert.ok(surfaces[card]!.nodes().filter((each) => each.type === "ChoiceRow").every((each) => each["enabled"] === false));
});

test("a question card's Express is fixed: every word the model wrote is in its data model", () => {
  const rows = buildCard(builderCatalog(), [{ state: "making", name: "各类型案件数" }, { state: "notMade", name: "地区", problem: "没有图层" }], "builder-change-1");
  assert.doesNotMatch(JSON.stringify(rows.map((message) => "createSurface" in message ? { ...message.createSurface, dataModel: undefined } : message)), /各类型|地区|图层/, "a build card too");
  const asked = checkQuestions({ questions: [{ question: "谁会用？", recommended: { title: "民警", means: "辖区" }, others: [{ title: "居民", means: "住处" }] }], say: "" }, "q1");
  const messages = questionsCard(builderCatalog(), asked, "builder-1");
  const components = JSON.stringify(messages.map((message) => "updateComponents" in message ? message.updateComponents : "createSurface" in message ? { ...message.createSurface, dataModel: undefined } : message));
  assert.doesNotMatch(components, /谁会用|民警|居民|辖区|住处/);
  assert.throws(() => checkQuestions({ questions: [{ question: "谁？", recommended: { title: "民警", means: "辖区" }, others: [] }] }, "q1"), /others must hold 1 to 3 other choices/);
});

test("the app card is the Host's: fixed Express, the draft and Design's status in its data model, each surface saying how it opens", () => {
  const surface = createHeadlessSurface(builderCatalog().catalog);
  surface.ingest(appCard(builderCatalog()));
  const saved = (key: string, title: string) => ({ key, title, purpose: title, mode: "live" as const, data: [{ id: "d1", query: {} }], ui: "root = Text(\"\")" });
  const state: AppCardState = {
    title: "案件", intent: "帮民警查案件", guidance: "", elsewhere: false, catalogs: ["chart"], starters: ["哪种最多？"],
    surfaces: [saved("a", "甲"), saved("b", "乙"), saved("c", "丙"), saved("d", "丁")],
    layout: { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["a", "b", "c"], share: 40 }] },
    design: { busy: false, failed: [{ key: "b", title: "乙", reason: "查询失败" }], folded: ["c"], onDemand: [{ key: "d", title: "丁", opens: false, reason: "缺字段" }] },
  };
  const update = appCardUpdate(state);
  surface.ingest(update);
  assert.doesNotMatch(JSON.stringify(update.filter((message) => "updateComponents" in message)), /案件|民警|甲|乙|丙|丁/, "only the Host's components; the app's words are data");
  const texts = surface.nodes().map((each) => each["text"]).filter((text) => typeof text === "string");
  assert.deepEqual(texts, [
    "帮民警查案件", "Answers can also draw: chart", "Show the starter",
    "Surfaces", "甲", "Right of the map, a tab with “乙”, “丙”", "乙", "Did not open: 查询失败", "丙", "Right of the map, a tab with “甲”, “乙”; shown as a tab here for lack of room",
    "Dragging a tab here saves what is shown.", "On demand: the app's assistant opens one when it answers a question.", "丁", "It does not open: 缺字段", "Put back",
  ], "no guidance or other-map note when there is none; each surface a row, its state under it");
  // The starters, the author's least concern, are shown at their button's click.
  surface.ingest(appCardUpdate({ ...state, startersShown: true }));
  assert.ok(surface.nodes().some((each) => each["text"] === "“哪种最多？”"));
  assert.ok(surface.nodes().some((each) => each["text"] === "Hide the starters"));
  // Folded, one line: what opens, what is on demand, the starters, and the surface that did not open, by name.
  assert.equal(appSummary(state), "3 surfaces · 1 on demand · 1 starter · did not open: “乙”");
  assert.ok(surface.nodes().some((each) => each.componentId === "putBack"), "an on-demand surface can be put back");
});

test("a surface whose comparisons have other readings is held out of the app until its author chooses on its row: Remove leaves it out, asked again when made again; another reading makes it again, a turn in the Host's words with the choice in its brief, not asked again; Undo takes what its turn held; an answer referenced from Live keeps its user's choice", async () => {
  const port = createFakeMap();
  port.values = { Primary_Ty: [
    { Primary_Ty: "THEFT", count: 40 }, { Primary_Ty: "MOTOR VEHICLE THEFT", count: 13 }, { Primary_Ty: "BATTERY", count: 9 }, { Primary_Ty: "DOMESTIC BATTERY", count: 4 },
  ] };
  // Two groups, and a count for every reading, whichever query is asked first.
  port.rows = [[{ Arrest: "Y", Primary_Ty: "MOTOR VEHICLE THEFT", count: 3 }, { Arrest: "N", Primary_Ty: "DOMESTIC BATTERY", count: 4 }]];
  const byArrest = (where: string, key: string, title: string): ScriptStep => ({ calls: "send_ui", args: {
    data: [{ query: { layer: "crimes", description: `${title}按逮捕`, where, groupByFieldsForStatistics: ["Arrest"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } }],
    ui: "row = Text($Arrest)\nroot = List(_template($/results/d1/rows, row))", key, title, purpose: "逮捕多少",
  } });
  const { runner, model, state, surfaces, click } = builderRunning([
    { calls: "draftSurface", args: { surfaces: [{ instructions: "盗窃案按逮捕" }] } }, byArrest("Primary_Ty = 'THEFT'", "thefts", "盗窃"),
    { calls: "draftSurface", args: { surfaces: [{ instructions: "盗窃案按逮捕" }] } }, byArrest("Primary_Ty = 'THEFT'", "thefts", "盗窃"),
    { calls: "draftSurface", args: { surfaces: [{ name: "盗窃", instructions: "盗窃案按逮捕，两类都算" }] } }, byArrest("Primary_Ty IN ('THEFT', 'MOTOR VEHICLE THEFT')", "thefts", "盗窃"),
    // The app written lets its users do none of the kinds: the builder's one round, once a conversation.
    doneWithout(...ALL_KINDS),
    { calls: "draftSurface", args: { surfaces: [{ instructions: "各逮捕状态" }, { instructions: "殴打案按逮捕" }] } },
    surfaceMade("crimes", "Arrest", "arrests"), byArrest("Primary_Ty = 'BATTERY'", "battery", "殴打"),
    { calls: "draftSurface", args: { surfaces: [{ instructions: "照这个回答做" }] } }, byArrest("Primary_Ty = 'BATTERY'", "battery", "殴打"),
  ], { intent: INTENT, port });
  const heldOn = (view: number) => surfaces[view]!.nodes().filter((each) => each.componentId === "heldOption");
  const cardIndex = () => surfaces.length - 1;

  await runner.ask("加一个盗窃的");
  assert.deepEqual(runner.held(), ["盗窃"]);
  assert.equal(state.surfaces.length, 0);
  const first = cardIndex();
  assert.deepEqual(heldOn(first).map((each) => surfaces[first]!.nodes().find((node) => node.dataPath === each.dataPath && node.type === "Text")?.["text"]),
    ["“THEFT” only", "“MOTOR VEHICLE THEFT”", "All of these"]);
  // Removed, with no model: not in the app, and Save no longer waits for it.
  const calls = model.calls;
  await click("heldRemove", undefined, first);
  assert.equal(model.calls, calls);
  assert.deepEqual(runner.held(), []);
  assert.deepEqual(runner.getState().entries.at(-1), { kind: "note", text: "“盗窃” was not written: the app does not have it." });

  // Made again, its question not answered, it is held again; another reading makes it again in the Host's words.
  await runner.ask("还是加上盗窃的");
  assert.deepEqual(runner.held(), ["盗窃"]);
  const second = cardIndex();
  await click("heldOption", heldOn(second)[2]!["dataPath"] as string, second);
  assert.match(model.seen[4]!, /The author says: Make “盗窃” \(thefts\) again: the author chose, on the Host's question, Primary_Ty “THEFT” and “MOTOR VEHICLE THEFT”: all of these\./);
  assert.match(model.seen[5]!, /Asked which values were meant, and answered \(compare the values the answer names\):\n- Primary_Ty on layer "crimes", by "THEFT" \(it also holds "MOTOR VEHICLE THEFT"\): "Primary_Ty “THEFT” and “MOTOR VEHICLE THEFT”: all of these"/);
  assert.deepEqual(state.surfaces.map((surface) => surface.key), ["thefts"]);
  assert.deepEqual(runner.held(), []);

  // One written and one held in a turn: its Undo takes back what it wrote and what it held.
  await runner.ask("再加两个");
  assert.deepEqual(state.surfaces.map((surface) => surface.key), ["thefts", "arrests"]);
  assert.deepEqual(runner.held(), ["殴打"]);
  await click("undo", undefined, cardIndex());
  assert.deepEqual(state.surfaces.map((surface) => surface.key), ["thefts"]);
  assert.deepEqual(runner.held(), []);

  // An answer referenced from Live keeps what its user chose: in its brief, and not asked again.
  const battery = { layer: { id: "crimes", title: "ChicagoCr" }, field: { name: "Primary_Ty", label: "Primary_Ty" }, compared: ["BATTERY"], readings: ["DOMESTIC BATTERY"] };
  const example = { question: "有多少起殴打？", answer: "", operations: [], components: [], actions: [] };
  await runner.ask("照这个回答做", example, { asked: ["殴打按逮捕"], problems: ["x"], readings: [{ question: battery, reply: "Primary_Ty “BATTERY” only" }] });
  assert.match(model.seen.at(-1)!, /- Primary_Ty on layer "crimes", by "BATTERY" \(it also holds "DOMESTIC BATTERY"\): "Primary_Ty “BATTERY” only"/);
  assert.deepEqual(state.surfaces.map((surface) => surface.key), ["thefts", "battery"]);
  assert.deepEqual(runner.held(), []);
});
