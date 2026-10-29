/**
 * The generation pipeline, with the model replaced by a script.
 *
 * Everything between "the model called the tool" and "the runtime ingests it"
 * is exercised here: the forced tool choice, catalog validation, the app's own
 * rules, the repair the tool result is supposed to provoke, and the shape of
 * the failure when repair runs out. A live run that fails can then be read as
 * a prompt problem rather than a wiring one.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { BaseChatModel, type BaseChatModelParams } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";

import { createScopedCatalog } from "../src/a2ui/scoped-catalog.js";
import { createSurfaceAgent, MAX_SURFACE_ATTEMPTS, SurfaceGenerationError } from "../src/agent/surface-agent.js";
import { FOOD_SCOPE, identityPathsOf } from "../src/scope/food-scope.js";
import { FOOD_SURFACE_ID } from "../src/turns/food-turns.js";

/** One scripted model turn: either a submission or the model's closing text. */
type Step = { readonly submits: unknown } | { readonly says: string };

/**
 * Replays a fixed script, and records what it was asked with.
 *
 * `bindTools` is where the agent's tool set and the forced `tool_choice`
 * arrive, once per model call, so both are recorded per call rather than
 * overwritten.
 */
class ScriptedModel extends BaseChatModel {
  /** The flattened content of every message the model was given, per call. */
  readonly seen: string[] = [];
  boundTools: string[] = [];
  readonly toolChoices: unknown[] = [];
  calls = 0;

  constructor(private readonly script: readonly Step[], params: BaseChatModelParams = {}) {
    super({ ...params, maxRetries: 0 });
  }

  _llmType(): string {
    return "scripted";
  }

  override bindTools(tools: unknown[], kwargs?: Record<string, unknown>): this {
    this.boundTools = tools.map((entry) => {
      const named = entry as { name?: string; function?: { name?: string } };
      return named.name ?? named.function?.name ?? "?";
    });
    this.toolChoices.push(kwargs?.["tool_choice"]);
    return this;
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.seen.push(messages.map((message) => String(message.content)).join("\n"));
    const step = this.script[this.calls];
    this.calls += 1;
    // Running off the end of the script ends the turn rather than looping:
    // a script that forgot its last line should fail as a missing surface.
    if (!step || "says" in step) {
      const text = step && "says" in step ? step.says : "";
      return { generations: [{ text, message: new AIMessage(text) }] };
    }
    const message = new AIMessage({
      content: "",
      tool_calls: [{
        id: `call-${this.calls}`,
        name: "send_ui_to_client",
        args: { messages: step.submits, surfaceId: FOOD_SURFACE_ID },
      }],
    });
    return { generations: [{ text: "", message }] };
  }
}

const scoped = createScopedCatalog({
  id: FOOD_SCOPE.catalogId,
  componentNames: FOOD_SCOPE.componentNames,
  functionNames: FOOD_SCOPE.functionNames,
});

const getMenu = FOOD_SCOPE.methods.find((method) => method.name === "getMenu")!;

const TURN = {
  userIntent: "show this place's menu",
  calledMethod: getMenu,
  agentSummary: { restaurantName: "Shu Flavor House", itemNames: ["Mapo Tofu"] },
  surfaceId: FOOD_SURFACE_ID,
};

function surface(components: unknown[]): unknown {
  return [
    { version: "v0.9.1", createSurface: { surfaceId: FOOD_SURFACE_ID, catalogId: FOOD_SCOPE.catalogId } },
    { version: "v0.9.1", updateComponents: { surfaceId: FOOD_SURFACE_ID, components } },
  ];
}

function agentRunning(script: readonly Step[], identityPaths = identityPathsOf(FOOD_SCOPE)) {
  const model = new ScriptedModel(script);
  const agent = createSurfaceAgent({ scope: FOOD_SCOPE, scoped, model, identityPaths });
  return { agent, model };
}

const GOOD_MENU = surface([
  { id: "root", component: "Column", children: ["title", "lines", "submit"] },
  { id: "title", component: "Text", variant: "h3", text: { path: "/result/menu/restaurantName" } },
  { id: "lines", component: "List", children: { componentId: "line", path: "/draft/order/lines" } },
  { id: "line", component: "Row", children: ["check", "price"] },
  { id: "check", component: "CheckBox", label: { path: "name" }, value: { path: "checked" } },
  {
    id: "price",
    component: "Text",
    text: { call: "formatCurrency", args: { value: { call: "divide", args: { a: { path: "priceCents" }, b: 100 } }, currency: "CNY" }, returnType: "string" },
  },
  {
    id: "submit",
    component: "Button",
    child: "submit-label",
    action: {
      event: {
        name: "createOrder",
        context: { restaurantId: { path: "/draft/order/restaurantId" }, lines: { path: "/draft/order/lines" } },
      },
    },
  },
  { id: "submit-label", component: "Text", text: "Place order" },
]);

