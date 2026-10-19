import assert from "node:assert/strict";
import test from "node:test";
import { compileDefinition } from "../src/definition.js";
import { prepareRecordDraft } from "../src/record-draft.js";
import { createDemoSession, type DemoSession, type DraftSnapshot, type RecordDraftApplyResult } from "../src/ui-bridge.js";
import { specimenDefinition } from "./fixtures/definition-fixtures.js";

const values = () => ({ specimenCode: "S-042", custodian: "林工", storageMode: "chilled" });
const session = () => createDemoSession(specimenDefinition());
const surface = (s: DemoSession) => s.runtime.getState().surfaces.find((item) => item.id === "specimen-form")!;
const draft = (s: DemoSession) => structuredClone(surface(s).dataModel.get("/draft"));
const nonce = (s: DemoSession) => s.host.getSnapshot().submissionId;
const edit = (s: DemoSession, field: string, value: unknown) => surface(s).dataModel.set(`/draft/${field}`, value);
const message = (path: string, value: unknown) => ({ version: "v0.9.1", updateDataModel: { surfaceId: "specimen-form", path, value } });
function stamp(s: DemoSession) { const result = s.captureDraft(); assert.ok(result); return result; }
function apply(s: DemoSession) { return s.applyRecordDraft(stamp(s), { values: values() }); }
function action(s: DemoSession) {
  const compiled = compileDefinition(s.definition);
  return { name: "record.create", surfaceId: "specimen-form", sourceComponentId: "save", timestamp: new Date().toISOString(), context: {
    submissionId: surface(s).dataModel.get("/view/submissionId"),
    ...Object.fromEntries(Object.entries(compiled.fields).map(([name, field]) => [`field_${name}`, surface(s).dataModel.get(field.path)])),
  } };
}
function changes(s: DemoSession) {
  const events: DraftSnapshot[] = [];
  const unsubscribe = s.subscribeDraft(() => events.push(s.getDraftSnapshot()));
  return { events, unsubscribe };
}

test("initial subscribe, equal notifications and processor rebinding do not create phantom edits", () => {
  const s = session();
  const watch = changes(s);
  const initial = s.getDraftSnapshot();
  const before = stamp(s);
  assert.deepEqual(initial, { revision: 0, reason: "initial", available: true });
  edit(s, "specimenCode", "");
  assert.deepEqual(s.getDraftSnapshot(), initial);
  const old = surface(s);
  assert.equal(s.runtime.ingestTransaction([message("/view/status", "view only")]), true);
  assert.notEqual(surface(s), old);
  assert.equal(s.isDraftCurrent(before), true);
  assert.deepEqual(watch.events, []);
  s.dispose();
});

test("public dataModel subscriptions observe true manual ABA and copy array baselines", () => {
  const s = session();
  const watch = changes(s);
  const before = stamp(s);
  edit(s, "specimenCode", "A");
  edit(s, "specimenCode", "");
  assert.deepEqual(draft(s), before.baseline);
  assert.equal(s.getDraftSnapshot().revision, before.revision + 2);
  assert.deepEqual(watch.events.map((event) => event.reason), ["edit", "edit"]);
  assert.equal(s.isDraftCurrent(before), false);
  assert.equal(s.applyRecordDraft(before, { values: values() }).status, "stale");
  edit(s, "storageMode", ["ambient"]);
  const selected = stamp(s);
  assert.ok(Object.isFrozen(selected) && Object.isFrozen(selected.baseline) && Object.isFrozen(selected.baseline.storageMode));
  surface(s).dataModel.get("/draft/storageMode")[0] = "chilled";
  assert.deepEqual(selected.baseline.storageMode, ["ambient"]);
  // Defensive readback also detects writes that bypass a signal notification.
  assert.equal(s.isDraftCurrent(selected), false);
  s.dispose();
});

