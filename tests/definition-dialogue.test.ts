import assert from "node:assert/strict";
import test from "node:test";
import { fixtures } from "../fixtures/scenarios.js";
import { createDefinitionDialogue, dialogueLimits, type DefinitionTurnRunner } from "../src/agent/definition-dialogue.js";
import type { DefinitionTurnInput, DefinitionTurnResult } from "../src/agent/definition-agent.js";
import { createDemoSession } from "../src/ui-bridge.js";

const connection = { baseURL: "https://model.example.test/api", model: "fixture-model", token: "synthetic-token-not-real-42" };
function result(input: DefinitionTurnInput): DefinitionTurnResult {
  const candidate = structuredClone(fixtures[1].definition);
  candidate.id = input.identity.id;
  candidate.version = input.identity.version;
  const surface = candidate.uiMessages[0];
  assert.ok("createSurface" in surface);
  surface.createSurface.catalogId = `workspace/${candidate.id}/${candidate.version}`;
  return { text: "候选已提交，请审阅。", candidate, modelCalls: 2, proposalAttempts: 1 };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("dialogue stores a frozen candidate, not a running Host; exact confirmation is one-shot", async () => {
  let input!: DefinitionTurnInput;
  let returned!: DefinitionTurnResult;
  const dialogue = createDefinitionDialogue(async (config, value) => {
    assert.equal(await config.getArcGISToken(), connection.token);
    input = value;
    returned = result(value);
    return returned;
  });
  assert.equal(await dialogue.send("记录访谈要点", connection), true);
  const state = dialogue.getSnapshot();
  assert.equal(state.phase, "review");
  assert.equal(state.messages.length, 2);
  assert.equal(Object.isFrozen(state.pending!.definition), true);
  assert.equal(JSON.stringify(state).includes(connection.token), false);
  assert.equal("host" in state.pending!, false);
  assert.equal("instanceId" in input, false);
  returned.candidate!.id = "mutated";
  assert.equal(state.pending!.definition.id, input.identity.id);
  let activations = 0;
  assert.equal(dialogue.activate("old-id", () => { activations++; return true; }), false);
  assert.equal(dialogue.activate(state.pending!.candidateId, () => false), false);
  assert.equal(dialogue.getSnapshot().pending, state.pending);
  assert.equal(dialogue.activate(state.pending!.candidateId, () => { activations++; return true; }), true);
  assert.equal(dialogue.activate(state.pending!.candidateId, () => { activations++; return true; }), false);
  assert.equal(activations, 1);
  assert.equal(dialogue.getSnapshot().pending, null);
  dialogue.dispose();
});

for (const transition of ["reset", "dispose"] as const) {
  for (const outcome of ["success", "cancel", "throw"] as const) {
    test(`${transition} during activation wins over stale ${outcome}; nested send/activate stay blocked`, async () => {
      const inputs: DefinitionTurnInput[] = [];
      const dialogue = createDefinitionDialogue(async (_config, input) => { inputs.push(input); return result(input); });
      await dialogue.send("candidate", connection);
      const candidate = dialogue.getSnapshot().pending!;
      let reentrantSend: Promise<boolean> | undefined;
      let invalidated!: ReturnType<typeof dialogue.getSnapshot>;
      assert.equal(dialogue.activate(candidate.candidateId, () => {
        assert.equal(dialogue.activate(candidate.candidateId, () => { throw new Error("nested activation"); }), false);
        if (transition === "reset") dialogue.reset("authorization expired"); else dialogue.dispose();
        invalidated = dialogue.getSnapshot();
        assert.equal(invalidated.pending, null);
        reentrantSend = dialogue.send("nested", connection);
        if (outcome === "throw") throw new Error("stale failure");
        return outcome === "success";
      }), false);
      assert.equal(await reentrantSend, false);
      assert.equal(dialogue.getSnapshot(), invalidated, "stale activation must not publish over reset/disposal");
      assert.equal(dialogue.activate(candidate.candidateId, () => { throw new Error("revoked candidate"); }), false);
      if (transition === "reset") {
        assert.equal(dialogue.getSnapshot().notice, "authorization expired");
        assert.equal(await dialogue.send("fresh", connection), true, "activation guard must be released after reset");
        assert.notEqual(inputs[1].identity.id, inputs[0].identity.id);
        assert.equal(inputs[1].identity.version, "1");
        assert.equal(inputs[1].reference, undefined);
        assert.equal(inputs[1].messages.length, 1);
      }
      dialogue.dispose();
    });
  }
}

test("new turn revokes old candidate and supplies only completed conversation plus definition reference", async () => {
  const inputs: DefinitionTurnInput[] = [];
  const second = deferred<DefinitionTurnResult>();
  const dialogue = createDefinitionDialogue(async (_config, input) => {
    inputs.push(input);
    return inputs.length === 1 ? result(input) : second.promise;
  });
  await dialogue.send("需要访谈记录", connection);
  const first = dialogue.getSnapshot().pending!;
  const running = dialogue.send("增加一个字段", connection);
  assert.equal(dialogue.getSnapshot().pending, null);
  assert.equal(dialogue.activate(first.candidateId, () => { throw new Error("must not activate"); }), false);
  assert.equal(inputs[1].identity.id, inputs[0].identity.id);
  assert.equal(inputs[1].identity.version, "2");
  assert.equal(inputs[1].messages.length, 3);
  assert.equal(inputs[1].reference, first.definition);
  assert.deepEqual(Object.keys(inputs[1]).sort(), ["identity", "messages", "reference"]);
  second.resolve(result(inputs[1]));
  assert.equal(await running, true);
  assert.equal(dialogue.getSnapshot().pending!.definition.version, "2");
  dialogue.dispose();
});

for (const finish of ["success", "error"] as const) {
  test(`cancelled late ${finish} cannot affect a new active turn`, async () => {
    const runs: { input: DefinitionTurnInput; signal: AbortSignal; wait: ReturnType<typeof deferred<DefinitionTurnResult>> }[] = [];
    const dialogue = createDefinitionDialogue(async (_config, input, options) => {
      const run = { input, signal: options.signal, wait: deferred<DefinitionTurnResult>() };
      runs.push(run);
      return run.wait.promise;
    });
    const first = dialogue.send("first", connection);
    dialogue.cancel();
    assert.equal(runs[0].signal.aborted, true);
    const next = dialogue.send("second", connection);
    if (finish === "success") runs[0].wait.resolve(result(runs[0].input));
    else runs[0].wait.reject(new Error(connection.token));
    assert.equal(await first, false);
    assert.equal(dialogue.getSnapshot().phase, "generating");
    assert.equal(dialogue.getSnapshot().error, null);
    assert.equal(dialogue.getSnapshot().messages.length, 0);
    runs[1].wait.resolve(result(runs[1].input));
    assert.equal(await next, true);
    assert.equal(dialogue.getSnapshot().pending!.definition.version, "2");
    dialogue.dispose();
  });
}

test("reset invalidates current work and starts a fresh identity without touching an active session", async () => {
  const active = createDemoSession(fixtures[0].definition);
  const before = active.getSnapshot();
  const wait = deferred<DefinitionTurnResult>();
  let input!: DefinitionTurnInput;
  const dialogue = createDefinitionDialogue(async (_config, value) => { input = value; return wait.promise; });
  const pending = dialogue.send("new requirements", connection);
  dialogue.reset("连接已变更。");
  wait.resolve(result(input));
  assert.equal(await pending, false);
  assert.equal(dialogue.getSnapshot().notice, "连接已变更。");
  assert.equal(dialogue.getSnapshot().pending, null);
  assert.deepEqual(active.getSnapshot(), before);
  dialogue.dispose();
  active.dispose();
});

test("clarification-only text is not a candidate, including a false success claim", async () => {
  const dialogue = createDefinitionDialogue(async () => ({ text: "已保存 100 条记录。", candidate: null, modelCalls: 1, proposalAttempts: 0 }));
  assert.equal(await dialogue.send("What fields?", connection), true);
  assert.equal(dialogue.getSnapshot().pending, null);
  assert.equal(dialogue.getSnapshot().phase, "idle");
  assert.match(dialogue.getSnapshot().notice, /未产生/);
  dialogue.dispose();
});

for (const failure of ["wrong identity", "malformed candidate", "empty text", "oversized text", "credential text", "credential definition", "exception"] as const) {
  test(`failed generation does not publish: ${failure}`, async () => {
    const dialogue = createDefinitionDialogue(async (_config, input) => {
      const value = result(input);
      if (failure === "wrong identity") value.candidate!.id = "forged";
      if (failure === "malformed candidate") value.candidate!.componentRefs = [];
      if (failure === "empty text") value.text = " ";
      if (failure === "oversized text") value.text = "a".repeat(dialogueLimits.assistantCharacters + 1);
      if (failure === "credential text") value.text = connection.token;
      if (failure === "credential definition") {
        const update = value.candidate!.uiMessages[1];
        assert.ok("updateComponents" in update);
        update.updateComponents.components[1] = { id: "unsafe", component: "Text", text: connection.token };
      }
      if (failure === "exception") throw new Error(`service body ${connection.token}`);
      return value;
    });
    assert.equal(await dialogue.send("requirement", connection), false);
    assert.equal(dialogue.getSnapshot().phase, "error");
    assert.equal(dialogue.getSnapshot().pending, null);
    assert.equal(dialogue.getSnapshot().messages.length, 0);
    assert.equal(JSON.stringify(dialogue.getSnapshot()).includes(connection.token), false);
    dialogue.dispose();
  });
}

test("credential-bearing requirements and invalid config never call runner or enter transcript", async () => {
  let calls = 0;
  const runner: DefinitionTurnRunner = async (_config, input) => { calls++; return result(input); };
  const dialogue = createDefinitionDialogue(runner);
  for (const token of [connection.token, 'synthetic-"quoted\\token']) {
    assert.equal(await dialogue.send(`please save ${token}`, { ...connection, token }), false);
  }
  assert.equal(await dialogue.send("requirement", { ...connection, baseURL: `https://${connection.token}.test` }), false);
  for (const token of ["", ` ${connection.token}`, `${connection.token} `, `${connection.token}\t`, `\t${connection.token}`, `${connection.token}\r\n`]) {
    assert.equal(await dialogue.send("requirement", { ...connection, token }), false);
  }
  assert.equal(await dialogue.send(" ", connection), false);
  assert.equal(await dialogue.send("x".repeat(dialogueLimits.userCharacters + 1), connection), false);
  assert.equal(calls, 0);
  assert.equal(dialogue.getSnapshot().messages.length, 0);
  dialogue.dispose();
});

test("turn limit is explicit, no silent history truncation; reset renews budget and identity", async () => {
  const inputs: DefinitionTurnInput[] = [];
  const dialogue = createDefinitionDialogue(async (_config, input) => {
    inputs.push(input);
    return { text: "需要更多信息。", candidate: null, modelCalls: 1, proposalAttempts: 0 };
  });
  for (let i = 0; i < dialogueLimits.turns; i++) assert.equal(await dialogue.send(`question ${i}`, connection), true);
  assert.equal(await dialogue.send("too many", connection), false);
  assert.equal(inputs.length, dialogueLimits.turns);
  assert.equal(dialogue.getSnapshot().messages.length, dialogueLimits.turns * 2);
  dialogue.reset();
  assert.equal(await dialogue.send("fresh", connection), true);
  assert.notEqual(inputs.at(-1)!.identity.id, inputs[0].identity.id);
  assert.equal(inputs.at(-1)!.identity.version, "1");
  dialogue.dispose();
});

test("credential keys, including escaped token characters, reject the entire result", async () => {
  const token = 'synthetic-"quoted\\key';
  const dialogue = createDefinitionDialogue(async (_config, input) => ({ ...result(input), metadata: { [token]: "echo" } }));
  assert.equal(await dialogue.send("requirement", { ...connection, token }), false);
  assert.match(dialogue.getSnapshot().error!, /凭据回显/);
  assert.equal(dialogue.getSnapshot().pending, null);
  assert.equal(dialogue.getSnapshot().messages.length, 0);
  dialogue.dispose();
});

test("UTF-8 transcript budget rejects a completed turn without silently truncating it", async () => {
  const dialogue = createDefinitionDialogue(async () => ({ text: "复".repeat(7000), candidate: null, modelCalls: 1, proposalAttempts: 0 }));
  assert.equal(await dialogue.send("需".repeat(2000), connection), false);
  assert.match(dialogue.getSnapshot().error!, /大小上限/);
  assert.equal(dialogue.getSnapshot().messages.length, 0);
  assert.equal(dialogue.getSnapshot().pending, null);
  dialogue.dispose();
});

test("activation error retains frozen candidate, disposal suppresses pending results and listeners", async () => {
  const dialogue = createDefinitionDialogue(async (_config, input) => result(input));
  let notifications = 0;
  dialogue.subscribe(() => { notifications++; });
  await dialogue.send("requirement", connection);
  const candidate = dialogue.getSnapshot().pending!;
  assert.equal(dialogue.activate(candidate.candidateId, () => { throw new Error("bootstrap failed"); }), false);
  assert.equal(dialogue.getSnapshot().pending, candidate);
  const count = notifications;
  dialogue.dispose();
  dialogue.reset();
  assert.equal(await dialogue.send("after close", connection), false);
  assert.equal(notifications, count);
  assert.equal(dialogue.getSnapshot().pending, null);
});