const SLIDER_SURFACE = surface([
  { id: "root", component: "Slider", label: "Spice level", min: 0, max: 5, value: 2 },
]);

const DATA_WRITING_SURFACE = [
  ...(GOOD_MENU as unknown[]),
  {
    version: "v0.9.1",
    updateDataModel: {
      surfaceId: FOOD_SURFACE_ID,
      path: "/draft/order/lines",
      // The failure this rule exists for: prices the model typed itself.
      value: [{ itemId: "m-mapo", name: "Mapo Tofu", priceCents: 1, checked: true }],
    },
  },
];

const UNDISPLAYED_TOTAL_SURFACE = surface([
  { id: "root", component: "Column", children: ["label", "submit"] },
  { id: "label", component: "Text", text: "Total ¥50" },
  { id: "submit-label", component: "Text", text: "Place order" },
  {
    id: "submit",
    component: "Button",
    child: "submit-label",
    action: { event: { name: "createOrder", context: { totalCents: { path: "/draft/order/totalCents" } } } },
  },
]);

test("an accepted submission becomes ingestable messages, with the prose kept apart", async () => {
  const { agent } = agentRunning([{ submits: GOOD_MENU }, { says: "Sure — here is the menu." }]);
  const result = await agent.generate(TURN);
  assert.equal(result.text, "Sure — here is the menu.");
  assert.equal(result.messages.length, 2);
  assert.ok("createSurface" in result.messages[0]!);
  assert.ok("updateComponents" in result.messages[1]!);
});

test("the turn message tells the model where the data is, and only summarises it", async () => {
  const { agent, model } = agentRunning([{ submits: GOOD_MENU }, { says: "Here it is." }]);
  await agent.generate(TURN);
  const sent = model.seen.join("\n");
  assert.ok(sent.includes("/result/menu"), "result path missing");
  assert.ok(sent.includes("/draft/order"), "seed path missing");
  assert.ok(sent.includes("Already run: getMenu"));
  // The summary travels; the full menu does not exist in this process at all.
  assert.ok(sent.includes("Shu Flavor House"));
  assert.ok(!sent.includes("priceCents\":2800"));
});

test("the send tool joins the two the harness refuses to drop", async () => {
  // `tools: []` is not a tool-free agent: the standard middleware registers
  // ls, read_file, write_file, edit_file, delete, glob, grep and task. This
  // is the narrowest the harness allows, plus the one tool that does the work.
  const { agent, model } = agentRunning([{ submits: GOOD_MENU }, { says: "Here it is." }]);
  await agent.generate(TURN);
  assert.deepEqual(model.boundTools.sort(), ["read_file", "send_ui_to_client", "task"]);
});

test("the surface tool is forced by bare name, and released once a surface is accepted", async () => {
  // The bare name is the only form `@langchain/openai` carries through on the
  // Responses path. Releasing it afterwards is what lets the turn end: a model
  // that must call a tool can never answer with text.
  const { agent, model } = agentRunning([{ submits: GOOD_MENU }, { says: "Here it is." }]);
  await agent.generate(TURN);
  assert.deepEqual(model.toolChoices, ["send_ui_to_client", undefined]);
});

test("a rejected surface is repaired inside the same generate call", async () => {
  const { agent, model } = agentRunning([
    { submits: SLIDER_SURFACE },
    { submits: GOOD_MENU },
    { says: "Sorry about that — here is the menu." },
  ]);
  const result = await agent.generate(TURN);

  assert.equal(result.messages.length, 2);
  assert.equal(result.text, "Sorry about that — here is the menu.");
  assert.equal(model.calls, 3, "repair should not need a second generate()");

  // What the model was told, which is the only reason it could repair.
  const refusal = model.seen[1]!;
  assert.match(refusal, /was not accepted \(attempt 1 of 3\)/);
  assert.match(refusal, /Slider/);
  // Since 0.0.1-beta.11 the catalog's own message is one the model can act on:
  // it names what is available instead of telling whoever builds the catalog
  // to register something. We no longer add a line of our own here, so this
  // asserts the upstream wording — if a future version regresses it, the
  // refusal goes back to being unactionable and this fails.
  assert.match(refusal, /Available components: Text, Row, Column, List, Card, Divider, Button, CheckBox, TextField/);
  assert.match(refusal, /Replace this component with an available component/);
  assert.doesNotMatch(refusal, /What to do:/);
  assert.match(refusal, /2 attempts left/);
});

