import assert from "node:assert/strict";
import test from "node:test";

import { assertHostAuthored } from "@agentic-workspace/core/a2ui/regions.js";
import { createFoodHost, type Order } from "@agentic-workspace/providers/food/food-service.js";
import { FOOD_SCOPE } from "./support/example-scopes.js";

const SURFACE = "food";

function orderOf(result: ReturnType<ReturnType<typeof createFoodHost>["invoke"]>): Order {
  assert.ok(result.ok, "expected the call to succeed");
  const message = result.messages[0];
  assert.ok(message && "updateDataModel" in message);
  return message.updateDataModel.value as Order;
}

const LINES = [
  { itemId: "m-mapo", name: "Mapo Tofu", priceCents: 2800, checked: true },
  { itemId: "m-shuizhu", name: "Boiled Beef in Chilli Oil", priceCents: 6800, checked: false },
  { itemId: "m-dandan", name: "Dan Dan Noodles", priceCents: 2200, checked: true },
];

test("every Host write lands in /result or /draft and nowhere else", () => {
  const host = createFoodHost(FOOD_SCOPE.methods);
  const search = host.invoke(SURFACE, { method: "searchRestaurants", args: { query: "Sichuan" }, origin: "agent" });
  const menu = host.invoke(SURFACE, { method: "getMenu", args: { restaurantId: "r-shuwei" }, origin: "agent" });
  assert.ok(search.ok && menu.ok);
  assertHostAuthored([...search.messages, ...menu.messages]);
  assert.deepEqual(
    menu.messages.map((message) => ("updateDataModel" in message ? message.updateDataModel.path : undefined)),
    ["/result/menu", "/draft/order"],
  );
});

test("the agent's context gets a bounded summary, the surface gets everything", () => {
  const host = createFoodHost(FOOD_SCOPE.methods);
  const result = host.invoke(SURFACE, { method: "searchRestaurants", args: { query: "Sichuan" }, origin: "agent" });
  assert.ok(result.ok);
  const message = result.messages[0];
  assert.ok(message && "updateDataModel" in message);
  const onScreen = message.updateDataModel.value as Record<string, unknown>[];
  assert.equal(onScreen.length, 3);
  assert.ok("etaMinutes" in onScreen[0]! && "cuisine" in onScreen[0]!);
  assert.deepEqual(onScreen.map((row) => row["id"]), ["r-shuwei", "r-chuanyu", "r-jianghu"]);
});

test("getMenu seeds an order draft the user can edit, with Host-authored names and prices", () => {
  const host = createFoodHost(FOOD_SCOPE.methods);
  const result = host.invoke(SURFACE, { method: "getMenu", args: { restaurantId: "r-shuwei" }, origin: "agent" });
  assert.ok(result.ok);
  const seed = result.messages[1];
  assert.ok(seed && "updateDataModel" in seed);
  const draft = seed.updateDataModel.value as { lines: unknown[]; note: string };
  assert.equal(draft.note, "");
  assert.deepEqual(draft.lines[0], { itemId: "m-mapo", name: "Mapo Tofu", priceCents: 2800, checked: false });
  assert.equal(draft.lines.length, 4);
});

