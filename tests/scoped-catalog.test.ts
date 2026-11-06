import assert from "node:assert/strict";
import test from "node:test";

import { A2UI_PROTOCOL_VERSION as V, type SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { basicCatalog } from "@agentic-ui-experience/ui-runtime";

import { createScopedCatalog, type BasicComponentName } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import { assertReferencedComponentsExist, type ComponentDefinition } from "@agentic-workspace/core/a2ui/regions.js";
import { FOOD_SCOPE } from "./support/example-scopes.js";
import { buildSurfaceSystemPrompt, describeServiceContract } from "@agentic-workspace/runtime/agent/surface-prompt.js";

const scoped = createScopedCatalog({
  id: FOOD_SCOPE.catalogId,
  componentNames: FOOD_SCOPE.componentNames,
  functionNames: FOOD_SCOPE.functionNames,
});

function messages(components: unknown[]): unknown[] {
  return [
    { version: V, createSurface: { surfaceId: "food", catalogId: FOOD_SCOPE.catalogId } },
    { version: V, updateComponents: { surfaceId: "food", components } },
  ];
}

/** One `send_ui_to_client` call for this scope's surface. */
function sent(components: unknown[]): SpecA2UIMessage[] {
  return scoped.parseToolArguments({ messages: messages(components) }, "food");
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
  // Function names used to pass validation and resolve to undefined at render.
  // The descriptor's function set is closed now, so this is the package's job;
  // the test stays because a regression either way is silent on screen.
  assert.throws(
    () => sent([{ id: "root", component: "Text", text: { call: "sumOf", args: { a: 1 }, returnType: "string" } }]),
    /sumOf/,
  );
});

test("the reference properties are read off the installed schema, not listed by hand", () => {
  // `child` and `children` are the two this scope's profile has, and the walk
  // must find exactly those: not `id`, where a component declares its own
  // identity, and not the `componentId` nested inside a children template.
  assert.deepEqual(scoped.referenceProperties, ["child", "children"]);

  // The whole catalog has three more. A hand-written list would have had them
  // missing until something rendered blank, which is the argument for deriving
  // it: a catalog that adds a fourth is covered the day it ships.
  const whole = createScopedCatalog({
    id: "https://example.test/whole",
    componentNames: [...basicCatalog.components.keys()] as BasicComponentName[],
  });
  assert.deepEqual(whole.referenceProperties, ["child", "children", "content", "tabs", "trigger"]);
});

test("a component id that resolves to nothing is rejected rather than rendering blank", () => {
  // The live failure this came from: the model wrote `Button { label }`, the
  // normalizer refused it and described the property it wanted as
  // `"child" (required): string` — dropping the schema's own sentence saying it
  // is the *id* of a component. The obvious repair from that message puts the
  // label text in `child`, which every upstream check accepts and which
  // renders a button with nothing in it.
  const dangling = sent([
    { id: "root", component: "Column", children: ["menuBtn"] },
    { id: "menuBtn", component: "Button", child: "View the menu", action: { event: { name: "getMenu", context: { restaurantId: "r-shuwei" } } } },
  ]);
  const components = (dangling[1] as { updateComponents: { components: ComponentDefinition[] } })
    .updateComponents.components;
  assert.throws(
    () => assertReferencedComponentsExist(components, scoped.referenceProperties),
    /"menuBtn" \(Button\) names "View the menu" in its child/,
  );
});

test("a children array and a template are both held to resolving", () => {
  const button = { event: { name: "getMenu", context: { restaurantId: "r-shuwei" } } };
  const cases: [string, unknown[]][] = [
    ["a static child that is not there", [
      { id: "root", component: "Column", children: ["here", "gone"] },
      { id: "here", component: "Text", text: "here" },
    ]],
    ["a template whose componentId is not there", [
      { id: "root", component: "Column", children: { componentId: "rowTemplate", path: "/result/restaurants" } },
    ]],
  ];
  for (const [label, components] of cases) {
    assert.throws(
      () => assertReferencedComponentsExist(components as ComponentDefinition[], scoped.referenceProperties),
      /names "(gone|rowTemplate)"/,
      label,
    );
  }

  // And the correct forms pass, so the two above cannot be failing for some
  // other reason.
  assertReferencedComponentsExist([
    { id: "root", component: "Column", children: { componentId: "row", path: "/result/restaurants" } },
    { id: "row", component: "Button", child: "rowLabel", action: button },
    { id: "rowLabel", component: "Text", text: { path: "name" } },
  ] as unknown as ComponentDefinition[], scoped.referenceProperties);
});

