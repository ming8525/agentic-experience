/**
 * The builder's conversation: three tools that write the app's definition, held
 * to the limits a saved definition is checked against, and refused when there
 * is no map to describe.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createBuilderAgent, type BuilderDraft } from "@agentic-workspace/builder/agent/builder-agent.js";
import { MAX_INTENT_CHARACTERS, MAX_TITLE_CHARACTERS, type AppCatalogName } from "@agentic-workspace/definition/app-definition.js";
import { CRIMES } from "./support/fake-map.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

function draft(withMap = true) {
  const state = { title: "", intent: "", catalogs: [] as readonly AppCatalogName[] };
  const access: BuilderDraft = {
    map: () => (withMap ? { title: "ChicagoCr", layers: [CRIMES] } : null),
    title: () => state.title,
    intent: () => state.intent,
    catalogs: () => state.catalogs,
    setTitle: (title) => { state.title = title; },
    setIntent: (intent) => { state.intent = intent; },
    setCatalogs: (catalogs) => { state.catalogs = catalogs; },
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

test("setTitle, setIntent and setCatalogs write the draft, from a turn told the map's schema, under a prompt that forbids listing fields", async () => {
  const { agent, model, state, notes } = agentRunning([
    { calls: "setIntent", args: { intent: `  ${INTENT}\n` } },
    { calls: "setTitle", args: { title: "芝加哥案件" } },
    { calls: "setCatalogs", args: { catalogs: ["chart"] } },
    { says: "已写好用途和标题。" },
  ]);
  const outcome = await agent.generate({ userText: "给社区民警用", history: [] });

  assert.deepEqual([...model.boundTools].sort(), ["read_file", "setCatalogs", "setIntent", "setTitle", "task"]);
  assert.deepEqual(model.toolChoices.filter((choice) => choice !== undefined), [], "no tool is forced");
  assert.equal(state.intent, INTENT);
  assert.equal(state.title, "芝加哥案件");
  assert.deepEqual(state.catalogs, ["chart"]);
  assert.equal(outcome.text, "已写好用途和标题。");
  assert.deepEqual(outcome.called, ["setIntent", "setTitle", "setCatalogs"]);
  assert.match(notes[0]!, /^setIntent: The intent is now \(\d+ characters\)/);

  const asked = model.seen[0]!;
  assert.match(asked, /Web map: ChicagoCr/);
  assert.match(asked, /Primary_Ty/, "the schema is what the intent is written from");
  assert.match(asked, /intent: \(none\)/);
  assert.match(asked, /catalogs: \(none\)/);
  assert.match(asked, /The author says: 给社区民警用/);
  assert.match(agent.systemPrompt, /Never list fields or field names in the intent/);
  assert.match(agent.systemPrompt, /- chart: charts of query results/, "each catalog is told by what it lets an answer do");
});

test("an intent or title past the saved definition's limits, a catalog there is none of, or any write with no map open, is refused and changes nothing", async () => {
  const { agent, model, state } = agentRunning([
    { calls: "setIntent", args: { intent: "x".repeat(MAX_INTENT_CHARACTERS + 1) } },
    { calls: "setIntent", args: { intent: "   " } },
    { calls: "setTitle", args: { title: "t".repeat(MAX_TITLE_CHARACTERS + 1) } },
    { calls: "setCatalogs", args: { catalogs: ["chart", "table"] } },
    { says: "没写成。" },
  ]);
  await agent.generate({ userText: "写", history: [] });

  assert.match(model.seen[1]!, new RegExp(`setIntent was refused: intent is ${MAX_INTENT_CHARACTERS + 1} characters; at most ${MAX_INTENT_CHARACTERS}\\.`));
  assert.match(model.seen[2]!, /setIntent was refused: intent is missing or empty\./);
  assert.match(model.seen[3]!, new RegExp(`setTitle was refused: title must be text of at most ${MAX_TITLE_CHARACTERS} characters\\.`));
  assert.match(model.seen[4]!, /setCatalogs was refused: catalogs names "table", which there is no catalog for; there are: chart, format\./);
  assert.deepEqual(state, { title: "", intent: "", catalogs: [] });

  const blind = agentRunning([
    { calls: "setIntent", args: { intent: INTENT } },
    { calls: "setTitle", args: { title: "芝加哥案件" } },
    { says: "请先选择地图。" },
  ], false);
  await blind.agent.generate({ userText: "给社区民警用", history: [] });
  assert.match(blind.model.seen[0]!, /No web map is open yet\./);
  assert.match(blind.model.seen[1]!, /setIntent was refused: No web map is open.*Map button in the header/);
  assert.match(blind.model.seen[2]!, /setTitle was refused: No web map is open/);
  assert.deepEqual(blind.state, { title: "", intent: "", catalogs: [] });
});
