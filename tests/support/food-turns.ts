/**
 * Three hand-written conversation turns, standing in for what an agent would
 * emit. No model is involved: these are the target output, written by hand so
 * the rendering path can be exercised before anything generates it.
 *
 * Each turn is a full surface replacement, which is A2UI's own designed model,
 * and each turn contains structure only — every name, price and total on
 * screen is bound to a path the Host wrote.
 */

import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { A2UI_PROTOCOL_VERSION } from "@agentic-ui-experience/ui-core";
import type { ComponentDefinition } from "@agentic-workspace/core/a2ui/regions.js";
import { FOOD_SCOPE } from "./example-scopes.js";

export const FOOD_SURFACE_ID = "food";

function surface(components: ComponentDefinition[]): SpecA2UIMessage[] {
  return [{
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: { surfaceId: FOOD_SURFACE_ID, components },
  }];
}

/** Renders `priceCents` as currency without the agent ever computing a number. */
function price(path: string): Record<string, unknown> {
  return {
    call: "formatCurrency",
    args: { value: { call: "divide", args: { a: { path }, b: 100 } }, currency: "CNY" },
  };
}

/** `formatString` interpolates JSON Pointer paths, relative ones included. */
function text(template: string): Record<string, unknown> {
  return { call: "formatString", args: { value: template }, returnType: "string" };
}

export const createFoodSurface: SpecA2UIMessage = {
  version: A2UI_PROTOCOL_VERSION,
  createSurface: { surfaceId: FOOD_SURFACE_ID, catalogId: FOOD_SCOPE.catalogId },
};

/**
 * Turn 1 — "what Sichuan food is nearby".
 *
 * One `List` template over the Host's result array. Nothing here knows how
 * many restaurants came back, and the per-row action context is resolved in
 * the row's own data scope, so clicking a row returns that row's id.
 */
export const turnRestaurantList: SpecA2UIMessage[] = surface([
  { id: "root", component: "Column", children: ["list-title", "list"] },
  { id: "list-title", component: "Text", text: "Here are the Sichuan places I found:", variant: "h3" },
  { id: "list", component: "List", children: { componentId: "restaurant-card", path: "/result/restaurants" } },
  { id: "restaurant-card", component: "Card", child: "restaurant-row" },
  {
    id: "restaurant-row",
    component: "Row",
    justify: "spaceBetween",
    align: "center",
    children: ["restaurant-name", "restaurant-cuisine", "restaurant-eta", "restaurant-pick"],
  },
  { id: "restaurant-name", component: "Text", text: { path: "name" }, variant: "h5", weight: 2 },
  { id: "restaurant-cuisine", component: "Text", text: { path: "cuisine" }, variant: "caption" },
  { id: "restaurant-eta", component: "Text", text: text("about ${etaMinutes} min"), variant: "caption" },
  {
    id: "restaurant-pick",
    component: "Button",
    child: "restaurant-pick-label",
    variant: "primary",
    // The action name is the method the app runs next; see AppScope.
    action: { event: { name: "getMenu", context: { restaurantId: { path: "id" } } } },
  },
  { id: "restaurant-pick-label", component: "Text", text: "View menu" },
]);

/**
 * Turn 2 — the menu for the chosen restaurant.
 *
 * The template iterates `/draft/order/lines`, not `/result/menu/items`: the
 * checkbox and the item it belongs to have to be in one array for a template
 * to render them together, and A2UI cannot join two. The Host seeds that
 * array, so the user edits `checked` while the names and prices beside it stay
 * Host-authored.
 */
export const turnMenu: SpecA2UIMessage[] = surface([
  { id: "root", component: "Column", children: ["menu-title", "menu-list", "menu-note", "menu-submit"] },
  { id: "menu-title", component: "Text", variant: "h3", text: { path: "/result/menu/restaurantName" } },
  { id: "menu-list", component: "List", children: { componentId: "menu-row", path: "/draft/order/lines" } },
  { id: "menu-row", component: "Row", justify: "spaceBetween", align: "center", children: ["menu-check", "menu-price"] },
  { id: "menu-check", component: "CheckBox", label: { path: "name" }, value: { path: "checked" }, weight: 3 },
  { id: "menu-price", component: "Text", text: price("priceCents") },
  { id: "menu-note", component: "TextField", label: "Note", value: { path: "/draft/order/note" } },
  {
    id: "menu-submit",
    component: "Button",
    child: "menu-submit-label",
    variant: "primary",
    action: {
      event: {
        name: "createOrder",
        context: {
          restaurantId: { path: "/draft/order/restaurantId" },
          lines: { path: "/draft/order/lines" },
          note: { path: "/draft/order/note" },
        },
      },
    },
  },
  { id: "menu-submit-label", component: "Text", text: "Place order" },
]);

/**
 * Turn 3 — the order the Host actually wrote.
 *
 * Every figure here is read from `/result/order`, which the Host recomputed
 * from its own menu. The surface reports what happened; it is not evidence
 * that it happened.
 */
export const turnOrderConfirmed: SpecA2UIMessage[] = surface([
  { id: "root", component: "Card", child: "order-body" },
  {
    id: "order-body",
    component: "Column",
    children: ["order-title", "order-restaurant", "order-lines", "order-divider", "order-total", "order-id"],
  },
  { id: "order-title", component: "Text", variant: "h3", text: "Order placed" },
  { id: "order-restaurant", component: "Text", text: { path: "/result/order/restaurantName" } },
  { id: "order-lines", component: "List", children: { componentId: "order-line", path: "/result/order/lines" } },
  { id: "order-line", component: "Row", justify: "spaceBetween", children: ["order-line-name", "order-line-price"] },
  { id: "order-line-name", component: "Text", text: { path: "name" } },
  { id: "order-line-price", component: "Text", text: price("priceCents") },
  { id: "order-divider", component: "Divider" },
  { id: "order-total", component: "Row", justify: "spaceBetween", children: ["order-total-label", "order-total-value"] },
  { id: "order-total-label", component: "Text", text: "Total", variant: "h5" },
  { id: "order-total-value", component: "Text", variant: "h5", text: price("/result/order/totalCents") },
  { id: "order-id", component: "Text", text: text("Order ${/result/order/id}"), variant: "caption" },
]);

export function componentsOf(messages: readonly SpecA2UIMessage[]): ComponentDefinition[] {
  return messages.flatMap((message) =>
    "updateComponents" in message ? message.updateComponents.components : []);
}
