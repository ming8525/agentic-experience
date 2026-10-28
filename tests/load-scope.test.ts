import assert from "node:assert/strict";
import test from "node:test";

import { parseAppScope, ScopeError } from "../src/scope/load-scope.js";
import { FOOD_SCOPE, identityPathsOf } from "../src/scope/food-scope.js";
import { createFoodHost } from "../src/service/food-service.js";
import { describeServiceContract } from "../src/agent/surface-prompt.js";
import rawFoodScope from "../src/scope/food-ordering.scope.json";

/** A valid scope, small enough that each test can break exactly one thing. */
const MINIMAL = {
  id: "demo",
  version: "0.1.0",
  catalogId: "https://example.invalid/scopes/demo/catalog.json",
  componentNames: ["Text", "Button"],
  functionNames: ["formatString"],
  intent: "Show one thing.",
  methods: [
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

/** `MINIMAL` with one value replaced, including inside `methods[0]`. */
function broken(patch: Record<string, unknown>, method: Record<string, unknown> = {}): unknown {
  return {
    ...MINIMAL,
    ...patch,
    methods: patch["methods"] ?? [{ ...MINIMAL.methods[0], ...method }],
  };
}

function refusal(value: unknown): string {
  try {
    parseAppScope(value);
  } catch (error) {
    assert.ok(error instanceof ScopeError, `expected a ScopeError, got ${String(error)}`);
    return error.message;
  }
  assert.fail("expected the scope to be refused");
}

test("the app's own scope is data, and loads", () => {
  const scope = parseAppScope(rawFoodScope);
  assert.equal(scope.id, "food-ordering");
  assert.deepEqual(scope.methods.map((method) => method.name), [
    "searchRestaurants",
    "getMenu",
    "createOrder",
  ]);
  // The three things the handoff flagged as possibly not expressible as data.
  assert.equal(scope.intent.startsWith("Help the user place one food delivery order"), true);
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

test("everything downstream reads the loaded scope, not a TypeScript copy of it", () => {
  // The Host's method table and the prompt's contract both come from the JSON
  // now; if the loader dropped a field, one of these would show it.
  assert.deepEqual(createFoodHost().methods, FOOD_SCOPE.methods);
  const contract = describeServiceContract(FOOD_SCOPE);
  assert.match(contract, /searchRestaurants\(query: string\)/);
  assert.match(contract, /\[write: only a user click may trigger it/);
  assert.match(contract, /cents; render with formatCurrency\(divide\(priceCents,100\)\)/);
  assert.match(contract, /action\.event\.name = "createOrder", and the context keys must be restaurantId, lines, note/);
});

test("a field the loader never checked is not carried through", () => {
  const scope = parseAppScope(broken({}, { tool: "mcp://somewhere", effect: "read" }));
  assert.equal("tool" in scope.methods[0]!, false);
});

test("a write that does not require confirmation is refused", () => {
  // The Host gates on `confirm`, so this scope would let the agent place an
  // order with no user action at all.
  assert.match(
    refusal(broken({}, { effect: "write", confirm: false })),
    /methods\[0\] is a write and declares confirm: false/,
  );
  const ok = parseAppScope(broken({}, { effect: "write", confirm: true }));
  assert.equal(ok.methods[0]!.effect, "write");
});

test("output belongs to /result and a seed to /draft", () => {
  assert.match(
    refusal(broken({}, { output: { ...MINIMAL.methods[0]!.output, path: "/draft/thing" } })),
    /methods\[0\]\.output\.path is "\/draft\/thing", outside \/result/,
  );
  assert.match(
    refusal(broken({}, { seed: { ...MINIMAL.methods[0]!.output, path: "/result/thing" } })),
    /methods\[0\]\.seed\.path is "\/result\/thing", outside \/draft/,
  );
  assert.match(
    refusal(broken({}, { output: { ...MINIMAL.methods[0]!.output, path: "result/thing" } })),
    /is not a JSON Pointer/,
  );
});

test("a component or function the catalog does not have is refused here, not at render", () => {
  assert.match(
    refusal(broken({ componentNames: ["Text", "Carousel"] })),
    /componentNames names what the catalog does not have: Carousel/,
  );
  assert.match(
    refusal(broken({ functionNames: ["formatString", "formatMoney"] })),
    /functionNames names what the catalog does not have: formatMoney/,
  );
  // `divide` is a real catalog function and must keep loading: the prompt tells
  // the model to render money with it.
  assert.deepEqual(
    parseAppScope(broken({ functionNames: ["divide"] })).functionNames,
    ["divide"],
  );
});

test("a scope reusing the basic catalog's id is refused, so a surface has to opt in", () => {
  assert.match(
    refusal(broken({ catalogId: "https://a2ui.org/specification/v0_9/basic_catalog.json" })),
    /catalogId is the basic catalog's own id/,
  );
});

test("a method name has to survive the round trip through an action name", () => {
  assert.match(refusal(broken({}, { name: "read thing" })), /is "read thing", which is not usable as an action name/);
  assert.match(
    refusal(broken({ methods: [MINIMAL.methods[0], { ...MINIMAL.methods[0], description: "again" }] })),
    /methods names "readThing" twice/,
  );
});

test("a malformed shape is refused with the path to the value at fault", () => {
  assert.match(
    refusal(broken({}, {
      output: {
        path: "/result/thing",
        kind: "object",
        fields: [{ name: "label", type: "text" }],
      },
    })),
    /methods\[0\]\.output\.fields\[0\]\.type is not one of string, number, boolean, object\[\]/,
  );
  assert.match(
    refusal(broken({}, {
      output: { path: "/result/thing", kind: "object", fields: [{ name: "rows", type: "object[]" }] },
    })),
    /methods\[0\]\.output\.fields\[0\]\.fields is not an array/,
  );
  assert.match(
    refusal(broken({}, {
      output: {
        path: "/result/thing",
        kind: "object",
        fields: [{ name: "label", type: "string", fields: [] }],
      },
    })),
    /is set, but label is string, not object\[\]/,
  );
  assert.match(refusal(broken({}, { input: [{ name: "thingId", type: "string" }] })), /\.required is not a boolean/);
  assert.match(refusal(broken({ intent: "" })), /intent is not a non-empty string/);
  assert.match(refusal(broken({ methods: [] })), /methods is empty/);
  assert.match(refusal("a scope"), /root is not an object/);
});

test("a method the backend does not implement is refused at invoke, not mis-routed", () => {
  const host = createFoodHost(parseAppScope(broken({})).methods);
  const result = host.invoke("demo", { method: "readThing", args: { thingId: "t-1" }, origin: "agent" });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.code, "unknown_method");
  assert.match(
    result.ok === false ? result.message : "",
    /readThing is declared by the scope, but this Host implements no such method/,
  );
});
