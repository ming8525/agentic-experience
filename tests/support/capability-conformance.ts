/**
 * What is true of *any* capability provider.
 *
 * The abstraction is the claim that a provider is defined by implementing the
 * work and owning the revalidation — not by being a backend, and not by being
 * a map. A claim like that is easy to make and easy to quietly break: write
 * two providers, notice the shared bit, and call it an interface when it is
 * really the intersection of those two.
 *
 * So the rules live here instead, stated once against the interface and run
 * over every provider there is. Nothing below mentions restaurants, pins or
 * badges. A new provider either passes this or is not a provider.
 *
 * The two rules worth the trouble are the last two: a provider writes only
 * where it declared, and what reaches the model is smaller than what reached
 * the screen. Everything before them is the gate, which is shared code and so
 * is really being checked for *being* shared.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { assertHostAuthored } from "../../src/a2ui/regions.js";
import type { MethodSpec } from "../../src/capability/contract.js";
import type { Host, InvokeResult } from "../../src/capability/host.js";
import { createCapabilityRegistry, type CapabilityRegistry } from "../../src/capability/registry.js";
import { parseAppScope } from "../../src/scope/load-scope.js";
import type { AppScope } from "../../src/scope/contract.js";

export interface Call {
  readonly method: string;
  readonly args: Record<string, unknown>;
}

export interface ProviderCase {
  /** Appears in every test name, so a failure says which provider broke. */
  readonly name: string;
  /** Raw provider declarations, exactly as they are shipped. */
  readonly declarations: readonly unknown[];
  readonly createHost: (methods: readonly MethodSpec[]) => Host;
  /** A read that succeeds on a fresh host, with no setup. */
  readonly read: Call;
  /** A write, and whatever has to happen first for it to be servable. */
  readonly write: { readonly call: Call; readonly prepare?: (host: Host) => void };
  /**
   * A capability that is refused on a fresh host, with the only legitimate way
   * to make it servable. Omit when the provider has nothing conditional.
   */
  readonly conditional?: { readonly call: Call; readonly satisfy: (host: Host) => void };
}

const SURFACE = "conformance";

/**
 * A scope over everything the provider offers.
 *
 * Synthesised rather than taken from the app, because this is also the general
 * claim that a scope can be carved out of any registry without the loader
 * knowing what the capabilities do.
 */
function scopeOver(registry: CapabilityRegistry, id: string): AppScope {
  return parseAppScope({
    id,
    version: "0.0.0",
    catalogId: `https://agentic-workspace.invalid/conformance/${id}.json`,
    componentNames: ["Text", "Column"],
    functionNames: ["formatString"],
    intent: "Conformance only.",
    methods: registry.names.map((capability) => ({ capability })),
  }, registry);
}

function ok(result: InvokeResult, what: string): Extract<InvokeResult, { ok: true }> {
  assert.ok(result.ok, `${what} failed: ${result.ok ? "" : `${result.code} — ${result.message}`}`);
  return result;
}

function declaredPaths(method: MethodSpec): string[] {
  return [method.output.path, ...(method.seed ? [method.seed.path] : [])];
}

function wroteValues(result: Extract<InvokeResult, { ok: true }>): unknown[] {
  return result.messages.map((message) =>
    ("updateDataModel" in message ? message.updateDataModel.value : undefined));
}

function sizeOf(value: unknown): number {
  return JSON.stringify(value ?? null).length;
}

/**
 * The two rules that are not the shared gate, exported so they can be aimed at
 * a deliberately wrong provider. A conformance suite nothing can fail is worse
 * than none — it reads as coverage and is a tautology.
 */
export function assertWritesOnlyWhereDeclared(
  method: MethodSpec,
  result: Extract<InvokeResult, { ok: true }>,
): void {
  // Region first — /result is read-only and /draft is the editable one — then
  // the stricter claim: exactly the declared paths, nothing beside.
  assertHostAuthored(result.messages);
  const allowed = declaredPaths(method);
  const written = result.messages.map((message) =>
    ("updateDataModel" in message ? message.updateDataModel.path : undefined));
  for (const path of written) {
    assert.ok(
      path !== undefined && allowed.includes(path),
      `${method.name} wrote ${String(path)}, which it never declared (${allowed.join(", ")})`,
    );
  }
  assert.ok(written.length > 0, `${method.name} wrote nothing, so no surface could report it`);
}

export function assertBoundedSummary(
  method: MethodSpec,
  result: Extract<InvokeResult, { ok: true }>,
): void {
  const screen = wroteValues(result);
  // The point of agentSummary: full data to the screen, a bounded projection
  // to the model. Equality would mean the summary is the payload, which is the
  // failure this is here to catch.
  assert.notDeepEqual(result.agentSummary, screen.length === 1 ? screen[0] : screen);
  assert.ok(
    sizeOf(result.agentSummary) < sizeOf(screen),
    `${method.name}: the summary (${sizeOf(result.agentSummary)}) is not smaller than the data (${sizeOf(screen)})`,
  );
}

