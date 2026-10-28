/**
 * An in-memory food-ordering Host.
 *
 * This is the first half of the no-model spike: the implementation standing
 * behind the thing `AGENTS.md` calls the service contract. The contract itself
 * is data now and lives in `src/scope/food-ordering.scope.json`; this file is
 * what actually runs when one of its methods is invoked. The declared method
 * table is still the app's entire domain — there is no separately authored
 * data schema, only what those three signatures return.
 *
 * The split is the point: everything here is the backend, and everything in
 * the scope is what a builder conversation will produce.
 */

import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { A2UI_PROTOCOL_VERSION } from "@agentic-ui-experience/ui-core";
import { FOOD_SCOPE } from "../scope/food-scope.js";
import type { MethodSpec } from "../scope/contract.js";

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

/** Where a call came from. A write rejects anything the user did not trigger. */
export type CallOrigin = "user-action" | "agent";

export interface InvokeRequest {
  readonly method: string;
  readonly args: Record<string, unknown>;
  readonly origin: CallOrigin;
  /** Required for write methods; a repeat of a seen nonce replays the result. */
  readonly nonce?: string;
}

export type InvokeResult =
  | {
    readonly ok: true;
    /** Host-authored data-model writes, ready to ingest. */
    readonly messages: readonly SpecA2UIMessage[];
    /** The bounded projection that reaches the model's context. */
    readonly agentSummary: unknown;
    readonly replayed: boolean;
  }
  | {
    readonly ok: false;
    readonly code: "unknown_method" | "invalid_args" | "confirmation_required" | "not_found";
    readonly message: string;
  };

export interface FoodHost {
  readonly methods: readonly MethodSpec[];
  invoke(surfaceId: string, request: InvokeRequest): InvokeResult;
  /** Orders the Host has actually written, in creation order. */
  listOrders(): readonly Order[];
}

function write(surfaceId: string, path: string, value: unknown): SpecA2UIMessage {
  return { version: A2UI_PROTOCOL_VERSION, updateDataModel: { surfaceId, path, value } };
}

function validate(spec: MethodSpec, args: Record<string, unknown>): string | undefined {
  for (const param of spec.input) {
    const value = args[param.name];
    if (value === undefined || value === null) {
      if (param.required) return `missing required argument "${param.name}"`;
      continue;
    }
    const ok = param.type === "string"
      ? typeof value === "string"
      : Array.isArray(value)
        && value.every((entry) => (param.type === "string[]"
          ? typeof entry === "string"
          : !!entry && typeof entry === "object" && !Array.isArray(entry)));
    if (!ok) return `argument "${param.name}" is not ${param.type}`;
  }
  const unknown = Object.keys(args).find((key) => !spec.input.some((p) => p.name === key));
  return unknown ? `unexpected argument "${unknown}"` : undefined;
}

/**
 * @param methods The contract to serve. Defaults to this app's scope; a test
 * or a second scope over the same backend passes its own, which is also the
 * only way to find out that a declared method has no implementation here.
 */
export function createFoodHost(methods: readonly MethodSpec[] = FOOD_SCOPE.methods): FoodHost {
  const specs = new Map(methods.map((spec) => [spec.name, spec]));
  // Writes go through the declared paths, so a declaration the agent binds
  // against cannot drift from where the Host actually puts the value.
  const pathOf = (method: string, which: "output" | "seed" = "output") => {
    const shape = which === "output" ? specs.get(method)?.output : specs.get(method)?.seed;
    if (!shape) throw new Error(`method ${method} declares no ${which}`);
    return shape.path;
  };
  const replays = new Map<string, InvokeResult & { ok: true }>();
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
      agentSummary: matches.map(({ id, name }) => ({ id, name })),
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
      agentSummary: {
        restaurantName: restaurant.name,
        itemNames: items.map((item) => item.name),
      },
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
      agentSummary: { orderId: order.id, itemCount: lines.length, totalCents: order.totalCents },
    };
  }

  // Keyed by method name, so a contract naming something this backend does
  // not implement is a refusal rather than a call landing in the wrong
  // function. With the contract in data that stopped being hypothetical.
  const implementations: Readonly<Record<string, (surfaceId: string, args: Record<string, unknown>) => InvokeResult>> = {
    searchRestaurants: (surfaceId, args) => searchRestaurants(surfaceId, args["query"] as string),
    getMenu: (surfaceId, args) => getMenu(surfaceId, args["restaurantId"] as string),
    createOrder,
  };

  return {
    methods,
    listOrders: () => [...orders],
    invoke(surfaceId, request) {
      const spec = specs.get(request.method);
      if (!spec) {
        return { ok: false, code: "unknown_method", message: `no method ${request.method}` };
      }
      if (spec.confirm && request.origin !== "user-action") {
        return {
          ok: false,
          code: "confirmation_required",
          message: `${spec.name} is a write and may only run from a user action`,
        };
      }
      if (spec.effect === "write" && !request.nonce) {
        return { ok: false, code: "invalid_args", message: `${spec.name} requires a nonce` };
      }
      const invalid = validate(spec, request.args);
      if (invalid) return { ok: false, code: "invalid_args", message: invalid };

      const replayKey = request.nonce ? `${spec.name}:${request.nonce}` : undefined;
      if (replayKey && spec.idempotent) {
        const previous = replays.get(replayKey);
        // The replay re-sends the original messages so a reconnecting surface
        // converges, but does not execute the write a second time.
        if (previous) return { ...previous, replayed: true };
      }

      const run = implementations[spec.name];
      if (!run) {
        return {
          ok: false,
          code: "unknown_method",
          message: `${spec.name} is declared by the scope, but this Host implements no such method`,
        };
      }
      const result = run(surfaceId, request.args);

      if (result.ok && replayKey && spec.idempotent) replays.set(replayKey, result);
      return result;
    },
  };
}
