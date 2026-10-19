import assert from "node:assert/strict";
import test from "node:test";
import { basicCatalog } from "@agentic-ui-experience/ui-react";
import { fixtures } from "../fixtures/scenarios.js";
import { compileDefinition } from "../src/definition.js";
import { createDemoSession, type DemoSession } from "../src/ui-bridge.js";

const data: Record<string, string>[] = [
  { deviceName: "气压泵 A-12", result: "异常", note: "接头需复检" },
  { participant: "受访者甲", topic: "现场录入", summary: "希望离线保存并显示回执。" },
];
const clone = () => structuredClone(fixtures[0].definition) as any;
const component = (definition: any, id: string) => definition.uiMessages[1].updateComponents.components.find((item: any) => item.id === id);
function action(session: DemoSession, values: Record<string, string>, nonce = session.host.getSnapshot().submissionId) {
  return { name: "record.create", surfaceId: "record-form", sourceComponentId: "submit", timestamp: new Date().toISOString(), context: {
    submissionId: nonce, ...Object.fromEntries(Object.entries(values).map(([key, value]) => [`field_${key}`, value])),
  } };
}
function draft(session: DemoSession) { return session.runtime.getClientDataModel()!.surfaces["record-form"].draft; }

for (const [index, fixture] of fixtures.entries()) {
  test(`${fixture.definition.id}: public subset and runtime ingest`, () => {
    const compiled = compileDefinition(fixture.definition);
    assert.deepEqual([...compiled.catalog.components.keys()], fixture.definition.componentRefs);
    assert.equal(compiled.catalog.functions.size, 0);
    const session = createDemoSession(fixture.definition);
    assert.equal(session.runtime.getState().surfaces.length, 1);
    assert.deepEqual(session.runtime.getState().errors, []);
    assert.deepEqual(draft(session), compiled.initialDraft);
    assert.equal(session.host.getSnapshot().records.length, 0);
    session.dispose();
  });
  test(`${fixture.definition.id}: real append, readback, fresh draft and idempotent retry`, () => {
    const session = createDemoSession(fixture.definition);
    const request = action(session, data[index]);
    const result = session.handleAction(request);
    assert.equal(result.ok, true);
    assert.deepEqual(session.host.getSnapshot().records[0].data, data[index]);
    assert.deepEqual(session.getSnapshot().host.records[0].data, data[index]);
    assert.deepEqual(draft(session), compileDefinition(fixture.definition).initialDraft);
    const view = session.runtime.getClientDataModel()!.surfaces["record-form"].view as Record<string, unknown>;
    assert.equal(view.submissionId, session.host.getSnapshot().submissionId);
    assert.equal(view.status, "Host 已保存 1 条记录");
    const duplicate = session.handleAction(request);
    assert.equal(duplicate.ok && duplicate.duplicate, true);
    assert.equal(session.host.getSnapshot().records.length, 1);
    session.dispose();
  });
}

test("fixtures have different fields, required rules and actual component subsets", () => {
  const [a, b] = fixtures.map((fixture) => compileDefinition(fixture.definition));
  assert.notDeepEqual(Object.keys(a.definition.dataSchema.properties), Object.keys(b.definition.dataSchema.properties));
  assert.equal(a.definition.dataSchema.required?.length, 2);
  assert.equal(b.definition.dataSchema.required?.length, 3);
  assert.ok(a.catalog.components.has("ChoicePicker"));
  assert.ok(!b.catalog.components.has("ChoicePicker"));
  assert.ok(b.catalog.components.has("Divider"));
  assert.ok(!a.catalog.components.has("Divider"));
});