test("a rejected surface is never what gets returned", async () => {
  const { agent } = agentRunning([
    { submits: DATA_WRITING_SURFACE },
    { submits: GOOD_MENU },
    { says: "Fixed." },
  ]);
  const result = await agent.generate(TURN);
  assert.ok(!result.messages.some((message) => "updateDataModel" in message));
  assert.equal(result.messages.length, 2);
});

test("a surface that writes the data model is refused, and the refusal says why", async () => {
  const { agent, model } = agentRunning([{ submits: DATA_WRITING_SURFACE }, { says: "I cannot." }]);
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.ok(error instanceof SurfaceGenerationError);
    assert.match(error.detail ?? "", /writes the data model/);
    return true;
  });
  assert.match(model.seen[1]!, /Remove that updateDataModel message/);
});

test("a surface that submits a total it never displays is refused", async () => {
  const { agent, model } = agentRunning([{ submits: UNDISPLAYED_TOTAL_SURFACE }, { says: "I cannot." }]);
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.match((error as SurfaceGenerationError).detail ?? "", /totalCents/);
    return true;
  });
  assert.match(model.seen[1]!, /add a component that displays that path|drop it from the button/);
});

test("an identity path in a submit action does not need to be displayed", async () => {
  // `/draft/order/restaurantId` is in GOOD_MENU's submit context and on no
  // component; it passes only because the scope declares it as identity.
  const { agent } = agentRunning([{ submits: GOOD_MENU }, { says: "Here it is." }]);
  await assert.doesNotReject(agent.generate(TURN));

  const strict = agentRunning([{ submits: GOOD_MENU }, { says: "I cannot." }], []);
  await assert.rejects(strict.agent.generate(TURN), (error: unknown) => {
    assert.match((error as SurfaceGenerationError).detail ?? "", /restaurantId/);
    return true;
  });
});

test("a surface targeting another app's catalog is refused", async () => {
  const foreign = [
    { version: "v0.9.1", createSurface: { surfaceId: FOOD_SURFACE_ID, catalogId: "https://a2ui.org/specification/v0_9/basic_catalog.json" } },
    { version: "v0.9.1", updateComponents: { surfaceId: FOOD_SURFACE_ID, components: [{ id: "root", component: "Text", text: "hi" }] } },
  ];
  const { agent, model } = agentRunning([{ submits: foreign }, { says: "I cannot." }]);
  await assert.rejects(agent.generate(TURN), /could not produce a surface/);
  // The refusal names this app's catalog, so the model has the id to correct
  // to. `createUISendNormalizer` makes this check now, so the wording is the
  // package's rather than ours.
  assert.match(model.seen[1]!, /createSurface\.catalogId must be '.*food-ordering/);
});

test("the messages argument is accepted as a JSON string rather than spending a repair", async () => {
  // Not what the tool description asks for, but a shape models reach for, and
  // one that costs nothing to absorb.
  const { agent, model } = agentRunning([{ submits: JSON.stringify(GOOD_MENU) }, { says: "Here it is." }]);
  const result = await agent.generate(TURN);
  assert.equal(result.messages.length, 2);
  assert.equal(model.calls, 2);
});

test("repair attempts are capped, and the cap is stated to the model", async () => {
  const script: Step[] = [
    { submits: SLIDER_SURFACE },
    { submits: SLIDER_SURFACE },
    { submits: SLIDER_SURFACE },
    { says: "I could not build the screen." },
  ];
  const { agent, model } = agentRunning(script);
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.ok(error instanceof SurfaceGenerationError);
    assert.match(error.message, new RegExp(`within ${MAX_SURFACE_ATTEMPTS} attempts`));
    return true;
  });

  assert.equal(model.calls, 4, "the model should not be asked for a fourth surface");
  assert.match(model.seen[3]!, /attempt 3 of 3/);
  assert.match(model.seen[3]!, /No attempts are left/);
  // The force is lifted with the last attempt, so the loop can end on text.
  assert.deepEqual(model.toolChoices, [
    "send_ui_to_client", "send_ui_to_client", "send_ui_to_client", undefined,
  ]);
});

test("a turn that never submits is a generation failure, not an empty surface", async () => {
  const { agent } = agentRunning([{ says: "I am not sure what to draw here." }]);
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.ok(error instanceof SurfaceGenerationError);
    assert.match(error.message, /without submitting a surface/);
    assert.equal(error.detail, "I am not sure what to draw here.");
    return true;
  });
});
