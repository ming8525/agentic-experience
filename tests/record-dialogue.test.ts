import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createRecordDialogue, type RecordTurnRunner } from "../src/agent/record-dialogue.js";
import { dialogueLimits } from "../src/agent/dialogue-safety.js";
import type { RecordTurnInput, RecordTurnResult } from "../src/agent/record-agent.js";
import { createDemoSession, type DemoSession } from "../src/ui-bridge.js";
import { specimenDefinition } from "./fixtures/definition-fixtures.js";

const connection = { baseURL: "https://record-fixture.invalid/api", model: "synthetic-model", token: "record-synthetic-token-NOT-REAL" };
const values = { specimenCode: "S-042", custodian: "林工", storageMode: "chilled" };
const result = (): RecordTurnResult => ({ text: "请审阅候选，尚未保存。", candidate: { ...values }, modelCalls: 2, proposalAttempts: 1 });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function harness(t: TestContext, runner: RecordTurnRunner = async () => result(), definition = specimenDefinition()) {
  const session = createDemoSession(definition);
  const dialogue = createRecordDialogue(session, runner);
  t.after(() => { dialogue.dispose(); session.dispose(); });
  return { session, dialogue };
}
const dataModel = (session: DemoSession) => session.runtime.getState().surfaces.find((surface) => surface.id === "specimen-form")!.dataModel;
const draft = (session: DemoSession) => dataModel(session).get("/draft");
function save(session: DemoSession) {
  const data = draft(session) as Record<string, string | string[]>;
  return session.handleAction({ name: "record.create", surfaceId: "specimen-form", sourceComponentId: "save", context: {
    submissionId: session.host.getSnapshot().submissionId,
    ...Object.fromEntries(Object.entries(data).map(([name, value]) => [`field_${name}`, Array.isArray(value) ? value[0] : value])),
  } });
}

test("business proposal publishes an immutable copy; model input excludes live state and seeds", async (t) => {
  const definition = specimenDefinition();
  const init = definition.uiMessages[2];
  assert.ok("updateDataModel" in init);
  init.updateDataModel.value = { specimenCode: "private-initial-42", custodian: "private-initial-owner", storageMode: [] };
  let input!: RecordTurnInput;
  const returned = result();
  const { session, dialogue } = harness(t, async (config, value) => {
    assert.equal(await config.getArcGISToken(), connection.token);
    input = value;
    return returned;
  }, definition);
  dataModel(session).set("/draft/specimenCode", "private-manual-71");
  const before = structuredClone(draft(session));
  const host = session.host.getSnapshot();
  assert.equal(await dialogue.send("本条记录", connection), true);
  const pending = dialogue.getSnapshot().pending!;
  assert.equal(Object.isFrozen(pending.values), true);
  (returned.candidate as Record<string, string>).specimenCode = "mutated";
  assert.equal(pending.values.specimenCode, "S-042");
  assert.deepEqual(draft(session), before);
  assert.deepEqual(session.host.getSnapshot(), host);
  assert.deepEqual(Object.keys(input).sort(), ["contract", "messages"]);
  const serialized = JSON.stringify(input);
  for (const forbidden of ["private-initial", "private-manual", host.instanceId, host.submissionId, "uiMessages", "initialDraft", "baseline", "Specimen handoff", "Save specimen", connection.token]) assert.ok(!serialized.includes(forbidden), forbidden);
  assert.equal(JSON.stringify(dialogue.getSnapshot()).includes("submissionId"), false);
});

test("exact candidate confirmation fills once without save, original save clears business context", async (t) => {
  const { session, dialogue } = harness(t);
  const before = session.host.getSnapshot();
  await dialogue.send("记录", connection);
  const pending = dialogue.getSnapshot().pending!;
  assert.equal(dialogue.apply("wrong-id"), false);
  assert.equal(dialogue.apply(pending.candidateId), true);
  assert.equal(dialogue.getSnapshot().phase, "filled");
  assert.equal(dialogue.getSnapshot().pending, null);
  assert.equal(dialogue.getSnapshot().messages.length, 2);
  assert.deepEqual(draft(session), { ...values, storageMode: [values.storageMode] });
  assert.deepEqual(session.host.getSnapshot(), before);
  assert.equal(dialogue.apply(pending.candidateId), false);
  assert.equal(save(session).ok, true);
  assert.deepEqual(session.host.getSnapshot().records[0].data, values);
  assert.equal(dialogue.getSnapshot().messages.length, 0);
  assert.equal(dialogue.apply(pending.candidateId), false);
});

test("validated reference supports modification before and after fill, never carries approval", async (t) => {
  const inputs: RecordTurnInput[] = [];
  const { dialogue } = harness(t, async (_config, input) => { inputs.push(input); return result(); });
  await dialogue.send("first", connection);
  const first = dialogue.getSnapshot().pending!;
  await dialogue.send("change to chilled", connection);
  assert.equal(inputs[1].reference, first.values);
  assert.equal(inputs[1].messages.length, 3);
  assert.equal(dialogue.apply(first.candidateId), false);
  assert.equal(dialogue.apply(dialogue.getSnapshot().pending!.candidateId), true);
  await dialogue.send("change again", connection);
  assert.deepEqual(inputs[2].reference, values);
  assert.deepEqual(Object.keys(inputs[2]).sort(), ["contract", "messages", "reference"]);
});