test("a write refuses to run unless a user action triggered it", () => {
  const host = createFoodHost(FOOD_SCOPE.methods);
  const result = host.invoke(SURFACE, {
    method: "createOrder",
    args: { restaurantId: "r-shuwei", lines: LINES, note: "" },
    origin: "agent",
    nonce: "n1",
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.code, "confirmation_required");
  assert.deepEqual(host.listOrders(), []);
});

test("a write refuses to run without a nonce", () => {
  const host = createFoodHost(FOOD_SCOPE.methods);
  const result = host.invoke(SURFACE, {
    method: "createOrder",
    args: { restaurantId: "r-shuwei", lines: LINES, note: "" },
    origin: "user-action",
  });
  assert.equal(result.ok === false && result.code, "invalid_args");
});

test("createOrder prices only the checked lines, from the Host's own menu", () => {
  const host = createFoodHost(FOOD_SCOPE.methods);
  const order = orderOf(host.invoke(SURFACE, {
    method: "createOrder",
    args: { restaurantId: "r-shuwei", lines: LINES, note: "Less spicy" },
    origin: "user-action",
    nonce: "n1",
  }));
  assert.deepEqual(order.lines.map((line) => line.itemId), ["m-mapo", "m-dandan"]);
  assert.equal(order.totalCents, 2800 + 2200);
  assert.equal(order.note, "Less spicy");
  assert.equal(host.listOrders().length, 1);
});

test("a submitted price or name is display copy; the Host recomputes both", () => {
  const host = createFoodHost(FOOD_SCOPE.methods);
  const order = orderOf(host.invoke(SURFACE, {
    method: "createOrder",
    origin: "user-action",
    nonce: "n1",
    args: {
      restaurantId: "r-shuwei",
      // A tampered surface claims the dish is free and renamed.
      lines: [{ itemId: "m-shuizhu", name: "Free Boiled Beef in Chilli Oil", priceCents: 0, checked: true }],
      note: "",
    },
  }));
  assert.deepEqual(order.lines, [{ itemId: "m-shuizhu", name: "Boiled Beef in Chilli Oil", priceCents: 6800 }]);
  assert.equal(order.totalCents, 6800);
});

test("replaying a nonce re-sends the result without placing a second order", () => {
  const host = createFoodHost(FOOD_SCOPE.methods);
  const request = {
    method: "createOrder",
    args: { restaurantId: "r-shuwei", lines: LINES, note: "" },
    origin: "user-action" as const,
    nonce: "n1",
  };
  const first = host.invoke(SURFACE, request);
  const second = host.invoke(SURFACE, request);
  assert.ok(first.ok && second.ok);
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.deepEqual(second.messages, first.messages);
  assert.equal(host.listOrders().length, 1);
});

test("a different nonce places a second, separately numbered order", () => {
  const host = createFoodHost(FOOD_SCOPE.methods);
  const base = { method: "createOrder", args: { restaurantId: "r-shuwei", lines: LINES, note: "" }, origin: "user-action" as const };
  assert.equal(orderOf(host.invoke(SURFACE, { ...base, nonce: "n1" })).id, "o-1");
  assert.equal(orderOf(host.invoke(SURFACE, { ...base, nonce: "n2" })).id, "o-2");
  assert.equal(host.listOrders().length, 2);
});

test("argument validation rejects wrong shapes and unexpected keys", () => {
  const host = createFoodHost(FOOD_SCOPE.methods);
  const cases: [Record<string, unknown>, string][] = [
    [{ restaurantId: "r-shuwei", lines: "Mapo Tofu" }, "not object[]"],
    [{ restaurantId: "r-shuwei" }, "missing lines"],
    [{ restaurantId: "r-shuwei", lines: LINES, discount: 9999 }, "unexpected key"],
  ];
  for (const [args, label] of cases) {
    const result = host.invoke(SURFACE, { method: "createOrder", args, origin: "user-action", nonce: "n" });
    assert.equal(result.ok, false, label);
    assert.equal(result.ok === false && result.code, "invalid_args", label);
  }
  assert.deepEqual(host.listOrders(), []);
});

test("an unknown method and an unknown restaurant are distinguishable failures", () => {
  const host = createFoodHost(FOOD_SCOPE.methods);
  const unknown = host.invoke(SURFACE, { method: "cancelOrder", args: {}, origin: "user-action", nonce: "n" });
  assert.equal(unknown.ok === false && unknown.code, "unknown_method");
  const missing = host.invoke(SURFACE, { method: "getMenu", args: { restaurantId: "r-nope" }, origin: "agent" });
  assert.equal(missing.ok === false && missing.code, "not_found");
});

test("selecting nothing is a Host-side failure, not an empty order", () => {
  const host = createFoodHost(FOOD_SCOPE.methods);
  const result = host.invoke(SURFACE, {
    method: "createOrder",
    args: { restaurantId: "r-shuwei", lines: LINES.map((line) => ({ ...line, checked: false })), note: "" },
    origin: "user-action",
    nonce: "n1",
  });
  assert.equal(result.ok === false && result.code, "invalid_args");
  assert.deepEqual(host.listOrders(), []);
});
