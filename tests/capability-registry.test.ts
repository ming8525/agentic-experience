import assert from "node:assert/strict";
import test from "node:test";

import { ContractError } from "@agentic-workspace/core/capability/read-contract.js";
import { createCapabilityRegistry } from "@agentic-workspace/core/capability/registry.js";
import rawFoodCapabilities from "@agentic-workspace/providers/food/food-capabilities.json";

/** One valid declaration, small enough that each test can break one thing. */
const PROVIDER = {
  provider: "demo-provider",
  capabilities: [
    {
      name: "readThing",
      description: "Read the thing.",
      effect: "read",
      confirm: false,
      idempotent: true,
      input: [{ name: "thingId", type: "string", required: true }],
      output: {
        path: "/result/thing",
        kind: "object",
        fields: [
          { name: "id", type: "string", identity: true },
          { name: "label", type: "string" },
        ],
      },
    },
  ],
};

function declaring(patch: Record<string, unknown>, capability: Record<string, unknown> = {}): unknown {
  return {
    ...PROVIDER,
    ...patch,
    capabilities: patch["capabilities"] ?? [{ ...PROVIDER.capabilities[0], ...capability }],
  };
}

function refusal(...declarations: readonly unknown[]): string {
  try {
    createCapabilityRegistry(declarations);
  } catch (error) {
    assert.ok(error instanceof ContractError, `expected a ContractError, got ${String(error)}`);
    return error.message;
  }
  assert.fail("expected the declaration to be refused");
}

test("the food provider's declarations load, and carry who implements them", () => {
  const registry = createCapabilityRegistry([rawFoodCapabilities]);
  assert.deepEqual(registry.names, ["searchRestaurants", "getMenu", "createOrder"]);
  const createOrder = registry.get("createOrder")!;
  assert.equal(createOrder.provider, "food-ordering-host");
  assert.equal(createOrder.effect, "write");
  assert.equal(createOrder.confirm, true);
  assert.equal(registry.get("getMenu")!.seed!.path, "/draft/order");
  // Nothing in this build is conditional yet; the field exists so a provider
  // whose capability depends on mounted state can say so.
  assert.deepEqual(createOrder.requires, []);
  assert.equal(registry.get("reorderLastOrder"), undefined);
});

test("a write that does not require confirmation is refused", () => {
  // The Host gates on `confirm`, not on `effect`, so this declaration would
  // let the agent place an order with no user action at all.
  assert.match(
    refusal(declaring({}, { effect: "write", confirm: false })),
    /demo-provider\.capabilities\[0\] is a write and declares confirm: false/,
  );
  const registry = createCapabilityRegistry([declaring({}, { effect: "write", confirm: true })]);
  assert.equal(registry.get("readThing")!.effect, "write");
});

test("output belongs to /result and a seed to /draft", () => {
  assert.match(
    refusal(declaring({}, { output: { ...PROVIDER.capabilities[0]!.output, path: "/draft/thing" } })),
    /capabilities\[0\]\.output\.path is "\/draft\/thing", outside \/result/,
  );
  assert.match(
    refusal(declaring({}, { seed: { ...PROVIDER.capabilities[0]!.output, path: "/result/thing" } })),
    /capabilities\[0\]\.seed\.path is "\/result\/thing", outside \/draft/,
  );
  assert.match(
    refusal(declaring({}, { output: { ...PROVIDER.capabilities[0]!.output, path: "result/thing" } })),
    /is not a JSON Pointer/,
  );
});

test("a capability name has to survive the round trip through an action name", () => {
  assert.match(
    refusal(declaring({}, { name: "read thing" })),
    /is "read thing", which is not usable as an action name/,
  );
});

test("two providers claiming one name is refused rather than resolved", () => {
  // A method name is also an action name, so picking a winner here would
  // decide at load time what the user thinks they are clicking.
  assert.match(
    refusal(PROVIDER, declaring({ provider: "other-provider" })),
    /capability "readThing" is declared by both demo-provider and other-provider/,
  );
  assert.match(
    refusal(declaring({ capabilities: [PROVIDER.capabilities[0], PROVIDER.capabilities[0]] })),
    /demo-provider\.capabilities names "readThing" twice/,
  );
});

test("a malformed declaration is refused with the path to the value at fault", () => {
  assert.match(
    refusal(declaring({}, {
      output: { path: "/result/thing", kind: "object", fields: [{ name: "label", type: "text" }] },
    })),
    /capabilities\[0\]\.output\.fields\[0\]\.type is not one of string, number, boolean, object\[\]/,
  );
  assert.match(
    refusal(declaring({}, {
      output: { path: "/result/thing", kind: "object", fields: [{ name: "rows", type: "object[]" }] },
    })),
    /capabilities\[0\]\.output\.fields\[0\]\.fields is not an array/,
  );
  assert.match(
    refusal(declaring({}, {
      output: { path: "/result/thing", kind: "object", fields: [{ name: "label", type: "string", fields: [] }] },
    })),
    /is set, but label is string, not object\[\]/,
  );
  assert.match(refusal(declaring({}, { input: [{ name: "thingId", type: "string" }] })), /\.required is not a boolean/);
  assert.match(refusal(declaring({}, { requires: ["view", "view"] })), /\.requires names "view" twice/);
  assert.match(refusal(declaring({ capabilities: [] })), /demo-provider\.capabilities is empty/);
  assert.match(refusal("a provider"), /provider declaration is not an object/);
  assert.match(refusal(), /the capability registry is empty/);
});

test("a field the reader never checked is not carried through", () => {
  const registry = createCapabilityRegistry([declaring({}, { tool: "mcp://somewhere" })]);
  assert.equal("tool" in registry.get("readThing")!, false);
});

test("a capability with no parameters is allowed", () => {
  // reorderLastOrder() is the task-shaped case AGENTS.md argues for, and it
  // takes nothing.
  const registry = createCapabilityRegistry([declaring({}, { input: [] })]);
  assert.deepEqual(registry.get("readThing")!.input, []);
});