for (const reason of ["edit-ABA", "refresh", "save", "dispose"] as const) {
  test(`${reason} revokes candidate and clears old history without applying it`, async (t) => {
    const { session, dialogue } = harness(t);
    dataModel(session).set("/draft", { ...values, storageMode: [values.storageMode] });
    await dialogue.send("pending", connection);
    const id = dialogue.getSnapshot().pending!.candidateId;
    const reset = dialogue.getSnapshot().resetRevision;
    if (reason === "edit-ABA") {
      dataModel(session).set("/draft/specimenCode", "B");
      dataModel(session).set("/draft/specimenCode", values.specimenCode);
    } else if (reason === "refresh") session.refresh();
    else if (reason === "save") assert.equal(save(session).ok, true);
    else session.dispose();
    assert.equal(dialogue.getSnapshot().pending, null);
    assert.equal(dialogue.getSnapshot().messages.length, 0);
    assert.ok(dialogue.getSnapshot().resetRevision > reset);
    assert.equal(dialogue.apply(id), false);
  });
}

for (const completion of ["success", "error"] as const) {
  test(`manual ABA cancels in-flight work; late ${completion} cannot publish`, async (t) => {
    const waiting = deferred<RecordTurnResult>();
    let signal!: AbortSignal;
    const { session, dialogue } = harness(t, async (_config, _input, options) => { signal = options.signal; return waiting.promise; });
    const sending = dialogue.send("old", connection);
    dataModel(session).set("/draft/specimenCode", "edited");
    dataModel(session).set("/draft/specimenCode", "");
    assert.equal(signal.aborted, true);
    if (completion === "success") waiting.resolve(result()); else waiting.reject(new Error(connection.token));
    assert.equal(await sending, false);
    assert.equal(dialogue.getSnapshot().messages.length, 0);
    assert.equal(dialogue.getSnapshot().pending, null);
    assert.equal(dialogue.getSnapshot().error, null);
  });
  test(`cancel and immediate retry reject late ${completion} without erasing new state`, async (t) => {
    const waits = [deferred<RecordTurnResult>(), deferred<RecordTurnResult>()];
    let calls = 0;
    const { dialogue } = harness(t, async () => waits[calls++].promise);
    const first = dialogue.send("old", connection);
    dialogue.cancel();
    const second = dialogue.send("new", connection);
    if (completion === "success") waits[0].resolve(result()); else waits[0].reject(new Error(connection.token));
    assert.equal(await first, false);
    assert.equal(dialogue.getSnapshot().phase, "generating");
    waits[1].resolve(result());
    assert.equal(await second, true);
    assert.equal(dialogue.getSnapshot().messages[0].content, "new");
  });
}

test("failed original save retains a current candidate; failed apply can retry", async (t) => {
  const { session, dialogue } = harness(t);
  await dialogue.send("candidate", connection);
  const candidate = dialogue.getSnapshot().pending!;
  assert.equal(save(session).ok, false);
  assert.equal(dialogue.getSnapshot().pending, candidate);
  const ingest = session.runtime.ingestTransaction;
  session.runtime.ingestTransaction = () => false;
  try { assert.equal(dialogue.apply(candidate.candidateId), false); }
  finally { session.runtime.ingestTransaction = ingest; }
  assert.equal(dialogue.getSnapshot().pending, candidate);
  assert.equal(dialogue.apply(candidate.candidateId), true);
});

test("exception after runtime adoption consumes candidate instead of reviving it", async (t) => {
  const { session, dialogue } = harness(t);
  await dialogue.send("candidate", connection);
  const candidate = dialogue.getSnapshot().pending!;
  const ingest = session.runtime.ingestTransaction;
  session.runtime.ingestTransaction = (payload, commit) => { ingest(payload, commit); throw new Error("observer failure"); };
  try { assert.equal(dialogue.apply(candidate.candidateId), true); }
  finally { session.runtime.ingestTransaction = ingest; }
  assert.equal(dialogue.getSnapshot().phase, "filled");
  assert.equal(dialogue.apply(candidate.candidateId), false);
  assert.equal(session.host.getSnapshot().records.length, 0);
});

for (const reset of ["configuration", "invalid manual load", "same definition new session", "dispose"] as const) {
  test(`${reset} drops late business result while preserving original draft`, async (t) => {
    const wait = deferred<RecordTurnResult>();
    const { session, dialogue } = harness(t, async () => wait.promise);
    const before = structuredClone(draft(session));
    const pending = dialogue.send("late", connection);
    if (reset === "dispose") dialogue.dispose(); else dialogue.reset(reset);
    if (reset === "same definition new session") {
      const other = createDemoSession(session.definition);
      assert.notEqual(other.host.instanceId, session.host.instanceId);
      other.dispose();
    }
    wait.resolve(result());
    assert.equal(await pending, false);
    assert.equal(dialogue.getSnapshot().pending, null);
    assert.deepEqual(draft(session), before);
  });
}

