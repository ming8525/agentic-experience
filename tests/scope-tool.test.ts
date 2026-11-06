/**
 * The tool a builder submits an app through, with no model involved.
 *
 * Two things are being checked, and they are the two halves of "the schema is
 * the contract, the handler is the gate": the schema offers exactly what exists
 * (derived from the registry and from ui-core, never retyped), and the handler
 * refuses everything the schema cannot prevent — with a message naming what to
 * change, because that message is the only repair mechanism there is.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { A2UI_BASIC_COMPONENTS, A2UI_BASIC_FUNCTIONS } from "@agentic-ui-experience/ui-core";

import {
  BUILT_SCOPE_VERSION,
  catalogIdFor,
  createScopeToolSpec,
  readScopeSubmission,
  SCOPE_TOOL_NAME,
  scopeToJson,
} from "@agentic-workspace/builder/scope-tool.js";
import { ContractError } from "@agentic-workspace/core/capability/read-contract.js";
import { SAMPLE_PROVIDERS } from "@agentic-workspace/providers/registry.js";
import { assertScopeCanRender } from "@agentic-workspace/core/scope/can-render.js";
import { parseAppScope } from "@agentic-workspace/core/scope/load-scope.js";

const spec = createScopeToolSpec(SAMPLE_PROVIDERS.capabilities);

/** A submission for a narrow walking app: the map only, nothing about food. */
const CAFE_WALKS = {
  id: "cafe-walks",
  intent: "Help the user find cafes nearby and keep a short walking route.",
  capabilities: ["findPlaces", "saveRoute"],
  componentNames: ["Text", "Column", "List", "Button", "CheckBox", "TextField"],
  functionNames: ["formatString", "pluralize"],
};

function properties(): Record<string, { items?: { enum?: string[] } }> {
  return (spec.parameters as { properties: Record<string, { items?: { enum?: string[] } }> }).properties;
}

function refusal(args: unknown): string {
  try {
    readScopeSubmission(args, SAMPLE_PROVIDERS.capabilities);
  } catch (error) {
    assert.ok(error instanceof ContractError, `expected a ContractError, got ${String(error)}`);
    return error.message;
  }
  return assert.fail("the submission was accepted, but it should have been refused");
}

test("the schema offers exactly what exists, rather than a copy of it", () => {
  assert.equal(spec.name, SCOPE_TOOL_NAME);
  assert.deepEqual(properties()["capabilities"]!.items!.enum, [...SAMPLE_PROVIDERS.capabilities.names]);
  assert.deepEqual(properties()["componentNames"]!.items!.enum, [...A2UI_BASIC_COMPONENTS]);
  assert.deepEqual(properties()["functionNames"]!.items!.enum, [...A2UI_BASIC_FUNCTIONS]);
  // Both providers, so an app may reach across them.
  assert.ok(SAMPLE_PROVIDERS.capabilities.names.includes("createOrder"));
  assert.ok(SAMPLE_PROVIDERS.capabilities.names.includes("findPlaces"));
});

test("neither the version nor the catalog id is the model's to choose", () => {
  const offered = Object.keys(properties());
  assert.ok(!offered.includes("version"));
  assert.ok(!offered.includes("catalogId"));

  const scope = readScopeSubmission(CAFE_WALKS, SAMPLE_PROVIDERS.capabilities);
  assert.equal(scope.version, BUILT_SCOPE_VERSION);
  assert.equal(scope.catalogId, catalogIdFor("cafe-walks"));
});

test("an accepted submission is a scope the app can serve", () => {
  const scope = readScopeSubmission(CAFE_WALKS, SAMPLE_PROVIDERS.capabilities);
  assert.deepEqual(scope.methods.map((method) => method.name), ["findPlaces", "saveRoute"]);
  // Everything enforceable came from the registry, not from the submission.
  const saveRoute = scope.methods.find((method) => method.name === "saveRoute")!;
  assert.equal(saveRoute.effect, "write");
  assert.equal(saveRoute.confirm, true);
  assert.equal(saveRoute.output.path, "/result/route");

  // And it round-trips: the JSON this produces loads back to the same scope,
  // which is what makes a produced app a file someone can keep.
  assert.deepEqual(parseAppScope(JSON.parse(scopeToJson(scope)), SAMPLE_PROVIDERS.capabilities), scope);
  assert.doesNotThrow(() => assertScopeCanRender(scope));

  // The point of the slice: a scope is enough to build the thing that runs it.
  const app = SAMPLE_PROVIDERS.open(scope.methods);
  assert.deepEqual(app.host.methods.map((method) => method.name), ["findPlaces", "saveRoute"]);
  // A map is also a thing on screen, so the provider contributes a panel. The
  // runner never asks for one by name — this is the whole of how it gets drawn.
  assert.deepEqual(app.panels.map((panel) => panel.provider), ["place-map"]);
});