test("candidate preparation is pure; apply replaces only /draft, not view, components, records or nonce", () => {
  const s = session();
  edit(s, "custodian", "MANUAL-DO-NOT-MERGE");
  const before = draft(s);
  const hostBefore = s.host.getSnapshot();
  const viewBefore = structuredClone(surface(s).dataModel.get("/view"));
  const componentsBefore = [...surface(s).componentsModel.entries].map(([id, component]) => [id, structuredClone(component.properties)]);
  const result = prepareRecordDraft({ values: values() }, s.recordContract);
  assert.equal(result.ok, true);
  assert.deepEqual(draft(s), before);
  assert.deepEqual(s.host.getSnapshot(), hostBefore);
  let messageCount = 0;
  const ingest = s.runtime.ingestTransaction;
  s.runtime.ingestTransaction = (payload, commit) => {
    messageCount++;
    assert.deepEqual(payload, [message("/draft", { ...values(), storageMode: ["chilled"] })]);
    return ingest(payload, commit);
  };
  const watch = changes(s);
  const prior = stamp(s);
  const accepted = s.applyRecordDraft(prior, { values: values() });
  assert.equal(accepted.status, "accepted");
  assert.equal(messageCount, 1);
  assert.ok(Object.isFrozen(accepted));
  assert.deepEqual(draft(s), { ...values(), storageMode: ["chilled"] });
  assert.deepEqual(surface(s).dataModel.get("/view"), viewBefore);
  assert.deepEqual([...surface(s).componentsModel.entries].map(([id, component]) => [id, structuredClone(component.properties)]), componentsBefore);
  assert.deepEqual(s.host.getSnapshot(), hostBefore);
  assert.deepEqual(watch.events.map((event) => event.reason), ["apply"]);
  assert.equal(accepted.revision, s.getDraftSnapshot().revision);
  assert.equal(s.isDraftCurrent(prior), false);
  assert.equal(s.applyRecordDraft(prior, { values: values() }).status, "stale");
  assert.equal(messageCount, 1);
  s.dispose();
});

test("transaction commit reads staged draft; original save binding submits exactly candidate.values", () => {
  const s = session();
  const ingest = s.runtime.ingestTransaction;
  const old = surface(s);
  let observedStaged = false;
  s.runtime.ingestTransaction = (payload, commit) => ingest(payload, () => {
    if (commit) {
      assert.notEqual(surface(s), old);
      assert.deepEqual(draft(s), { ...values(), storageMode: ["chilled"] });
      observedStaged = true;
      commit();
    }
  });
  assert.equal(apply(s).status, "accepted");
  assert.equal(observedStaged, true);
  assert.equal(s.host.getSnapshot().records.length, 0);
  s.runtime.ingestTransaction = ingest;
  const beforeNonce = nonce(s);
  const oldStamp = stamp(s);
  const request = action(s);
  assert.equal(s.handleAction(request).ok, true);
  assert.deepEqual(s.host.getSnapshot().records[0].data, values());
  assert.notEqual(nonce(s), beforeNonce);
  assert.equal(s.isDraftCurrent(oldStamp), false);
  assert.equal(s.getDraftSnapshot().reason, "save");
  assert.deepEqual(draft(s), compileDefinition(s.definition).initialDraft);
  const revision = s.getDraftSnapshot().revision;
  const fresh = stamp(s);
  assert.equal(s.handleAction(request).ok, true);
  assert.equal(s.host.getSnapshot().records.length, 1);
  assert.equal(s.getDraftSnapshot().revision, revision);
  assert.equal(s.isDraftCurrent(fresh), true);
  s.dispose();
});

test("the public subscription follows apply, view publication, and save processor replacement", () => {
  const s = session();
  const watch = changes(s);
  const initialSurface = surface(s);
  assert.equal(apply(s).status, "accepted");
  assert.notEqual(surface(s), initialSurface);
  const appliedSurface = surface(s);
  const revision = s.getDraftSnapshot().revision;
  edit(s, "custodian", "Manual after apply");
  assert.equal(s.getDraftSnapshot().revision, revision + 1);
  assert.equal(s.getDraftSnapshot().reason, "edit");
  assert.equal(s.handleAction(action(s)).ok, true);
  assert.notEqual(surface(s), appliedSurface);
  const savedRevision = s.getDraftSnapshot().revision;
  edit(s, "specimenCode", "after-save");
  assert.equal(s.getDraftSnapshot().revision, savedRevision + 1);
  assert.equal(s.getDraftSnapshot().reason, "edit");
  // Retained old processors must not generate session edit events after rebind.
  const count = watch.events.length;
  initialSurface.dataModel.set("/draft/specimenCode", "old-initial");
  appliedSurface.dataModel.set("/draft/specimenCode", "old-applied");
  assert.equal(watch.events.length, count);
  assert.equal(draft(s).specimenCode, "after-save");
  s.dispose();
});