const badDefinitions: [string, (definition: any) => void][] = [
  ["unknown definition property", (d) => { d.permissions = ["write"]; }],
  ["unsupported protocol", (d) => { d.uiMessages[0].version = "v0.10"; }],
  ["messages supplied as text", (d) => { d.uiMessages = JSON.stringify(d.uiMessages); }],
  ["component outside scoped catalog", (d) => { d.componentRefs = d.componentRefs.filter((name: string) => name !== "ChoicePicker"); }],
  ["missing platform component", (d) => { d.componentRefs.push("InventedForm"); }],
  ["duplicate component reference", (d) => { d.componentRefs.push("Text"); }],
  ["wrong catalog identity", (d) => { d.uiMessages[0].createSurface.catalogId = "other"; }],
  ["cross-surface update", (d) => { d.uiMessages[1].updateComponents.surfaceId = "other"; }],
  ["definition writing projection", (d) => { d.uiMessages[2].updateDataModel.path = "/view"; }],
  ["input writing projection", (d) => { component(d, "device").value.path = "/view/submissionId"; }],
  ["unknown input field", (d) => { component(d, "device").value.path = "/draft/invented"; }],
  ["duplicate input binding", (d) => { component(d, "note").value.path = "/draft/deviceName"; }],
  ["function call in input", (d) => { component(d, "device").value = { call: "openUrl", args: { url: "https://example.com" } }; }],
  ["unsupported UI regex", (d) => { component(d, "device").validationRegexp = ".*"; }],
  ["wrong enum option", (d) => { component(d, "result").options[0].value = "unknown"; }],
  ["multi-select over scalar enum", (d) => { component(d, "result").variant = "multipleSelection"; }],
  ["duplicate component ID", (d) => { component(d, "device").id = "heading"; }],
  ["missing child reference", (d) => { component(d, "root").children.push("absent"); }],
  ["component cycle", (d) => { component(d, "root").children.push("root"); }],
  ["unreachable component", (d) => { component(d, "root").children = component(d, "root").children.filter((id: string) => id !== "heading"); }],
  ["business operation outside allowlist", (d) => { component(d, "submit").action.event.name = "record.delete"; }],
  ["context reading wrong field", (d) => { component(d, "submit").action.event.context.field_deviceName.path = "/draft/note"; }],
  ["context carrying permissions", (d) => { component(d, "submit").action.event.context.permission = "admin"; }],
  ["context with nested expressions", (d) => { component(d, "submit").action.event.context.field_deviceName = { inner: { path: "/draft/deviceName" } }; }],
  ["extra initial draft field", (d) => { d.uiMessages[2].updateDataModel.value.secret = "x"; }],
  ["multiple initial selections", (d) => { d.uiMessages[2].updateDataModel.value.result = ["正常", "异常"]; }],
];
for (const [name, mutate] of badDefinitions) test(`reject ${name} without altering live instance`, () => {
  const session = createDemoSession(fixtures[0].definition);
  session.handleAction(action(session, data[0]));
  const before = session.host.getSnapshot();
  const invalid = clone();
  mutate(invalid);
  assert.throws(() => createDemoSession(invalid));
  assert.deepEqual(session.host.getSnapshot(), before);
  assert.equal(session.runtime.getState().surfaces.length, 1);
  session.dispose();
});

test("platform component being valid does not grant it to another subset", () => {
  assert.ok(basicCatalog.components.has("Divider"));
  const invalid = clone();
  invalid.uiMessages[1].updateComponents.components.push({ id: "line", component: "Divider" });
  component(invalid, "root").children.push("line");
  assert.throws(() => createDemoSession(invalid));
});

test("draft edits are not authoritative and invalid submissions never append", () => {
  const session = createDemoSession(fixtures[0].definition);
  session.runtime.ingestTransaction([{ version: "v0.9.1", updateDataModel: { surfaceId: "record-form", path: "/draft/deviceName", value: "未提交的设备" } }]);
  assert.equal(session.host.getSnapshot().records.length, 0);
  assert.equal(session.handleAction(action(session, { deviceName: "", result: "未知" })).ok, false);
  assert.equal(session.host.getSnapshot().records.length, 0);
  session.dispose();
});

test("forged metadata, wrong source, extra fields, and stale instance are rejected", () => {
  const old = createDemoSession(fixtures[0].definition);
  const request = action(old, data[0]);
  assert.equal(old.handleAction({ ...request, definitionVersion: "forged" }).ok, false);
  assert.equal(old.handleAction({ ...request, sourceComponentId: "heading" }).ok, false);
  assert.equal(old.handleAction({ ...request, context: { ...request.context, permissions: "admin" } }).ok, false);
  old.dispose();
  const next = createDemoSession(fixtures[1].definition);
  assert.equal(old.handleAction(request).ok, false);
  assert.equal(next.handleAction(request).ok, false);
  assert.equal(next.host.getSnapshot().records.length, 0);
  assert.notEqual(old.host.instanceId, next.host.instanceId);
  next.dispose();
});

test("UI projection failure cannot roll back or repeat a committed record", () => {
  const session = createDemoSession(fixtures[0].definition);
  const original = session.runtime.ingestTransaction;
  session.runtime.ingestTransaction = () => false;
  const request = action(session, data[0]);
  assert.equal(session.handleAction(request).ok, true);
  assert.equal(session.getSnapshot().projectionError, true);
  assert.equal(session.host.getSnapshot().records.length, 1);
  assert.equal(session.handleAction(request).ok, true);
  assert.equal(session.host.getSnapshot().records.length, 1);
  session.runtime.ingestTransaction = original;
  session.refresh();
  assert.equal(session.getSnapshot().projectionError, false);
  session.dispose();
});
