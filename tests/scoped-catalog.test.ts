import assert from "node:assert/strict";
import test from "node:test";

import { A2UI_BASIC_FUNCTIONS, A2UI_PROTOCOL_VERSION as V } from "@agentic-ui-experience/ui-core";
import { basicCatalog } from "@agentic-ui-experience/ui-runtime";

import { createScopedCatalog } from "../src/a2ui/scoped-catalog.js";
import { FOOD_SCOPE } from "../src/scope/food-scope.js";
import { buildSurfaceSystemPrompt, describeServiceContract } from "../src/agent/surface-prompt.js";

const scoped = createScopedCatalog({
  id: FOOD_SCOPE.catalogId,
  componentNames: FOOD_SCOPE.componentNames,
  functionNames: FOOD_SCOPE.functionNames,
});

function messages(components: unknown[]): unknown {
  return [
    { version: V, createSurface: { surfaceId: "food", catalogId: FOOD_SCOPE.catalogId } },
    { version: V, updateComponents: { surfaceId: "food", components } },
  ];
}

test("the scope narrows the catalog to its component profile", () => {
  assert.deepEqual([...scoped.catalog.components.keys()], [...FOOD_SCOPE.componentNames]);
  assert.equal(scoped.catalog.components.size, 9);
  assert.equal(basicCatalog.components.size, 18);
  assert.notEqual(scoped.catalog.id, basicCatalog.id);
});

test("a component outside the profile is rejected, not quietly dropped", () => {
  assert.throws(
    () => scoped.parse(messages([{ id: "root", component: "Slider", label: "Spice level", min: 0, max: 5, value: 1 }])),
    /unknown component "Slider"/,
  );
  // ChoicePicker is deliberately outside the profile: its options are static.
  assert.throws(
    () => scoped.parse(messages([
      { id: "root", component: "ChoicePicker", options: [{ label: "A", value: "a" }], value: [] },
    ])),
    /unknown component "ChoicePicker"/,
  );
});

test("a component inside the profile is accepted", () => {
  const parsed = scoped.parse(messages([{ id: "root", component: "Text", text: "hello" }]));
  assert.equal(parsed.length, 2);
});

test("an invented catalog function is rejected rather than rendering blank", () => {
  // The catalog validator alone will not catch this: `FunctionCallSchema.call`
  // is a plain string, so the component passes schema validation and the value
  // resolves to undefined at render.
  assert.throws(
    () => scoped.parse(messages([
      { id: "root", component: "Text", text: { call: "sumOf", args: { a: 1 }, returnType: "string" } },
    ])),
    /calls "sumOf"/,
  );
});

test("a function the scope excludes is rejected even though the runtime has it", () => {
  const narrow = createScopedCatalog({
    id: "https://agentic-workspace.invalid/narrow.json",
    componentNames: ["Text"],
    functionNames: ["formatString"],
  });
  assert.throws(
    () => narrow.parse(messages([
      { id: "root", component: "Text", text: { call: "formatCurrency", args: { value: 1, currency: "CNY" }, returnType: "string" } },
    ])),
    /calls "formatCurrency"/,
  );
});

test("the prompt names the profile's components and no others", () => {
  const prompt = scoped.instructions;
  assert.match(prompt, /Allowed components: Text, Row, Column, List, Card, Divider, Button, CheckBox, TextField/);
  for (const excluded of ["Slider", "ChoicePicker", "DateTimeInput", "AudioPlayer"]) {
    assert.ok(!prompt.includes(`Allowed components:`.concat(" ", excluded)), excluded);
  }
});

test("functions the catalog JSON omits are still described to the model", () => {
  // `divide` is implemented by the runtime but absent from the published
  // catalog schema, so `buildUIInstructions` cannot list it and the prompt has
  // to say so by hand — otherwise cents can never be rendered as currency.
  assert.ok(!(A2UI_BASIC_FUNCTIONS as readonly string[]).includes("divide"));
  assert.ok(scoped.functionNames.includes("divide"));
  assert.match(scoped.instructions, /divide\(a, b\)/);
});

test("the service contract tells the model the field names it must bind", () => {
  const text = describeServiceContract(FOOD_SCOPE);
  assert.match(text, /searchRestaurants\(query: string\)/);
  assert.match(text, /writes \/result\/restaurants {2}\(array/);
  assert.match(text, /etaMinutes: number/);
  assert.match(text, /and derives an editable draft at \/draft\/order/);
  // The exact string a template needs, not something to compose from parts.
  assert.match(text, /\/draft\/order\/lines {2}\(array/);
  assert.match(text, /checked: boolean/);
});

test("each method states the action name and context keys a button must use", () => {
  // The first live generation emitted a well-formed surface whose button used
  // an invented action name, so the click matched no method and did nothing.
  const text = describeServiceContract(FOOD_SCOPE);
  assert.match(text, /action\.event\.name = "getMenu", and the context keys must be restaurantId/);
  assert.match(text, /action\.event\.name = "createOrder", and the context keys must be restaurantId, lines, note/);
});

test("a write method is marked as something the model cannot call", () => {
  const text = describeServiceContract(FOOD_SCOPE);
  assert.match(text, /createOrder\(.*\)\s+\[write: only a user click may trigger it; you cannot call it\]/);
  assert.ok(!/searchRestaurants\(query: string\)\s+\[write:/.test(text));
});

test("the system prompt carries the catalog, the contract and the app rules", () => {
  const prompt = buildSurfaceSystemPrompt({ scope: FOOD_SCOPE, scoped });
  assert.ok(prompt.includes(FOOD_SCOPE.intent));
  assert.ok(prompt.includes(FOOD_SCOPE.catalogId));
  assert.ok(prompt.includes("Allowed components:"));
  assert.ok(prompt.includes("/draft/order/lines"));
  assert.ok(prompt.includes("Do not emit updateDataModel"));
});

test("every declared output path sits in a region the Host is allowed to write", () => {
  for (const method of FOOD_SCOPE.methods) {
    assert.ok(method.output.path.startsWith("/result/"), method.name);
    if (method.seed) assert.ok(method.seed.path.startsWith("/draft/"), method.name);
  }
});