test("optional choice omission and empty enum selection survive apply and the original save payload", () => {
  for (const selected of [false, true]) {
    const d = structuredClone(specimenDefinition()) as any;
    d.dataSchema.required = ["specimenCode"];
    d.dataSchema.properties.storageMode.enum = ["", "chilled"];
    d.uiMessages[1].updateComponents.components.find((c: any) => c.id === "storage").options = [{ label: "Empty", value: "" }, { label: "Cold", value: "chilled" }];
    const s = createDemoSession(d);
    const v = { specimenCode: "S-1", custodian: "", ...(selected ? { storageMode: "" } : {}) };
    assert.equal(s.applyRecordDraft(stamp(s), { values: v }).status, "accepted");
    assert.deepEqual(draft(s).storageMode, selected ? [""] : []);
    assert.equal(s.handleAction(action(s)).ok, true);
    assert.deepEqual(s.host.getSnapshot().records[0].data, v);
    s.dispose();
  }
});

test("refresh invalidates even identical values and continues observing manual input", () => {
  const s = session();
  const watch = changes(s);
  const prior = stamp(s);
  s.refresh();
  assert.deepEqual(draft(s), prior.baseline);
  assert.equal(s.isDraftCurrent(prior), false);
  assert.equal(s.getDraftSnapshot().reason, "refresh");
  assert.equal(s.getDraftSnapshot().revision, prior.revision + 1);
  assert.deepEqual(watch.events.map((event) => event.reason), ["refresh"]);
  edit(s, "custodian", "changed");
  assert.equal(s.getDraftSnapshot().reason, "edit");
  s.dispose();
});

test("same-definition new instances, forged stamps, disposal and runtime reset cannot reuse candidates", () => {
  const first = session();
  const second = session();
  const old = stamp(first);
  assert.notEqual(first.host.instanceId, second.host.instanceId);
  assert.equal(second.applyRecordDraft(old, { values: values() }).status, "stale");
  assert.equal(first.isDraftCurrent({ ...old }), false);
  const watch = changes(first);
  const retained = surface(first);
  first.dispose();
  assert.equal(first.getDraftSnapshot().reason, "disposed");
  assert.equal(first.getDraftSnapshot().available, false);
  assert.equal(first.captureDraft(), null);
  assert.equal(first.applyRecordDraft(old, { values: values() }).status, "stale");
  assert.equal(first.handleAction({}).ok, false);
  const eventCount = watch.events.length;
  retained.dataModel.set("/draft/custodian", "after disposal");
  first.refresh();
  first.dispose();
  assert.equal(watch.events.length, eventCount);
  const next = stamp(second);
  second.runtime.reset();
  assert.equal(second.isDraftCurrent(next), false);
  assert.equal(second.captureDraft(), null);
  second.dispose();
});

test("direct Host nonce rotation is detected even without any runtime publication", () => {
  const s = session();
  const before = stamp(s);
  const beforeDraft = draft(s);
  assert.equal(s.host.submit(s.host.instanceId, { name: "record.create", context: { submissionId: before.submissionId, data: values() } }).ok, true);
  assert.deepEqual(draft(s), beforeDraft);
  assert.equal(s.isDraftCurrent(before), false);
  assert.equal(s.getDraftSnapshot().reason, "nonce");
  assert.equal(s.applyRecordDraft(before, { values: values() }).status, "stale");
  s.dispose();
});

