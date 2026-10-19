import assert from "node:assert/strict";
import test from "node:test";
import { compileDefinition } from "../src/definition.js";
import { compileRecordValidator } from "../src/data-schema.js";
import { createRecordContract, prepareRecordDraft, snapshotRecordContract, type RecordContract } from "../src/record-draft.js";
import { specimenDefinition } from "./fixtures/definition-fixtures.js";

const definition = () => structuredClone(specimenDefinition()) as any;
const component = (d: any, id: string) => d.uiMessages[1].updateComponents.components.find((c: any) => c.id === id);
const contract = (d = definition()) => createRecordContract(compileDefinition(d));
const values = () => ({ specimenCode: "S-042", custodian: "林工", storageMode: "chilled" });
function prepared(v: unknown, c = contract()) {
  const result = prepareRecordDraft({ values: v }, c);
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("Expected a valid test candidate.");
  return result.candidate;
}
function rejected(input: unknown, c = contract()) {
  const result = prepareRecordDraft(input, c);
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("Expected rejection.");
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.fields));
  assert.ok(result.fields.length <= 12);
  assert.ok(result.fields.every((name) => Object.hasOwn(c.fields, name)));
  return result;
}

function optionalChoice() {
  const d = definition();
  d.dataSchema.required = ["specimenCode"];
  return d;
}
function emptyChoice() {
  const d = optionalChoice();
  d.dataSchema.properties.storageMode.enum = ["", "chilled"];
  component(d, "storage").options = [{ label: "Explicit empty value", value: "" }, { label: "Cold", value: "chilled" }];
  return d;
}
function enumText() {
  const d = emptyChoice();
  const storage = component(d, "storage");
  storage.component = "TextField";
  storage.variant = "shortText";
  delete storage.options;
  delete storage.displayStyle;
  d.componentRefs = d.componentRefs.filter((name: string) => name !== "ChoicePicker");
  component(d, "save").action.event.context.field_storageMode.path = "/draft/storageMode";
  d.uiMessages[2].updateDataModel.value.storageMode = "";
  return d;
}

test("contract projects only schema, identity, subset, labels and choice options; never seeded/manual/Host data", () => {
  const d = definition();
  component(d, "heading").text = "STATIC-PRIVATE";
  d.uiMessages[2].updateDataModel.value.specimenCode = "SEED-PRIVATE";
  const compiled = compileDefinition(d);
  const c = createRecordContract(compiled);
  assert.deepEqual(Object.keys(c).sort(), ["componentRefs", "dataSchema", "definition", "fields"]);
  assert.deepEqual(c.definition, { id: d.id, version: d.version });
  assert.deepEqual(c.fields.storageMode, { label: "Storage mode", choice: true, options: [
    { label: "Ambient", value: "ambient" }, { label: "Chilled", value: "chilled" }, { label: "Deep frozen", value: "deep-frozen" },
  ] });
  assert.deepEqual(c.fields.custodian, { label: "Custodian (optional)", choice: false });
  for (const secret of ["STATIC-PRIVATE", "SEED-PRIVATE", "/draft", "/view", "submissionId", "instanceId", "uiMessages", "initialDraft", "specimen-form"]) {
    assert.ok(!JSON.stringify(c).includes(secret));
  }
  assert.notEqual(c.dataSchema, compiled.definition.dataSchema);
  assert.notEqual(c.componentRefs, compiled.definition.componentRefs);
});

test("contract snapshots and every candidate output are independent and deeply immutable", () => {
  const raw = structuredClone(contract());
  const c = snapshotRecordContract(raw);
  (raw.fields.storageMode.options![0] as any).label = "changed";
  assert.equal(c.fields.storageMode.options![0].label, "Ambient");
  for (const item of [c, c.definition, c.fields, c.fields.storageMode, c.fields.storageMode.options,
    c.fields.storageMode.options![0], c.componentRefs, c.dataSchema, c.dataSchema.properties, c.dataSchema.properties.storageMode.enum]) {
    assert.ok(Object.isFrozen(item));
  }
  const v = values();
  const candidate = prepared(v, c);
  v.custodian = "mutated";
  assert.equal(candidate.values.custodian, "林工");
  assert.deepEqual(candidate.draft.storageMode, ["chilled"]);
  assert.ok(Object.isFrozen(candidate) && Object.isFrozen(candidate.values) && Object.isFrozen(candidate.draft) && Object.isFrozen(candidate.draft.storageMode));
  assert.throws(() => { (candidate.draft.storageMode as string[]).push("ambient"); });
  assert.throws(() => { (candidate.values as any).custodian = "mutated"; });
});