test("a function the scope excludes is rejected even though the catalog declares it", () => {
  // formatDate is one of the 25 the catalog declares and not one of the six
  // FOOD_SCOPE allows, so this is the scope being enforced, not the catalog.
  assert.ok(!FOOD_SCOPE.functionNames.includes("formatDate"));
  assert.throws(
    () => sent([
      { id: "root", component: "Text", text: { call: "formatDate", args: { value: 1, format: "yyyy" }, returnType: "string" } },
    ]),
    /formatDate/,
  );
});

test("formatCurrency over divide is accepted — the way this app renders cents", () => {
  const parsed = sent([{
    id: "root",
    component: "Text",
    text: {
      call: "formatCurrency",
      returnType: "string",
      args: {
        value: { call: "divide", returnType: "number", args: { a: { path: "/result/order/totalCents" }, b: 100 } },
        currency: "CNY",
      },
    },
  }]);
  assert.equal(parsed.length, 2);
});

test("a surface with no root component is rejected", () => {
  // It is not a protocol error: it validates, renders nothing, and the WYSIWYS
  // check passes because there is no tree to walk.
  assert.throws(
    () => sent([{ id: "body", component: "Text", text: "hello" }]),
    /root/,
  );
});

test("the prompt names the profile's components and no others", () => {
  const prompt = scoped.instructions;
  assert.match(prompt, /Allowed components: Text, Row, Column, List, Card, Divider, Button, CheckBox, TextField/);
  for (const excluded of ["Slider", "ChoicePicker", "DateTimeInput", "AudioPlayer"]) {
    assert.ok(!prompt.includes(`Allowed components:`.concat(" ", excluded)), excluded);
  }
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

test("the contract says which capabilities are the model's tools and which are not", () => {
  // The read/write split is now also the tool/not-a-tool split, so the
  // contract has to say so: a model told it may "call" everything would spend
  // a turn discovering that the write is not on its tool list.
  const text = describeServiceContract(FOOD_SCOPE);
  assert.match(text, /createOrder\(.*\)\s+\[write: only a user click may trigger it\. It is not one of your tools/);
  assert.match(text, /searchRestaurants\(query: string\)\s+\[read: also one of your tools/);
  assert.match(text, /getMenu\(.*\)\s+\[read: also one of your tools/);
});

test("the send tool is the same subset as the catalog and the prompt", () => {
  assert.equal(scoped.sendTool.name, "send_ui_to_client");
  const schema = JSON.stringify(scoped.sendTool.parameters);
  for (const name of FOOD_SCOPE.componentNames) assert.ok(schema.includes(`"${name}"`), name);
  for (const excluded of ["Slider", "ChoicePicker", "DateTimeInput", "AudioPlayer", "Tabs", "Modal"]) {
    assert.ok(!schema.includes(`"${excluded}"`), excluded);
    assert.ok(!scoped.instructions.includes(`Allowed components:`.concat(" ", excluded)), excluded);
  }
  // The function set is the scope's too, so the schema the model generates
  // against is the same closed world `parseToolArguments` judges it by.
  for (const name of FOOD_SCOPE.functionNames) assert.ok(schema.includes(`"${name}"`), name);
  for (const excluded of ["formatDate", "openUrl", "greater_than"]) {
    assert.ok(!schema.includes(`"${excluded}"`), excluded);
  }
  // The catalog id is in the tool description, which is why the system prompt
  // no longer repeats it.
  assert.ok(scoped.sendTool.description.includes(FOOD_SCOPE.catalogId));
});

test("the system prompt carries the contract and the app rules, not the catalog", () => {
  const prompt = buildSurfaceSystemPrompt({ scope: FOOD_SCOPE });
  assert.ok(prompt.includes(FOOD_SCOPE.intent));
  assert.ok(prompt.includes("/draft/order/lines"));
  assert.ok(prompt.includes("Never emit updateDataModel"));
  // The tool description owns these; repeating them here is what this change
  // removed.
  assert.ok(!prompt.includes("Allowed components:"));
  assert.ok(!prompt.includes("Do not call any tool"));
});

test("every declared output path sits in a region the Host is allowed to write", () => {
  for (const method of FOOD_SCOPE.methods) {
    assert.ok(method.output.path.startsWith("/result/"), method.name);
    if (method.seed) assert.ok(method.seed.path.startsWith("/draft/"), method.name);
  }
});
