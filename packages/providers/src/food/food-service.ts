/**
 * An in-memory food-ordering Host.
 *
 * This is the first half of the no-model spike: one capability provider, and
 * the implementation behind what `food-capabilities.json` beside it declares.
 * The declared method table is still the app's entire domain — there is no
 * separately authored data schema, only what those three signatures return.
 *
 * Three layers, each with one job: the declarations say what can be done and
 * cannot be reshaped by a scope, this file does it, and the scope chooses
 * which of it an app uses. Only the last is what a builder conversation
 * produces.
 */

import type { MethodSpec } from "@agentic-workspace/core/capability/contract.js";
import {
  createHost,
  dataModelWrite as write,
  type Host,
  type Implementation,
  type InvokeResult,
} from "@agentic-workspace/core/capability/host.js";
import { createCapabilityRegistry } from "@agentic-workspace/core/capability/registry.js";
import rawFoodCapabilities from "./food-capabilities.json";

/**
 * What this provider offers, read from the declarations beside it.
 *
 * It lives here rather than beside an app's scope because there is no longer
 * an app here to own it: this package ships capabilities, and every scope over
 * them is written by a builder conversation.
 */
export const FOOD_CAPABILITIES = createCapabilityRegistry([rawFoodCapabilities]);

export type { CallOrigin, InvokeRequest, InvokeResult } from "@agentic-workspace/core/capability/host.js";

export interface Restaurant {
  readonly id: string;
  readonly name: string;
  readonly cuisine: string;
  /** Rendered through `formatString`; the Host does not compose display strings. */
  readonly etaMinutes: number;
}

export interface MenuItem {
  readonly id: string;
  readonly name: string;
  readonly priceCents: number;
}

export interface Menu {
  readonly restaurantId: string;
  readonly restaurantName: string;
  readonly items: readonly MenuItem[];
}

/** One editable row of the order draft. The Host seeds it; the user toggles it. */
export interface DraftLine {
  readonly itemId: string;
  readonly name: string;
  readonly priceCents: number;
  readonly checked: boolean;
}

export interface OrderDraft {
  readonly restaurantId: string;
  readonly restaurantName: string;
  readonly note: string;
  readonly lines: readonly DraftLine[];
}

export interface OrderLine {
  readonly itemId: string;
  readonly name: string;
  readonly priceCents: number;
}

export interface Order {
  readonly id: string;
  readonly restaurantId: string;
  readonly restaurantName: string;
  readonly lines: readonly OrderLine[];
  readonly totalCents: number;
  readonly note: string;
}

const RESTAURANTS: readonly Restaurant[] = [
  { id: "r-shuwei", name: "Shu Flavor House", cuisine: "Sichuan", etaMinutes: 28 },
  { id: "r-chuanyu", name: "Chuanyu Diner", cuisine: "Sichuan", etaMinutes: 35 },
  { id: "r-jianghu", name: "Jianghu Kitchen", cuisine: "Sichuan", etaMinutes: 42 },
  { id: "r-yuexiang", name: "Yuexiang Pavilion", cuisine: "Cantonese", etaMinutes: 31 },
];

const MENUS: Readonly<Record<string, readonly MenuItem[]>> = {
  "r-shuwei": [
    { id: "m-mapo", name: "Mapo Tofu", priceCents: 2800 },
    { id: "m-shuizhu", name: "Boiled Beef in Chilli Oil", priceCents: 6800 },
    { id: "m-huiguo", name: "Twice-Cooked Pork", priceCents: 4800 },
    { id: "m-dandan", name: "Dan Dan Noodles", priceCents: 2200 },
  ],
  "r-chuanyu": [
    { id: "m-gongbao", name: "Kung Pao Chicken", priceCents: 4200 },
    { id: "m-yuxiang", name: "Yuxiang Shredded Pork", priceCents: 3800 },
  ],
  "r-jianghu": [{ id: "m-maoxuewang", name: "Mao Xue Wang", priceCents: 5800 }],
  "r-yuexiang": [{ id: "m-changfen", name: "Rice Noodle Rolls", priceCents: 2600 }],
};

export interface FoodHost extends Host {
  /** Orders the Host has actually written, in creation order. */
  listOrders(): readonly Order[];
}

/**
 * @param methods The contract to serve, always a scope's own. There is no
 * default: "which of this provider an app uses" is the scope's to say, and a
 * fallback would be a second answer to it.
 */