test("all TextFields require explicit strings, even schema-optional fields", () => {
  const v = values() as Record<string, string>;
  delete v.custodian;
  assert.deepEqual(rejected({ values: v }).fields, ["custodian"]);
  assert.equal(rejected({ values: v }).code, "missing_fields");
  assert.equal(prepared({ ...values(), custodian: "" }).values.custodian, "");
});

test("an optional choice may omit, but required choice may not", () => {
  const v = { specimenCode: "S-1", custodian: "" };
  const candidate = prepared(v, contract(optionalChoice()));
  assert.deepEqual(candidate.draft, { specimenCode: "S-1", custodian: "", storageMode: [] });
  assert.deepEqual(candidate.values, v);
  assert.deepEqual(rejected({ values: v }).fields, ["storageMode"]);
});

test("unselected [] and explicitly selected empty enum [''] remain distinct", () => {
  const c = contract(emptyChoice());
  const unselected = prepared({ specimenCode: "S-1", custodian: "" }, c);
  const selected = prepared({ specimenCode: "S-1", custodian: "", storageMode: "" }, c);
  assert.deepEqual(unselected.draft.storageMode, []);
  assert.equal(Object.hasOwn(unselected.values, "storageMode"), false);
  assert.deepEqual(selected.draft.storageMode, [""]);
  assert.equal(Object.hasOwn(selected.values, "storageMode"), true);
  assert.equal(selected.values.storageMode, "");
});

test("enum-backed TextFields use FieldBinding.choice, never enum inference", () => {
  const c = contract(enumText());
  assert.equal(c.fields.storageMode.choice, false);
  assert.equal(Object.hasOwn(c.fields.storageMode, "options"), false);
  const candidate = prepared({ specimenCode: "S-1", custodian: "", storageMode: "" }, c);
  assert.equal(candidate.draft.storageMode, "");
  assert.equal(candidate.values.storageMode, "");
  assert.equal(rejected({ values: { specimenCode: "S-1", custodian: "" } }, c).code, "missing_fields");
  assert.equal(rejected({ values: { ...values(), storageMode: "unknown" } }, c).code, "invalid_record");
});

test("optional text minLength remains enforced on the effective form payload", () => {
  const d = definition();
  d.dataSchema.properties.custodian.minLength = 2;
  const c = contract(d);
  assert.equal(rejected({ values: { ...values(), custodian: "" } }, c).code, "invalid_record");
  assert.equal(rejected({ values: { ...values(), custodian: "😀" } }, c).code, "invalid_record");
  assert.equal(prepared({ ...values(), custodian: "😀😀" }, c).values.custodian, "😀😀");
});

test("unsatisfiable enum/minLength is rejected without changing the contract", () => {
  const d = definition();
  d.dataSchema.properties.storageMode.minLength = 2000;
  const c = contract(d);
  assert.equal(rejected({ values: values() }, c).code, "invalid_record");
  assert.equal(c.dataSchema.properties.storageMode.minLength, 2000);
});

test("accepted candidate values pass the exact existing schema validator with no normalization", () => {
  const c = contract();
  const v = { ...values(), specimenCode: "  S-042\n", custodian: "\t林工 " };
  const candidate = prepared(v, c);
  assert.deepEqual(candidate.values, v);
  const validated = compileRecordValidator(c.dataSchema)(candidate.values);
  assert.deepEqual(validated, { ok: true, data: v });
});

for (const [name, input] of [
  ["bare values", values()], ["null", null], ["array", []], ["missing values", {}],
  ["extra path", { values: values(), path: "/view/submissionId" }],
  ["extra confirmed", { values: values(), confirmed: true }],
  ["UI messages", { values: values(), uiMessages: [] }],
  ["Host identity", { values: values(), instanceId: "private" }],
  ["envelope prototype", Object.assign(Object.create({ inherited: true }), { values: values() })],
] as [string, unknown][]) test(`raw envelope rejects ${name}`, () => {
  assert.equal(rejected(input).code, "invalid_envelope");
});

for (const [name, value] of [
  ["null", null], ["number", 42], ["boolean", true], ["array", ["chilled"]],
  ["nested object", { value: "chilled" }], ["undefined", undefined], ["function", () => "chilled"],
  ["symbol", Symbol("private")], ["bigint", 1n],
] as [string, unknown][]) test(`raw field rejects ${name} without coercion`, () => {
  rejected({ values: { ...values(), storageMode: value } });
});

for (const key of ["unknown-private-value", "/draft/specimenCode", "/view/submissionId", "record.create", "__proto__", "constructor", "prototype"]) {
  test(`unknown/prototype field ${key} never appears in error feedback`, () => {
    const result = rejected({ values: Object.fromEntries([...Object.entries(values()), [key, "DO-NOT-ECHO"]]) });
    assert.equal(result.code, "unknown_fields");
    assert.deepEqual(result.fields, []);
    assert.ok(!JSON.stringify(result).includes("DO-NOT-ECHO"));
    assert.ok(!JSON.stringify(result).includes(key));
  });
}

