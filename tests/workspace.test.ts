/**
 * What the model is told about the screen between turns.
 *
 * The conversation keeps sentences, so without this the model starts every
 * turn blind to the surface it is about to replace — and, worse, blind to
 * anything the user has edited. No capability returns "the quantity is three
 * now", and calling one again would overwrite it rather than recover it.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  describeWorkspace,
  readWorkspace,
  workspacePathsOf,
  WORKSPACE_INLINE_LIMIT,
} from "@agentic-workspace/runtime/agent/workspace.js";
import { FOOD_SCOPE } from "./support/example-scopes.js";

/** A data model as a plain map, which is all `readWorkspace` asks for. */
function modelOf(values: Record<string, unknown>) {
  return { get: (path: string) => values[path] };
}

test("the paths come from the contract, not from walking the tree", () => {
  // Derived, so a region the app never declared cannot reach the model's
  // context just by existing in the data model — `/view`, for one.
  const paths = workspacePathsOf(FOOD_SCOPE.methods);
  assert.deepEqual([...paths],
    ["/draft/order", "/result/menu", "/result/order", "/result/restaurants"]);
  assert.ok(!paths.some((path) => path.startsWith("/view")));
});

test("a draft the user edited is in the snapshot, because nothing else can report it", () => {
  const draft = { restaurantId: "r-shuwei", lines: [{ itemId: "m-mapo", quantity: 3, checked: true }] };
  const snapshot = readWorkspace(modelOf({ "/draft/order": draft }), ["/draft/order", "/result/menu"]);
  assert.deepEqual(snapshot.entries, { "/draft/order": draft });
  assert.equal(snapshot.inlined, true);
  const text = describeWorkspace(snapshot)!;
  assert.match(text, /the user may have edited \/draft since/);
  assert.match(text, /"quantity": 3/);
});

test("the last turn's result is in the snapshot too, because the transcript drops tool results", () => {
  const rows = [{ id: "r-1", name: "Shu Flavor House" }];
  const snapshot = readWorkspace(modelOf({ "/result/restaurants": rows }), ["/result/restaurants"]);
  assert.match(describeWorkspace(snapshot)!, /Shu Flavor House/);
});

test("an empty or unpopulated region is left out rather than sent as null", () => {
  const snapshot = readWorkspace(
    modelOf({ "/result/restaurants": [], "/draft/order": undefined, "/result/menu": null }),
    ["/result/restaurants", "/draft/order", "/result/menu"],
  );
  assert.deepEqual(snapshot.entries, {});
  assert.equal(describeWorkspace(snapshot), undefined, "an empty screen says nothing at all");
});

test("a snapshot too large to send reports its paths and says the values were withheld", () => {
  // Honest rather than useful: the model is told the data exists and where to
  // bind, and nothing is silently truncated. Making it useful needs a
  // `read_workspace(path)` tool, which is deliberately absent until there is
  // data big enough to exercise it — the map's, not the food scope's.
  const big = Array.from({ length: 500 }, (_, index) => ({ id: index, name: `Place ${index}` }));
  const snapshot = readWorkspace(modelOf({ "/result/restaurants": big }), ["/result/restaurants"]);
  assert.equal(snapshot.inlined, false);
  const text = describeWorkspace(snapshot)!;
  assert.match(text, /currently holds data at: \/result\/restaurants/);
  assert.match(text, /too large to include here/);
  assert.ok(!text.includes("Place 499"), "no half a list");
  assert.ok(JSON.stringify(big, null, 2).length > WORKSPACE_INLINE_LIMIT);
});