export function createFoodHost(methods: readonly MethodSpec[]): FoodHost {
  const specs = new Map(methods.map((spec) => [spec.name, spec]));
  // Writes go through the declared paths, so a declaration the agent binds
  // against cannot drift from where the Host actually puts the value.
  const pathOf = (method: string, which: "output" | "seed" = "output") => {
    const shape = which === "output" ? specs.get(method)?.output : specs.get(method)?.seed;
    if (!shape) throw new Error(`method ${method} declares no ${which}`);
    return shape.path;
  };
  const orders: Order[] = [];

  function searchRestaurants(surfaceId: string, query: string): InvokeResult {
    const needle = query.trim();
    const matches = RESTAURANTS.filter((restaurant) =>
      restaurant.name.includes(needle) || restaurant.cuisine.includes(needle));
    return {
      ok: true,
      replayed: false,
      messages: [write(surfaceId, pathOf("searchRestaurants"), matches)],
      // The screen gets name, cuisine and ETA; the model gets enough to keep
      // talking about the results and nothing more.
    };
  }

  function getMenu(surfaceId: string, restaurantId: string): InvokeResult {
    const restaurant = RESTAURANTS.find((entry) => entry.id === restaurantId);
    const items = MENUS[restaurantId];
    if (!restaurant || !items) {
      return { ok: false, code: "not_found", message: `no restaurant ${restaurantId}` };
    }
    const menu: Menu = { restaurantId, restaurantName: restaurant.name, items };
    const draft: OrderDraft = {
      restaurantId,
      restaurantName: restaurant.name,
      note: "",
      // Seeded by the Host, edited by the user. The agent never authors these
      // names or prices, and a template can iterate one array to show both the
      // item and its checkbox.
      lines: items.map((item) => ({
        itemId: item.id,
        name: item.name,
        priceCents: item.priceCents,
        checked: false,
      })),
    };
    return {
      ok: true,
      replayed: false,
      messages: [
        write(surfaceId, pathOf("getMenu"), menu),
        write(surfaceId, pathOf("getMenu", "seed"), draft),
      ],
    };
  }

  function createOrder(surfaceId: string, args: Record<string, unknown>): InvokeResult {
    const restaurantId = args["restaurantId"] as string;
    const restaurant = RESTAURANTS.find((entry) => entry.id === restaurantId);
    const catalogue = MENUS[restaurantId];
    if (!restaurant || !catalogue) {
      return { ok: false, code: "not_found", message: `no restaurant ${restaurantId}` };
    }
    const submitted = args["lines"] as readonly Record<string, unknown>[];
    // Only `itemId` and `checked` are read back. Names and prices in the
    // submission are display copies; the priced order is recomputed here, so a
    // tampered or stale surface cannot change what is charged.
    const chosen = submitted.filter((line) => line["checked"] === true);
    const lines: OrderLine[] = [];
    for (const line of chosen) {
      const item = catalogue.find((entry) => entry.id === line["itemId"]);
      if (!item) {
        return { ok: false, code: "not_found", message: `no menu item ${String(line["itemId"])}` };
      }
      lines.push({ itemId: item.id, name: item.name, priceCents: item.priceCents });
    }
    if (lines.length === 0) {
      return { ok: false, code: "invalid_args", message: "no menu item is selected" };
    }
    const note = typeof args["note"] === "string" ? args["note"] : "";
    const order: Order = {
      id: `o-${orders.length + 1}`,
      restaurantId,
      restaurantName: restaurant.name,
      lines,
      totalCents: lines.reduce((sum, line) => sum + line.priceCents, 0),
      note,
    };
    orders.push(order);
    return {
      ok: true,
      replayed: false,
      messages: [write(surfaceId, pathOf("createOrder"), order)],
    };
  }

  const implementations: Readonly<Record<string, Implementation>> = {
    searchRestaurants: (surfaceId, args) => searchRestaurants(surfaceId, args["query"] as string),
    getMenu: (surfaceId, args) => getMenu(surfaceId, args["restaurantId"] as string),
    createOrder,
  };

  // Nothing here is conditional: an order can be placed in any session, so no
  // `available` is passed. The gate, the confirmation and the nonce replay are
  // the shared ones — this file only recomputes the order.
  const host = createHost({ methods, registry: FOOD_CAPABILITIES, implementations });

  return {
    methods,
    listOrders: () => [...orders],
    invoke: host.invoke,
  };
}