test("successful save invalidates on nonce rotation even when the UI projection fails", () => {
  const s = session();
  assert.equal(apply(s).status, "accepted");
  const prior = stamp(s);
  const before = draft(s);
  const ingest = s.runtime.ingestTransaction;
  s.runtime.ingestTransaction = () => false;
  assert.equal(s.handleAction(action(s)).ok, true);
  assert.equal(s.getSnapshot().projectionError, true);
  assert.equal(s.getDraftSnapshot().available, false);
  assert.equal(s.getDraftSnapshot().reason, "save");
  assert.equal(s.isDraftCurrent(prior), false);
  assert.equal(s.captureDraft(), null);
  assert.deepEqual(draft(s), before);
  assert.deepEqual(s.applyRecordDraft(prior, { values: values() }), { status: "failed", code: "projection_error", revision: s.getDraftSnapshot().revision });
  assert.equal(s.host.getSnapshot().records.length, 1);
  s.runtime.ingestTransaction = ingest;
  s.refresh();
  assert.equal(s.getSnapshot().projectionError, false);
  assert.ok(s.captureDraft());
  assert.equal(s.applyRecordDraft(prior, { values: values() }).status, "stale");
  s.dispose();
});

for (const [name, makeInput] of [
  ["unknown field", () => ({ values: { ...values(), unknown: "private" } })],
  ["unknown path", () => ({ values: values(), path: "/view/submissionId" })],
  ["candidate object rather than envelope", () => ({ values: values(), draft: { storageMode: ["chilled"] } })],
  ["invalid enum", () => ({ values: { ...values(), storageMode: "private" } })],
  ["missing text", () => ({ values: { specimenCode: "S-042", storageMode: "chilled" } })],
] as [string, () => unknown][]) test(`apply rejects ${name} before transaction, with no mutation`, () => {
  const s = session();
  const before = draft(s);
  const hostBefore = s.host.getSnapshot();
  const prior = stamp(s);
  let calls = 0;
  s.runtime.ingestTransaction = () => { calls++; return false; };
  const result = s.applyRecordDraft(prior, makeInput());
  assert.equal(result.status, "failed");
  assert.deepEqual(result, { status: "failed", code: "invalid_candidate", revision: prior.revision });
  assert.equal(calls, 0);
  assert.deepEqual(draft(s), before);
  assert.deepEqual(s.host.getSnapshot(), hostBefore);
  assert.equal(s.isDraftCurrent(prior), true);
  s.dispose();
});

test("external unknown draft paths invalidate and block capture until removed", () => {
  const s = session();
  const prior = stamp(s);
  edit(s, "unexpected", "private");
  assert.equal(s.captureDraft(), null);
  assert.equal(s.getDraftSnapshot().available, false);
  assert.equal(s.isDraftCurrent(prior), false);
  assert.equal(s.applyRecordDraft(prior, { values: values() }).status, "stale");
  edit(s, "unexpected", undefined);
  assert.ok(s.captureDraft());
  assert.equal(s.isDraftCurrent(prior), false);
  s.dispose();
});

test("real transaction normalization failure is atomic; valid earlier messages never leak", () => {
  const s = session();
  const prior = stamp(s);
  const before = draft(s);
  const old = surface(s);
  assert.equal(s.runtime.ingestTransaction([message("/draft/custodian", "would leak"), { version: "v0.10", deleteSurface: { surfaceId: "specimen-form" } }]), false);
  assert.equal(surface(s), old);
  assert.deepEqual(draft(s), before);
  assert.equal(s.isDraftCurrent(prior), true);
  s.dispose();
});

for (const failure of ["false", "normalization", "commit", "mismatched-staged-draft"] as const) {
  test(`apply ${failure} rejection preserves draft, Host, revision and still-current confirmation`, () => {
    const s = session();
    const before = draft(s);
    const hostBefore = s.host.getSnapshot();
    const prior = stamp(s);
    const old = surface(s);
    const watch = changes(s);
    const ingest = s.runtime.ingestTransaction;
    s.runtime.ingestTransaction = (payload, commit) => failure === "false" ? false
      : failure === "normalization" ? ingest([...(payload as unknown[]), { version: "v0.10", deleteSurface: { surfaceId: "specimen-form" } }], commit)
      : failure === "commit" ? ingest(payload, () => { commit?.(); throw new Error("test rollback"); })
      : ingest([message("/draft", { ...values(), custodian: "unexpected", storageMode: ["chilled"] })], commit);
    assert.deepEqual(s.applyRecordDraft(prior, { values: values() }), { status: "failed", code: "transaction_rejected", revision: prior.revision });
    assert.equal(surface(s), old);
    assert.deepEqual(draft(s), before);
    assert.deepEqual(s.host.getSnapshot(), hostBefore);
    assert.equal(s.isDraftCurrent(prior), true);
    assert.deepEqual(watch.events, []);
    s.runtime.ingestTransaction = ingest;
    assert.equal(s.applyRecordDraft(prior, { values: values() }).status, "accepted");
    s.dispose();
  });
}