test("a capability nothing provides is refused with the list of what does exist", () => {
  const message = refusal({ ...CAFE_WALKS, capabilities: ["findPlaces", "bookTable"] });
  assert.match(message, /"bookTable", which nothing provides/);
  assert.match(message, new RegExp(SAMPLE_PROVIDERS.capabilities.names.join(", ")));
});

test("a component the catalog does not have is refused", () => {
  assert.match(
    refusal({ ...CAFE_WALKS, componentNames: [...CAFE_WALKS.componentNames, "Map"] }),
    /componentNames names what the catalog does not have: Map/,
  );
});

test("a capability whose precondition no chosen capability establishes is refused, naming the one to add", () => {
  // focusPlace needs "places", which findPlaces provides. Choosing it alone
  // ships a button that could only ever be refused in the user's session.
  const message = refusal({ ...CAFE_WALKS, capabilities: ["focusPlace"] });
  assert.match(message, /chooses focusPlace, which needs "places"/);
  assert.match(message, /findPlaces/);
});

test("a precondition established outside the registry is not treated as a missing capability", () => {
  // `describeSelection` needs a selection, which is the user clicking a pin —
  // not a capability. A one-capability app over it is legitimate, and the Host
  // is what refuses the call until the click happens.
  const scope = readScopeSubmission({
    ...CAFE_WALKS,
    id: "pin-reader",
    capabilities: ["describeSelection"],
  }, SAMPLE_PROVIDERS.capabilities);
  assert.deepEqual(scope.methods.map((method) => method.name), ["describeSelection"]);
  assert.deepEqual(SAMPLE_PROVIDERS.capabilities.get("describeSelection")!.requires, ["selection"]);
});

test("a component subset that cannot draw the chosen shapes is refused", () => {
  const message = refusal({ ...CAFE_WALKS, componentNames: ["Text", "Button", "CheckBox", "TextField"] });
  assert.match(message, /\/result\/places/);
  assert.match(message, /List, Row, Column/);
});

test("a write with no Button is refused before the app is ever run", () => {
  assert.match(
    refusal({ ...CAFE_WALKS, componentNames: ["Text", "Column", "List", "CheckBox", "TextField"] }),
    /chooses the write saveRoute.*Add Button/s,
  );
});

test("an id that could not be a catalog URL is refused", () => {
  assert.match(refusal({ ...CAFE_WALKS, id: "Cafe Walks!" }), /must be a short lowercase slug/);
});

test("a re-wording may change the wording and nothing else", () => {
  const scope = readScopeSubmission({
    ...CAFE_WALKS,
    descriptions: [{ capability: "saveRoute", description: "Keep this walk for later." }],
  }, SAMPLE_PROVIDERS.capabilities);
  const saveRoute = scope.methods.find((method) => method.name === "saveRoute")!;
  assert.equal(saveRoute.description, "Keep this walk for later.");
  // The shape is still the provider's: the re-wording had no way to touch it.
  assert.deepEqual(saveRoute.output, SAMPLE_PROVIDERS.capabilities.get("saveRoute")!.output);
  assert.equal(saveRoute.confirm, true);
});

test("re-wording a capability the app did not choose is refused", () => {
  assert.match(
    refusal({
      ...CAFE_WALKS,
      descriptions: [{ capability: "createOrder", description: "Order the coffee." }],
    }),
    /re-words "createOrder", which this app does not use/,
  );
});

test("an app may reach across both providers", () => {
  const scope = readScopeSubmission({
    id: "lunch-run",
    intent: "Find a cafe nearby, then order from it.",
    capabilities: ["findPlaces", "searchRestaurants", "getMenu", "createOrder"],
    componentNames: ["Text", "Column", "List", "Button", "CheckBox", "TextField"],
    functionNames: ["formatString", "formatCurrency", "divide"],
  }, SAMPLE_PROVIDERS.capabilities);

  const app = SAMPLE_PROVIDERS.open(scope.methods);
  // Two providers, one of which has something to draw. The food provider is
  // present only as routed methods, which is all a provider owes an app.
  assert.deepEqual(app.panels.map((panel) => panel.provider), ["place-map"]);
  assert.deepEqual(new Set(app.host.methods.map((method) => method.name)), new Set(scope.methods.map((method) => method.name)));
  // One Host over both, routing by action name — which is all a generated
  // surface ever emits.
  const result = app.host.invoke("builder-test", {
    method: "findPlaces",
    args: { category: "cafe" },
    origin: "agent",
  });
  assert.equal(result.ok, true);
  const order = app.host.invoke("builder-test", {
    method: "createOrder",
    args: { restaurantId: "r-shuwei", lines: [{ itemId: "m-mapo", checked: true }] },
    origin: "user-action",
    nonce: "n-1",
  });
  assert.equal(order.ok, true);
});
