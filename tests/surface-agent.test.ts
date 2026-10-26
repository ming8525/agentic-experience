/**
 * The generation pipeline, with the model replaced by a script.
 *
 * Everything between "the model said something" and "the runtime ingests it"
 * is exercised here: envelope splitting, catalog validation, the app's own
 * rules, and the shape of the failure when any of them refuses. A live run
 * that fails can then be read as a prompt problem rather than a wiring one.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { BaseChatModel, type BaseChatModelParams } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";

import { createScopedCatalog } from "../src/a2ui/scoped-catalog.js";
import { createSurfaceAgent, SurfaceGenerationError } from "../src/agent/surface-agent.js";
import { FOOD_SCOPE, identityPathsOf } from "../src/scope/food-scope.js";
import { FOOD_SURFACE_ID } from "../src/turns/food-turns.js";

/** Replays a fixed reply, and records the prompt and tool set it was given. */
class ScriptedModel extends BaseChatModel {
  readonly seen: string[] = [];
  boundTools: string[] = [];

  constructor(private readonly reply: string, params: BaseChatModelParams = {}) {
    super({ ...params, maxRetries: 0 });
  }

  _llmType(): string {
    return "scripted";
  }

  // The deep agent harness requires this even when no tools are passed.
  override bindTools(tools: unknown[]): this {
    this.boundTools = tools.map((tool) => {
      const named = tool as { name?: string; function?: { name?: string } };
      return named.name ?? named.function?.name ?? "?";
    });
    return this;
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.seen.push(messages.map((message) => String(message.content)).join("\n"));
    return { generations: [{ text: this.reply, message: new AIMessage(this.reply) }] };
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

function envelope(messages: unknown, text = "Sure — here is the menu."): string {
  return `${text}\n<a2ui-json>\n${JSON.stringify(messages)}\n</a2ui-json>`;
}

function surface(components: unknown[]): unknown {
  return [
    { version: "v0.9.1", createSurface: { surfaceId: FOOD_SURFACE_ID, catalogId: FOOD_SCOPE.catalogId } },
    { version: "v0.9.1", updateComponents: { surfaceId: FOOD_SURFACE_ID, components } },
  ];
}

function agentReplying(reply: string) {
  const model = new ScriptedModel(reply);
  const agent = createSurfaceAgent({
    scope: FOOD_SCOPE,
    scoped,
    model,
    identityPaths: identityPathsOf(FOOD_SCOPE),
  });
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

test("a well-formed reply becomes ingestable messages, with the prose kept apart", async () => {
  const { agent } = agentReplying(envelope(GOOD_MENU));
  const result = await agent.generate(TURN);
  assert.equal(result.text, "Sure — here is the menu.");
  assert.equal(result.messages.length, 2);
  assert.ok("createSurface" in result.messages[0]!);
  assert.ok("updateComponents" in result.messages[1]!);
});

test("the turn message tells the model where the data is, and only summarises it", async () => {
  const { agent, model } = agentReplying(envelope(GOOD_MENU));
  await agent.generate(TURN);
  const sent = model.seen.join("\n");
  assert.ok(sent.includes("/result/menu"), "result path missing");
  assert.ok(sent.includes("/draft/order"), "seed path missing");
  assert.ok(sent.includes("Already run: getMenu"));
  // The summary travels; the full menu does not exist in this process at all.
  assert.ok(sent.includes("Shu Flavor House"));
  assert.ok(!sent.includes("priceCents\":2800"));
});

test("the harness exposes only the two tools it refuses to drop", async () => {
  // `tools: []` is not a tool-free agent: the standard middleware registers
  // ls, read_file, write_file, edit_file, delete, glob, grep and task. This
  // is the narrowest the harness allows, and the prompt tells the model not
  // to call what is left.
  const { agent, model } = agentReplying(envelope(GOOD_MENU));
  await agent.generate(TURN);
  assert.deepEqual(model.boundTools.sort(), ["read_file", "task"]);
  assert.ok(agent.systemPrompt.includes("Do not call any tool"));
});

test("a reply with no envelope is a generation failure, not an empty surface", async () => {
  const { agent } = agentReplying("I am not sure what to draw here.");
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.ok(error instanceof SurfaceGenerationError);
    assert.match(error.message, /returned no <a2ui-json>/);
    assert.equal(error.detail, "I am not sure what to draw here.");
    return true;
  });
});

test("an unterminated envelope is refused rather than parsed half-way", async () => {
  const { agent } = agentReplying(`<a2ui-json>\n${JSON.stringify(GOOD_MENU).slice(0, 60)}`);
  await assert.rejects(agent.generate(TURN), /returned no <a2ui-json>/);
});

test("malformed JSON inside the envelope is refused", async () => {
  const { agent } = agentReplying("<a2ui-json>\n{ not json }\n</a2ui-json>");
  await assert.rejects(agent.generate(TURN), /not valid JSON/);
});

test("a component outside the scope's profile is refused", async () => {
  const { agent } = agentReplying(envelope(surface([
    { id: "root", component: "Slider", label: "Spice level", min: 0, max: 5, value: 2 },
  ])));
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.ok(error instanceof SurfaceGenerationError);
    assert.match(error.message, /catalog validation/);
    assert.match(error.detail ?? "", /Slider/);
    return true;
  });
});

test("a surface that writes the data model is refused", async () => {
  const smuggled = [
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
  const { agent } = agentReplying(envelope(smuggled));
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.match((error as Error).message, /breaks this app's rules/);
    assert.match((error as SurfaceGenerationError).detail ?? "", /writes the data model/);
    return true;
  });
});

test("a surface that submits a total it never displays is refused", async () => {
  const { agent } = agentReplying(envelope(surface([
    { id: "root", component: "Column", children: ["label", "submit"] },
    { id: "label", component: "Text", text: "Total ¥50" },
    { id: "submit-label", component: "Text", text: "Place order" },
    {
      id: "submit",
      component: "Button",
      child: "submit-label",
      action: { event: { name: "createOrder", context: { totalCents: { path: "/draft/order/totalCents" } } } },
    },
  ])));
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.match((error as Error).message, /breaks this app's rules/);
    assert.match((error as SurfaceGenerationError).detail ?? "", /totalCents/);
    return true;
  });
});

test("an identity path in a submit action does not need to be displayed", async () => {
  // `/draft/order/restaurantId` is in GOOD_MENU's submit context and on no
  // component; it passes only because the scope declares it as identity.
  const { agent } = agentReplying(envelope(GOOD_MENU));
  await assert.doesNotReject(agent.generate(TURN));

  const strict = createSurfaceAgent({ scope: FOOD_SCOPE, scoped, model: new ScriptedModel(envelope(GOOD_MENU)) });
  await assert.rejects(strict.generate(TURN), (error: unknown) => {
    assert.match((error as SurfaceGenerationError).detail ?? "", /restaurantId/);
    return true;
  });
});