test("fresh baseline check rejects an edit/ABA between preparation and transaction commit", () => {
  const s = session();
  const prior = stamp(s);
  const before = draft(s);
  const ingest = s.runtime.ingestTransaction;
  s.runtime.ingestTransaction = (payload, commit) => {
    edit(s, "custodian", "intervening");
    edit(s, "custodian", "");
    return ingest(payload, commit);
  };
  assert.equal(s.applyRecordDraft(prior, { values: values() }).status, "stale");
  assert.deepEqual(draft(s), before);
  assert.equal(s.getDraftSnapshot().revision, prior.revision + 2);
  assert.equal(s.getDraftSnapshot().reason, "edit");
  assert.equal(s.host.getSnapshot().records.length, 0);
  s.dispose();
});

test("all reentrant apply, save and refresh calls are blocked throughout synchronous adoption", () => {
  const s = session();
  const prior = stamp(s);
  const attempts: RecordDraftApplyResult[] = [];
  let saves = 0;
  const unsubscribe = s.runtime.subscribe(() => {
    attempts.push(s.applyRecordDraft(prior, { values: values() }));
    const save = s.handleAction(action(s));
    assert.equal(save.ok, false);
    if (!save.ok) assert.equal(save.code, "busy");
    saves++;
    s.refresh();
  });
  assert.equal(s.applyRecordDraft(prior, { values: values() }).status, "accepted");
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].status === "failed" && attempts[0].code, "busy");
  assert.equal(saves, 1);
  assert.equal(s.host.getSnapshot().records.length, 0);
  assert.deepEqual(draft(s), { ...values(), storageMode: ["chilled"] });
  assert.equal(s.getDraftSnapshot().revision, prior.revision + 1);
  unsubscribe();
  s.dispose();
});

test("draft subscriber settlement blocks reentrant fill/save/refresh while permitting freshness reads", () => {
  const s = session();
  const prior = stamp(s);
  const observations: unknown[] = [];
  s.subscribeDraft(() => {
    if (s.getDraftSnapshot().reason !== "apply") return;
    const next = s.captureDraft();
    if (!next) { observations.push("missing stamp"); return; }
    const currentBefore = s.isDraftCurrent(next);
    const repeated = s.applyRecordDraft(next, { values: values() });
    const save = s.handleAction(action(s));
    s.refresh();
    observations.push({ currentBefore, repeated, saveCode: save.ok ? "unexpected save" : save.code,
      revision: s.getDraftSnapshot().revision, currentAfter: s.isDraftCurrent(next) });
  });
  const result = s.applyRecordDraft(prior, { values: values() });
  assert.deepEqual(result, { status: "accepted", revision: prior.revision + 1 });
  assert.deepEqual(observations, [{ currentBefore: true,
    repeated: { status: "failed", revision: prior.revision + 1, code: "busy" }, saveCode: "busy",
    revision: prior.revision + 1, currentAfter: true }]);
  assert.equal(s.host.getSnapshot().records.length, 0);
  assert.equal(s.getDraftSnapshot().reason, "apply");
  s.dispose();
});

test("post-adoption runtime/app observer exceptions still accept once and cannot claim rollback", () => {
  const s = session();
  const prior = stamp(s);
  const watch = changes(s);
  const unsubscribe = s.runtime.subscribe(() => { throw new Error("PRIVATE subscriber error after adoption"); });
  s.subscribeDraft(() => { throw new Error("PRIVATE app observer error"); });
  assert.deepEqual(s.applyRecordDraft(prior, { values: values() }), { status: "accepted", revision: prior.revision + 1 });
  assert.deepEqual(draft(s), { ...values(), storageMode: ["chilled"] });
  assert.equal(s.applyRecordDraft(prior, { values: values() }).status, "stale");
  assert.deepEqual(watch.events.map((event) => event.reason), ["apply"]);
  assert.equal(s.host.getSnapshot().records.length, 0);
  unsubscribe();
  edit(s, "custodian", "after exception");
  assert.equal(s.getDraftSnapshot().reason, "edit");
  s.dispose();
});