test("new invalid send revokes old candidate, reset does not clear the form", async (t) => {
  const { session, dialogue } = harness(t);
  await dialogue.send("candidate", connection);
  const id = dialogue.getSnapshot().pending!.candidateId;
  assert.equal(await dialogue.send(" ", connection), false);
  assert.equal(dialogue.apply(id), false);
  dataModel(session).set("/draft/specimenCode", "manual");
  dialogue.reset();
  assert.equal(dataModel(session).get("/draft/specimenCode"), "manual");
});

for (const invalid of ["empty text", "oversized text", "bad enum", "partial candidate", "credential text", "credential value", "credential key", "exception"] as const) {
  test(`invalid result ${invalid} is not published or leaked`, async (t) => {
    const token = 'synthetic-"quoted\\credential';
    const { dialogue, session } = harness(t, async () => {
      const value = result();
      if (invalid === "empty text") value.text = " ";
      if (invalid === "oversized text") value.text = "x".repeat(8001);
      if (invalid === "bad enum") value.candidate = { ...values, storageMode: "forbidden" };
      if (invalid === "partial candidate") value.candidate = { specimenCode: "missing fields" };
      if (invalid === "credential text") value.text = token;
      if (invalid === "credential value") value.candidate = { ...values, custodian: token };
      if (invalid === "credential key") return { ...value, metadata: { [token]: "echo" } };
      if (invalid === "exception") throw new Error(token);
      return value;
    });
    assert.equal(await dialogue.send("record", { ...connection, token }), false);
    const state = dialogue.getSnapshot();
    assert.equal(state.pending, null);
    assert.equal(state.messages.length, 0);
    assert.equal(JSON.stringify(state).includes(token), false);
    assert.equal(session.host.getSnapshot().records.length, 0);
  });
}

test("preflight rejects credential-bearing input, fields and whitespace tokens without runner calls", async (t) => {
  let calls = 0;
  const { dialogue } = harness(t, async () => { calls++; return result(); });
  for (const token of ["", ` ${connection.token}`, `${connection.token} `, `${connection.token}\n`, `${connection.token}\t`]) {
    assert.equal(await dialogue.send("record", { ...connection, token }), false);
  }
  assert.equal(await dialogue.send(connection.token, connection), false);
  assert.equal(await dialogue.send("record", { ...connection, model: connection.token }), false);
  assert.equal(await dialogue.send("record", { ...connection, baseURL: `https://${connection.token}.invalid` }), false);
  const definition = specimenDefinition();
  const update = definition.uiMessages[1];
  assert.ok("updateComponents" in update);
  update.updateComponents.components.find((component) => component.id === "code")!.label = connection.token;
  const other = harness(t, async () => { calls++; return result(); }, definition);
  assert.equal(await other.dialogue.send("record", connection), false);
  assert.equal(calls, 0);
});

test("clarification or fake success never fills/saves; six-turn and UTF8 budgets are explicit", async (t) => {
  let calls = 0;
  const { session, dialogue } = harness(t, async () => { calls++; return { text: "已保存100条（合成假声明）。", candidate: null, modelCalls: 1, proposalAttempts: 0 }; });
  for (let i = 0; i < dialogueLimits.turns; i++) assert.equal(await dialogue.send(`q${i}`, connection), true);
  assert.equal(await dialogue.send("too many", connection), false);
  assert.equal(calls, 6);
  assert.equal(dialogue.getSnapshot().pending, null);
  assert.equal(session.host.getSnapshot().records.length, 0);
  const unicode = harness(t, async () => ({ text: "复".repeat(7000), candidate: null, modelCalls: 1, proposalAttempts: 0 }));
  assert.equal(await unicode.dialogue.send("需".repeat(2000), connection), false);
  assert.equal(unicode.dialogue.getSnapshot().messages.length, 0);
});

test("reentrant send/apply during fill are blocked, reset or external edit cannot leave false filled state", async (t) => {
  for (const event of ["reset", "edit", "dispose"] as const) {
    const { session, dialogue } = harness(t);
    await dialogue.send("record", connection);
    const id = dialogue.getSnapshot().pending!.candidateId;
    let reentrantSend: Promise<boolean> | undefined;
    const unsubscribe = dialogue.subscribe(() => {
      if (dialogue.getSnapshot().phase !== "filled") return;
      assert.equal(dialogue.apply(id), false);
      reentrantSend = dialogue.send("nested", connection);
      if (event === "reset") dialogue.reset();
      if (event === "edit") dataModel(session).set("/draft/specimenCode", "manual");
      if (event === "dispose") dialogue.dispose();
    });
    dialogue.apply(id);
    unsubscribe();
    assert.equal(await reentrantSend, false);
    assert.equal(dialogue.getSnapshot().phase, "idle");
    assert.equal(dialogue.getSnapshot().pending, null);
    assert.equal(session.host.getSnapshot().records.length, 0);
  }
});
