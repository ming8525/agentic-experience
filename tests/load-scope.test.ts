import assert from "node:assert/strict";
import test from "node:test";

import { createCapabilityRegistry } from "@agentic-workspace/core/capability/registry.js";
import { ContractError, parseAppScope } from "@agentic-workspace/core/scope/load-scope.js";
import { FOOD_CAPABILITIES, FOOD_SCOPE, identityPathsOf } from "./support/example-scopes.js";
import { createFoodHost } from "@agentic-workspace/providers/food/food-service.js";
import { describeServiceContract } from "@agentic-workspace/runtime/agent/surface-prompt.js";
import rawFoodScope from "./support/food-ordering.scope.json";

/** A scope over the food capabilities, small enough to break one thing at a time. */
const MINIMAL = {
  id: "demo",
  version: "0.1.0",
  catalogId: "https://example.invalid/scopes/demo/catalog.json",
  componentNames: ["Text", "Button"],
  functionNames: ["formatString"],
  intent: "Show one thing.",
  methods: [{ capability: "searchRestaurants" }],
};

function broken(patch: Record<string, unknown>): unknown {
  return { ...MINIMAL, ...patch };
}

function refusal(value: unknown, registry = FOOD_CAPABILITIES): string {
  try {
    parseAppScope(value, registry);
  } catch (error) {
    assert.ok(error instanceof ContractError, `expected a ContractError, got ${String(error)}`);
    return error.message;
  }
  assert.fail("expected the scope to be refused");
}

test("the app's own scope is data, and loads", () => {
  const scope = parseAppScope(rawFoodScope, FOOD_CAPABILITIES);
  assert.equal(scope.id, "food-ordering");
  assert.deepEqual(scope.methods.map((method) => method.name), [
    "searchRestaurants",
    "getMenu",
    "createOrder",
  ]);
  assert.equal(scope.intent.startsWith("Help the user place one food delivery order"), true);
  // Resolved from the capability, not written in the scope file.
  assert.equal(scope.methods[1]!.seed!.path, "/draft/order");
  assert.deepEqual(identityPathsOf(scope), [
    "/result/restaurants/*/id",
    "/result/menu/restaurantId",
    "/result/menu/items/*/id",
    "/draft/order/restaurantId",
    "/draft/order/lines/*/itemId",
    "/result/order/restaurantId",
    "/result/order/lines/*/itemId",
  ]);
});

test("everything downstream reads the resolved scope, not a TypeScript copy of it", () => {
  assert.deepEqual(createFoodHost(FOOD_SCOPE.methods).methods, FOOD_SCOPE.methods);
  const contract = describeServiceContract(FOOD_SCOPE);
  assert.match(contract, /searchRestaurants\(query: string\)/);
  assert.match(contract, /\[write: only a user click may trigger it/);
  assert.match(contract, /cents; render with formatCurrency\(divide\(priceCents,100\)\)/);
  assert.match(contract, /action\.event\.name = "createOrder", and the context keys must be restaurantId, lines, note/);
});

test("a scope chooses capabilities and may re-word them, but cannot reshape one", () => {
  const scope = parseAppScope(broken({
    methods: [{
      capability: "searchRestaurants",
      description: "Find somewhere to eat.",
      // Everything below is the capability's to declare, and is ignored here.
      effect: "write",
      confirm: false,
      input: [{ name: "anything", type: "string", required: false }],
      output: { path: "/draft/elsewhere", kind: "object", fields: [{ name: "x", type: "string" }] },
    }],
  }), FOOD_CAPABILITIES);
  const method = scope.methods[0]!;
  assert.equal(method.description, "Find somewhere to eat.");
  assert.equal(method.effect, "read");
  assert.equal(method.output.path, "/result/restaurants");
  assert.deepEqual(method.input.map((param) => param.name), ["query"]);
  // Nor does the capability's own metadata leak into the method the prompt reads.
  assert.equal("provider" in method, false);
  assert.equal("requires" in method, false);
});

test("a capability nothing provides is refused, and the refusal lists what is on offer", () => {
  const message = refusal(broken({ methods: [{ capability: "reorderLastOrder" }] }));
  assert.match(message, /scope\.methods\[0\]\.capability is "reorderLastOrder", which nothing provides/);
  // The reader of this message will be a model repairing its own scope, so an
  // unknown name with no list is advice it cannot act on.
  assert.match(message, /Available: searchRestaurants, getMenu, createOrder/);
});

test("narrowing is the point: an unused capability is not in the scope at all", () => {
  const scope = parseAppScope(MINIMAL, FOOD_CAPABILITIES);
  assert.deepEqual(scope.methods.map((method) => method.name), ["searchRestaurants"]);
  // The Host is built over the scope, not over the registry, so a capability
  // the scope left out is not reachable by a generated surface either.
  const host = createFoodHost(scope.methods);
  const result = host.invoke("demo", {
    method: "createOrder",
    args: { restaurantId: "r-shuwei", lines: [] },
    origin: "user-action",
    nonce: "n-1",
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.code, "unknown_method");
});

test("a component or function the catalog does not have is refused here, not at render", () => {
  assert.match(
    refusal(broken({ componentNames: ["Text", "Carousel"] })),
    /scope\.componentNames names what the catalog does not have: Carousel/,
  );
  assert.match(
    refusal(broken({ functionNames: ["formatString", "formatMoney"] })),
    /scope\.functionNames names what the catalog does not have: formatMoney/,
  );
  // `divide` is a real catalog function and must keep loading: the prompt tells
  // the model to render money with it.
  assert.deepEqual(parseAppScope(broken({ functionNames: ["divide"] }), FOOD_CAPABILITIES).functionNames, ["divide"]);
});

test("a scope reusing the basic catalog's id is refused, so a surface has to opt in", () => {
  assert.match(
    refusal(broken({ catalogId: "https://a2ui.org/specification/v0_9/basic_catalog.json" })),
    /scope\.catalogId is the basic catalog's own id/,
  );
});

test("a malformed scope is refused with the path to the value at fault", () => {
  assert.match(
    refusal(broken({ methods: [{ capability: "getMenu" }, { capability: "getMenu" }] })),
    /scope\.methods names "getMenu" twice/,
  );
  assert.match(refusal(broken({ methods: [{}] })), /scope\.methods\[0\]\.capability is not a non-empty string/);
  assert.match(refusal(broken({ intent: "" })), /scope\.intent is not a non-empty string/);
  assert.match(refusal(broken({ methods: [] })), /scope\.methods is empty/);
  assert.match(refusal("a scope"), /scope is not an object/);
});

test("the same scope over a different registry is a different app", () => {
  // What a scope means depends on the registry, which is why it is a required
  // argument. Here the capability name resolves to something else entirely.
  const registry = createCapabilityRegistry([{
    provider: "other-provider",
    capabilities: [{
      name: "searchRestaurants",
      description: "Search a different thing altogether.",
      effect: "read",
      confirm: false,
      idempotent: true,
      input: [{ name: "near", type: "string", required: true }],
      output: { path: "/result/elsewhere", kind: "object[]", fields: [{ name: "name", type: "string" }] },
    }],
  }]);
  const scope = parseAppScope(MINIMAL, registry);
  assert.equal(scope.methods[0]!.output.path, "/result/elsewhere");
  assert.deepEqual(scope.methods[0]!.input.map((param) => param.name), ["near"]);
});
