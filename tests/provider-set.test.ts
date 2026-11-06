/**
 * `createProviderSet`, with stand-in providers over the real declarations.
 *
 * The samples exercise it only through `SAMPLE_PROVIDERS`, which cannot show
 * what it starts and what it leaves alone. These can.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { MethodSpec } from "@agentic-workspace/core/capability/contract.js";
import type { Host } from "@agentic-workspace/core/capability/host.js";
import rawFoodCapabilities from "@agentic-workspace/providers/food/food-capabilities.json";
import rawPlaceCapabilities from "@agentic-workspace/providers/places/place-capabilities.json";
import { createProviderSet, type ProviderModule } from "@agentic-workspace/web/capability/provider-set.js";
import type { ProviderPanel } from "@agentic-workspace/web/capability/panel.js";

/** A module that records what it was started with, and has a panel if asked. */
function standIn(declaration: unknown, provider: string, withPanel = false) {
  const started: string[][] = [];
  const module: ProviderModule = {
    declaration,
    start(methods) {
      started.push(methods.map((method) => method.name));
      const host: Host = { methods, invoke: () => ({ ok: true, messages: [], replayed: false }) };
      const panel: ProviderPanel = { provider, render: () => null };
      return withPanel ? { host, panel } : { host };
    },
  };
  return { module, started };
}

const food = (withPanel = false) => standIn(rawFoodCapabilities, "food-ordering-host", withPanel);
const places = () => standIn(rawPlaceCapabilities, "place-map", true);

function methods(set: ReturnType<typeof createProviderSet>, ...names: string[]): MethodSpec[] {
  return names.map((name) => {
    const capability = set.capabilities.get(name)!;
    return { ...capability, description: capability.description } as MethodSpec;
  });
}

test("the registry is every module's declaration", () => {
  const set = createProviderSet([food().module, places().module]);
  assert.ok(set.capabilities.names.includes("getMenu"));
  assert.ok(set.capabilities.names.includes("findPlaces"));
});

test("only the providers a scope reaches are started, each with its own methods", () => {
  const f = food();
  const p = places();
  const set = createProviderSet([f.module, p.module]);

  const app = set.open(methods(set, "getMenu", "searchRestaurants"));
  assert.deepEqual(f.started, [["getMenu", "searchRestaurants"]]);
  assert.deepEqual(p.started, [], "a food-only app has no map state to leak into it");
  assert.deepEqual(app.panels, []);
  assert.deepEqual(app.host.methods.map((method) => method.name), ["getMenu", "searchRestaurants"]);
});

test("a scope across providers gets one router, and panels in declaration order", () => {
  // Both draw something here, so the order of their panels is observable.
  const f = food(true);
  const p = places();
  const set = createProviderSet([f.module, p.module]);

  // Listed map-first; the panel order must not depend on how a scope was written.
  const app = set.open(methods(set, "findPlaces", "getMenu"));
  assert.deepEqual(f.started, [["getMenu"]]);
  assert.deepEqual(p.started, [["findPlaces"]]);
  assert.deepEqual(app.panels.map((panel) => panel.provider), ["food-ordering-host", "place-map"]);
  assert.deepEqual(app.host.methods.map((method) => method.name).sort(), ["findPlaces", "getMenu"]);
});

test("a method nothing provides is refused by name", () => {
  const set = createProviderSet([food().module]);
  const stray = { ...methods(set, "getMenu")[0]!, name: "orderDinner" };
  assert.throws(() => set.open([stray]), /orderDinner is in this scope, but nothing in this build provides it/);
});

test("two modules claiming one capability are refused at load", () => {
  assert.throws(() => createProviderSet([food().module, food().module]), /is declared by both/);
});