test("descriptor inspection rejects accessors at envelope and value boundaries without invoking them", () => {
  let calls = 0;
  const getter = () => { calls++; throw new Error("PRIVATE-GETTER"); };
  rejected(Object.defineProperty({}, "values", { enumerable: true, get: getter }));
  rejected({ values: Object.defineProperty(values(), "custodian", { enumerable: true, get: getter }) });
  rejected(Object.defineProperty({ values: values() }, "hidden", { value: "private" }));
  rejected({ values: Object.defineProperty(values(), "custodian", { enumerable: false, value: "private" }) });
  rejected({ values: { ...values(), [Symbol("private")]: "private" } });
  rejected({ values: Object.assign(Object.create({ custodian: "private" }), values()) });
  assert.equal(calls, 0);
  assert.deepEqual(prepared(Object.assign(Object.create(null), values())).values, values());
});

test("record limits preserve 8000-code-unit values and reject per-value/UTF-8 aggregate overflow", () => {
  assert.equal(prepared({ ...values(), custodian: "x".repeat(8000) }).values.custodian.length, 8000);
  assert.equal(rejected({ values: { ...values(), custodian: "x".repeat(8001) } }).code, "resource_limit");
  assert.equal(rejected({ values: { ...values(), specimenCode: "界".repeat(8000), custodian: "界".repeat(8000) } }).code, "resource_limit");
  rejected({ values: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`field${i}`, "x"])) });
});

for (const [name, mutate] of [
  ["paths", (c: any) => { c.fields.custodian.path = "/draft/custodian"; }],
  ["static text", (c: any) => { c.staticText = "PRIVATE"; }],
  ["Host id", (c: any) => { c.definition.instanceId = "PRIVATE"; }],
  ["seed", (c: any) => { c.initialDraft = values(); }],
  ["unknown field", (c: any) => { c.fields.extra = c.fields.custodian; }],
  ["missing field", (c: any) => { delete c.fields.custodian; }],
  ["unknown component", (c: any) => { c.componentRefs.push("UnsafeWidget"); }],
  ["duplicate component", (c: any) => { c.componentRefs.push("Column"); }],
  ["missing text component", (c: any) => { c.componentRefs = c.componentRefs.filter((x: string) => x !== "TextField"); }],
  ["invalid option", (c: any) => { c.fields.storageMode.options[0].value = "private"; }],
  ["option path", (c: any) => { c.fields.storageMode.options[0].path = "/view"; }],
  ["duplicate option", (c: any) => { c.fields.storageMode.options[1] = c.fields.storageMode.options[0]; }],
  ["text options", (c: any) => { c.fields.custodian.options = []; }],
  ["label bound", (c: any) => { c.fields.custodian.label = "x".repeat(8001); }],
  ["nonboolean choice", (c: any) => { c.fields.custodian.choice = "false"; }],
  ["schema extension", (c: any) => { c.dataSchema.additionalProperties = true; }],
] as [string, (c: any) => void][]) test(`independent contract snapshot rejects ${name}`, () => {
  const raw = structuredClone(contract());
  mutate(raw);
  assert.throws(() => snapshotRecordContract(raw), /^Error: Invalid record contract\.$/);
  assert.equal(rejected({ values: values() }, raw as RecordContract).code, "invalid_contract");
});

test("independent contract snapshots bound aggregate UTF-8 size, not just individual labels", () => {
  const raw = structuredClone(contract()) as any;
  for (const field of Object.values(raw.fields) as any[]) field.label = "界".repeat(8000);
  assert.throws(() => snapshotRecordContract(raw), /Invalid record contract/);
});

test("contract snapshot is descriptor-safe for nested rules, fields and option arrays", () => {
  let calls = 0;
  const getter = () => { calls++; throw new Error("PRIVATE"); };
  for (const mutate of [
    (c: any) => Object.defineProperty(c, "fields", { enumerable: true, get: getter }),
    (c: any) => Object.defineProperty(c.fields.custodian, "label", { enumerable: true, get: getter }),
    (c: any) => Object.defineProperty(c.dataSchema.properties.custodian, "minLength", { enumerable: true, get: getter }),
    (c: any) => Object.defineProperty(c.fields.storageMode.options, "0", { enumerable: true, get: getter }),
    (c: any) => Object.defineProperty(c.componentRefs, "0", { enumerable: true, get: getter }),
    (c: any) => { c.fields.storageMode.options = Object.assign(Object.create([]), c.fields.storageMode.options); },
  ]) {
    const raw = structuredClone(contract());
    mutate(raw);
    assert.throws(() => snapshotRecordContract(raw), /Invalid record contract/);
  }
  assert.equal(calls, 0);
});
