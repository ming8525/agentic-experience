/**
 * The capabilities, as tools — and the harness behaviour that lets them
 * return everything.
 *
 * Returning a whole result instead of a hand-written summary is only safe
 * because `deepagents` evicts an oversized tool result to a file and leaves
 * the path in its place. That is somebody else's code, so the second half of
 * this file pins it the way `a2ui-renderer-contract.test.ts` pins the
 * renderer: if an upgrade changes the threshold, the path or the preview, the
 * failure shows up here rather than as a context that quietly stopped fitting.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import { createSurfaceAgent, TOOL_RESULT_TOKEN_LIMIT } from "@agentic-workspace/runtime/agent/surface-agent.js";
import { dataModelWrite, type InvokeResult } from "@agentic-workspace/core/capability/host.js";
import { FOOD_SCOPE } from "./support/example-scopes.js";
import { FOOD_SURFACE_ID } from "./support/food-turns.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

const scoped = createScopedCatalog({
  id: FOOD_SCOPE.catalogId,
  componentNames: FOOD_SCOPE.componentNames,
  functionNames: FOOD_SCOPE.functionNames,
});

const TURN = { userIntent: "find me somewhere", history: [], surfaceId: FOOD_SURFACE_ID };

/** An agent over a stubbed Host, so a result of any size can be arranged. */
function agentOver(rows: unknown[], script: readonly ScriptStep[]) {
  const model = new ScriptedModel(script);
  const agent = createSurfaceAgent({
    scope: FOOD_SCOPE,
    scoped,
    model,
    identityPaths: [],
    invoke: (): InvokeResult => ({
      ok: true,
      replayed: false,
      messages: [dataModelWrite(FOOD_SURFACE_ID, "/result/restaurants", rows)],
    }),
  });
  return { agent, model };
}

const SMALL = [{ id: "r-1", name: "Shu Flavor House", cuisine: "Sichuan", etaMinutes: 28 }];

/** Comfortably past `TOOL_RESULT_TOKEN_LIMIT * 4` characters. */
const HUGE = Array.from({ length: 400 }, (_, index) => ({
  id: `r-${index}`,
  name: `Restaurant number ${index}`,
  cuisine: "Sichuan",
  blurb: "A long description that exists only to make this result large enough to be evicted.",
}));

test("a tool result names its paths first and repeats them last", async () => {
  // Written for `createContentPreview`, which keeps five lines from the head
  // and five from the tail. Both ends have to be worth reading on their own,
  // because when the result is evicted they are all that survives.
  const { agent, model } = agentOver(SMALL, [
    { calls: "searchRestaurants", args: { query: "sichuan" } },
    { says: "ok" },
  ]);
  await agent.generate(TURN).catch(() => {});
  const seen = model.seen.at(-1)!;
  const lines = seen.slice(seen.indexOf("searchRestaurants ran")).split("\n");
  assert.match(lines[0]!, /^searchRestaurants ran: 1 item at \/result\/restaurants\.$/);
  assert.match(lines.at(-1)!, /^\(end of searchRestaurants: 1 item at \/result\/restaurants\)$/);
});

test("a tool result is pretty-printed, because a one-line one is cut without saying so", async () => {
  // `createContentPreview` takes the `lines.length <= 10` branch for a single
  // line and returns it truncated at 1000 characters with no notice at all.
  // Multi-line output is what makes the truncation visible, so this asserts
  // the formatting rather than treating it as cosmetic. Reported upstream.
  const { agent, model } = agentOver(SMALL, [
    { calls: "searchRestaurants", args: { query: "sichuan" } },
    { says: "ok" },
  ]);
  await agent.generate(TURN).catch(() => {});
  assert.match(model.seen.at(-1)!, /\{\n {2}"\/result\/restaurants": \[/);
});

test("an oversized tool result is evicted to a file the model can read", async () => {
  const { agent, model } = agentOver(HUGE, [
    { calls: "searchRestaurants", args: { query: "sichuan" } },
    { says: "There are a lot." },
  ]);
  await agent.generate(TURN).catch(() => {});
  const seen = model.seen.at(-1)!;

  assert.match(seen, /Tool result too large/);
  assert.match(seen, /\/large_tool_results\//, "the path the model reads back");
  assert.match(seen, /read_file/, "and the tool it reads it with");
  assert.match(seen, /\.\.\. \[\d+ lines truncated\] \.\.\./, "the preview must admit it is one");
  // The full blurb is what was taken out; the first line is what was kept.
  assert.ok(!seen.includes("Restaurant number 399"), "the tail of the data should be gone");
  assert.match(seen, /searchRestaurants ran: 400 items at \/result\/restaurants\./);
  assert.ok(model.boundTools.includes("read_file"));
});

test("an ordinary result stays in the context, so a turn costs one round trip", async () => {
  // The middleware's default limit is 20000 tokens — around 80 KB — which
  // nothing here approaches, so at the default the eviction above would never
  // run and this would pass vacuously. Both tests only mean something because
  // the limit sits between the two sizes.
  const { agent, model } = agentOver(SMALL, [
    { calls: "searchRestaurants", args: { query: "sichuan" } },
    { says: "ok" },
  ]);
  await agent.generate(TURN).catch(() => {});
  assert.ok(!model.seen.at(-1)!.includes("Tool result too large"));
  assert.ok(JSON.stringify(SMALL).length < TOOL_RESULT_TOKEN_LIMIT * 4);
  assert.ok(JSON.stringify(HUGE).length > TOOL_RESULT_TOKEN_LIMIT * 4);
});
