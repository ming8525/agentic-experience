import assert from "node:assert/strict";
import test from "node:test";
import { createDefinitionDialogue, type DefinitionTurnRunner } from "../src/agent/definition-dialogue.js";
import { createRecordDialogue, type RecordTurnRunner } from "../src/agent/record-dialogue.js";
import { ArcGISResponsesError, isCredentialRejection } from "../src/agent/responses-protocol.js";
import { DialogueRunError } from "../src/agent/dialogue-safety.js";
import { createDemoSession } from "../src/ui-bridge.js";
import { specimenDefinition } from "./fixtures/definition-fixtures.js";

const settings = { baseURL: "https://synthetic.invalid/v1", model: "synthetic-model", token: "SYNTHETIC-fixed-token-not-real" };
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const text = { text: "synthetic clarification", candidate: null, modelCalls: 1, proposalAttempts: 0 };

for (const domain of ["definition", "record"] as const) {
  test(`${domain}: structured credential rejection resets both dialogues and cannot republish an obsolete error`, async (t) => {
    const session = createDemoSession(specimenDefinition());
    const response = deferred<never>();
    const definition = createDefinitionDialogue(domain === "definition" ? async () => response.promise : async () => text);
    const record = createRecordDialogue(session, domain === "record" ? async () => response.promise : async () => text);
    t.after(() => { definition.dispose(); record.dispose(); session.dispose(); });
    let rejected = 0;
    const connection = { ...settings, onCredentialRejected() { rejected++; definition.reset("connection reset"); record.reset("connection reset"); } };
    const sending = (domain === "definition" ? definition : record).send("request", connection);
    response.reject(new DialogueRunError("Safe fixed error", true));
    assert.equal(await sending, false);
    assert.equal(rejected, 1);
    for (const controller of [definition, record]) {
      assert.equal(controller.getSnapshot().pending, null);
      assert.equal(controller.getSnapshot().messages.length, 0);
      assert.equal(controller.getSnapshot().error, null);
      assert.equal(controller.getSnapshot().notice, "connection reset");
    }
    assert.equal(session.host.getSnapshot().records.length, 0);
  });

  test(`${domain}: cancelled/reset old 401 cannot revoke new auth or affect a newer run's finally`, async (t) => {
    const session = createDemoSession(specimenDefinition());
    const waits = [deferred<typeof text>(), deferred<typeof text>()];
    let calls = 0, rejected = 0;
    const runner = async () => waits[calls++].promise;
    const dialogue = domain === "definition" ? createDefinitionDialogue(runner) : createRecordDialogue(session, runner);
    t.after(() => { dialogue.dispose(); session.dispose(); });
    const connection = { ...settings, onCredentialRejected() { rejected++; } };
    const old = dialogue.send("old", connection);
    dialogue.reset("new connection");
    const next = dialogue.send("new", connection);
    waits[0].reject(new ArcGISResponsesError("authentication"));
    assert.equal(await old, false);
    assert.equal(rejected, 0);
    assert.equal(dialogue.getSnapshot().phase, "generating");
    waits[1].resolve(text);
    assert.equal(await next, true);
    assert.equal(dialogue.getSnapshot().messages[0].content, "new");
  });

  test(`${domain}: 403 and English error strings never revoke; connection and callback are fixed before await`, async (t) => {
    const session = createDemoSession(specimenDefinition());
    let rejection = 0, tokenAfterAwait = "", runs = 0;
    let failure: unknown = new ArcGISResponsesError("permission");
    const waiting = deferred<void>();
    const runner: DefinitionTurnRunner & RecordTurnRunner = async (config) => {
      runs++;
      await waiting.promise;
      tokenAfterAwait = await config.getArcGISToken();
      throw failure;
    };
    const dialogue = domain === "definition" ? createDefinitionDialogue(runner) : createRecordDialogue(session, runner);
    t.after(() => { dialogue.dispose(); session.dispose(); });
    const connection = { ...settings, onCredentialRejected() { rejection++; } };
    assert.equal(await dialogue.send("unavailable", null), false);
    assert.equal(runs, 0);
    const pending = dialogue.send("permission", connection);
    connection.token = "SYNTHETIC-replacement";
    connection.onCredentialRejected = () => { throw new Error("new callback must not be used"); };
    waiting.resolve();
    assert.equal(await pending, false);
    assert.equal(tokenAfterAwait, settings.token);
    assert.equal(rejection, 0);
    failure = new Error("401 invalid_token token_expired authentication_error");
    assert.equal(await dialogue.send("plain text cannot revoke", { ...settings, onCredentialRejected() { rejection++; } }), false);
    assert.equal(rejection, 0);
  });
}

test("rejection callback is captured with the token, not reread from mutable connection after await", async () => {
  const wait = deferred<never>();
  const dialogue = createDefinitionDialogue(async () => wait.promise);
  let original = 0, replacement = 0;
  const connection = { ...settings, onCredentialRejected() { original++; } };
  const sending = dialogue.send("current", connection);
  connection.onCredentialRejected = () => { replacement++; };
  wait.reject(new ArcGISResponsesError("authentication"));
  assert.equal(await sending, false);
  assert.equal(original, 1); assert.equal(replacement, 0);
  dialogue.dispose();
});

test("credential classification follows bounded real class causes, not forged codes/messages", () => {
  assert.equal(isCredentialRejection(new Error("SDK wrapper", { cause: new ArcGISResponsesError("authentication") })), true);
  assert.equal(isCredentialRejection(new ArcGISResponsesError("permission")), false);
  assert.equal(isCredentialRejection(Object.assign(new Error("authentication"), { code: "authentication" })), false);
  const cycle = new Error("cycle"); cycle.cause = cycle;
  assert.equal(isCredentialRejection(cycle), false);
  const getter = Object.defineProperty(new Error("hostile"), "cause", { get() { throw new Error("private"); } });
  assert.equal(isCredentialRejection(getter), false);
});
