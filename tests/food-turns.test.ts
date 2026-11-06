import assert from "node:assert/strict";
import test from "node:test";

import {
  A2UIRuleError,
  assertNoAgentDataWrites,
  assertWhatYouSeeIsWhatYouSubmit,
  describeSurfaceBindings,
} from "@agentic-workspace/core/a2ui/regions.js";
import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";

import { createFoodHost, type FoodHost } from "@agentic-workspace/providers/food/food-service.js";
import {
  componentsOf,
  createFoodSurface,
  FOOD_SURFACE_ID as SURFACE,
  turnMenu,
  turnOrderConfirmed,
  turnRestaurantList,
} from "./support/food-turns.js";
import { createScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import { FOOD_SCOPE, identityPathsOf } from "./support/example-scopes.js";
import { createHeadlessSurface, type HeadlessSurface } from "./support/headless-surface.js";

/** The same narrowed catalog the app renders with. */
const scoped = createScopedCatalog({
  id: FOOD_SCOPE.catalogId,
  componentNames: FOOD_SCOPE.componentNames,
  functionNames: FOOD_SCOPE.functionNames,
});

const IDENTITY = identityPathsOf(FOOD_SCOPE);

function opened(): { ui: HeadlessSurface; host: FoodHost } {
  const ui = createHeadlessSurface(scoped.catalog);
  ui.ingest([createFoodSurface]);
  return { ui, host: createFoodHost(FOOD_SCOPE.methods) };
}

/**
 * Plays one turn in the order the app uses: the Host's writes first, then the
 * agent's components. A node binds its dynamic props when it is created, so
 * structure that arrives ahead of its data renders blank.
 */
function playTurn(
  ui: HeadlessSurface,
  result: ReturnType<FoodHost["invoke"]>,
  components: readonly SpecA2UIMessage[],
): void {
  assert.ok(result.ok, result.ok ? "" : `${result.code}: ${result.message}`);
  ui.ingest([...result.messages, ...components]);
}

function textsOf(ui: HeadlessSurface): string[] {
  return ui.nodes(SURFACE)
    .filter((node) => node["type"] === "Text")
    .map((node) => String(node["text"] ?? ""));
}

test("no turn writes the data model; data writes are left to the Host", () => {
  for (const turn of [turnRestaurantList, turnMenu, turnOrderConfirmed]) {
    assertNoAgentDataWrites(turn);
  }
});

test("every turn's submit actions pass the display check, not just the menu", () => {
  // The first live generation was rejected for binding /result/restaurants/*/id
  // in turn 1's button — which the hand-written turn 1 does too. Nothing
  // checked it, because the only display assertion covered turn 2.
  for (const [name, turn] of [
    ["restaurants", turnRestaurantList],
    ["menu", turnMenu],
    ["order", turnOrderConfirmed],
  ] as const) {
    assert.doesNotThrow(
      () => assertWhatYouSeeIsWhatYouSubmit(componentsOf(turn), { identityPaths: IDENTITY }),
      name,
    );
  }
});

test("identity paths are derived from the contract, with * for array rows", () => {
  assert.ok(IDENTITY.includes("/result/restaurants/*/id"));
  assert.ok(IDENTITY.includes("/draft/order/lines/*/itemId"));
  // A displayed value is never identity, however id-like its neighbours are.
  assert.ok(!IDENTITY.includes("/result/order/totalCents"));
  assert.ok(!IDENTITY.some((path) => path.endsWith("/name")));
});

test("the menu turn's submit action sends only what the surface shows", () => {
  assertWhatYouSeeIsWhatYouSubmit(componentsOf(turnMenu), { identityPaths: IDENTITY });
  const { submitted } = describeSurfaceBindings(componentsOf(turnMenu));
  assert.deepEqual(submitted["createOrder"], [
    "/draft/order/lines",
    "/draft/order/note",
    "/draft/order/restaurantId",
  ]);
});

test("the display check bites: an undeclared, undisplayed submit path is rejected", () => {
  // `restaurantId` appears in the submit context but on no component. Without
  // the identity declaration the check must refuse the surface.
  assert.throws(
    () => assertWhatYouSeeIsWhatYouSubmit(componentsOf(turnMenu)),
    (error: unknown) => error instanceof A2UIRuleError && /restaurantId/.test((error as Error).message),
  );
});

test("a path interpolated inside formatString counts as displayed", () => {
  const surface = [
    { id: "root", component: "Column", children: ["shown", "go"] },
    {
      id: "shown",
      component: "Text",
      text: { call: "formatString", args: { value: "Total ${formatCurrency(value:${/draft/total}, currency:'CNY')}" } },
    },
    { id: "label", component: "Text", text: "Pay" },
    {
      id: "go",
      component: "Button",
      child: "label",
      action: { event: { name: "pay", context: { amount: { path: "/draft/total" } } } },
    },
  ];
  assert.deepEqual(describeSurfaceBindings(surface).displayed, ["/draft/total"]);
  assertWhatYouSeeIsWhatYouSubmit(surface);
});

test("a surface that submits a value it never renders is rejected", () => {
  const smuggled = [
    { id: "root", component: "Column", children: ["label", "go"] },
    { id: "label", component: "Text", text: "Total ¥50" },
    { id: "go", component: "Button", child: "label", action: { event: { name: "pay", context: { amount: { path: "/draft/realTotal" } } } } },
  ];
  assert.throws(() => assertWhatYouSeeIsWhatYouSubmit(smuggled), A2UIRuleError);
});

test("turn 1 expands one card per Host-returned restaurant, with Host-authored text", () => {
  const { ui, host } = opened();
  playTurn(ui, host.invoke(SURFACE, { method: "searchRestaurants", args: { query: "Sichuan" }, origin: "agent" }), turnRestaurantList);

  assert.deepEqual(ui.errors, []);
  const cards = ui.nodes(SURFACE).filter((node) => node["componentId"] === "restaurant-card");
  assert.deepEqual(cards.map((card) => card["dataPath"]), [
    "/result/restaurants/0",
    "/result/restaurants/1",
    "/result/restaurants/2",
  ]);
  const texts = textsOf(ui);
  assert.ok(texts.includes("Shu Flavor House") && texts.includes("Chuanyu Diner") && texts.includes("Jianghu Kitchen"));
  assert.ok(texts.includes("about 35 min"), `formatString did not interpolate: ${texts.join(" | ")}`);
  assert.ok(!texts.includes("Yuexiang Pavilion"), "a non-matching restaurant leaked into the surface");
  ui.dispose();
});

test("clicking a row returns that row's identity, resolved in its own data scope", async () => {
  const { ui, host } = opened();
  playTurn(ui, host.invoke(SURFACE, { method: "searchRestaurants", args: { query: "Sichuan" }, origin: "agent" }), turnRestaurantList);

  await ui.click(SURFACE, "restaurant-pick", "/result/restaurants/1");
  assert.equal(ui.actions.length, 1);
  // The action name is the method the app runs next.
  assert.equal(ui.actions[0]!.name, "getMenu");
  assert.deepEqual(ui.actions[0]!.context, { restaurantId: "r-chuanyu" });
  ui.dispose();
});

test("turn 2 renders the menu, and prices come from a catalog function, not the agent", () => {
  const { ui, host } = opened();
  playTurn(ui, host.invoke(SURFACE, { method: "getMenu", args: { restaurantId: "r-shuwei" }, origin: "agent" }), turnMenu);

  assert.deepEqual(ui.errors, []);
  const checkboxes = ui.nodes(SURFACE).filter((node) => node["type"] === "CheckBox");
  assert.equal(checkboxes.length, 4);
  assert.deepEqual(checkboxes.map((box) => box["label"]), ["Mapo Tofu", "Boiled Beef in Chilli Oil", "Twice-Cooked Pork", "Dan Dan Noodles"]);
  assert.ok(checkboxes.every((box) => box["value"] === false));
  const texts = textsOf(ui);
  assert.ok(texts.includes("Shu Flavor House"));
  assert.ok(texts.some((text) => text.includes("28.00")), `formatCurrency did not resolve: ${texts.join(" | ")}`);
  ui.dispose();
});

test("a checkbox edit reaches the draft and comes back in the submit context", async () => {
  const { ui, host } = opened();
  playTurn(ui, host.invoke(SURFACE, { method: "getMenu", args: { restaurantId: "r-shuwei" }, origin: "agent" }), turnMenu);

  ui.edit(SURFACE, "menu-check", "value", true, "/draft/order/lines/0");
  ui.edit(SURFACE, "menu-check", "value", true, "/draft/order/lines/3");
  ui.edit(SURFACE, "menu-note", "value", "Less spicy");

  assert.deepEqual(
    (ui.read(SURFACE, "/draft/order/lines") as { checked: boolean }[]).map((line) => line.checked),
    [true, false, false, true],
  );

  await ui.click(SURFACE, "menu-submit");
  const action = ui.actions.at(-1)!;
  assert.equal(action.name, "createOrder");
  const context = action.context as { restaurantId: string; note: string; lines: { itemId: string; checked: boolean }[] };
  assert.equal(context.restaurantId, "r-shuwei");
  assert.equal(context.note, "Less spicy");
  assert.deepEqual(
    context.lines.filter((line) => line.checked).map((line) => line.itemId),
    ["m-mapo", "m-dandan"],
  );
  ui.dispose();
});

test("the three turns run end to end: search, choose, order, confirm", async () => {
  const { ui, host } = opened();

  // Turn 1 — the agent draws a list, the Host fills it.
  playTurn(ui, host.invoke(SURFACE, { method: "searchRestaurants", args: { query: "Sichuan" }, origin: "agent" }), turnRestaurantList);
  await ui.click(SURFACE, "restaurant-pick", "/result/restaurants/0");
  const chosen = ui.actions.at(-1)!.context as { restaurantId: string };

  // Turn 2 — a full surface replacement; the previous turn's data survives.
  playTurn(ui, host.invoke(SURFACE, { method: "getMenu", args: { restaurantId: chosen.restaurantId }, origin: "agent" }), turnMenu);
  assert.equal((ui.read(SURFACE, "/result/restaurants") as unknown[]).length, 3);
  ui.edit(SURFACE, "menu-check", "value", true, "/draft/order/lines/1");
  await ui.click(SURFACE, "menu-submit");

  // The click is what authorises the write; the agent never reaches this call
  // on its own, and the submitted copy is not what gets priced.
  const submit = ui.actions.at(-1)!;
  const order = host.invoke(SURFACE, {
    method: "createOrder",
    args: submit.context as Record<string, unknown>,
    origin: "user-action",
    nonce: submit.timestamp,
  });

  // Turn 3 — the agent reports; the figures are read from what the Host wrote.
  playTurn(ui, order, turnOrderConfirmed);
  assert.deepEqual(ui.errors, []);
  const texts = textsOf(ui);
  assert.ok(texts.includes("Order placed") && texts.includes("Shu Flavor House") && texts.includes("Boiled Beef in Chilli Oil"));
  assert.ok(texts.includes("Order o-1"), texts.join(" | "));
  assert.ok(texts.filter((text) => text.includes("68.00")).length >= 2, `line and total: ${texts.join(" | ")}`);
  assert.equal(host.listOrders().length, 1);
  ui.dispose();
});

test("an empty result set renders an empty list rather than erroring", () => {
  const { ui, host } = opened();
  playTurn(ui, host.invoke(SURFACE, { method: "searchRestaurants", args: { query: "French" }, origin: "agent" }), turnRestaurantList);
  assert.deepEqual(ui.errors, []);
  assert.deepEqual(ui.nodes(SURFACE).filter((node) => node["componentId"] === "restaurant-card"), []);
  assert.ok(textsOf(ui).includes("Here are the Sichuan places I found:"));
  ui.dispose();
});

test("components rendered before the Host writes resolve to nothing, not to stale text", () => {
  const { ui } = opened();
  ui.ingest(turnRestaurantList);
  assert.deepEqual(ui.errors, []);
  assert.deepEqual(ui.nodes(SURFACE).filter((node) => node["componentId"] === "restaurant-card"), []);
  ui.dispose();
});