test("identical draft adoption advances once even if a post-adoption subscriber throws", () => {
  const s = session();
  assert.equal(apply(s).status, "accepted");
  const prior = stamp(s);
  const unsubscribe = s.runtime.subscribe(() => { throw new Error("after equal adoption"); });
  assert.deepEqual(s.applyRecordDraft(prior, { values: values() }), { status: "accepted", revision: prior.revision + 1 });
  assert.equal(s.isDraftCurrent(prior), false);
  assert.equal(s.getDraftSnapshot().reason, "apply");
  unsubscribe();
  s.dispose();
});

for (const throws of [false, true]) test(`adoption followed by equal-draft processor replacement is stale, never retryable failure (throws=${throws})`, () => {
  const s = session();
  assert.equal(apply(s).status, "accepted");
  const prior = stamp(s);
  let entered = false;
  const unsubscribe = s.runtime.subscribe(() => {
    if (entered) return;
    entered = true;
    s.runtime.ingestTransaction([message("/view/status", "external replacement")]);
    if (throws) throw new Error("after external replacement");
  });
  const result = s.applyRecordDraft(prior, { values: values() });
  assert.equal(result.status, "stale");
  assert.equal(s.isDraftCurrent(prior), false);
  assert.equal(s.getDraftSnapshot().revision, prior.revision + 1);
  assert.deepEqual(draft(s), prior.baseline);
  assert.equal(s.host.getSnapshot().records.length, 0);
  unsubscribe();
  s.dispose();
});

test("post-save subscriber exception does not roll back Host, falsely mark projection error or repeat", () => {
  const s = session();
  assert.equal(apply(s).status, "accepted");
  const request = action(s);
  const unsubscribe = s.runtime.subscribe(() => { throw new Error("after save adoption"); });
  assert.equal(s.handleAction(request).ok, true);
  assert.equal(s.getSnapshot().projectionError, false);
  assert.equal(s.host.getSnapshot().records.length, 1);
  assert.equal(s.handleAction(request).ok, true);
  assert.equal(s.host.getSnapshot().records.length, 1);
  assert.deepEqual(draft(s), compileDefinition(s.definition).initialDraft);
  unsubscribe();
  s.dispose();
});

for (const interference of ["edit", "ABA", "nonce", "dispose"] as const) {
  test(`self-apply marker never suppresses external ${interference} during adoption notifications`, () => {
    const s = session();
    const prior = stamp(s);
    const unsubscribe = s.runtime.subscribe(() => {
      if (interference === "edit" || interference === "ABA") {
        edit(s, "custodian", "external");
        if (interference === "ABA") edit(s, "custodian", values().custodian);
      } else if (interference === "nonce") {
        assert.equal(s.host.submit(s.host.instanceId, { name: "record.create", context: { submissionId: nonce(s), data: values() } }).ok, true);
      } else s.dispose();
    });
    const result = s.applyRecordDraft(prior, { values: values() });
    assert.equal(result.status, "stale");
    assert.equal(s.isDraftCurrent(prior), false);
    assert.notEqual(s.getDraftSnapshot().reason, "apply");
    assert.equal(s.applyRecordDraft(prior, { values: values() }).status, "stale");
    unsubscribe();
    s.dispose();
  });
}

test("disposal before commit rejects staging, emits closure, and never publishes application notifications inside commit", () => {
  const s = session();
  const prior = stamp(s);
  const ingest = s.runtime.ingestTransaction;
  const before = draft(s);
  let inCommit = false;
  let notifications = 0;
  s.subscribeDraft(() => { assert.equal(inCommit, false); notifications++; });
  s.runtime.ingestTransaction = (payload, commit) => ingest(payload, () => {
    inCommit = true;
    try { s.dispose(); commit?.(); } finally { inCommit = false; }
  });
  assert.equal(s.applyRecordDraft(prior, { values: values() }).status, "stale");
  assert.deepEqual(draft(s), before);
  assert.equal(s.getDraftSnapshot().reason, "disposed");
  assert.equal(notifications, 1);
  assert.equal(s.host.getSnapshot().records.length, 0);
});
