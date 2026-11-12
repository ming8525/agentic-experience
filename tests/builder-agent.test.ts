/**
 * The builder's conversation: the tools that write the app's definition, held
 * to the limits a saved definition is checked against, and refused when there
 * is no map to describe; and the opening it starts with.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createBuilderAgent, type BuilderDraft } from "@agentic-workspace/builder/agent/builder-agent.js";
import { BUILDER_OPENING_ID, builderCatalog, builderOpening, CHOOSE_MAP_ACTION, DRAFT_REQUEST, openingMapUpdate } from "@agentic-workspace/builder/agent/builder-opening.js";
import { createBuilderRunner } from "@agentic-workspace/builder/agent/builder-runner.js";
import { MAX_INTENT_CHARACTERS, MAX_TITLE_CHARACTERS, type AppCatalogName } from "@agentic-workspace/definition/app-definition.js";
import { CRIMES } from "./support/fake-map.js";
import { createHeadlessSurface, type HeadlessSurface } from "./support/headless-surface.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

function draft(withMap = true) {
  const state = { title: "", intent: "", catalogs: [] as readonly AppCatalogName[], starters: [] as readonly string[] };
  const access: BuilderDraft = {
    map: () => (withMap ? { title: "ChicagoCr", layers: [CRIMES] } : null),
    title: () => state.title,
    intent: () => state.intent,
    catalogs: () => state.catalogs,
    starters: () => state.starters,
    setTitle: (title) => { state.title = title; },
    setIntent: (intent) => { state.intent = intent; },
    setCatalogs: (catalogs) => { state.catalogs = catalogs; },
    setStarters: (starters) => { state.starters = starters; },
  };
  return { state, access };
}

function agentRunning(script: readonly ScriptStep[], withMap = true) {
  const model = new ScriptedModel(script);
  const { state, access } = draft(withMap);
  const notes: string[] = [];
  const agent = createBuilderAgent({ draft: access, model, onCalled: (name, summary) => notes.push(`${name}: ${summary}`) });
  return { agent, model, state, notes };
}

const INTENT = "帮助社区民警了解辖区内案件的类型、时间和分布，并在地图上定位相关案件。";

test("setTitle, setIntent, setCatalogs and setStarters write the draft, from a turn told the map's schema, under a prompt that forbids listing fields", async () => {
  const { agent, model, state, notes } = agentRunning([
    { calls: "setIntent", args: { intent: `  ${INTENT}\n` } },
    { calls: "setTitle", args: { title: "芝加哥案件" } },
    { calls: "setCatalogs", args: { catalogs: ["chart"] } },
    { calls: "setStarters", args: { starters: ["最近有哪些抢劫案？", " 哪种案件最多？"] } },
    { says: "已写好用途和标题。" },
  ]);
  const outcome = await agent.generate({ userText: "给社区民警用", history: [] });

  assert.deepEqual([...model.boundTools].sort(), ["read_file", "setCatalogs", "setIntent", "setStarters", "setTitle", "task"]);
  assert.deepEqual(model.toolChoices.filter((choice) => choice !== undefined), [], "no tool is forced");
  assert.equal(state.intent, INTENT);
  assert.equal(state.title, "芝加哥案件");
  assert.deepEqual(state.catalogs, ["chart"]);
  assert.deepEqual(state.starters, ["最近有哪些抢劫案？", "哪种案件最多？"]);
  assert.equal(outcome.text, "已写好用途和标题。");
  assert.deepEqual(outcome.called, ["setIntent", "setTitle", "setCatalogs", "setStarters"]);
  assert.match(notes[0]!, /^setIntent: The intent is now \(\d+ characters\)/);

  const asked = model.seen[0]!;
  assert.match(asked, /Web map: ChicagoCr/);
  assert.match(asked, /Primary_Ty/, "the schema is what the intent is written from");
  assert.match(asked, /intent: \(none\)/);
  assert.match(asked, /catalogs: \(none\)/);
  assert.match(asked, /starters: \(none\)/);
  assert.match(asked, /The author says: 给社区民警用/);
  assert.match(agent.systemPrompt, /Never list fields or field names in the intent/);
  assert.match(agent.systemPrompt, /- chart: charts of query results/, "each catalog is told by what it lets an answer do");
});

test("an intent or title past the saved definition's limits, a catalog there is none of, a starter twice, or any write with no map open, is refused and changes nothing", async () => {
  const { agent, model, state } = agentRunning([
    { calls: "setIntent", args: { intent: "x".repeat(MAX_INTENT_CHARACTERS + 1) } },
    { calls: "setIntent", args: { intent: "   " } },
    { calls: "setTitle", args: { title: "t".repeat(MAX_TITLE_CHARACTERS + 1) } },
    { calls: "setCatalogs", args: { catalogs: ["chart", "table"] } },
    { calls: "setStarters", args: { starters: ["哪种案件最多？", "哪种案件最多？"] } },
    { says: "没写成。" },
  ]);
  await agent.generate({ userText: "写", history: [] });

  assert.match(model.seen[1]!, new RegExp(`setIntent was refused: intent is ${MAX_INTENT_CHARACTERS + 1} characters; at most ${MAX_INTENT_CHARACTERS}\\.`));
  assert.match(model.seen[2]!, /setIntent was refused: intent is missing or empty\./);
  assert.match(model.seen[3]!, new RegExp(`setTitle was refused: title must be text of at most ${MAX_TITLE_CHARACTERS} characters\\.`));
  assert.match(model.seen[4]!, /setCatalogs was refused: catalogs names "table", which there is no catalog for; there are: chart, format\./);
  assert.match(model.seen[5]!, /setStarters was refused: starters has "哪种案件最多？" more than once\./);
  assert.deepEqual(state, { title: "", intent: "", catalogs: [], starters: [] });

  const blind = agentRunning([
    { calls: "setIntent", args: { intent: INTENT } },
    { calls: "setTitle", args: { title: "芝加哥案件" } },
    { says: "请先选择地图。" },
  ], false);
  await blind.agent.generate({ userText: "给社区民警用", history: [] });
  assert.match(blind.model.seen[0]!, /No web map is open yet\./);
  assert.match(blind.model.seen[1]!, /setIntent was refused: No web map is open.*Map button in the header/);
  assert.match(blind.model.seen[2]!, /setTitle was refused: No web map is open/);
  assert.deepEqual(blind.state, { title: "", intent: "", catalogs: [], starters: [] });
});

test("the builder opens with the steps, drawn without the model; it starts the conversation once a map is open, and its draft button is the author's first message", async () => {
  const model = new ScriptedModel([{ says: "已起草。" }]);
  const { access } = draft();
  const composed = builderCatalog();
  const catalog = composed.catalog;
  let surface: HeadlessSurface | undefined;
  let picked = 0;
  const runner = createBuilderRunner({
    readConnection: () => ({ baseURL: "https://models.example/v1", model: "scripted", token: "t" }),
    createAgent: (_settings, hooks) => createBuilderAgent({ draft: access, model, ...hooks }),
    opening: {
      id: BUILDER_OPENING_ID,
      messages: builderOpening(composed),
      createSurface: () => (surface = createHeadlessSurface(catalog)),
      actions: { [CHOOSE_MAP_ACTION]: () => (picked += 1) },
    },
  });
  assert.equal(model.calls, 0);
  assert.deepEqual(surface!.errors, []);
  const node = (id: string) => surface!.nodes().find((each) => each.componentId === id);
  assert.equal(node("choose_subtitle")?.["text"], "None is open yet.");
  assert.equal(node("draft")?.["isValid"], false, "nothing to draft for until a map is open");

  await surface!.click("pick");
  const pick = surface!.actions.at(-1)!;
  await runner.click(pick.name, pick.context);
  assert.equal(picked, 1, "its first step opens the page's picker");
  runner.updateOpening(openingMapUpdate("Hydrants"));
  assert.equal(node("choose_subtitle")?.["text"], "Hydrants is open.");
  assert.equal(node("draft")?.["isValid"], true);

  await surface!.click("draft", node("draft")?.["dataPath"] as string);
  const action = surface!.actions.at(-1)!;
  await runner.click(action.name, action.context);
  assert.equal(model.calls, 1);
  assert.deepEqual(runner.getState().entries.map((entry) => entry.kind), ["user", "assistant"], "once the author has said something, the opening goes");
  assert.match(model.seen[0]!, new RegExp(`The author says: ${DRAFT_REQUEST}`));
  assert.doesNotMatch(model.seen[0]!, /Earlier in this conversation/, "the opening is not a sentence the turn carries");
});
