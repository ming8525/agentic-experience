/**
 * The handoff between the two programs, which is a file rather than a call.
 *
 * The builder writes a scope here and the app reads it back; nothing else
 * crosses. So what has to be true of this module is not "it round-trips" —
 * `JSON.parse` round-trips — but that **reading is a checkpoint**. Storage was
 * written by an earlier build, possibly against a registry that has since
 * changed, possibly by whoever had devtools open. It is untrusted input in the
 * same sense model output is.
 *
 * The case worth the most here is the one that looks like a bug and is not: an
 * app saved when a provider existed, opened by a build where it does not. It
 * is refused, by name, rather than quietly trimmed — a scope pins no registry
 * version, so this read is the only place the mismatch can surface at all.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createCapabilityRegistry } from "@agentic-workspace/core/capability/registry.js";
import { createAppStore, ENVELOPE_VERSION, STORAGE_KEY } from "@agentic-workspace/web/apps/store.js";
import { SAMPLE_PROVIDERS } from "@agentic-workspace/providers/registry.js";
import rawFoodCapabilities from "@agentic-workspace/providers/food/food-capabilities.json";
import { FOOD_SCOPE, PLACE_SCOPE } from "./support/example-scopes.js";

/** Enough `Storage` for the store, and nothing the store does not use. */
function memoryStorage(seed: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(seed));
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, value),
  };
}

const clock = () => "2026-11-02T10:00:00.000Z";

test("a saved scope reads back as the same scope", () => {
  const store = createAppStore(SAMPLE_PROVIDERS.capabilities, memoryStorage(), clock);
  const entry = store.save(FOOD_SCOPE, "Lunch");

  assert.equal(entry.id, FOOD_SCOPE.id);
  assert.equal(entry.title, "Lunch");
  assert.equal(entry.createdAt, clock());

  const loaded = store.read(FOOD_SCOPE.id);
  assert.ok(loaded?.ok);
  // Deep-equal through JSON is the claim that matters: the app gets the scope
  // the builder submitted, not a React-side object that happens to be nearby.
  assert.deepEqual(loaded.scope, FOOD_SCOPE);
});

test("one app per id — saving again replaces it and keeps its title", () => {
  const storage = memoryStorage();
  let at = "2026-11-02T10:00:00.000Z";
  const store = createAppStore(SAMPLE_PROVIDERS.capabilities, storage, () => at);
  store.save(FOOD_SCOPE, "Lunch");
  at = "2026-11-02T11:00:00.000Z";
  store.save(FOOD_SCOPE);

  const [only] = store.list();
  assert.equal(store.list().length, 1);
  assert.equal(only!.title, "Lunch", "a re-submission must not throw away the user's name for it");
  assert.equal(only!.createdAt, "2026-11-02T10:00:00.000Z");
  assert.equal(only!.updatedAt, at);
});

test("the list is most-recent first", () => {
  const storage = memoryStorage();
  let at = "2026-11-02T10:00:00.000Z";
  const store = createAppStore(SAMPLE_PROVIDERS.capabilities, storage, () => at);
  store.save(FOOD_SCOPE);
  at = "2026-11-02T12:00:00.000Z";
  store.save(PLACE_SCOPE);
  assert.deepEqual(store.list().map((app) => app.id), [PLACE_SCOPE.id, FOOD_SCOPE.id]);
});

test("a scope naming a capability this build no longer provides is refused, by name", () => {
  // Saved by a build with both providers; opened by one that only has food.
  const storage = memoryStorage();
  createAppStore(SAMPLE_PROVIDERS.capabilities, storage, clock).save(PLACE_SCOPE);

  const foodOnly = createAppStore(createCapabilityRegistry([rawFoodCapabilities]), storage, clock);
  const loaded = foodOnly.read(PLACE_SCOPE.id);
  assert.ok(loaded && !loaded.ok);
  assert.match(loaded.error, /findPlaces/);
  // Still listed. "Cannot be opened by this build" is a thing the user should
  // see about an app they have, not an app that silently disappeared.
  assert.deepEqual(foodOnly.list().map((app) => app.id), [PLACE_SCOPE.id]);
});

test("a stored scope that is not a scope at all is refused rather than thrown past", () => {
  const storage = memoryStorage({
    [STORAGE_KEY]: JSON.stringify({
      version: ENVELOPE_VERSION,
      apps: [{
        id: "junk",
        title: "Junk",
        createdAt: clock(),
        updatedAt: clock(),
        scope: { id: "junk", version: "1", catalogId: "x", methods: "not an array" },
      }],
    }),
  });
  const loaded = createAppStore(SAMPLE_PROVIDERS.capabilities, storage, clock).read("junk");
  assert.ok(loaded && !loaded.ok);
  assert.match(loaded.error, /scope\.methods/);
});

test("unreadable or older storage reads as empty rather than as a page that cannot open", () => {
  const broken = createAppStore(SAMPLE_PROVIDERS.capabilities, memoryStorage({ [STORAGE_KEY]: "{not json" }), clock);
  assert.deepEqual(broken.list(), []);

  const older = createAppStore(
    SAMPLE_PROVIDERS.capabilities,
    memoryStorage({ [STORAGE_KEY]: JSON.stringify({ version: 0, apps: [{ id: "a" }] }) }),
    clock,
  );
  assert.deepEqual(older.list(), []);

  // An entry missing the fields the envelope promises is dropped, not trusted
  // as far as `read`, because `list` is what the index renders.
  const partial = createAppStore(
    SAMPLE_PROVIDERS.capabilities,
    memoryStorage({ [STORAGE_KEY]: JSON.stringify({ version: ENVELOPE_VERSION, apps: [{ id: "a" }, 7, null] }) }),
    clock,
  );
  assert.deepEqual(partial.list(), []);
});

test("rename and remove", () => {
  const store = createAppStore(SAMPLE_PROVIDERS.capabilities, memoryStorage(), clock);
  store.save(FOOD_SCOPE);
  store.rename(FOOD_SCOPE.id, "Weekday lunch");
  assert.equal(store.find(FOOD_SCOPE.id)!.title, "Weekday lunch");
  store.rename("nobody", "ignored");
  store.remove(FOOD_SCOPE.id);
  assert.deepEqual(store.list(), []);
  assert.equal(store.read(FOOD_SCOPE.id), undefined);
});

test("equal storage gives back the same array", () => {
  // `list` is a `useSyncExternalStore` snapshot and React compares snapshots
  // by identity, so a fresh array per call is an infinite render loop — which
  // is how this was found, as a blank app page and a depth-exceeded error.
  const store = createAppStore(SAMPLE_PROVIDERS.capabilities, memoryStorage(), clock);
  assert.equal(store.list(), store.list());
  store.save(FOOD_SCOPE);
  const after = store.list();
  assert.equal(after, store.list());
  assert.notEqual(after.length, 0);
});

test("a write tells the subscribers", () => {
  const store = createAppStore(SAMPLE_PROVIDERS.capabilities, memoryStorage(), clock);
  let calls = 0;
  const stop = store.subscribe(() => { calls += 1; });
  store.save(FOOD_SCOPE);
  store.remove(FOOD_SCOPE.id);
  assert.equal(calls, 2);
  stop();
  store.save(FOOD_SCOPE);
  assert.equal(calls, 2);
});
