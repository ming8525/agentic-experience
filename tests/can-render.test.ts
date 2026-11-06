/**
 * The check that a scope's components can draw its capabilities' shapes.
 *
 * Both halves matter equally: the two hand-written app scopes pass, and each
 * rule is aimed at a scope built to break exactly it. A rule nothing can fail
 * is not a check, and this one is the only thing standing between "a generated
 * scope is well formed" and "a generated screen can be drawn at all".
 */

import assert from "node:assert/strict";
import test from "node:test";

import { ContractError } from "@agentic-workspace/core/capability/read-contract.js";
import { assertScopeCanRender } from "@agentic-workspace/core/scope/can-render.js";
import type { AppScope } from "@agentic-workspace/core/scope/contract.js";
import { FOOD_CAPABILITIES, FOOD_SCOPE } from "./support/example-scopes.js";
import { parseAppScope } from "@agentic-workspace/core/scope/load-scope.js";
import { PLACE_CAPABILITIES, PLACE_SCOPE } from "./support/example-scopes.js";
import { createCapabilityRegistry } from "@agentic-workspace/core/capability/registry.js";
import { SCANNER_CAPABILITIES_RAW } from "./support/scanner-provider.js";

const SCANNER = createCapabilityRegistry([SCANNER_CAPABILITIES_RAW]);

interface Over {
  readonly registry: ReturnType<typeof createCapabilityRegistry>;
  readonly capabilities: readonly string[];
  readonly componentNames: readonly string[];
}

function scope({ registry, capabilities, componentNames }: Over): AppScope {
  return parseAppScope({
    id: "under-test",
    version: "0.0.0",
    catalogId: "https://agentic-workspace.invalid/scopes/under-test/catalog.json",
    componentNames,
    functionNames: ["formatString"],
    intent: "Rule under test.",
    methods: capabilities.map((capability) => ({ capability })),
  }, registry);
}

/** Runs the check and returns the refusal, failing if there is not one. */
function refusal(over: Over): string {
  try {
    assertScopeCanRender(scope(over));
  } catch (error) {
    assert.ok(error instanceof ContractError, `expected a ContractError, got ${String(error)}`);
    return error.message;
  }
  return assert.fail("the scope was accepted, but the rule under test should have refused it");
}

test("both hand-written app scopes can draw what they chose", () => {
  // They are loaded through this check already — `food-scope.ts` and
  // `place-scope.ts` call it at module load — so this records the intent
  // rather than re-deriving it, and fails loudly if that call is ever removed.
  assert.doesNotThrow(() => assertScopeCanRender(FOOD_SCOPE));
  assert.doesNotThrow(() => assertScopeCanRender(PLACE_SCOPE));
});

test("a scope with no Text component is refused", () => {
  assert.match(
    refusal({ registry: FOOD_CAPABILITIES, capabilities: ["searchRestaurants"], componentNames: ["Column"] }),
    /chooses no Text component/,
  );
});

test("an array output with no repeater is refused, naming the array and the components to add", () => {
  // searchRestaurants writes /result/restaurants as object[]; Card wraps one
  // child and cannot repeat.
  const message = refusal({
    registry: FOOD_CAPABILITIES,
    capabilities: ["searchRestaurants"],
    componentNames: ["Text", "Card"],
  });
  assert.match(message, /searchRestaurants/);
  assert.match(message, /\/result\/restaurants/);
  assert.match(message, /List, Row, Column/);
});

test("a nested array inside a non-array output is caught too", () => {
  // describeSelection writes an object, whose `neighbours` field is the array.
  // Only the nested walk finds this one.
  const message = refusal({
    registry: PLACE_CAPABILITIES,
    capabilities: ["describeSelection"],
    componentNames: ["Text", "Card"],
  });
  assert.match(message, /\/result\/selection\/neighbours/);
});

test("an editable boolean with no CheckBox is refused", () => {
  // getMenu seeds /draft/order, whose lines carry `checked`.
  const message = refusal({
    registry: FOOD_CAPABILITIES,
    capabilities: ["getMenu"],
    componentNames: ["Text", "List", "TextField"],
  });
  assert.match(message, /checked/);
  assert.match(message, /Add CheckBox/);
});

test("an editable free-text field with no TextField is refused, and an identity string is not", () => {
  const message = refusal({
    registry: FOOD_CAPABILITIES,
    capabilities: ["getMenu"],
    componentNames: ["Text", "List", "CheckBox"],
  });
  // The first non-identity string in the draft, which is `restaurantName` — a
  // display copy rather than something the user types. The rule cannot tell the
  // two apart and deliberately errs toward being able to edit it; see
  // `can-render.ts`. `restaurantId` beside it is declared identity and is
  // never what gets named.
  assert.match(message, /\/draft\/order\/restaurantName/);
  assert.doesNotMatch(message, /restaurantId/);
  assert.match(message, /Add TextField/);

  // The same scope with TextField added passes, which is only possible if the
  // identity strings beside it were not also demanding an input.
  assert.doesNotThrow(() => assertScopeCanRender(scope({
    registry: FOOD_CAPABILITIES,
    capabilities: ["getMenu"],
    componentNames: ["Text", "List", "CheckBox", "TextField"],
  })));
});

test("a write with no Button is refused", () => {
  const message = refusal({
    registry: SCANNER,
    capabilities: ["connectScanner"],
    componentNames: ["Text", "Column"],
  });
  assert.match(message, /connectScanner/);
  assert.match(message, /Add Button/);
});

test("the floor is a floor: the narrowest passing scope is small", () => {
  // Nothing demands Card, Divider or any function. A scope that satisfies the
  // declared shapes passes even if it would make a plain-looking app.
  assert.doesNotThrow(() => assertScopeCanRender(scope({
    registry: PLACE_CAPABILITIES,
    capabilities: ["findPlaces"],
    componentNames: ["Text", "Column", "CheckBox", "TextField"],
  })));
});
