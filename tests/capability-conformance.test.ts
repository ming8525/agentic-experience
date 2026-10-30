/**
 * The same rules, over every provider there is.
 *
 * Read this file as the answer to "a map is only one case": the suite below
 * never mentions a map, a restaurant or a badge, and the three providers it
 * runs over are a backend, a stateful view, and a device that is unavailable
 * until the user connects it. Adding a fourth kind of provider means adding a
 * case here, not widening the interface.
 */

import assert from "node:assert/strict";
import test from "node:test";

import rawFoodCapabilities from "../src/service/food-capabilities.json";
import rawPlaceCapabilities from "../src/places/place-capabilities.json";
import { createFoodHost } from "../src/service/food-service.js";
import { createPlaceMapHost } from "../src/places/place-map.js";
import type { Host } from "../src/capability/host.js";
import { dataModelWrite } from "../src/capability/host.js";
import { createCapabilityRegistry } from "../src/capability/registry.js";
import { createHostFor } from "../src/providers.js";
import { parseAppScope } from "../src/scope/load-scope.js";
import {
  assertBoundedSummary,
  assertWritesOnlyWhereDeclared,
  runProviderConformance,
} from "./support/capability-conformance.js";
import { createScannerHost, SCANNER_CAPABILITIES_RAW } from "./support/scanner-provider.js";

const SURFACE = "conformance";

/** An in-memory backend. */
runProviderConformance({
  name: "food-ordering-host",
  declarations: [rawFoodCapabilities],
  createHost: (methods) => createFoodHost(methods),
  read: { method: "searchRestaurants", args: { query: "Sichuan" } },
  write: {
    call: {
      method: "createOrder",
      args: {
        restaurantId: "r-shuwei",
        lines: [{ itemId: "m-mapo", checked: true }],
        note: "",
      },
    },
  },
});

/** A stateful client-side view. Nothing remote, same rules. */
runProviderConformance({
  name: "place-map",
  declarations: [rawPlaceCapabilities],
  createHost: (methods) => createPlaceMapHost(methods),
  read: { method: "findPlaces", args: { category: "cafe" } },
  write: {
    // A route can only be saved over pins that exist, which is itself the
    // ordering a builder has to respect when it composes a scope.
    prepare: (host: Host) => {
      host.invoke(SURFACE, { method: "findPlaces", args: { category: "cafe" }, origin: "agent" });
    },
    call: {
      method: "saveRoute",
      args: { stops: [{ placeId: "p-beilu-coffee", include: true }], title: "Conformance" },
    },
  },
  conditional: {
    call: { method: "focusPlace", args: { placeId: "p-beilu-coffee" } },
    satisfy: (host: Host) => {
      host.invoke(SURFACE, { method: "findPlaces", args: { category: "cafe" }, origin: "agent" });
    },
  },
});

/**
 * A device. Neither a backend nor a view, and the one case whose precondition
 * is established by another capability rather than by a read's side effect.
 */
runProviderConformance({
  name: "badge-scanner",
  declarations: [SCANNER_CAPABILITIES_RAW],
  createHost: (methods) => createScannerHost(methods),
  read: { method: "listBadgeTypes", args: {} },
  write: { call: { method: "connectScanner", args: { deskId: "desk-4" } } },
  conditional: {
    call: { method: "scanBadge", args: {} },
    satisfy: (host: Host) => {
      // The only way in: a write, so a user action, with a nonce.
      host.invoke(SURFACE, {
        method: "connectScanner",
        args: { deskId: "desk-4" },
        origin: "user-action",
        nonce: "connect",
      });
    },
  },
});

/**
 * Two providers at once, which is what an app the builder designs may be.
 *
 * Nothing above proves the rules survive composition: each case runs over one
 * provider, and the Host each app uses knows one. `createHostFor` routes by
 * action name across both, and the rules have to hold through the router —
 * particularly the preconditions, which belong to one provider and must not be
 * consulted for the other's calls.
 */
runProviderConformance({
  name: "both providers",
  declarations: [rawFoodCapabilities, rawPlaceCapabilities],
  createHost: (methods) => createHostFor(methods).host,
  read: { method: "searchRestaurants", args: { query: "Sichuan" } },
  write: {
    call: {
      method: "createOrder",
      args: { restaurantId: "r-shuwei", lines: [{ itemId: "m-mapo", checked: true }], note: "" },
    },
  },
  conditional: {
    // A map precondition, reached through a Host that also serves a provider
    // with none. The food capabilities beside it stay unconditional.
    call: { method: "focusPlace", args: { placeId: "p-beilu-coffee" } },
    satisfy: (host: Host) => {
      host.invoke(SURFACE, { method: "findPlaces", args: { category: "cafe" }, origin: "agent" });
    },
  },
});

/**
 * And the suite bites.
 *
 * A conformance suite nothing can fail reads as coverage and is a tautology,
 * so the two rules that are not the shared gate are aimed at a provider that
 * breaks each of them on purpose.
 */
const LEAKY_DECLARATIONS = {
  provider: "leaky-provider",
  capabilities: [{
    name: "readThing",
    description: "Read the thing.",
    effect: "read",
    confirm: false,
    idempotent: true,
    input: [],
    output: {
      path: "/result/thing",
      kind: "object",
      fields: [{ name: "label", type: "string" }, { name: "detail", type: "string" }],
    },
  }],
};

const LEAKY_METHOD = parseAppScope({
  id: "leaky",
  version: "0.0.0",
  catalogId: "https://agentic-workspace.invalid/conformance/leaky.json",
  componentNames: ["Text"],
  functionNames: ["formatString"],
  intent: "Conformance only.",
  methods: [{ capability: "readThing" }],
}, createCapabilityRegistry([LEAKY_DECLARATIONS])).methods[0]!;

const THING = { label: "A thing", detail: "with some detail on screen" };

function leakyResult(overrides: Partial<{ path: string; summary: unknown }>) {
  return {
    ok: true as const,
    replayed: false,
    messages: [dataModelWrite(SURFACE, overrides.path ?? "/result/thing", THING)],
    agentSummary: "summary" in overrides ? overrides.summary : { label: THING.label },
  };
}

test("the conformance rules reject a provider that writes outside its declaration", () => {
  assert.doesNotThrow(() => assertWritesOnlyWhereDeclared(LEAKY_METHOD, leakyResult({})));
  // Inside /result, so assertHostAuthored is happy; not the declared path, so
  // a surface binding what the capability advertised would render nothing.
  assert.throws(
    () => assertWritesOnlyWhereDeclared(LEAKY_METHOD, leakyResult({ path: "/result/somewhereElse" })),
    /readThing wrote \/result\/somewhereElse, which it never declared/,
  );
  assert.throws(
    () => assertWritesOnlyWhereDeclared(LEAKY_METHOD, { ...leakyResult({}), messages: [] }),
    /wrote nothing/,
  );
});

test("the conformance rules reject a summary that is really the payload", () => {
  assert.doesNotThrow(() => assertBoundedSummary(LEAKY_METHOD, leakyResult({})));
  assert.throws(() => assertBoundedSummary(LEAKY_METHOD, leakyResult({ summary: THING })));
  // Smaller but not smaller *enough* is still a leak if it is the same data.
  assert.throws(
    () => assertBoundedSummary(LEAKY_METHOD, leakyResult({ summary: { ...THING, label: "A thing" } })),
  );
});
