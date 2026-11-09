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

test("the scope narrows the catalog to its component profile", () => {
  assert.deepEqual([...scoped.catalog.components.keys()], [...PROFILE.componentNames]);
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
  // PROFILE allows, so this is the scope being enforced, not the catalog.
  assert.ok(!PROFILE.functionNames.includes("formatDate"));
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

test("the send tool is the same subset as the catalog and the prompt", () => {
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
