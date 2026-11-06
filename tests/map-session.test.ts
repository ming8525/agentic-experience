/**
 * What a model's map call turns into, and what it is told back.
 *
 * Against a fake port: the assertions are about the query the session builds
 * (names checked, the filter folded in, the limit capped), what it does on
 * the map, and the text the model reads — which has to be enough to repair a
 * refused call and to bind the result without retyping it.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { MAX_RESULT_ROWS } from "@agentic-workspace/map/results.js";
import { createMapSession, type MapSession, type MapSessionHooks } from "@agentic-workspace/map/session.js";
import type { MapResult } from "@agentic-workspace/map/results.js";
import { CRIMES, JUNE_6_2015, createFakeMap, type FakeMap } from "./support/fake-map.js";

function setup() {
  const map = createFakeMap();
  const session = createMapSession(map);
  const produced: MapResult[] = [];
  const called: string[] = [];
  const hooks: MapSessionHooks = {
    onResult: (result) => produced.push(result),
    onCalled: (name) => called.push(name),
  };
  const tools = Object.fromEntries(session.tools(hooks).map((tool) => [tool.name, tool]));
  const call = async (name: string, args: Record<string, unknown>) => String(await tools[name]!.invoke(args));
  return { map, session, produced, called, call };
}

const methods = (map: FakeMap) => map.calls.map((entry) => entry.method);

test("a feature query keeps its rows as a result, ids and dates readable, and shows them on the map", async () => {
  const { map, produced, call } = setup();
  map.rows = [[{ FID: 7, Date: JUNE_6_2015, Primary_Ty: "ROBBERY", Year: 2015 }]];
  map.counts["Year = 2015"] = 1;

  const text = await call("queryFeatures", { layer: "crimes", description: "2015 年的案件", where: "Year = 2015" });

  assert.equal(produced.length, 1);
  const result = produced[0]!;
  assert.equal(result.id, "r1");
  assert.equal(result.kind, "features");
  assert.equal(result.total, 1);
  assert.deepEqual(result.rows, [{ objectId: 7, Date: "2015-06-06", Primary_Ty: "ROBBERY", Year: 2015 }]);
  assert.deepEqual(result.columns.slice(0, 2), ["objectId", "Date"]);

  assert.deepEqual(map.calls.find((entry) => entry.method === "highlight")?.args, ["crimes", [7]]);
  assert.deepEqual(map.calls.find((entry) => entry.method === "goTo")?.args, ["crimes", { where: "Year = 2015" }]);

  assert.match(text, /^Result r1 — 2015 年的案件: 1 feature\./);
  assert.match(text, /Rows are at \/results\/r1\/rows, each with: objectId, Date/);
  assert.match(text, /do not copy the values/);
  assert.match(text, /"Date":"2015-06-06"/);
});

test("a query runs inside the layer's filter, and says so", async () => {
  const { map, call } = setup();
  map.filters.set("crimes", "Arrest = 'FALSE'");
  const text = await call("queryFeatures", { layer: "crimes", description: "2015", where: "Year = 2015" });

  assert.equal(map.queries()[0]!.where, "(Arrest = 'FALSE') AND (Year = 2015)");
  assert.match(text, /inside the layer's active filter, so the condition was: \(Arrest = 'FALSE'\) AND \(Year = 2015\)/);
});

test("a name that does not exist is refused with the ones that do, and nothing is queried", async () => {
  const { map, called, call } = setup();

  const field = await call("queryFeatures", { layer: "crimes", description: "x", outFields: ["Crime_Type"] });
  assert.match(field, /queryFeatures was refused: layer "crimes" has no field "Crime_Type"\. Its fields: FID, Date, Primary_Ty/);

  const layer = await call("queryFeatures", { layer: "ChicagoCr", description: "x" });
  assert.match(layer, /there is no layer "ChicagoCr"\. Layers: "crimes" \(ChicagoCr\)/);

  assert.deepEqual(methods(map), []);
  assert.deepEqual(called, ["queryFeatures", "queryFeatures"], "a refusal is still a call the runner hears about");
});

test("a field named in the wrong case is the field it meant", async () => {
  const { map, call } = setup();
  await call("queryFeatures", { layer: "crimes", description: "x", outFields: ["primary_ty"], orderBy: ["date desc"] });
  assert.deepEqual(map.queries()[0]!.outFields, ["Primary_Ty"]);
  assert.deepEqual(map.queries()[0]!.orderBy, ["Date DESC"]);
});

test("statistics group, order by their own outputs, format a date extreme, and touch nothing on the map", async () => {
  const { map, produced, call } = setup();
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 59, first: JUNE_6_2015 }]];

  const text = await call("queryFeatures", {
    layer: "crimes",
    description: "各类型案件数",
    groupBy: ["Primary_Ty"],
    statistics: [{ type: "count", as: "count" }, { type: "min", field: "Date", as: "first" }],
    orderBy: ["count DESC"],
  });

  const query = map.queries()[0]!;
  assert.deepEqual(query.groupBy, ["Primary_Ty"]);
  assert.deepEqual(query.statistics, [
    { type: "count", field: "FID", as: "count" },
    { type: "min", field: "Date", as: "first" },
  ]);
  assert.deepEqual(query.orderBy, ["count DESC"]);
  assert.equal(produced[0]!.kind, "statistics");
  assert.deepEqual(produced[0]!.rows, [{ Primary_Ty: "ROBBERY", count: 59, first: "2015-06-06" }]);
  assert.deepEqual(produced[0]!.columns, ["Primary_Ty", "count", "first"]);
  assert.ok(!methods(map).includes("highlight") && !methods(map).includes("goTo"));
  assert.match(text, /1 group\./);
});

test("a statistic over everything asks for no record count, which a hosted service refuses", async () => {
  const { map, call } = setup();
  map.rows = [[{ count: 134 }]];
  // Found live: "how many in total" went out with resultRecordCount=200 and
  // came back "Unable to perform query", twice, before the model grouped instead.
  await call("queryFeatures", { layer: "crimes", description: "全部", statistics: [{ type: "count", as: "count" }], orderBy: ["count DESC"] });
  const query = map.queries()[0]!;
  assert.equal(query.num, undefined);
  assert.equal(query.orderBy, undefined);
  assert.equal(query.groupBy, undefined);
});

test("groupBy without statistics is refused with the shape that works", async () => {
  const { call } = setup();
  const text = await call("queryFeatures", { layer: "crimes", description: "x", groupBy: ["Year"] });
  assert.match(text, /"groupBy" needs "statistics" — to count per group, use statistics: \[\{ type: "count", as: "count" \}\]/);
});

test("a query asked not to move the map does not", async () => {
  const { map, call } = setup();
  map.rows = [[{ FID: 1 }]];
  map.counts["1=1"] = 1;
  await call("queryFeatures", { layer: "crimes", description: "x", showOnMap: false });
  assert.deepEqual(methods(map), ["query", "count"]);
});

test("the rows kept are capped, and the reply says how many of how many", async () => {
  const { map, produced, call } = setup();
  map.rows = [Array.from({ length: MAX_RESULT_ROWS }, (_, index) => ({ FID: index + 1 }))];
  map.counts["1=1"] = 5000;
  const text = await call("queryFeatures", { layer: "crimes", description: "all", limit: 100_000 });

  assert.equal(map.queries()[0]!.num, MAX_RESULT_ROWS);
  assert.equal(produced[0]!.total, 5000);
  assert.match(text, new RegExp(`5000 features, of which the first ${MAX_RESULT_ROWS} are kept\\.`));
  assert.equal(text.split("\n").filter((line) => line.startsWith("  {")).length, 10, "the model sees a sample, not every row");
});

test("a service error comes back as a refusal the model can repair", async () => {
  const { map, produced, call } = setup();
  map.failNext = new Error("Unable to complete operation: invalid where clause");
  const text = await call("queryFeatures", { layer: "crimes", description: "x", where: "Arrest = FALSE" });
  assert.match(text, /queryFeatures was refused: the query failed: Unable to complete operation: invalid where clause\. Check the where clause/);
  assert.equal(produced.length, 0);
});

test("getFieldValues lists exact values, most common first, across the whole layer", async () => {
  const { map, call } = setup();
  map.filters.set("crimes", "Year = 2015");
  map.rows = [[{ Arrest: "FALSE", count: 105 }, { Arrest: "TRUE", count: 29 }]];
  const text = await call("getFieldValues", { layer: "crimes", field: "arrest" });

  assert.equal(map.queries()[0]!.where, "1=1", "values are the layer's, not the filter's");
  assert.deepEqual(map.queries()[0]!.groupBy, ["Arrest"]);
  assert.match(text, /Arrest on layer "crimes" has 2 distinct value\(s\)/);
  assert.match(text, /"FALSE" \(105\)\n {2}"TRUE" \(29\)/);
});

test("a filter checks its clause, counts what it keeps, replaces the last one, and clears", async () => {
  const { map, call } = setup();
  map.counts["Arrest = 'FALSE'"] = 105;
  map.counts["1=1"] = 134;
  map.filters.set("crimes", "Year = 2015");

  const set = await call("setLayerFilter", { layer: "crimes", where: "Arrest = 'FALSE'" });
  assert.equal(set, "Filter on \"ChicagoCr\" set to Arrest = 'FALSE': 105 of 134 features drawn. It replaced the previous filter Year = 2015.");
  assert.equal(map.filterOf("crimes"), "Arrest = 'FALSE'");
  assert.deepEqual(map.calls.at(-1), { method: "goTo", args: ["crimes", { where: "Arrest = 'FALSE'" }] });

  const cleared = await call("clearLayerFilter", { layer: "crimes" });
  assert.match(cleared, /Filter Arrest = 'FALSE' cleared/);
  assert.equal(map.filterOf("crimes"), null);
});

test("a click runs a map action directly, taking an id the way a data model holds it", async () => {
  const { map, session } = setup();
  const outcome = await session.act("zoomTo", { layer: "crimes", objectId: "12" });
  assert.equal(outcome.ok, true);
  assert.deepEqual(map.calls.map((entry) => [entry.method, ...entry.args]), [
    ["highlight", "crimes", [12]],
    ["goTo", "crimes", { objectIds: [12] }],
  ]);

  const refused = await session.act("zoomTo", { layer: "crimes", objectId: "twelve" });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /zoomTo was refused: "objectIds" must be/);
});

test("the state a turn is told: view, filter with its counts, highlight, earlier results", async () => {
  const { map, session, call } = setup();
  map.rows = [[{ FID: 3 }]];
  map.counts["Year = 2015"] = 9;
  map.counts["1=1"] = 134;
  await call("queryFeatures", { layer: "crimes", description: "2015 年的案件", where: "Year = 2015" });
  map.filters.set("crimes", "Year = 2015");

  const state = await session.describeState();
  assert.match(state, /Map view: extent \[-87\.940, 41\.640, -87\.520, 42\.020\]/);
  assert.match(state, /Layer "crimes": filtered to Year = 2015 — 9 of 134 features drawn\./);
  assert.match(state, /Highlighted: 1 feature\(s\) of layer "crimes" \(result r1\)\./);
  assert.match(state, /r1 — 2015 年的案件: 9 features, where Year = 2015/);
});

test("the inline schema omits the object id field, shows an alias only when it says more, and refuses past its budget", async () => {
  const { createInlineSchemaIndex } = await import("@agentic-workspace/map/schema-index.js");
  const text = await createInlineSchemaIndex([CRIMES]).describe("anything");
  assert.match(text, /layer "crimes" — ChicagoCr \(point; object id field FID\)/);
  assert.match(text, / {4}Location_D "Location description": string/);
  assert.match(text, / {4}Primary_Ty: string\n/);
  assert.ok(!/ {4}FID:/.test(text));
  assert.throws(() => createInlineSchemaIndex([CRIMES], 50), /over the 50 an inline index carries/);
});
