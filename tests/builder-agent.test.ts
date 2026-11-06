/**
 * The builder's conversation: two tools that write the app's definition, held
 * to the limits a saved definition is checked against, and refused when there
 * is no map to describe.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createBuilderAgent, type BuilderDraft } from "@agentic-workspace/builder/agent/builder-agent.js";
import { createBuilderRunner } from "@agentic-workspace/builder/agent/builder-runner.js";
import { MAX_INTENT_CHARACTERS, MAX_TITLE_CHARACTERS } from "@agentic-workspace/runtime/app-definition.js";
import { CRIMES } from "./support/fake-map.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

function draft(withMap = true) {
  const state = { title: "", intent: "" };
  const access: BuilderDraft = {
    map: () => (withMap ? { title: "ChicagoCr", layers: [CRIMES] } : null),
    title: () => state.title,
    intent: () => state.intent,
    setTitle: (title) => { state.title = title; },
    setIntent: (intent) => { state.intent = intent; },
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

test("the tools are setTitle and setIntent, plus the two the harness refuses to drop; a setIntent call writes the draft", async () => {
  const { agent, model, state, notes } = agentRunning([
    { calls: "setIntent", args: { intent: `  ${INTENT}\n` } },
    { calls: "setTitle", args: { title: "芝加哥案件" } },
    { says: "已写好用途和标题。" },
  ]);
  const outcome = await agent.generate({ userText: "给社区民警用", history: [] });

  assert.deepEqual([...model.boundTools].sort(), ["read_file", "setIntent", "setTitle", "task"]);
  assert.deepEqual(model.toolChoices.filter((choice) => choice !== undefined), [], "no tool is forced");
  assert.equal(state.intent, INTENT);
  assert.equal(state.title, "芝加哥案件");
  assert.equal(outcome.text, "已写好用途和标题。");
  assert.deepEqual(outcome.called, ["setIntent", "setTitle"]);
  assert.match(notes[0]!, /^setIntent: The intent is now \(\d+ characters\)/);
});

test("the turn is told the map's schema and the definition so far, and the prompt forbids listing fields", async () => {
  const { agent, model } = agentRunning([{ says: "好。" }]);
  await agent.generate({ userText: "写个草稿", history: [{ role: "user", text: "给社区民警用" }] });

  const asked = model.seen[0]!;
  assert.match(asked, /Web map: ChicagoCr/);
  assert.match(asked, /Primary_Ty/, "the schema is what the intent is written from");
  assert.match(asked, /intent: \(none\)/);
  assert.match(asked, /user: 给社区民警用/);
  assert.match(asked, /The author says: 写个草稿/);
  assert.match(agent.systemPrompt, /Never list fields or field names in the intent/);
  assert.match(agent.systemPrompt, /in the author's language/);
});

test("an empty or over-long intent, and an over-long title, are refused with the limit named, and nothing changes", async () => {
  const { agent, model, state } = agentRunning([
    { calls: "setIntent", args: { intent: "x".repeat(MAX_INTENT_CHARACTERS + 1) } },
    { calls: "setIntent", args: { intent: "   " } },
    { calls: "setTitle", args: { title: "t".repeat(MAX_TITLE_CHARACTERS + 1) } },
    { says: "没写成。" },
  ]);
  await agent.generate({ userText: "写", history: [] });

  assert.match(model.seen[1]!, new RegExp(`setIntent was refused: intent is ${MAX_INTENT_CHARACTERS + 1} characters; at most ${MAX_INTENT_CHARACTERS}\\.`));
  assert.match(model.seen[2]!, /setIntent was refused: intent is missing or empty\./);
  assert.match(model.seen[3]!, new RegExp(`setTitle was refused: title must be text of at most ${MAX_TITLE_CHARACTERS} characters\\.`));
  assert.deepEqual(state, { title: "", intent: "" });
});

test("with no map open, both tools refuse and say how to choose one", async () => {
  const { agent, model, state } = agentRunning([
    { calls: "setIntent", args: { intent: INTENT } },
    { says: "请先选择地图。" },
  ], false);
  await agent.generate({ userText: "给社区民警用", history: [] });

  assert.match(model.seen[0]!, /No web map is open yet\./);
  assert.match(model.seen[1]!, /setIntent was refused: No web map is open.*Map button in the header/);
  assert.equal(state.intent, "");
});

test("the runner keeps the builder's transcript in the app chat's shape, with each tool call as a note", async () => {
  const model = new ScriptedModel([{ calls: "setIntent", args: { intent: INTENT } }, { says: "已写好。" }]);
  const { access } = draft();
  const runner = createBuilderRunner({
    readConnection: () => ({ baseURL: "https://example.invalid", model: "m", token: "t" }),
    createAgent: (_connection, hooks) => createBuilderAgent({ draft: access, model, ...hooks }),
  });
  await runner.ask("给社区民警用");

  assert.deepEqual(runner.getState().entries.map((entry) => entry.kind), ["user", "note", "assistant"]);
  assert.equal(runner.getState().busy, false);
});