export function runProviderConformance(provider: ProviderCase): void {
  const registry = createCapabilityRegistry(provider.declarations);
  const scope = scopeOver(registry, provider.name);
  const methodNamed = (name: string) => {
    const method = scope.methods.find((entry) => entry.name === name);
    assert.ok(method, `${provider.name} declares no ${name}`);
    return method;
  };
  const fresh = () => provider.createHost(scope.methods);
  const where = (rule: string) => `${provider.name}: ${rule}`;

  test(where("every capability it declares can be chosen into a scope"), () => {
    assert.deepEqual(scope.methods.map((method) => method.name), [...registry.names]);
    // Choosing one is as valid as choosing all; narrowing is the scope's job.
    for (const name of registry.names) {
      const narrowed = provider.createHost([methodNamed(name)]);
      assert.deepEqual(narrowed.methods.map((method) => method.name), [name]);
    }
  });

  test(where("a capability outside the app's scope is unreachable, not merely undrawn"), () => {
    // A generated surface can emit any action name it likes, so narrowing has
    // to be enforced at invoke and not only in the prompt.
    const only = provider.createHost([methodNamed(provider.read.method)]);
    const strangers = registry.names.filter((name) => name !== provider.read.method);
    for (const name of strangers) {
      const refused = only.invoke(SURFACE, { method: name, args: {}, origin: "user-action", nonce: "n-0" });
      assert.equal(refused.ok, false, `${name} ran outside the scope`);
      assert.equal(refused.ok === false && refused.code, "unknown_method");
    }
  });

  test(where("an undeclared method and an unexpected argument are both refused"), () => {
    const host = fresh();
    const invented = host.invoke(SURFACE, { method: "doSomethingElse", args: {}, origin: "agent" });
    assert.equal(invented.ok === false && invented.code, "unknown_method");

    const surplus = host.invoke(SURFACE, {
      method: provider.read.method,
      args: { ...provider.read.args, somethingNobodyDeclared: "x" },
      origin: "agent",
    });
    assert.equal(surplus.ok === false && surplus.code, "invalid_args");
    assert.match(surplus.ok === false ? surplus.message : "", /unexpected argument/);
  });

  test(where("a write needs a user action and a nonce, and a repeat replays"), () => {
    const host = fresh();
    provider.write.prepare?.(host);
    const method = methodNamed(provider.write.call.method);
    assert.equal(method.effect, "write");
    assert.equal(method.confirm, true, "a write that does not require confirmation should not have loaded");

    const unconfirmed = host.invoke(SURFACE, { ...provider.write.call, origin: "agent", nonce: "n-1" });
    assert.equal(unconfirmed.ok === false && unconfirmed.code, "confirmation_required");

    const nonceless = host.invoke(SURFACE, { ...provider.write.call, origin: "user-action" });
    assert.equal(nonceless.ok === false && nonceless.code, "invalid_args");

    const first = ok(host.invoke(SURFACE, { ...provider.write.call, origin: "user-action", nonce: "n-2" }), "the write");
    const again = host.invoke(SURFACE, { ...provider.write.call, origin: "user-action", nonce: "n-2" });
    if (method.idempotent) {
      const replay = ok(again, "the replay");
      assert.equal(replay.replayed, true);
      assert.deepEqual(replay.messages, first.messages);
    }
  });

  test(where("a provider writes only where its declaration said it would"), () => {
    const host = fresh();
    const calls: Call[] = [provider.read];
    provider.write.prepare?.(host);
    calls.push(provider.write.call);
    if (provider.conditional) {
      provider.conditional.satisfy(host);
      calls.push(provider.conditional.call);
    }

    let nonce = 0;
    for (const call of calls) {
      nonce += 1;
      const result = ok(
        host.invoke(SURFACE, { ...call, origin: "user-action", nonce: `n-${nonce}` }),
        call.method,
      );
      assertWritesOnlyWhereDeclared(methodNamed(call.method), result);
    }
  });

  test(where("what reaches the model is smaller than what reached the screen"), () => {
    const host = fresh();
    provider.write.prepare?.(host);
    for (const [index, call] of [provider.read, provider.write.call].entries()) {
      const result = ok(
        host.invoke(SURFACE, { ...call, origin: "user-action", nonce: `s-${index}` }),
        call.method,
      );
      assertBoundedSummary(methodNamed(call.method), result);
    }
  });

  if (!provider.conditional) return;

  test(where("a declared precondition is refused until something legitimate satisfies it"), () => {
    const host = fresh();
    const call = provider.conditional!.call;
    const requires = registry.get(call.method)?.requires ?? [];
    assert.ok(requires.length > 0, `${call.method} is used as the conditional case but declares no requires`);

    const early = host.invoke(SURFACE, { ...call, origin: "user-action", nonce: "p-1" });
    assert.equal(early.ok, false, `${call.method} ran before ${requires.join(" and ")}`);
    // Not unknown and not an argument complaint: the call is well formed and
    // the session is not ready.
    assert.equal(early.ok === false && early.code, "precondition_failed");
    assert.match(early.ok === false ? early.message : "", new RegExp(requires[0]!));

    provider.conditional!.satisfy(host);
    ok(host.invoke(SURFACE, { ...call, origin: "user-action", nonce: "p-2" }), call.method);
  });
}
