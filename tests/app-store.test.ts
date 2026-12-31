/**
 * An app as it is saved and read back: the definition is checked on the way
 * in and on the way out, and a damaged record says what is wrong with it.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { AppDefinitionError, DEFAULT_INTENT, definitionFromAddress, parseDefinition, portalMismatch, type MapAppDefinition } from "@agentic-workspace/definition/app-definition.js";
import { appFile, createAppStore } from "@agentic-workspace/definition/app-store.js";

const CHICAGO: MapAppDefinition = {
  title: "芝加哥案件查询",
  map: { portal: "https://devext.arcgis.com", itemId: "6ff29945e7264bb8a07bf2f6668a0588" },
  intent: "帮助用户了解芝加哥的案件。",
  starters: ["哪类案件最多？"],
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

test("a saved app is the definition, an id, a format version and when it was saved, replaced under its id, listed newest first; it goes to another browser as a file of its definition alone, saved there under a new id", () => {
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

  // Saving under an id replaces that app; the list is newest first.
  const later = createAppStore(storage, { now: clock("2026-11-06T11:00:00Z", "2026-11-06T12:00:00Z"), newId: () => "b8e4d1" });
  later.save({ ...CHICAGO, title: "第二个" });
  later.save({ ...CHICAGO, title: "改过的" }, "a7f3c2");
  assert.deepEqual(later.list().map((entry) => "app" in entry && [entry.id, entry.app.definition.title]), [
    ["a7f3c2", "改过的"],
    ["b8e4d1", "第二个"],
  ]);
  later.remove("a7f3c2");
  assert.deepEqual(later.list().map((entry) => entry.id), ["b8e4d1"]);

  // A file holds the definition alone, nothing of this browser's record; imported, it is a new app, never a replacement.
  const file = appFile(app);
  assert.equal(file.name, "芝加哥案件查询.app.json");
  assert.deepEqual(JSON.parse(file.text), CHICAGO);
  const elsewhere = createAppStore(memoryStorage(), { newId: () => "c9d0e1" });
  elsewhere.save(CHICAGO, "a7f3c2");
  const imported = elsewhere.importFile(file.text);
  assert.deepEqual([imported.id, imported.definition], ["c9d0e1", CHICAGO]);
  assert.deepEqual(elsewhere.list().map((entry) => entry.id).sort(), ["a7f3c2", "c9d0e1"]);
  // Read only through parseDefinition: what is not a definition is refused, with why, and nothing is saved.
  const refused = (text: string, reason: RegExp) =>
    assert.throws(() => elsewhere.importFile(text), (error: unknown) => error instanceof AppDefinitionError && reason.test(error.message));
  refused("{\"map\":", /not valid JSON/);
  refused(JSON.stringify({ id: "a7f3c2", version: 1, savedAt: "2026-11-06T10:20:00Z", definition: CHICAGO }), /map is missing/);
  refused(JSON.stringify({ ...CHICAGO, widgets: [] }), /widgets is not read/);
  assert.equal(elsewhere.list().length, 2);
});

test("a definition that would have to be guessed about is refused before it is saved, and what is saved is normalised", () => {
  const store = createAppStore(memoryStorage());
  const refused = (definition: unknown, reason: RegExp) =>
    assert.throws(() => store.save(definition as MapAppDefinition), (error: unknown) => error instanceof AppDefinitionError && reason.test(error.message));

  refused({ ...CHICAGO, map: { ...CHICAGO.map, itemId: "ChicagoCr" } }, /not a portal item id/);
  refused({ ...CHICAGO, map: { ...CHICAGO.map, portal: "http://devext.arcgis.com" } }, /not https/);
  refused({ ...CHICAGO, intent: "  " }, /intent is missing or empty/);
  refused({ ...CHICAGO, intent: "x".repeat(2001) }, /2001 characters; at most 2000/);
  refused({ ...CHICAGO, guidance: null }, /guidance must be text/);
  refused({ ...CHICAGO, catalogs: ["format", "charts"] }, /names "charts", which there is no catalog for; there are: chart, format\./);
  refused({ ...CHICAGO, catalogs: ["format", "format"] }, /names format more than once/);
  refused({ ...CHICAGO, starters: ["a", "b", "c", "d", "e", "f"] }, /6 questions; an app opens with 1 to 5/);
  refused({ ...CHICAGO, starters: [] }, /0 questions; an app opens with 1 to 5/);
  refused({ ...CHICAGO, starters: ["哪里最多？", " "] }, /starters\[1\] is not a question/);
  refused({ ...CHICAGO, starters: ["哪里最多？", "哪里最多？ "] }, /more than once/);
  const entry = { id: "d1", query: { layer: "crimes", description: "各类型" } };
  const surface = { key: "types", title: "各类型", purpose: "哪种案件最多", mode: "live", data: [entry], ui: "root = List(_template($/results/d1/rows, row))" };
  refused({ ...CHICAGO, surfaces: [{ ...surface, data: [{ ...entry, id: "d2" }] }] }, /surfaces\[0\]\.data\[0\] must have id "d1"/);
  refused({ ...CHICAGO, surfaces: [{ ...surface, data: [{ ...entry, query: { ...entry.query, base: "d2" } }, { id: "d2", query: {} }] }] }, /names another result \(base, spatial\.result or spatial\.ref\): a query is asked by its own conditions alone/);
  refused({ ...CHICAGO, surfaces: [{ ...surface, data: [{ ...entry, query: { ...entry.query, groupBy: ["Primary_Ty"], limit: 5 } }] }] }, /names limit, groupBy: a query's arguments are named as the SDK's Query \(orderByFields, num, outStatistics, groupByFieldsForStatistics, topFilter\)/);
  refused({ ...CHICAGO, surfaces: [{ ...surface, ui: "root = List(_template($/results/d2/rows, row))" }] }, /names d2, which its data does not make/);
  refused({ ...CHICAGO, surfaces: [{ ...surface, ui: `all = Button(Text("All"), action=Event("zoomTo", {result: "d2"}))\n${surface.ui}` }] }, /names d2, which its data does not make/);
  // A surface names its own data d1, d2…; one saved numbering it as the session's results were, r1, r2…, is not read.
  refused({ ...CHICAGO, surfaces: [{ ...surface, data: [{ ...entry, id: "r1" }] }] }, /surfaces\[0\]\.data\[0\] must have id "d1"/);
  refused({ ...CHICAGO, surfaces: [{ ...surface, ui: "root = List(_template($/results/r1/rows, row))" }] }, /names r1, which its data does not make/);
  refused({ ...CHICAGO, surfaces: [{ ...surface, mode: "slice" }] }, /mode must be "live"/);
  // The format before surfaces is not read, nor dropped: no versioning in development.
  refused({ ...CHICAGO, widgets: [{ ...surface, mode: undefined }] }, /widgets is not read/);
  refused({ ...CHICAGO, surfaces: [{ ...surface, mode: undefined }] }, /mode must be "live"/);
  refused({ ...CHICAGO, surfaces: [{ ...surface, data: undefined, queries: [{ id: "d1", args: entry.query }] }] }, /data must be a list/);
  refused({ ...CHICAGO, surfaces: [{ ...surface, purpose: " " }] }, /purpose must say/);
  refused({ ...CHICAGO, surfaces: [surface, surface] }, /the key "types" more than once/);
  const beside = (...parts: unknown[]) => ({ ...CHICAGO, surfaces: [surface], layout: { split: "row", parts } });
  refused(beside({ map: true, share: 60 }, { tabs: ["other"], share: 40 }), /layout names "other", which is not one of the app's surfaces/);
  refused(beside({ map: true, share: 60 }, { tabs: ["types"], share: 30 }), /layout's shares add up to 90, not 100/);
  refused(beside({ map: true, share: 50 }, { map: true, share: 50 }), /the map once; it has it 2 times/);
  refused(beside({ map: true, share: 60 }, { split: "row", share: 40, parts: [{ tabs: ["types"], share: 50 }, { map: true, share: 50 }] }), /a row inside a row/);
  refused({ ...CHICAGO, surfaces: [surface], layout: ["types"] }, /layout is not a map, a tab group, a dock or a split/);
  assert.deepEqual(createAppStore(memoryStorage()).list(), []);

  // A trailing slash, an upper-case id, surrounding space.
  assert.deepEqual(parseDefinition({
    title: "  ",
    map: { portal: "https://devext.arcgis.com/", itemId: "6FF29945E7264BB8A07BF2F6668A0588" },
    intent: "  帮助用户了解芝加哥的案件。\n",
    catalogs: [],
    starters: [" 哪类案件最多？ "],
  }), { map: CHICAGO.map, intent: CHICAGO.intent, starters: CHICAGO.starters }, "no catalogs is the same as none named");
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

test("a workspace's address binds its map, with nothing saved, through the same checks, and nothing else of an app", () => {
  assert.equal(definitionFromAddress("", "https://devext.arcgis.com"), null);
  const tried = definitionFromAddress("?webmap=6ff29945e7264bb8a07bf2f6668a0588&intent=Cases&title=Cases", "https://devext.arcgis.com");
  assert.deepEqual(tried, { map: { portal: "https://devext.arcgis.com", itemId: CHICAGO.map.itemId }, intent: DEFAULT_INTENT });
  assert.throws(() => definitionFromAddress("?webmap=abc", "https://devext.arcgis.com"), /not a portal item id/);
  assert.deepEqual(definitionFromAddress("?webmap=6ff29945e7264bb8a07bf2f6668a0588&catalogs=format", "https://devext.arcgis.com")?.catalogs, ["format"]);
  assert.throws(() => definitionFromAddress("?webmap=6ff29945e7264bb8a07bf2f6668a0588&catalogs=format,video", "https://devext.arcgis.com"), /names "video"/);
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
