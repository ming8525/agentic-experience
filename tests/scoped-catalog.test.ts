import assert from "node:assert/strict";
import test from "node:test";

import { A2UI_PROTOCOL_VERSION as V, type SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { basicCatalog } from "@agentic-ui-experience/ui-runtime";

import { createScopedCatalog, type BasicComponentName } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import { assertReferencedComponentsExist, type ComponentDefinition } from "@agentic-workspace/core/a2ui/regions.js";
import { IconButtonApi } from "@agentic-workspace/runtime/ui/icon-button.js";

const PROFILE = {
  catalogId: "test-catalog",
  componentNames: ["Text", "Row", "Column", "List", "Card", "Divider", "Button", "CheckBox", "TextField"] as BasicComponentName[],
  functionNames: ["formatString", "formatNumber", "formatCurrency", "divide"],
};

const scoped = createScopedCatalog({
  id: PROFILE.catalogId,
  componentNames: PROFILE.componentNames,
  functionNames: PROFILE.functionNames,
});

function messages(components: unknown[]): unknown[] {
  return [
    { version: V, createSurface: { surfaceId: "food", catalogId: PROFILE.catalogId } },
    { version: V, updateComponents: { surfaceId: "food", components } },
  ];
}

/** One `send_ui_to_client` call for this scope's surface. */
function sent(components: unknown[]): SpecA2UIMessage[] {
  return scoped.parseToolArguments({ messages: messages(components) }, "food");
}

test("a component outside the profile, or a surface with no root, is rejected rather than quietly dropped", () => {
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
  assert.equal(scoped.parse(messages([{ id: "root", component: "Text", text: "hello" }])).length, 2);
  // No root is not a protocol error: it validates and renders nothing.
  assert.throws(() => sent([{ id: "body", component: "Text", text: "hello" }]), /root/);
});

test("a function the scope excludes, or one the catalog never declared, is rejected rather than rendering blank", () => {
  // Function names used to pass validation and resolve to undefined at render.
  assert.throws(
    () => sent([{ id: "root", component: "Text", text: { call: "sumOf", args: { a: 1 }, returnType: "string" } }]),
    /sumOf/,
  );
  // formatDate is one the catalog declares and PROFILE does not allow, so this
  // is the scope being enforced, not the catalog.
  assert.ok(!PROFILE.functionNames.includes("formatDate"));
  assert.throws(
    () => sent([
      { id: "root", component: "Text", text: { call: "formatDate", args: { value: 1, format: "yyyy" }, returnType: "string" } },
    ]),
    /formatDate/,
  );
  // And a nested call inside the scope is accepted.
  assert.equal(sent([{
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
  }]).length, 2);
});

test("a component id that resolves to nothing is rejected, over reference properties read off the schema", () => {
  // `child` and `children` are the two this profile has, and the walk must
  // find exactly those: not `id`, and not the `componentId` nested inside a
  // children template. The whole catalog has three more; a hand-written list
  // would have had them missing until something rendered blank.
  assert.deepEqual(scoped.referenceProperties, ["child", "children"]);
  const whole = createScopedCatalog({
    id: "https://example.test/whole",
    componentNames: [...basicCatalog.components.keys()] as BasicComponentName[],
  });
  assert.deepEqual(whole.referenceProperties, ["child", "children", "content", "tabs", "trigger"]);

  // The live failure: a refusal described `child` as a string, the model put
  // the label text in it, and every upstream check accepted an empty button.
  const button = { event: { name: "getMenu", context: { restaurantId: "r-shuwei" } } };
  const dangling = sent([
    { id: "root", component: "Column", children: ["menuBtn"] },
    { id: "menuBtn", component: "Button", child: "View the menu", action: button },
  ]);
  const components = (dangling[1] as { updateComponents: { components: ComponentDefinition[] } })
    .updateComponents.components;
  assert.throws(
    () => assertReferencedComponentsExist(components, scoped.referenceProperties),
    /"menuBtn" \(Button\) names "View the menu" in its child/,
  );
  const cases: [string, unknown[]][] = [
    ["a static child that is not there", [
      { id: "root", component: "Column", children: ["here", "gone"] },
      { id: "here", component: "Text", text: "here" },
    ]],
    ["a template whose componentId is not there", [
      { id: "root", component: "Column", children: { componentId: "rowTemplate", path: "/result/restaurants" } },
    ]],
  ];
  for (const [label, list] of cases) {
    assert.throws(
      () => assertReferencedComponentsExist(list as ComponentDefinition[], scoped.referenceProperties),
      /names "(gone|rowTemplate)"/,
      label,
    );
  }
  // The correct forms pass, so the refusals above cannot be for another reason.
  assertReferencedComponentsExist([
    { id: "root", component: "Column", children: { componentId: "row", path: "/result/restaurants" } },
    { id: "row", component: "Button", child: "rowLabel", action: button },
    { id: "rowLabel", component: "Text", text: { path: "name" } },
  ] as unknown as ComponentDefinition[], scoped.referenceProperties);
});

test("the catalog, the prompt and the send tool are the same subset", () => {
  assert.deepEqual([...scoped.catalog.components.keys()], [...PROFILE.componentNames]);
  assert.notEqual(scoped.catalog.id, basicCatalog.id);
  assert.match(scoped.instructions, /Allowed components: Text, Row, Column, List, Card, Divider, Button, CheckBox, TextField/);
  assert.equal(scoped.sendTool.name, "send_ui_to_client");
  const schema = JSON.stringify(scoped.sendTool.parameters);
  for (const name of PROFILE.componentNames) assert.ok(schema.includes(`"${name}"`), name);
  for (const excluded of ["Slider", "ChoicePicker", "DateTimeInput", "AudioPlayer", "Tabs", "Modal"]) {
    assert.ok(!schema.includes(`"${excluded}"`), excluded);
    assert.ok(!scoped.instructions.includes(`Allowed components:`.concat(" ", excluded)), excluded);
  }
  // The function set is the scope's too, so the schema the model generates
  // against is the same closed world `parseToolArguments` judges it by.
  for (const name of PROFILE.functionNames) assert.ok(schema.includes(`"${name}"`), name);
  for (const excluded of ["formatDate", "openUrl", "greater_than"]) {
    assert.ok(!schema.includes(`"${excluded}"`), excluded);
  }
  // The catalog id is in the tool description, which is why the system prompt
  // no longer repeats it.
  assert.ok(scoped.sendTool.description.includes(PROFILE.catalogId));
});

test("a custom component is described, validated and registered from one schema, and cannot shadow a basic one", () => {
  const custom = createScopedCatalog({
    source: basicCatalog,
    id: "with-custom",
    componentNames: ["Text", "Row"],
    customComponents: [IconButtonApi],
    customDescriptions: { IconButton: "An icon button." },
  });
  assert.ok(custom.catalog.components.has("IconButton"));
  assert.deepEqual(custom.customComponentNames, ["IconButton"]);
  const schema = JSON.stringify(custom.sendTool.parameters);
  assert.ok(schema.includes('"IconButton"') && schema.includes('"clearFilter"'), "the tool schema carries the custom props");

  const surface = (icon: string): SpecA2UIMessage[] => [
    { version: V, createSurface: { surfaceId: "s", catalogId: "with-custom" } },
    { version: V, updateComponents: { surfaceId: "s", components: [
      { id: "root", component: "IconButton", icon, label: "Zoom", action: { event: { name: "zoomTo", context: {} } } },
    ] } },
  ] as SpecA2UIMessage[];
  assert.equal(custom.parseToolArguments({ messages: surface("locate") }, "s").length, 2);
  assert.throws(() => custom.parseToolArguments({ messages: surface("pin") }, "s"), /icon/);

  assert.throws(
    () => createScopedCatalog({ source: basicCatalog, id: "x", componentNames: ["Text"], customComponents: [{ ...IconButtonApi, name: "Button" }] }),
    /custom components shadow basic ones: Button/,
  );
});
