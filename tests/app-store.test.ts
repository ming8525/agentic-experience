/**
 * An app as it is saved and read back: the definition is checked on the way
 * in and on the way out, and a damaged record says what is wrong with it.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { AppDefinitionError, definitionFromAddress, parseDefinition, portalMismatch, type MapAppDefinition } from "@agentic-workspace/runtime/app-definition.js";
import { createAppStore } from "@agentic-workspace/runtime/app-store.js";

const CHICAGO: MapAppDefinition = {
  title: "芝加哥案件查询",
  map: { portal: "https://devext.arcgis.com", itemId: "6ff29945e7264bb8a07bf2f6668a0588" },
  intent: "帮助用户了解芝加哥的案件。",
};

/** `Storage`, over a Map, in insertion order. */
function memoryStorage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() { return entries.size; },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, String(value)),
    removeItem: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  };
}

function clock(...times: string[]) {
  let index = 0;
  return () => new Date(times[Math.min(index++, times.length - 1)]!);
}

test("a saved app is the definition, an id, a format version and when it was saved — nothing about the map's contents", () => {
  const storage = memoryStorage();
  const store = createAppStore(storage, { now: clock("2026-11-06T10:20:00Z"), newId: () => "a7f3c2" });
  const app = store.save(CHICAGO);

  assert.deepEqual(JSON.parse(storage.getItem("agentic-workspace/app/a7f3c2")!), {
    id: "a7f3c2",
    version: 1,
    savedAt: "2026-11-06T10:20:00.000Z",
    definition: CHICAGO,
  });
  assert.deepEqual(store.get("a7f3c2"), { id: "a7f3c2", app });
  assert.equal(store.get("missing"), null);
});

test("saving under an id replaces that app; the list is newest first", () => {
  let next = 0;
  const store = createAppStore(memoryStorage(), {
    now: clock("2026-11-06T10:00:00Z", "2026-11-06T11:00:00Z", "2026-11-06T12:00:00Z"),
    newId: () => `app${++next}`,
  });
  store.save(CHICAGO);
  store.save({ ...CHICAGO, title: "第二个" });
  store.save({ ...CHICAGO, title: "改过的" }, "app1");

  assert.deepEqual(store.list().map((entry) => "app" in entry && [entry.id, entry.app.definition.title]), [
    ["app1", "改过的"],
    ["app2", "第二个"],
  ]);
  store.remove("app1");
  assert.deepEqual(store.list().map((entry) => entry.id), ["app2"]);
});

test("a definition that would have to be guessed about is refused before it is saved", () => {
  const store = createAppStore(memoryStorage());
  const refused = (definition: unknown, reason: RegExp) =>
    assert.throws(() => store.save(definition as MapAppDefinition), (error: unknown) => error instanceof AppDefinitionError && reason.test(error.message));

  refused({ ...CHICAGO, map: { ...CHICAGO.map, itemId: "ChicagoCr" } }, /not a portal item id/);
  refused({ ...CHICAGO, map: { ...CHICAGO.map, portal: "http://devext.arcgis.com" } }, /not https/);
  refused({ ...CHICAGO, intent: "  " }, /intent is missing or empty/);
  refused({ ...CHICAGO, intent: "x".repeat(2001) }, /2001 characters; at most 2000/);
  assert.deepEqual(createAppStore(memoryStorage()).list(), []);
});

test("what is saved is normalised: a trailing slash, an upper-case id, surrounding space", () => {
  assert.deepEqual(parseDefinition({
    title: "  ",
    map: { portal: "https://devext.arcgis.com/", itemId: "6FF29945E7264BB8A07BF2F6668A0588" },
    intent: "  帮助用户了解芝加哥的案件。\n",
  }), { map: CHICAGO.map, intent: CHICAGO.intent });
});

test("a damaged record is listed with what is wrong, and does not hide the others", () => {
  const storage = memoryStorage();
  const store = createAppStore(storage, { newId: () => "good" });
  store.save(CHICAGO);
  storage.setItem("agentic-workspace/app/torn", "{\"id\":\"torn\"");
  storage.setItem("agentic-workspace/app/future", JSON.stringify({ id: "future", version: 2, savedAt: "2026-11-06T00:00:00Z", definition: CHICAGO }));
  storage.setItem("agentic-workspace/app/moved", JSON.stringify({ id: "elsewhere", version: 1, savedAt: "2026-11-06T00:00:00Z", definition: CHICAGO }));
  storage.setItem("someone-else's-key", "not ours");

  const byId = Object.fromEntries(store.list().map((entry) => [entry.id, "error" in entry ? entry.error : "ok"]));
  assert.deepEqual(byId, {
    good: "ok",
    torn: "The saved app is not valid JSON.",
    future: "The saved app has format version 2; this page reads version 1.",
    moved: "The record under \"moved\" says its id is \"elsewhere\".",
  });
});

test("an address binds a map to try without saving, through the same checks", () => {
  assert.equal(definitionFromAddress(""), null);
  const tried = definitionFromAddress("?webmap=6ff29945e7264bb8a07bf2f6668a0588&intent=%E6%A1%88%E4%BB%B6");
  assert.deepEqual(tried, { map: { portal: "https://devext.arcgis.com", itemId: CHICAGO.map.itemId }, intent: "案件" });
  assert.throws(() => definitionFromAddress("?webmap=abc"), /not a portal item id/);
});

test("an app opens only under a sign-in to the portal its map is on, and says both when not", () => {
  assert.equal(portalMismatch("https://devext.arcgis.com", "https://devext.arcgis.com"), null);
  assert.equal(portalMismatch("https://devext.arcgis.com", "https://DEVEXT.arcgis.com/"), null, "the same portal written differently");
  assert.equal(
    portalMismatch("https://devext.arcgis.com", "https://www.arcgis.com"),
    "This app's map is on https://devext.arcgis.com, and you are signed in to https://www.arcgis.com. Sign out, and sign in to https://devext.arcgis.com to open it.",
  );
  assert.match(portalMismatch("https://devext.arcgis.com", null)!, /there is no sign-in/);
});
