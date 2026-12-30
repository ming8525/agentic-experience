/**
 * What a model's map call turns into, and what it is told back.
 *
 * Against a fake port: the assertions are about the query the session builds
 * (names checked, the filter folded in, the limit capped), what it does on
 * the map, and the text the model reads — which has to be enough to repair a
 * refused call and to bind the result without retyping it.
 */

import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { resultDataModel } from "@agentic-workspace/map/data-model.js";
import { parseHandle, renamedResultsIn } from "@agentic-workspace/map/handles.js";
import { MAX_RESULT_ROWS } from "@agentic-workspace/map/results.js";
import { createMapSession, NO_VALUE, type MapSessionHooks } from "@agentic-workspace/map/session.js";
import type { MapResult, ReadingQuestion } from "@agentic-workspace/map/results.js";
import type { LayerInfo } from "@agentic-workspace/map/port.js";
import { countedLines, keptLine, whereWords } from "@agentic-workspace/map/conditions.js";
import { watchRefusals, type Refusal } from "@agentic-workspace/core/model/refusals.js";
import { CRIMES, DRAWN_RECTANGLE, JUNE_6_2015, STATION, VIEW_EXTENT, createFakeMap, type FakeMap } from "./support/fake-map.js";

function setup() {
  const map = createFakeMap();
  const session = createMapSession(map);
  const produced: MapResult[] = [];
  const called: string[] = [];
  const questions: (readonly ReadingQuestion[])[] = [];
  const hooks: MapSessionHooks = {
    onResult: (result) => produced.push(result),
    onCalled: (name) => called.push(name),
    onQuestion: (asked) => questions.push(asked),
  };
  const tools = Object.fromEntries(session.tools(hooks).map((tool) => [tool.name, tool]));
  const call = async (name: string, args: Record<string, unknown>) => String(await tools[name]!.invoke(args));
  return { map, session, produced, called, questions, call };
}

const methods = (map: FakeMap) => map.calls.map((entry) => entry.method);

test("a feature query keeps its rows as a result, ids and dates readable, and shows them on the map unless asked not to", async () => {
  const { map, produced, call } = setup();
  map.rows = [[{ FID: 7, Date: JUNE_6_2015, Primary_Ty: "ROBBERY", Year: 2015 }]];
  map.counts["Year = 2015"] = 1;

  const text = await call("queryFeatures", { layer: "crimes", description: "2015 年的案件", where: "Year = 2015" });

  assert.equal(produced.length, 1);
  const result = produced[0]!;
  assert.equal(result.id, "r1");
  assert.equal(result.kind, "features");
  assert.equal(result.total, 1);
  assert.deepEqual(result.rows, [{ objectId: 7, Date: "2015-06-06", Primary_Ty: "ROBBERY", Location_D: null, Arrest: null, Year: 2015 }]);
  assert.deepEqual(result.columns.slice(0, 2), ["objectId", "Date"]);

  assert.deepEqual(map.calls.find((entry) => entry.method === "select")?.args, [[["crimes", [7]]]]);
  assert.deepEqual(map.calls.find((entry) => entry.method === "goTo")?.args, ["crimes", { objectIds: [7] }], "zoomed to what is selected");

  assert.match(text, /^Result r1 — 2015 年的案件: 1 feature\./);
  assert.match(text, /Rows are at \/results\/r1\/rows, each with: objectId, Date/);
  assert.match(text, /one row's at \/results\/r1\/rows\/<n>\/<column> — rather than typing them/);
  assert.match(text, /"Date":"2015-06-06"/);

  map.calls.length = 0;
  await call("queryFeatures", { layer: "crimes", description: "x", where: "Year = 2015", select: "none", zoom: false });
  assert.deepEqual(methods(map), ["query", "count"]);

  // Each is its own switch: keep the view but select the features, or the reverse.
  map.calls.length = 0;
  const kept = await call("queryFeatures", { layer: "crimes", description: "x", where: "Year = 2015", zoom: false });
  assert.deepEqual(methods(map), ["query", "count", "select"]);
  assert.match(kept, /The view did not move\. They are now the selection\. It held 1 feature\(s\) of "ChicagoCr" before\./);
  map.calls.length = 0;
  const moved = await call("queryFeatures", { layer: "crimes", description: "x", where: "Year = 2015", select: "none" });
  assert.deepEqual(methods(map), ["query", "count", "goTo"]);
  assert.match(moved, /The view moved to them\. The selection was left as it was\./);
  assert.match(await call("queryFeatures", { layer: "crimes", description: "x", where: "Year = 2015", select: "keep" }), /"select" must be one of replace, add, none; it was "keep"/);
});

test("a query runs inside the layer's filter and says so; ignoreFilter answers outside it without changing the map", async () => {
  const { map, call } = setup();
  map.filters.set("crimes", { where: "Arrest = 'FALSE'" });
  const inside = await call("queryFeatures", { layer: "crimes", description: "2015", where: "Year = 2015" });
  assert.equal(map.queries()[0]!.where, "(Arrest = 'FALSE') AND (Year = 2015)");
  assert.match(inside, /inside the layer's active filter, so the condition was: \(Arrest = 'FALSE'\) AND \(Year = 2015\)/);

  const outside = await call("queryFeatures", { layer: "crimes", description: "x", where: "Year = 2015", ignoreFilter: true });
  assert.equal(map.queries()[1]!.where, "Year = 2015");
  assert.deepEqual(map.filterOf("crimes"), { where: "Arrest = 'FALSE'" });
  assert.match(outside, /It ignored the layer's active filter \(Arrest = 'FALSE'\), which still decides what the map draws\./);
});

test("a name that does not exist is refused with the ones that do, and a service error as a refusal the model can repair", async () => {
  const { map, produced, called, call } = setup();

  const field = await call("queryFeatures", { layer: "crimes", description: "x", outFields: ["Crime_Type"] });
  assert.match(field, /queryFeatures was refused: layer "crimes" has no field "Crime_Type"\. Its fields: FID, Date, Primary_Ty/);

  const layer = await call("queryFeatures", { layer: "ChicagoCr", description: "x" });
  assert.match(layer, /there is no layer "ChicagoCr"\. Layers: "crimes" \(ChicagoCr\)/);

  assert.deepEqual(methods(map), []);
  assert.deepEqual(called, ["queryFeatures", "queryFeatures"], "a refusal is still a call the runner hears about");

  map.failNext = new Error("Unable to complete operation: invalid where clause");
  const rejected: Refusal[] = [];
  const unwatch = watchRefusals((each) => rejected.push(each));
  const failed = await call("queryFeatures", { layer: "crimes", description: "x", where: "Arrest = FALSE" }).finally(unwatch);
  assert.match(failed, /queryFeatures was refused: the query failed: Unable to complete operation: invalid where clause\. Check the where clause/);
  assert.equal(produced.length, 0);
  // Reported in development with what the service was sent, as nothing else keeps it.
  assert.deepEqual(rejected.map(({ tool, reason }) => ({ tool, reason })), [{ tool: "queryFeatures", reason: "the service rejected it: Unable to complete operation: invalid where clause" }]);
  assert.deepEqual(JSON.parse(rejected[0]!.rejected!), { call: "query", layerId: "crimes", ...map.queries().at(-1) });
  assert.equal(JSON.parse(rejected[0]!.rejected!).where, "Arrest = FALSE");
  assert.match(failed, /The where clause it was sent: Arrest = FALSE$/);
  assert.equal(map.queries().length, 1, "a service's refusal is not asked again");

  // A service failing for a moment is asked once more, and its answer is the result.
  map.failNext = Object.assign(new Error("Unable to complete operation."), { details: { httpStatus: 500 } });
  const before = map.queries().length;
  assert.doesNotMatch(await call("queryFeatures", { layer: "crimes", description: "x", where: "Year > 2010" }), /refused/);
  assert.equal(map.queries().length - before, 2);

  // What a service refuses with only "'where' parameter is invalid" is refused first, saying where it belongs; quoted, it is a value.
  const asked = map.queries().length;
  const refusedWhere = (where: string) => call("queryFeatures", { layer: "crimes", description: "x", where });
  assert.match(await refusedWhere("Year > 2010 -- across the whole map"), /"where" holds a comment, which a service refuses.*It was: Year > 2010 -- across the whole map/);
  assert.match(await refusedWhere("Year > 2010 /* whole map */"), /"where" holds a comment/);
  assert.match(await refusedWhere("Year > 2010;"), /"where" ends with ";"/);
  assert.match(await refusedWhere("Year = (SELECT MAX(Year) FROM crimes)"), /"where" holds a subquery, which a service refuses: a total over the layer is a query of its own/);
  assert.match(await refusedWhere("1=1 GROUP BY District"), /"where" holds GROUP BY, which belongs in groupByFieldsForStatistics/);
  assert.match(await refusedWhere("1=1 order  by Year DESC"), /"where" holds ORDER BY, which belongs in orderByFields/);
  assert.match(await refusedWhere("1=1 HAVING COUNT(*) > 2"), /"where" holds HAVING, which a service refuses/);
  assert.match(await refusedWhere("1=1 LIMIT 5"), /"where" holds LIMIT, which belongs in num/);
  assert.match(await refusedWhere("Primary_Ty = '{type}'") , /no feature|Result r\d/, "inside quotes, braces are a value");
  assert.match(await call("setLayerFilter", { layer: "crimes", where: "Arrest = 'TRUE' -- arrests" }), /setLayerFilter was refused: "where" holds a comment/);
  assert.deepEqual(map.queries().slice(asked).map((query) => query.where), ["Primary_Ty = '{type}'"], "only the quoted value was sent");
  assert.deepEqual(map.calls.filter((entry) => entry.method === "values").map((entry) => (entry.args[1] as { groupByFieldsForStatistics: string[] }).groupByFieldsForStatistics), [["Primary_Ty"]], "and its field's values looked up, once");
});

test("statistics group, order by their own outputs, format a date extreme, and touch nothing on the map; a row's ref names its features, a group with no value too; the service's columns are read as asked, in another case too, and one it lacks or answers twice is refused; the map's state lists the latest results and any older one the turn names, each with its columns", async () => {
  const { map, session, produced, call } = setup();
  // A service may answer a group in another case, and columns not asked for: read as asked, the rest left out.
  map.rows = [[{ PRIMARY_TY: "ROBBERY", count: 59, first: JUNE_6_2015, Shape__Area: 1 }, { PRIMARY_TY: null, count: 3, first: JUNE_6_2015, Shape__Area: 1 }]];

  const text = await call("queryFeatures", {
    layer: "crimes",
    description: "各类型案件数",
    groupByFieldsForStatistics: ["Primary_Ty"],
    outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }, { statisticType: "min", onStatisticField: "Date", outStatisticFieldName: "first" }],
    orderByFields: ["count DESC"],
  });

  const query = map.queries()[0]!;
  assert.deepEqual(query.groupByFieldsForStatistics, ["Primary_Ty"]);
  assert.deepEqual(query.outStatistics, [
    { statisticType: "count", onStatisticField: "FID", outStatisticFieldName: "count" },
    { statisticType: "min", onStatisticField: "Date", outStatisticFieldName: "first" },
  ]);
  assert.deepEqual(query.orderByFields, ["count DESC"]);
  assert.equal(produced[0]!.kind, "statistics");
  // A group with no value has no label a surface could word, so it is shown as one, and its ref still stands for those features.
  assert.deepEqual(produced[0]!.rows, [{ ref: "r1/1", Primary_Ty: "ROBBERY", count: 59, first: "2015-06-06" }, { ref: "r1/2", Primary_Ty: NO_VALUE, count: 3, first: "2015-06-06" }]);
  assert.equal(produced[0]!.rowConditions![1]!.condition.where, "Primary_Ty IS NULL");
  assert.match(text, /A Primary_Ty of "—" is the group of features with no value there: word it for the user\./);
  assert.deepEqual(produced[0]!.columns, ["ref", "Primary_Ty", "count", "first"]);
  assert.ok(!methods(map).includes("select") && !methods(map).includes("goTo"));
  assert.match(text, /2 groups\./);
  assert.match(text, /A row's ref names its features: zoomTo and setLayerFilter take \{ ref \}/);

  // A click on the row: the session writes the group's condition, finds the
  // features again, selects them and moves the view; a filter takes the same.
  const robbery = { where: "Primary_Ty = 'ROBBERY'" };
  map.calls.length = 0;
  map.counts[robbery.where] = 2;
  map.rows = [[{ FID: 4 }, { FID: 9 }]];
  const zoomed = await session.act("zoomTo", { ref: "r1/1" });
  assert.match(zoomed.text, /Zoomed to the 2 feature\(s\) of "ChicagoCr" in row 1 of result r1 \(各类型案件数\)\. They are now the selection\./);
  assert.deepEqual(map.queries()[0], { ...robbery, outFields: [], num: 1000 });
  assert.deepEqual(map.calls.slice(-2).map((entry) => [entry.method, ...entry.args]), [["select", [["crimes", [4, 9]]]], ["goTo", "crimes", robbery]]);
  await session.act("setLayerFilter", { ref: "r1/1" });
  assert.deepEqual(map.filterOf("crimes"), robbery);

  assert.match((await session.act("zoomTo", { ref: "r1/3" })).text, /"r1\/3" is not a row of a statistics result.*statistics results so far: r1/);
  assert.match((await session.act("zoomTo", { ref: "r1/1", layer: "other" })).text, /is on layer "crimes", not "other"/);

  // What the row was filtered to is what "these" means next, asked by copying its result's definition with the row's
  // values; clearing that filter clears it. A query names no earlier result: one copied runs inside the layer's filter as
  // any does, and is then what "these" refers to, listed with how it was asked.
  const state = await session.describeState();
  assert.match(state, /What "these" and "of them" refer to: r1\/1 — row 1 of result r1 \(各类型案件数\)\. A query about them copies r1's definition below, with the row's group values in its where clause\./);
  assert.match(state, /r1 — 各类型案件数: 2 groups; columns: ref, Primary_Ty, count, first; asked as \{"layer":"crimes","groupByFieldsForStatistics":\["Primary_Ty"\],"outStatistics":\[\{"statisticType":"count","outStatisticFieldName":"count"\},\{"statisticType":"min","onStatisticField":"Date","outStatisticFieldName":"first"\}\],"orderByFields":\["count DESC"\]\}/);
  await session.act("clearLayerFilter", { layer: "crimes" });
  assert.doesNotMatch(await session.describeState(), /refer to/);
  map.filters.set("crimes", { where: "Year = 2015" });
  map.rows = [[{ FID: 4, Arrest: "false" }]];
  await call("queryFeatures", { layer: "crimes", description: "其中未逮捕的", where: "Primary_Ty = 'ROBBERY' AND Arrest = 'false'" });
  assert.equal(map.queries().at(-1)!.where, "(Year = 2015) AND (Primary_Ty = 'ROBBERY' AND Arrest = 'false')");
  assert.match(await session.describeState(), /What "these" and "of them" refer to: r2 — 其中未逮捕的\. A query about them copies its definition below\.[\s\S]*r2 — 其中未逮捕的: \d+ features; columns: [^;]*; asked as \{"layer":"crimes","where":"Primary_Ty = 'ROBBERY' AND Arrest = 'false'"\}/);
  assert.match(await call("queryFeatures", { layer: "crimes", description: "x", base: "r1" }), /"base" is gone: a query names no earlier result\. For "these", copy the earlier result's definition/);
  // What an answer drew is "these" next, rather than a query asked on the way; several, any of them; a later query names another.
  session.drew(["r1"]);
  assert.match(await session.describeState(), /refer to: r1 — 各类型案件数\. A query about them copies its definition below\./);
  session.drew(["r1", "r2"]);
  assert.match(await session.describeState(), /refer to: one of what the last answer drew, r1 — 各类型案件数; r2 — 其中未逮捕的\./);

  // A column the service did not answer by its name, or answered by two in another case, would draw blank or wrong: refused,
  // naming the columns it answered with.
  const byType = { layer: "crimes", description: "x", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] };
  map.rows = [[{ Type: "ROBBERY", count: 2 }]];
  assert.match(await call("queryFeatures", byType), /layer "crimes" cannot be read as asked: the service answered with columns "Type", "count", without "Primary_Ty"\./);
  map.rows = [[{ PRIMARY_TY: "ROBBERY", primary_ty: "ROBBERY", count: 2 }]];
  assert.match(await call("queryFeatures", byType), /answered with columns "PRIMARY_TY", "primary_ty", "count", and more than one of them differs only in case from "Primary_Ty" \("PRIMARY_TY", "primary_ty"\)\./);
  assert.deepEqual(session.results.list().map((result) => result.id), ["r1", "r2"], "neither is a result");

  // Eight results later r1 is not among the latest, and is listed only where the turn names it, its columns with it.
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 2 }]];
  for (let n = 0; n < 8; n += 1) await call("queryFeatures", byType);
  assert.doesNotMatch(await session.describeState(), /\n {2}r1 —/);
  assert.match(await session.describeState(undefined, ["r1/1"]), /\n {2}r1 — 各类型案件数: 2 groups; columns: ref, Primary_Ty, count, first; asked as \{[^\n]*\}\n/);
  assert.match(await session.describeState(), /\n {2}r10 — x: 1 groups; columns: ref, Primary_Ty, count/);
});

test("a date field groups by a period the service extracts, named <field>_<part>; a row's ref is that period", async () => {
  // Found live: "per month" could only group by fields, so the model asked for
  // twelve SUM(CASE ...) columns in one row.
  const { map, session, produced, call } = setup();
  map.rows = [[{ Date_year: 2015, Date_month: 5, count: 3 }]];
  await call("queryFeatures", {
    layer: "crimes",
    description: "每月案件数",
    groupByFieldsForStatistics: [{ field: "date", part: "year" }, { field: "Date", part: "month" }],
    outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }],
    orderByFields: ["Date_month ASC"],
  });
  const query = map.queries()[0]!;
  assert.deepEqual(query.groupByFieldsForStatistics, ["Date_year", "Date_month"]);
  assert.deepEqual(query.calculated, [
    { expression: "EXTRACT(YEAR FROM Date)", as: "Date_year" },
    { expression: "EXTRACT(MONTH FROM Date)", as: "Date_month" },
  ]);
  assert.deepEqual(query.outFields, []);
  assert.deepEqual(query.orderByFields, ["Date_month ASC"]);
  assert.deepEqual(produced[0]!.rows, [{ ref: "r1/1", Date_year: 2015, Date_month: 5, count: 3 }], "a period is a number, not a date");
  assert.deepEqual(produced[0]!.columns, ["ref", "Date_year", "Date_month", "count"]);

  map.calls.length = 0;
  await session.act("setLayerFilter", { ref: "r1/1" });
  assert.deepEqual(map.filterOf("crimes"), { where: "EXTRACT(YEAR FROM Date) = 2015 AND EXTRACT(MONTH FROM Date) = 5" });

  const refused = (groupByFieldsForStatistics: unknown) => call("queryFeatures", { layer: "crimes", description: "x", groupByFieldsForStatistics, outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] });
  assert.match(await refused([{ field: "Year", part: "month" }]), /a group's part takes a date field; "Year" is not one\. Date fields: Date/);
  assert.match(await refused([{ field: "Date", part: "weekday" }]), /a group's part "weekday" is not one of year, month, day, hour/);
});

test("a statistic over everything asks for no record count, which a hosted service refuses, and groupBy needs statistics", async () => {
  const { map, call } = setup();
  map.rows = [[{ count: 134 }]];
  // Found live: "how many in total" went out with resultRecordCount=200 and
  // came back "Unable to perform query", twice, before the model grouped instead.
  await call("queryFeatures", { layer: "crimes", description: "全部", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], orderByFields: ["count DESC"] });
  const query = map.queries()[0]!;
  assert.equal(query.num, undefined);
  assert.equal(query.orderByFields, undefined);
  assert.equal(query.groupByFieldsForStatistics, undefined);

  const text = await call("queryFeatures", { layer: "crimes", description: "x", groupByFieldsForStatistics: ["Year"] });
  assert.match(text, /"groupByFieldsForStatistics" needs "outStatistics" — to count per group, use outStatistics: \[\{ statisticType: "count", outStatisticFieldName: "count" \}\]/);
});

test("the rows kept are capped, and the reply says how many of how many; an action on the result stands for all it matched, unless its own count cut it", async () => {
  const { map, session, produced, call } = setup();
  map.rows = [Array.from({ length: MAX_RESULT_ROWS }, (_, index) => ({ FID: index + 1 }))];
  map.counts["1=1"] = 5000;
  const text = await call("queryFeatures", { layer: "crimes", description: "all", num: 100_000 });

  assert.equal(map.queries()[0]!.num, MAX_RESULT_ROWS);
  assert.equal(produced[0]!.total, 5000);
  assert.match(text, new RegExp(`5000 features, of which the first ${MAX_RESULT_ROWS} are kept\\.`));
  assert.equal(text.split("\n").filter((line) => line.startsWith("  {")).length, 10, "the model sees a sample, not every row");

  assert.equal(produced[0]!.cut, "cap");
  assert.match(await session.describeState(), /Its definition matches all 5000; only the first 200 were kept, so copying it asks every one, while the selection holds only the kept ones\./);
  await session.act("setLayerFilter", { result: "r1" });
  assert.equal(map.filterOf("crimes")!.where, "1=1", "every one it matched, not the rows it kept");

  // Cut by its own count, it stands for the rows it kept: "the first 3" is three.
  map.rows = [[{ FID: 1 }, { FID: 2 }, { FID: 3 }]];
  await call("queryFeatures", { layer: "crimes", description: "first three", num: 3, ignoreFilter: true });
  assert.equal(produced[1]!.cut, "query");
  assert.match(await session.describeState(), /Its own count kept only these 3 features: copying its definition asks its condition, not these 3\. For these, ask on the selection \(selection: true, or spatial \{ selection \}\), which holds them now\./);
  await session.act("setLayerFilter", { result: "r2" });
  assert.equal(map.filterOf("crimes")!.where, "FID IN (1, 2, 3)");
});

test("getFieldValues lists exact values, most common first, across the whole layer, of every field one call names, or of none when one is not there", async () => {
  const { map, call } = setup();
  map.filters.set("crimes", { where: "Year = 2015" });
  map.values = { Arrest: [{ Arrest: "FALSE", count: 105 }, { Arrest: "TRUE", count: 29 }], Primary_Ty: [{ Primary_Ty: "THEFT", count: 80 }] };
  const text = await call("getFieldValues", { fields: [{ layer: "crimes", field: "arrest" }, { layer: "crimes", field: "Primary_Ty" }, { layer: "crimes", field: "Arrest" }] });

  const reads = map.calls.filter((entry) => entry.method === "values").map((entry) => entry.args[1] as { where: string; groupByFieldsForStatistics: string[] });
  assert.equal(reads[0]!.where, "1=1", "values are the layer's, not the filter's");
  assert.deepEqual(reads.map((read) => read.groupByFieldsForStatistics), [["Arrest"], ["Primary_Ty"]], "a field named twice is read once");
  assert.match(text, /Arrest on layer "crimes" has 2 distinct value\(s\)/);
  assert.match(text, /"FALSE" \(105\)\n {2}"TRUE" \(29\)/);
  assert.match(text, /Primary_Ty on layer "crimes" has 1 distinct value\(s\)[^]*"THEFT" \(80\)/);

  const refused = await call("getFieldValues", { fields: [{ layer: "crimes", field: "Arrest" }, { layer: "crimes", field: "Nope" }] });
  assert.match(refused, /layer "crimes" has no field "Nope"/);
  assert.equal(map.calls.filter((entry) => entry.method === "values").length, 2, "a call naming a field not there reads none");
});

test("a model's clause comparing a string field with a value no feature of the layer holds is refused before it is asked, naming those it does, as is its filter, and a negated one says it would exclude nothing; a held value matching nothing in its scope is a result of none; asked again with no model, a clause that matches nothing is told which compared values the layer does not hold; a model's that the field's other values holding one compared as a whole word would also match in its own scope, never those it holds, is not answered: the Host asks the user which they mean, once a conversation; a field search finding several fields tied says so", async () => {
  const { map, call, session, produced } = setup();
  const types = [{ Primary_Ty: "ROBBERY", count: 59 }, { Primary_Ty: "BATTERY", count: 53 }];
  const arrests = [{ Arrest: "FALSE", count: 105 }, { Arrest: "TRUE", count: 29 }];
  // Each field's values are read apart, across the layer: nothing else is asked, no result made, no id used.
  map.values = { Primary_Ty: types, Arrest: arrests, Location_D: [{ Location_D: "SIDEWALK", count: 7 }] };
  const text = await call("queryFeatures", {
    layer: "crimes", description: "x", where: "primary_ty = 'Robbery' AND Arrest IN ('TRUE', 'Y''es')",
  });
  assert.match(text, /^queryFeatures was refused: No feature of "ChicagoCr" has Primary_Ty "Robbery"; values are exact and case-sensitive\. The layer has "ROBBERY"\. Its most common values: "ROBBERY" \(59\), "BATTERY" \(53\)\./);
  assert.match(text, /No feature of "ChicagoCr" has Arrest "Y'es";/);
  assert.doesNotMatch(text, /has Arrest "TRUE"/);
  assert.match(text, /Nothing was asked: compare with values the field holds\.$/);
  assert.equal(map.queries().length, 0);
  assert.equal(produced.length, 0);
  // Excluding a value none holds would exclude nothing: refused, saying so. A blank is never refused, either way.
  const excluding = await call("queryFeatures", {
    layer: "crimes", description: "x", where: "Primary_Ty != 'Robbery' AND Arrest NOT IN ('TRUE', 'maybe') AND Location_D <> '' AND Location_D = ''",
  });
  assert.match(excluding, /has Primary_Ty "Robbery"; values are exact and case-sensitive\. So excluding "Robbery" \(<>, != or NOT IN\) excludes nothing\. The layer has "ROBBERY"\./);
  assert.match(excluding, /has Arrest "maybe"; values are exact and case-sensitive\. So excluding "maybe" /);
  assert.doesNotMatch(excluding, /Location_D/);
  const unequal = await call("queryFeatures", { layer: "crimes", description: "x", where: "Arrest <> 'Y'" });
  assert.match(unequal, /^queryFeatures was refused: No feature of "ChicagoCr" has Arrest "Y"; [^]*So excluding "Y"/);
  assert.equal(produced.length, 0);

  // Past a field's most common values, one grouped count across the layer asks for the rest.
  const { map: wide, call: wideCall } = setup();
  wide.values = { Primary_Ty: Array.from({ length: 100 }, (_, index) => ({ Primary_Ty: `TYPE ${index}`, count: 100 - index })) };
  wide.filters.set("crimes", { where: "Year = 2015" });
  wide.rows = [[{ Primary_Ty: "RARE", count: 1 }]];
  const rare = await wideCall("queryFeatures", { layer: "crimes", description: "x", where: "Primary_Ty IN ('RARE', 'NONE', 'TYPE 3')" });
  assert.deepEqual(wide.queries().map(({ where, groupByFieldsForStatistics, spatial }) => ({ where, groupByFieldsForStatistics, spatial })), [{ where: "Primary_Ty IN ('RARE', 'NONE')", groupByFieldsForStatistics: ["Primary_Ty"], spatial: undefined }]);
  assert.match(rare, /^queryFeatures was refused: No feature of "ChicagoCr" has Primary_Ty "NONE";/);

  // Held means in the layer, not in the map's filter nor the place: a held value matching nothing there is a result of none.
  map.filters.set("crimes", { where: "Year = 2015" });
  map.rows = [[]];
  const none = await call("queryFeatures", { layer: "crimes", description: "x", where: "Primary_Ty = 'ROBBERY' AND Location_D = ''" });
  assert.equal(produced.at(-1)?.id, "r1", "the first result made");
  assert.equal(produced.at(-1)?.total, 0);
  assert.doesNotMatch(none, /No feature of|refused/);

  // Asked with no model, as a saved surface opens or a panel is asked again, a value none holds is not refused: one that
  // matches nothing is told which compared values the layer does not hold, and which it does. A value may leave the data.
  map.calls.length = 0;
  const opened = await session.replay({ layer: "crimes", description: "x", where: "primary_ty = 'Robbery' AND Arrest IN ('TRUE', 'Y''es')" });
  assert.equal(opened.total, 0);
  assert.match(opened.unheld?.join(" ") ?? "", /^No feature of "ChicagoCr" has Primary_Ty "Robbery"; values are exact and case-sensitive\. The layer has "ROBBERY"\./);
  assert.match(opened.unheld?.join(" ") ?? "", /has Arrest "Y'es";/);
  const reopened = await session.requery(opened.id);
  assert.equal(reopened.total, 0);
  assert.equal(reopened.unheld?.length, 2);

  // The model's filter is refused the same way, and sets nothing.
  map.filters.delete("crimes");
  map.calls.length = 0;
  const filtered = await call("setLayerFilter", { layer: "crimes", where: "Primary_Ty = 'ROBBERY' AND Location_D = 'STREET'" });
  assert.match(filtered, /^setLayerFilter was refused: No feature of "ChicagoCr" has Location_D "STREET"; values are exact and case-sensitive\. Its most common values: "SIDEWALK" \(7\)\. No filter was set: compare with values the field holds\.$/);
  assert.doesNotMatch(filtered, /Primary_Ty "ROBBERY"/, "a held value is not reported");
  assert.equal(map.filterOf("crimes"), null);
  assert.deepEqual(methods(map), [], "the values read once a page; nothing counted, nothing set");

  map.calls.length = 0;
  map.counts["Year = 2015"] = 3;
  await call("queryFeatures", { layer: "crimes", description: "x", where: "Year = 2015" });
  assert.equal(map.queries().length, 1, "a clause that matched is not checked");

  // A value with other readings: the field's common values that hold it as a whole word ("THEFTS" does not), counted in
  // the answer's own scope (the layer's filter and its place, less the comparison), by one grouped query; one counting none
  // there is left out. Not answered on one reading: no result, no count in the reply, and the Host asks the user. A field's
  // values are read once a page, whichever conversation asks: this is another map.
  const { map: theftMap, call: theftCall, produced: theftProduced, session: theftSession, questions: theftQuestions } = setup();
  const thefts = { Primary_Ty: [
    { Primary_Ty: "THEFT", count: 40 }, { Primary_Ty: "MOTOR VEHICLE THEFT", count: 13 }, { Primary_Ty: "THEFTS", count: 1 },
    { Primary_Ty: "IDENTITY THEFT", count: 2 }, { Primary_Ty: "ROBBERY", count: 59 },
  ] };
  theftMap.values = thefts;
  theftMap.filters.set("crimes", { where: "Year = 2015" });
  theftMap.counts["(Year = 2015) AND (Primary_Ty = 'THEFT')"] = 40;
  theftMap.calls.length = 0;
  theftMap.rows = [[{ count: 40 }], [{ Primary_Ty: "MOTOR VEHICLE THEFT", count: 9 }]];
  const count = { outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] };
  const theft = await theftCall("queryFeatures", { layer: "crimes", description: "thefts", where: "Primary_Ty = 'THEFT'", ...count });
  assert.deepEqual(theftMap.queries().at(-1)!.where, "(Year = 2015) AND (Primary_Ty IN ('MOTOR VEHICLE THEFT', 'IDENTITY THEFT'))");
  assert.deepEqual(theftMap.queries().at(-1)!.groupByFieldsForStatistics, ["Primary_Ty"]);
  assert.equal(theft, 'Not answered yet: "THEFT" in Primary_Ty may also mean "MOTOR VEHICLE THEFT". Before anything is counted the user is asked which they mean:'
    + " the Host draws the question, and the user's reply is their next message. Nothing was counted, selected or moved, and this turn is over.");
  assert.doesNotMatch(theft, /\d/, "no count reaches the model");
  assert.equal(theftProduced.length, 0, "no result");
  assert.deepEqual(theftQuestions, [[{ layer: { id: "crimes", title: "ChicagoCr" }, field: { name: "Primary_Ty", label: "Primary_Ty" }, compared: ["THEFT"], readings: ["MOTOR VEHICLE THEFT"] }]]);
  assert.deepEqual(methods(theftMap).filter((method) => !["query", "values"].includes(method)), [], "nothing selected or moved");
  // Asked once a conversation: the same comparison, or one that departs from what the user chose, asks no one again, and
  // its result rests on the question.
  theftMap.rows = [[{ count: 40 }]];
  await theftCall("queryFeatures", { layer: "crimes", description: "thefts", where: "Primary_Ty = 'THEFT'", ...count });
  assert.equal(theftQuestions.length, 1);
  assert.deepEqual(theftProduced.at(-1)!.answered, theftQuestions[0]);
  assert.deepEqual(countedLines([theftProduced.at(-1)!], [CRIMES]), ["“ChicagoCr”: Primary_Ty is “THEFT”; inside the map's filter: Year is 2015"]);
  // A follow-up copying that definition with a condition of its own compares the same, and asks no one either.
  theftMap.rows = [[{ count: 12 }]];
  await theftCall("queryFeatures", { layer: "crimes", description: "thefts with an arrest", where: "Primary_Ty = 'THEFT' AND Arrest = 'true'", ...count });
  assert.equal(theftQuestions.length, 1, "a copied comparison is not asked again");
  assert.deepEqual(theftProduced.at(-1)!.answered, theftQuestions[0]);
  theftProduced.pop();
  // A chat answer says a result that narrowed nothing, as the sign a question's condition was not asked.
  const every = { ...theftProduced.at(-1)!, id: "r9", counted: {} };
  assert.deepEqual(countedLines([every], [CRIMES]), ["“ChicagoCr”: every feature"]);
  // The filter it ran inside is the map's, said once over the map in the same words; never the web map's own expression.
  assert.deepEqual(theftSession.filters(), [{ layerId: "crimes", title: "ChicagoCr", words: "Year is 2015" }]);
  // Asked again by the app with no model, as a panel is, it asks no one and reads no other readings.
  theftMap.calls.length = 0;
  theftMap.rows = [[{ count: 38 }]];
  const again = await theftSession.requery(theftProduced.at(-1)!.id);
  assert.deepEqual(theftMap.queries().map((query) => query.groupByFieldsForStatistics ?? null), [null], "no grouped query");
  assert.equal(again.rows[0]!["count"], 38);
  // Another conversation asks again. A where that names the other reading itself asks no one, and nor does a breakdown by
  // the field, whose rows show each reading.
  const fresh = setup();
  fresh.map.values = thefts;
  fresh.map.filters.set("crimes", { where: "Year = 2015" });
  fresh.map.counts["(Year = 2015) AND (Primary_Ty IN ('THEFT', 'MOTOR VEHICLE THEFT', 'IDENTITY THEFT'))"] = 3;
  fresh.map.counts["(Year = 2015) AND (Primary_Ty = 'THEFT' AND Primary_Ty <> 'MOTOR VEHICLE THEFT' AND Primary_Ty <> 'IDENTITY THEFT')"] = 3;
  fresh.map.rows = [[{ count: 3 }]];
  await fresh.call("queryFeatures", { layer: "crimes", description: "x", where: "Primary_Ty IN ('THEFT', 'MOTOR VEHICLE THEFT', 'IDENTITY THEFT')", ...count });
  await fresh.call("queryFeatures", { layer: "crimes", description: "x", where: "Primary_Ty = 'THEFT' AND Primary_Ty <> 'MOTOR VEHICLE THEFT' AND Primary_Ty <> 'IDENTITY THEFT'", ...count });
  fresh.map.rows = [[{ Primary_Ty: "THEFT", count: 3 }]];
  await fresh.call("queryFeatures", { layer: "crimes", description: "x", where: "Primary_Ty = 'THEFT'", groupByFieldsForStatistics: ["Primary_Ty"], ...count });
  assert.equal(fresh.questions.length, 0);
  assert.equal(fresh.produced.length, 3);
  // Readings it counts none of in its scope ask no one, as before.
  fresh.map.rows = [[{ count: 3 }], []];
  await fresh.call("queryFeatures", { layer: "crimes", description: "x", where: "Primary_Ty = 'THEFT'", ...count });
  assert.equal(fresh.questions.length, 0);
  assert.equal(fresh.produced.length, 4);
  // A still session asks no one: its result is made and carries what its author will be asked, told to no model.
  const still = createMapSession(theftMap, { still: true });
  const stillTools = Object.fromEntries(still.tools().map((tool) => [tool.name, tool]));
  // Its values already read, the grouped count may be asked first: one answer serves both.
  theftMap.rows = [[{ Primary_Ty: "MOTOR VEHICLE THEFT", count: 9 }]];
  const drafted = String(await stillTools["queryFeatures"]!.invoke({ layer: "crimes", description: "thefts", where: "Primary_Ty = 'THEFT'", ...count }));
  assert.doesNotMatch(drafted, /MOTOR VEHICLE|author/);
  assert.deepEqual(still.results.list().at(-1)!.unasked, theftQuestions[0]);
  // Seeded with a question its author answered, it is not asked again.
  const answered = createMapSession(theftMap, { still: true, asked: theftQuestions[0]! });
  theftMap.rows = [[{ Primary_Ty: "THEFT", count: 40 }]];
  await Object.fromEntries(answered.tools().map((tool) => [tool.name, tool]))["queryFeatures"]!.invoke({ layer: "crimes", description: "thefts", where: "Primary_Ty = 'THEFT'", ...count });
  assert.equal(answered.results.list().at(-1)!.unasked, undefined);
  assert.deepEqual(answered.results.list().at(-1)!.answered, theftQuestions[0]);
  // Under an OR the comparison is no part of its own and asks no one; so too where the count fails.
  const third = setup();
  third.map.values = thefts;
  third.map.rows = [[{ count: 3 }]];
  third.map.counts["Primary_Ty = 'THEFT' OR Arrest = 'TRUE'"] = 3;
  await third.call("queryFeatures", { layer: "crimes", description: "x", where: "Primary_Ty = 'THEFT' OR Arrest = 'TRUE'", ...count });
  const answer = third.map.query.bind(third.map);
  third.map.query = async (layerId, query) => {
    const rows = await answer(layerId, query);
    if (query.where.includes(" IN (")) throw new Error("the service failed");
    return rows;
  };
  third.map.counts["Primary_Ty = 'THEFT'"] = 40;
  await third.call("queryFeatures", { layer: "crimes", description: "x", where: "Primary_Ty = 'THEFT'", ...count });
  assert.equal(third.questions.length, 0);
  assert.equal(third.produced.length, 2);
  third.map.query = answer;
  // A model's filter is not set on one reading either; a click's is the user's own, and asks no one.
  third.map.rows = [[{ Primary_Ty: "MOTOR VEHICLE THEFT", count: 13 }]];
  const unfiltered = await third.call("setLayerFilter", { layer: "crimes", where: "Primary_Ty = 'THEFT'" });
  assert.match(unfiltered, /^Not answered yet: "THEFT" in Primary_Ty may also mean "MOTOR VEHICLE THEFT"\. .* Nothing was filtered, and this turn is over\.$/);
  assert.equal(third.map.filterOf("crimes"), null);
  assert.equal(third.questions.length, 1);
  third.map.rows = [[{ Primary_Ty: "MOTOR VEHICLE THEFT", count: 13 }]];
  const clicked = await createMapSession(third.map).act("setLayerFilter", { layer: "crimes", where: "Primary_Ty = 'THEFT'" });
  assert.match(clicked.text, /^Filter on "ChicagoCr" set to /);
  // Never a value the compared one holds: "THEFT" beside "MOTOR VEHICLE THEFT" is another category, not another reading. A
  // new conversation on the same map reads no values again.
  const read = theftMap.calls.filter((entry) => entry.method === "values").length;
  const next = Object.fromEntries(createMapSession(theftMap).tools().map((tool) => [tool.name, tool]));
  theftMap.rows = [[{ count: 13 }]];
  theftMap.counts["Primary_Ty = 'MOTOR VEHICLE THEFT'"] = 13;
  const before = theftMap.queries().length;
  assert.match(String(await next["queryFeatures"]!.invoke({ layer: "crimes", description: "x", where: "Primary_Ty = 'MOTOR VEHICLE THEFT'", ...count })), /^Result r1/);
  assert.equal(theftMap.queries().length, before + 1, "no count of other readings");
  assert.equal(theftMap.calls.filter((entry) => entry.method === "values").length, read, "values read once a page");

  // Other fields for a concept are said where a field search finds several tied, never under a query (12-15: named under
  // queries, they were mostly noise: a ranking's student count, a named school's rating).
  const schools: LayerInfo = { ...CRIMES, id: "schools", title: "Schools", fields: [
    { name: "FID", type: "oid" }, { name: "Category", type: "string" },
    { name: "Is_High_School", type: "string" }, { name: "Is_Partner_High_School", type: "string" },
  ] };
  const other = createFakeMap([schools]);
  other.counts["Category = 'HS'"] = 176;
  other.rows = [[{ count: 176 }]];
  const tools = Object.fromEntries(createMapSession(other).tools().map((tool) => [tool.name, tool]));
  assert.doesNotMatch(String(await tools["queryFeatures"]!.invoke({ layer: "schools", description: "high schools", where: "Category = 'HS'", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] })), /fields/);
  // A layer not given whole is described first, and a search finding several fields alike says so.
  const described = Object.fromEntries(createMapSession(createFakeMap([schools]), { describeFirst: ["schools"] }).tools().map((tool) => [tool.name, tool]));
  assert.match(String(await described["describeLayer"]!.invoke({ layer: "schools", search: "high school" })), /2 fields are found equally well by "high school": Is_High_School, Is_Partner_High_School; each may count different features\./);
});

test("a filter checks its clause, counts what it keeps, replaces the last one, and clears; the statistics row it is set to is chosen", async () => {
  const { map, session, call } = setup();
  map.counts["Arrest = 'FALSE'"] = 105;
  map.counts["1=1"] = 134;
  map.filters.set("crimes", { where: "Year = 2015" });

  const set = await call("setLayerFilter", { layer: "crimes", where: "Arrest = 'FALSE'" });
  assert.equal(set, "Filter on \"ChicagoCr\" set to Arrest = 'FALSE': 105 of 134 features drawn. It replaced the previous filter Year = 2015.");
  assert.deepEqual(map.filterOf("crimes"), { where: "Arrest = 'FALSE'" });
  assert.deepEqual(map.calls.at(-1), { method: "goTo", args: ["crimes", { where: "Arrest = 'FALSE'" }] });

  const cleared = await call("clearLayerFilter", { layer: "crimes" });
  assert.match(cleared, /Filter Arrest = 'FALSE' cleared/);
  assert.equal(map.filterOf("crimes"), null);

  // The row a statistics result's filter is set to is the one chosen, whoever set it; another filter chooses none.
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "THEFT", count: 5 }]];
  await call("queryFeatures", { layer: "crimes", description: "各类型", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] });
  assert.deepEqual(session.chosenRows("r1"), []);
  await session.act("setLayerFilter", { ref: "r1/2" });
  assert.deepEqual(session.chosenRows("r1"), [1]);
  await call("setLayerFilter", { layer: "crimes", where: "Arrest = 'FALSE'" });
  assert.deepEqual(session.chosenRows("r1"), []);
});

test("a result queried inside its layer's filter or the view says so, and is asked again in a new one as a new result, moving nothing; one ignoring the filter is not", async () => {
  const { map, session, call } = setup();
  const changed: string[] = [];
  map.onFilterChange((layerId) => changed.push(layerId));
  map.filters.set("crimes", { where: "Year = 2015" });
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 59 }]];
  await call("queryFeatures", { layer: "crimes", description: "各类型案件数", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] });
  assert.equal(resultDataModel(session.results.get("r1")!)["filter"], "Year = 2015");
  assert.equal(session.isCurrent("r1"), true);

  map.counts["Year = 2016"] = 70;
  await session.act("setLayerFilter", { layer: "crimes", where: "Year = 2016" });
  assert.deepEqual(changed, ["crimes"], "a filter set is told, whoever set it");
  assert.equal(session.isCurrent("r1"), false);
  map.rows = [[{ Primary_Ty: "THEFT", count: 40 }]];
  map.calls.length = 0;
  const again = await session.requery("r1");
  assert.deepEqual(methods(map), ["query"], "the map stays as the filter left it");
  assert.equal(map.queries()[0]!.where, "Year = 2016");
  assert.deepEqual({ id: again.id, rows: again.rows, filter: resultDataModel(again)["filter"] }, { id: "r2", rows: [{ ref: "r2/1", Primary_Ty: "THEFT", count: 40 }], filter: "Year = 2016" });
  assert.equal(session.results.get("r1")!.rows[0]!["Primary_Ty"], "ROBBERY", "the earlier result is as it was");

  map.rows = [[{ FID: 4 }]];
  await call("queryFeatures", { layer: "crimes", description: "全部抢劫", where: "Primary_Ty = 'ROBBERY'", ignoreFilter: true });
  await call("queryFeatures", { layer: "crimes", description: "全部", ignoreFilter: true });
  for (const id of ["r3", "r4"]) {
    assert.equal(resultDataModel(session.results.get(id)!)["filter"], undefined);
    await assert.rejects(session.requery(id), /ran inside neither its layer's filter, the view nor the selection/);
  }

  // One in the view runs in the view as the user left it.
  map.rows = [[{ FID: 4 }]];
  await call("queryFeatures", { layer: "crimes", description: "视图内的", spatial: { view: true }, ignoreFilter: true });
  assert.deepEqual(session.results.get("r5")!.view, VIEW_EXTENT);
  assert.equal(session.isCurrent("r5"), true);
  const panned = { ...VIEW_EXTENT, xmin: -87.7, xmax: -87.6 };
  map.moveView(panned);
  assert.equal(session.isCurrent("r5"), false);
  map.calls.length = 0;
  const moved = await session.requery("r5");
  assert.deepEqual([methods(map), map.queries()[0]!.spatial], [["query", "count"], { source: { extent: panned }, relation: "intersects" }]);
  assert.deepEqual(moved.view, panned);

  // One on the selection runs on what is selected then, and never changes it; with nothing selected, it has no rows.
  await session.act("selectFeatures", { how: "clear" });
  map.rows = [[]];
  assert.match(await call("queryFeatures", { layer: "crimes", description: "选中的", selection: true }), /Nothing of "ChicagoCr" is selected on the map now, so it has no rows/);
  const chosen = session.results.list().at(-1)!.id;
  assert.equal(map.queries().at(-1)!.where, "1=0");
  // A place is never an earlier result: the refusal names its definition copied, or the selection.
  assert.match(await call("queryFeatures", { layer: "crimes", description: "附近的", spatial: { result: chosen, distance: 1, units: "kilometers" } }),
    /a spatial source names no earlier result: copy its definition as spatial \{ layer, where \}.*spatial \{ selection: "<layer>" \}/);
  await session.act("selectFeatures", { how: "replace", layer: "crimes", objectId: 4 });
  assert.equal(session.isCurrent(chosen), false);
  map.rows = [[{ FID: 4, Primary_Ty: "THEFT" }]];
  map.calls.length = 0;
  const picked = await session.requery(chosen);
  assert.deepEqual([methods(map), map.queries()[0]!.where, picked.selection], [["query", "count"], "(Year = 2016) AND (FID IN (4))", { layerId: "crimes", objectIds: [4] }]);
  assert.equal(session.isCurrent(picked.id), true);
  // What is near it, the selection as its place; asked to select, it still leaves the selection as it was.
  const near = await call("queryFeatures", {
    layer: "crimes", description: "附近的", spatial: { selection: "crimes", distance: 1, units: "kilometers" }, ignoreFilter: true, select: "replace", zoom: false,
  });
  assert.deepEqual(map.queries().at(-1)!.spatial, { source: { layerId: "crimes", objectIds: [4] }, relation: "intersects", distance: { value: 1, units: "kilometers" } });
  assert.match(near, /It ran on the map's selection, so it left the selection as it was/);
  assert.deepEqual(session.selection().map((entry) => entry.objectIds), [[4]]);
  await session.act("selectFeatures", { how: "clear" });
  await assert.rejects(call("setLayerFilter", { layer: "crimes", spatial: { selection: "crimes" } }).then((text) => { throw new Error(text); }), /no feature of layer "crimes" is selected on the map now/);
});

test("a query follows inputs by name: a value of its field picked or typed, a value of another layer's field as its place, or a shape drawn; asked without each until it is set, then with it, inside the layer's filter; asked again it keeps it, and moves nothing", async () => {
  const { map, session, call } = setup();
  map.filters.set("crimes", { where: "Year = 2015" });
  map.rows = [[{ FID: 1 }]];
  const unset = await call("queryFeatures", { layer: "crimes", description: "所选类型的案件", inputs: { type: { field: "primary_ty", operator: "is" } }, zoom: false, select: "none" });
  assert.match(unset, /inputs\.type is a value of Primary_Ty a panel's user picks \(AttributeInput\(name="type"\)\); none is set now, so it ran without it/);
  assert.equal(map.queries().at(-1)!.where, "Year = 2015", "nothing set adds nothing: inside the layer's filter");
  assert.deepEqual([session.results.get("r1")!.inputs, session.askedOf("r1")!["inputs"]], [[{ name: "type", form: "field", field: "Primary_Ty", operator: "is", editor: "pick" }], { type: { field: "primary_ty", operator: "is" } }]);

  // Set: the value is added to the query's own where, a quoted value, so it stays inside the layer's filter.
  map.calls.length = 0;
  const theft = await session.askWith("r1", new Map([["type", { values: ["O'THEFT"] }]]));
  assert.deepEqual(methods(map), ["query", "count"], "the map stays as it was, and with no model no other readings are read");
  assert.equal(map.queries()[0]!.where, "(Year = 2015) AND (Primary_Ty = 'O''THEFT')");
  assert.deepEqual([theft.inputs, theft.layerFilter], [[{ name: "type", form: "field", field: "Primary_Ty", operator: "is", editor: "pick", values: ["O'THEFT"], text: "Primary_Ty is “O'THEFT”" }], "Year = 2015"]);
  // A new filter asks it again with the same value; null lets it go.
  map.counts["Year = 2016"] = 70;
  await session.act("setLayerFilter", { layer: "crimes", where: "Year = 2016" });
  const refreshed = await session.requery(theft.id);
  assert.equal(map.queries().at(-1)!.where, "(Year = 2016) AND (Primary_Ty = 'O''THEFT')");
  await session.askWith(refreshed.id, new Map([["type", null]]));
  assert.equal(map.queries().at(-1)!.where, "Year = 2016", "nothing set again: without it");
  await assert.rejects(session.askWith(refreshed.id, new Map([["type", { values: ["A", "B"] }]])), /inputs\.type takes one value, as is compares it/);
  map.rows = [[{ Primary_Ty: "THEFT", count: 40 }]];
  await call("queryFeatures", { layer: "crimes", description: "x" });
  await assert.rejects(session.askWith("r5", new Map()), /r5 follows no input a user sets/);

  // The values to pick: its field's in the query's own where and the filter it ran inside, most common, in order of their words.
  map.rows = [[{ Primary_Ty: "THEFT", count: 40 }, { Primary_Ty: "ROBBERY", count: 59 }, { Primary_Ty: "", count: 2 }]];
  map.calls.length = 0;
  assert.deepEqual(await session.inputOptions(refreshed.id, "type"), [{ value: "ROBBERY", label: "ROBBERY", count: 59 }, { value: "THEFT", label: "THEFT", count: 40 }]);
  assert.deepEqual(methods(map), ["query"]);
  const offered = map.queries().at(-1)!;
  assert.deepEqual([offered.where, offered.groupByFieldsForStatistics, offered.num], ["(Year = 2016) AND (Primary_Ty IS NOT NULL)", ["Primary_Ty"], 100]);

  // Any of several; a field holding codes is picked by what they mean, and takes no text.
  const DISTRICT = { name: "District", type: "integer" as const, codes: [{ code: 1, name: "Central" }, { code: 2, name: "Wentworth" }] };
  const coded = createFakeMap([{ ...CRIMES, fields: [...CRIMES.fields, DISTRICT] }]);
  const codedSession = createMapSession(coded);
  const codedTools = Object.fromEntries(codedSession.tools({}).map((tool) => [tool.name, tool]));
  const codedCall = async (args: Record<string, unknown>) => String(await codedTools["queryFeatures"]!.invoke({ layer: "crimes", description: "x", zoom: false, select: "none", ...args }));
  coded.rows = [[{ FID: 1 }]];
  await codedCall({ inputs: { districts: { field: "District", operator: "isAnyOf" } } });
  const two = await codedSession.askWith("r1", new Map([["districts", { values: ["1", 2] }]]));
  assert.equal(coded.queries().at(-1)!.where, "District IN (1, 2)", "a code picked as text is the code");
  assert.equal(two.inputs![0]!.text, "District is any of Central, Wentworth");
  // A value its domain does not name is one the features may hold all the same, offered as they hold it.
  await codedSession.askWith("r1", new Map([["districts", { values: ["12"] }]]));
  assert.equal(coded.queries().at(-1)!.where, "District IN (12)");
  await assert.rejects(codedSession.askWith("r1", new Map([["districts", { values: ["Central"] }]])), /inputs\.districts: District holds numbers, not "Central"/);
  assert.match(await codedCall({ inputs: { district: { field: "District", operator: "contains" } } }), /inputs\.district\.operator: District takes is, isAnyOf, as it holds codes/);
  assert.match(await codedCall({ inputs: { year: { field: "Year", operator: "contains" } } }), /inputs\.year\.operator: Year takes is, isAtLeast, isAtMost, isBetween/);

  // A value of another layer's field, its features the place: none picked, no place; picked, those features.
  const { map: usaMap, session: usaSession, call: usaCall } = usa();
  usaMap.rows = [[{ objectid: 7, areaname: "Reno" }]];
  const unpicked = await usaCall("queryFeatures", { layer: "cities", description: "所选州的城市", inputs: { state: { spatial: { layer: "states", field: "state_name" } } }, zoom: false, select: "none" });
  assert.match(unpicked, /inputs\.state is a value of state_name of "USA - States" a panel's user picks, its features the place/);
  assert.equal(usaMap.queries().at(-1)!.spatial, undefined, "nothing picked: no place");
  usaMap.counts["state_name = 'Nevada'"] = 1;
  const inNevada = await usaSession.askWith("r1", new Map([["state", { values: ["Nevada"] }]]));
  assert.deepEqual(usaMap.queries().at(-1)!.spatial, { source: { layerId: "states", where: "state_name = 'Nevada'" }, relation: "intersects" });
  assert.equal(inNevada.inputs![0]!.text, "state_name is “Nevada” of “USA - States”");
  usaMap.rows = [[{ state_name: "Utah", count: 1 }, { state_name: "Nevada", count: 1 }]];
  assert.deepEqual((await usaSession.inputOptions(inNevada.id, "state")).map((option) => option.label), ["Nevada", "Utah"]);
  assert.match(await usaCall("queryFeatures", { layer: "cities", description: "x", inputs: { state: { spatial: { layer: "states", field: "state_name" } } }, spatial: { view: true } }),
    /inputs\.state is the query's place, so it names no spatial/);

  // The shape a user draws: none drawn, no place; drawn, the place, with the query's own relation and distance, or the user's.
  const { map: drawing, session: drawn, call: drawCall } = setup();
  drawing.rows = [[{ FID: 1 }]];
  const undrawn = await drawCall("queryFeatures", { layer: "crimes", description: "画出范围内的案件", inputs: { area: { spatial: { drawn: true, distance: 1, units: "kilometers" } } }, zoom: false, select: "none" });
  assert.match(undrawn, /inputs\.area is a shape a panel's user draws on the map \(Draw\(name="area"\)\); none is set now, so it ran without it/);
  assert.match(undrawn, /Its distance, 1 kilometers, is where the user starts: the Draw lets them set another, in kilometers\./);
  assert.equal(drawing.queries().at(-1)!.spatial, undefined, "nothing drawn: no place");
  const own = { value: 1, units: "kilometers" };
  assert.deepEqual(drawn.results.get("r1")!.inputs, [{ name: "area", form: "drawn", distance: own }]);
  drawing.calls.length = 0;
  const within = await drawn.askWith("r1", new Map([["area", { shape: DRAWN_RECTANGLE }]]));
  assert.deepEqual(methods(drawing), ["query", "count"], "the map stays as it was");
  assert.deepEqual(drawing.queries()[0]!.spatial, { source: { drawn: DRAWN_RECTANGLE }, relation: "intersects", distance: { value: 1, units: "kilometers" } });
  assert.deepEqual([within.inputs, within.spatial],
    [[{ name: "area", form: "drawn", shape: DRAWN_RECTANGLE, text: "rectangle about 9.8 km across, within 1 kilometers", distance: own }],
      "within 1 kilometers of the shape a user drew (rectangle about 9.8 km across)"]);
  // The user may set how far from it, in the query's units; it is asked with theirs, kept as the query named its own.
  const farther = await drawn.askWith(within.id, new Map([["area", { shape: DRAWN_RECTANGLE, distance: 2.5 }]]));
  assert.deepEqual(drawing.queries().at(-1)!.spatial?.distance, { value: 2.5, units: "kilometers" });
  assert.deepEqual([farther.inputs![0]!.text, drawn.askedOf(farther.id)!["inputs"]],
    ["rectangle about 9.8 km across, within 2.5 kilometers", { area: { spatial: { drawn: true, distance: 1, units: "kilometers" } } }]);
  await assert.rejects(drawn.askWith(within.id, new Map([["area", { shape: DRAWN_RECTANGLE, distance: -1 }]])), /the distance a user sets from the shape drawn must be a positive number/);
  // Asked again on a new filter it keeps the shape and the distance; null lets both go.
  drawing.counts["Year = 2016"] = 70;
  await drawn.act("setLayerFilter", { layer: "crimes", where: "Year = 2016" });
  await drawn.requery(farther.id);
  assert.deepEqual([drawing.queries().at(-1)!.spatial?.source, drawing.queries().at(-1)!.spatial?.distance], [{ drawn: DRAWN_RECTANGLE }, { value: 2.5, units: "kilometers" }]);
  const cleared = await drawn.askWith(farther.id, new Map([["area", null]]));
  assert.equal(drawing.queries().at(-1)!.spatial, undefined);
  assert.deepEqual(cleared.inputs, [{ name: "area", form: "drawn", distance: own }]);
  // No one writes a shape, a query takes one place, and the old forms are gone.
  assert.match(await drawCall("queryFeatures", { layer: "crimes", description: "x", inputs: { area: { spatial: { drawn: DRAWN_RECTANGLE.geometry } } } }), /inputs\.area\.spatial is \{ drawn: true, relation\?, distance\?, units\? \}, the shape a user draws, which no one writes/);
  assert.match(await drawCall("queryFeatures", { layer: "crimes", description: "x", inputs: { a: { spatial: { drawn: true } }, b: { spatial: { drawn: true } } } }), /inputs\.b and inputs\.a are each a place: a query is asked within one/);
  assert.match(await drawCall("queryFeatures", { layer: "crimes", description: "x", spatial: { drawn: true } }), /a shape a user draws is an input: inputs: \{ <name>: \{ spatial: \{ drawn: true \} \} \}/);
  assert.match(await drawCall("setLayerFilter", { layer: "crimes", spatial: { drawn: true } }), /a shape a panel's user draws is an input, for queryFeatures alone/);
  assert.match(await drawCall("queryFeatures", { layer: "crimes", description: "x", typed: { field: "Primary_Ty" } }), /"typed" is gone: a text a user types is an input/);
  assert.match(await drawCall("queryFeatures", { layer: "crimes", description: "x", inputs: { "Type 1": { field: "Primary_Ty", operator: "is" } } }), /an input is named by a word of letters and digits that starts lowercase/);

  // A text a user types: a quoted value its field is matched against, case aside, its LIKE wildcards standing for themselves.
  const { map: typing, session: typed, call: typeCall } = setup();
  typing.filters.set("crimes", { where: "Year = 2015" });
  typing.rows = [[{ FID: 1 }]];
  await typeCall("queryFeatures", { layer: "crimes", description: "输入地点的案件", inputs: { place: { field: "location_d", operator: "contains" } }, zoom: false, select: "none" });
  const street = await typed.askWith("r1", new Map([["place", { values: ["  o'hare   street "] }]]));
  assert.equal(typing.queries().at(-1)!.where, "(Year = 2015) AND (UPPER(Location_D) LIKE '%O''HARE STREET%')", "a quote stays inside the value");
  assert.equal(street.inputs![0]!.text, "Location description holds “o'hare street”");
  await typed.askWith(street.id, new Map([["place", { values: ["50%_off\\"] }]]));
  assert.equal(typing.queries().at(-1)!.where, "(Year = 2015) AND (UPPER(Location_D) LIKE '%50\\%\\_OFF\\\\%' ESCAPE '\\')", "a wildcard typed stands for itself");
  await assert.rejects(typed.askWith(street.id, new Map([["place", { values: ["x".repeat(201)] }]])), /what was set for inputs\.place is longer than 200 characters/);
  await typeCall("queryFeatures", { layer: "crimes", description: "x", inputs: { type: { field: "Primary_Ty", operator: "startsWith" } }, zoom: false, select: "none" });
  const starting = `r${typed.results.list().length}`;
  await typed.askWith(starting, new Map([["type", { values: ["the"] }]]));
  assert.equal(typing.queries().at(-1)!.where, "(Year = 2015) AND (UPPER(Primary_Ty) LIKE 'THE%')");
  // Values to suggest as it is typed: the field's, matched as the query would, inside the filter it ran in, most common first;
  // nothing for one character.
  typing.calls.length = 0;
  assert.deepEqual(await typed.suggest(starting, "type", "t"), []);
  assert.equal(typing.calls.length, 0, "one character asks nothing");
  typing.rows = [[{ Primary_Ty: "THEFT", count: 9 }, { Primary_Ty: "THEFT OF SERVICES", count: 2 }, { Primary_Ty: null, count: 1 }]];
  assert.deepEqual(await typed.suggest(starting, "type", " th "), ["THEFT", "THEFT OF SERVICES"]);
  assert.deepEqual(methods(typing), ["query"], "the map stays as it was");
  const suggested = typing.queries().at(-1)!;
  assert.deepEqual([suggested.where, suggested.groupByFieldsForStatistics, suggested.orderByFields, suggested.num],
    ["(Year = 2015) AND (UPPER(Primary_Ty) LIKE 'TH%')", ["Primary_Ty"], ["count DESC", "Primary_Ty ASC"], 8]);
  await assert.rejects(typed.suggest(starting, "other", "th"), /follows no input "other" a user types/);

  // A number compared, a day compared or a span back from now, as Experience Builder writes its clauses: a moment's day by the
  // TIMESTAMPs bounding it, a date-only field's as a DATE, from and to in either order, a span worked out as it is asked.
  const { map: ranging, session: ranged, call: rangeCall } = setup();
  ranging.rows = [[{ FID: 1 }]];
  await rangeCall("queryFeatures", { layer: "crimes", description: "x", inputs: { years: { field: "Year", operator: "isBetween" }, day: { field: "Date", operator: "isAfter" } }, zoom: false, select: "none" });
  assert.deepEqual(ranged.results.get("r1")!.inputs!.map((input) => input.form === "field" && input.editor), ["numbers", "date"]);
  const spanned = await ranged.askWith("r1", new Map([["years", { values: ["2016", 2010] }], ["day", { values: ["2015-03-31"] }]]));
  assert.equal(ranging.queries().at(-1)!.where, "(Year BETWEEN 2010 AND 2016) AND (Date >= TIMESTAMP '2015-04-01 00:00:00')");
  assert.deepEqual(spanned.inputs!.map((input) => input.text), ["Year is between 2010 and 2016", "Date is after 2015-03-31"]);
  await assert.rejects(ranged.askWith("r1", new Map([["years", { values: ["2010"] }]])), /inputs\.years takes two values, from and to, as isBetween compares it/);
  await assert.rejects(ranged.askWith("r1", new Map([["day", { values: ["2015-02-30"] }]])), /inputs\.day: Date is compared with a day, as YYYY-MM-DD, not "2015-02-30"/);
  await rangeCall("queryFeatures", { layer: "crimes", description: "x", inputs: { recent: { field: "Date", operator: "isInTheLast", unit: "months" }, least: { field: "Year", operator: "isAtLeast", initial: 2012 } }, zoom: false, select: "none" });
  assert.equal(ranging.queries().at(-1)!.where, "Year >= 2012", "a number's initial is not checked against the values held");
  const recentId = `r${ranged.results.list().length}`;
  const nowMs = Date.parse("2026-03-31T12:00:00Z");
  mock.timers.enable({ apis: ["Date"], now: nowMs });
  try {
    const recent = await ranged.askWith(recentId, new Map([["recent", { values: ["1"] }]]));
    assert.equal(ranging.queries().at(-1)!.where, "(Date BETWEEN TIMESTAMP '2026-02-28 12:00:00' AND TIMESTAMP '2026-03-31 12:00:00') AND (Year >= 2012)", "a month back by the calendar, within it");
    assert.equal(recent.inputs![0]!.text, "Date is in the last 1 month");
  } finally {
    mock.timers.reset();
  }
  assert.match(await rangeCall("queryFeatures", { layer: "crimes", description: "x", inputs: { recent: { field: "Date", operator: "isInTheLast" } } }), /inputs\.recent\.unit: isInTheLast counts back in one of days, weeks, months, years/);
  assert.match(await rangeCall("queryFeatures", { layer: "crimes", description: "x", inputs: { day: { field: "Date", operator: "is" } } }), /inputs\.day\.operator: Date takes isBefore, isAfter, isBetween, isInTheLast/);
  const daysOnly = createFakeMap([{ ...CRIMES, fields: [...CRIMES.fields, { name: "Day", type: "date" as const, dateKind: "date-only" as const }] }]);
  const daySession = createMapSession(daysOnly);
  const dayTools = Object.fromEntries(daySession.tools({}).map((tool) => [tool.name, tool]));
  daysOnly.rows = [[{ FID: 1 }]];
  await dayTools["queryFeatures"]!.invoke({ layer: "crimes", description: "x", inputs: { days: { field: "Day", operator: "isBetween" } }, zoom: false, select: "none" });
  await daySession.askWith("r1", new Map([["days", { values: ["2015-01-01", "2015-01-31"] }]]));
  assert.equal(daysOnly.queries().at(-1)!.where, "Day BETWEEN DATE '2015-01-01' AND DATE '2015-01-31'");

  // An initial starts it: held where its user picks, it is asked with it, kept asked again, until the user sets another or none.
  const { map: opening, session: opened, call: openCall } = setup();
  opening.filters.set("crimes", { where: "Year = 2015" });
  opening.rows = [[{ Primary_Ty: "THEFT", count: 40 }], [{ FID: 1 }]];
  const begun = await openCall("queryFeatures", { layer: "crimes", description: "x", inputs: { type: { field: "Primary_Ty", operator: "is", initial: "THEFT" } }, zoom: false, select: "none" });
  assert.match(begun, /inputs\.type is a value of Primary_Ty a panel's user picks \(AttributeInput\(name="type"\)\); it starts at its initial, so it ran with Primary_Ty is “THEFT”, until its user sets another or none\./);
  assert.deepEqual(opening.queries().map((query) => query.where), ["((Year = 2015) AND (Primary_Ty IN ('THEFT'))) AND (Primary_Ty IS NOT NULL)", "(Year = 2015) AND (Primary_Ty = 'THEFT')"]);
  assert.deepEqual(opened.results.get("r1")!.inputs, [{ name: "type", form: "field", field: "Primary_Ty", operator: "is", editor: "pick", values: ["THEFT"], text: "Primary_Ty is “THEFT”", initial: ["THEFT"] }]);
  opening.counts["Year = 2016"] = 70;
  await opened.act("setLayerFilter", { layer: "crimes", where: "Year = 2016" });
  const kept = await opened.requery("r1");
  assert.equal(opening.queries().at(-1)!.where, "(Year = 2016) AND (Primary_Ty = 'THEFT')");
  await opened.askWith(kept.id, new Map([["type", null]]));
  assert.equal(opening.queries().at(-1)!.where, "Year = 2016", "let go, it is the user's");
  // Opened with no model it starts so, unchecked; a model's that no feature holds there is refused, naming those held.
  opening.calls.length = 0;
  await opened.replay({ layer: "crimes", description: "x", inputs: { type: { field: "Primary_Ty", operator: "is", initial: "ARSON" } } });
  assert.deepEqual(opening.queries().map((query) => query.where), ["(Year = 2016) AND (Primary_Ty = 'ARSON')"]);
  opening.rows = [[], [{ Primary_Ty: "THEFT", count: 40 }, { Primary_Ty: "ROBBERY", count: 59 }]];
  assert.match(await openCall("queryFeatures", { layer: "crimes", description: "x", inputs: { type: { field: "Primary_Ty", operator: "isAnyOf", initial: ["Theft"] } } }),
    /inputs\.type\.initial: no feature where its user picks holds "Theft"; values are exact\. There is "THEFT"\. Its most common values there: "ROBBERY", "THEFT"\./);
  assert.match(await openCall("queryFeatures", { layer: "crimes", description: "x", inputs: { type: { field: "Primary_Ty", operator: "is", initial: ["A", "B"] } } }), /inputs\.type\.initial takes one value, as is compares it/);
  assert.match(await openCall("queryFeatures", { layer: "crimes", description: "x", inputs: { type: { field: "Primary_Ty", operator: "is", initial: " " } } }), /inputs\.type\.initial names no value/);
  assert.match(await openCall("queryFeatures", { layer: "crimes", description: "x", inputs: { area: { spatial: { drawn: true }, initial: "x" } } }), /inputs\.area: a shape drawn starts with none/);
  // Another layer's, held inside that layer's filter, its features the place.
  const { map: placing, session: placed, call: placeCall } = usa();
  placing.rows = [[{ state_name: "Nevada", count: 1 }], [{ objectid: 7, areaname: "Reno" }]];
  placing.counts["state_name = 'Nevada'"] = 1;
  await placeCall("queryFeatures", { layer: "cities", description: "x", inputs: { state: { spatial: { layer: "states", field: "state_name" }, initial: "Nevada" } }, zoom: false, select: "none" });
  assert.deepEqual(placing.calls.filter((call) => call.method === "query").map((call) => call.args[0]), ["states", "cities"], "held among the states' first");
  assert.deepEqual(placing.queries().at(-1)!.spatial, { source: { layerId: "states", where: "state_name = 'Nevada'" }, relation: "intersects" });
  assert.equal(placed.results.get("r1")!.inputs![0]!.text, "state_name is “Nevada” of “USA - States”");
});

test("a click runs a map action directly, taking an id the way a data model holds it", async () => {
  const { map, session } = setup();
  const outcome = await session.act("zoomTo", { layer: "crimes", objectId: "12" });
  assert.equal(outcome.ok, true);
  assert.deepEqual(map.calls.map((entry) => [entry.method, ...entry.args]), [
    ["select", [["crimes", [12]]]],
    ["goTo", "crimes", { objectIds: [12] }],
  ]);

  const refused = await session.act("zoomTo", { layer: "crimes", objectId: "twelve" });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /zoomTo was refused: "objectIds" must be/);

  // A pan centres them at the view's scale; a place is zoomTo's.
  map.calls.length = 0;
  assert.match((await session.act("panTo", { layer: "crimes", objectId: 12 })).text, /^Panned to 1 feature\(s\) of "ChicagoCr"/);
  assert.deepEqual(map.calls.at(-1), { method: "goTo", args: ["crimes", { objectIds: [12] }, { keepScale: true }] });
  assert.match((await session.act("panTo", { place: "p1" })).text, /panTo was refused: panTo centres features; zoomTo moves to a place/);
});

test("a pop-up is a click alone: it opens one feature's, of a layer whose pop-up the map's author set, and leaves the selection; the model has no tool for it, nor for a pan", async () => {
  const map = createFakeMap([CRIMES, { ...CRIMES, id: "cases", title: "Cases", popup: { title: "{Primary_Ty}", fields: ["Date"] } }]);
  const session = createMapSession(map);
  const tools = session.tools().map((tool) => tool.name);
  assert.ok(!tools.includes("showPopup") && !tools.includes("panTo"));
  const refused = await session.act("showPopup", { layer: "crimes", objectId: 12 });
  assert.deepEqual([refused.ok, refused.text], [false, `showPopup was refused: "ChicagoCr" has no pop-up the map's author set; layers with one: "cases"`]);
  assert.match((await session.act("showPopup", { layer: "cases", objectIds: [1, 2] })).text, /a pop-up shows one feature: name one objectId/);
  map.calls.length = 0;
  assert.match((await session.act("showPopup", { layer: "cases", objectId: "3" })).text, /^Opened the pop-up of objectId 3 of "Cases"\. The selection was left as it was\.$/);
  assert.deepEqual(map.calls, [{ method: "openPopup", args: ["cases", 3] }]);
});

test("the map has one selection, whoever makes it: a button, a click on the map or a model's tool replaces it, adds to it, takes from it or clears it, as asked; each reply says what it held before, the next turn and whoever follows it are told, and a table marks it", async () => {
  const { map, session, call } = setup();
  let told = 0;
  session.onSelectionChange(() => { told += 1; });
  await session.act("zoomTo", { layer: "crimes", objectId: 12 });
  assert.deepEqual(session.selection(), [{ layerId: "crimes", objectIds: [12], from: "objectId 12" }]);
  map.rows = [[{ FID: 3 }, { FID: 12 }]];
  map.counts["1=1"] = 2;
  // A query's features are selected as anyone's would be, replacing what was: its table marks them.
  const replaced = await call("queryFeatures", { layer: "crimes", description: "全部" });
  assert.match(replaced, /They are now the selection\. It held 1 feature\(s\) of "ChicagoCr" before\./);
  assert.deepEqual(session.selection(), [{ layerId: "crimes", objectIds: [3, 12], from: "result r1" }]);
  assert.deepEqual(session.chosenRows("r1"), [0, 1]);

  // A click on the map replaces it; the model may keep it and add, or take some away, or clear it.
  map.click({ layerId: "crimes", objectId: 7 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(map.calls.at(-1), { method: "select", args: [[["crimes", [7]]]] });
  assert.match(await session.describeState(), /Selected: 1 feature\(s\) of layer "crimes" \(clicked on the map: objectId 7\)\./);
  assert.match(await call("zoomTo", { layer: "crimes", objectIds: [3], select: "add" }),
    /Zoomed to 1 feature\(s\) of "ChicagoCr"\. The selection took them in and now holds 2 feature\(s\) of "ChicagoCr"\. It held 1 feature\(s\) of "ChicagoCr" before\./);
  assert.deepEqual(session.chosenRows("r1"), [0]);
  assert.match(await call("selectFeatures", { how: "remove", result: "r1" }),
    /The 2 feature\(s\) of "ChicagoCr" in result r1 \(全部\): The selection let them go and now holds 1 feature\(s\) of "ChicagoCr"\./);
  assert.deepEqual(session.selection()[0]!.objectIds, [7]);
  assert.deepEqual(session.chosenRows("r1"), []);
  assert.match(await call("selectFeatures", { how: "add", layer: "crimes", objectIds: [3] }), /now holds 2 feature\(s\)/);
  assert.equal(methods(map).includes("goTo") && map.calls.at(-1)!.method === "goTo", false, "selecting moves no view");
  // Past what a layer's selection holds, nothing changes, and the reply says so.
  assert.match(await call("selectFeatures", { how: "add", layer: "crimes", objectIds: Array.from({ length: 1000 }, (_, at) => 100 + at) }),
    /The selection was left as it was \(2 feature\(s\) of "ChicagoCr"\): it would hold more than 1000 features of a layer\./);
  assert.match(await call("selectFeatures", { how: "clear" }), /The selection was cleared; it held 2 feature\(s\) of "ChicagoCr"\./);
  assert.match(await call("selectFeatures", { how: "clear" }), /Nothing was selected\./);

  map.click({ layerId: "crimes", objectId: 7 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  map.click(null);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([session.selection(), told], [[], 9]);
  assert.doesNotMatch(await session.describeState(), /Selected/);
});

test("marks and sets shown apart are the map's, apart from the selection: a click or a model's tool adds, takes off or clears them, a mark named by the Host, a reply says what they held before, each turn is told them, past their bounds or of what they cannot hold nothing changes, and asking a result again leaves them", async () => {
  const map = createFakeMap([{ ...CRIMES, popup: { title: "{Primary_Ty} case", fields: ["Date"] } }]);
  const session = createMapSession(map);
  const tools = Object.fromEntries(session.tools().map((tool) => [tool.name, tool]));
  const call = async (name: string, args: Record<string, unknown>) => String(await tools[name]!.invoke(args));
  let told = 0;
  session.onMarksChange(() => { told += 1; });

  // Named by the pop-up's title as its author wrote it, else, missing a value, by the layer and the id.
  map.rows = [[{ FID: 12, Primary_Ty: "THEFT" }, { FID: 13, Primary_Ty: null }]];
  assert.equal(await call("markFeatures", { how: "add", layer: "crimes", objectIds: [12, 13] }),
    'Marked 2 feature(s) of "ChicagoCr": “THEFT case” (objectId 12), “ChicagoCr 13” (objectId 13). The map now marks 2 feature(s) of "ChicagoCr".');
  assert.deepEqual(map.calls.at(-1), { method: "setMarks", args: [[["crimes", 12, "THEFT case"], ["crimes", 13, "ChicagoCr 13"]]] });
  // A title naming no field tells no feature apart: the field the service names a feature by does, else its layer and id.
  const fixed = createFakeMap([{ ...CRIMES, popup: { title: "Cases", fields: ["Date"] }, displayField: "Location_D" }]);
  fixed.rows = [[{ FID: 1, Location_D: "STREET" }, { FID: 2, Location_D: null }]];
  await createMapSession(fixed).act("markFeatures", { how: "add", layer: "crimes", objectIds: [1, 2] });
  assert.deepEqual(fixed.calls.at(-1), { method: "setMarks", args: [[["crimes", 1, "STREET"], ["crimes", 2, "ChicagoCr 2"]]] });
  assert.deepEqual(session.selection(), [], "marking selects nothing");
  assert.match(await session.describeState(), /Marked on the map \(markFeatures\), apart from the selection: “THEFT case” \(objectId 12 of layer "crimes"\); “ChicagoCr 13” \(objectId 13 of layer "crimes"\)\./);
  // A click marks one more; an id the layer lacks, or past the bound, leaves them as they were.
  map.rows = [[{ FID: 7, Primary_Ty: "ASSAULT" }]];
  assert.match((await session.act("markFeatures", { how: "add", layer: "crimes", objectId: "7" })).text, /“ASSAULT case” \(objectId 7\)\. The map now marks 3 feature\(s\) of "ChicagoCr"\. It marked 2 feature\(s\) of "ChicagoCr" before\./);
  map.rows = [[]];
  assert.match(await call("markFeatures", { how: "add", layer: "crimes", objectIds: [99] }), /"ChicagoCr" holds no feature with objectId 99; the marks were left as they were/);
  assert.match(await call("markFeatures", { how: "add", layer: "crimes", objectIds: Array.from({ length: 18 }, (_, at) => 100 + at) }),
    /the map marks at most 20 features and marks 3 now: take some off first/);

  // A statistics row counts features: never marked, but shown apart, as found now, in a colour of its own.
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 2 }]];
  await call("queryFeatures", { layer: "crimes", description: "各类型案件数", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] });
  assert.match((await session.act("markFeatures", { how: "add", ref: "r1/1" })).text, /a mark is one feature's, and row 1 of result r1 \(各类型案件数\) counts features rather than holding them/);
  assert.match(await call("showOnMap", { how: "add", layer: "crimes", objectIds: [3] }), /showOnMap shows the features of a statistics row \(ref\) or a result \(result\); to pin features by id, use markFeatures/);
  map.counts["Primary_Ty = 'ROBBERY'"] = 2;
  map.rows = [[{ FID: 4 }, { FID: 9 }]];
  assert.equal(await call("showOnMap", { how: "add", ref: "r1/1" }),
    'Showed the 2 feature(s) of "ChicagoCr" in row 1 of result r1 (各类型案件数) on the map apart from their layer, as found now; they are not asked again.');
  assert.deepEqual(map.calls.at(-1), { method: "setShown", args: [[["r1/1", "crimes", [4, 9], "#e8590c"]]] });
  // A result of features may be marked and shown too.
  map.counts["1=1"] = 2;
  map.rows = [[{ FID: 3 }, { FID: 5 }], [{ FID: 3 }, { FID: 5 }], [{ FID: 3, Primary_Ty: "BATTERY" }, { FID: 5, Primary_Ty: "BATTERY" }], [{ FID: 3 }, { FID: 5 }]];
  await call("queryFeatures", { layer: "crimes", description: "全部", select: "none", zoom: false });
  assert.match(await call("markFeatures", { how: "add", result: "r2" }), /^Marked 2 feature\(s\) of "ChicagoCr": “BATTERY case” \(objectId 3\), “BATTERY case” \(objectId 5\)\. The map now marks 5/);
  assert.match(await call("showOnMap", { how: "add", result: "r2" }), /as found now; they are not asked again\. Shown apart before: r1\/1 \(2 feature\(s\) of "ChicagoCr"\)\./);
  assert.deepEqual(session.shown().map(({ handle, words, count, color }) => [handle, words, count, color]), [["r1/1", "各类型案件数: ROBBERY", 2, "#e8590c"], ["r2", "全部", 2, "#6741d9"]]);
  assert.match(await session.describeState(), /Shown on the map apart from their layers \(showOnMap\), as found when shown: r1\/1 — 各类型案件数: ROBBERY: 2 feature\(s\) of layer "crimes"; r2 — 全部: 2 feature\(s\) of layer "crimes"\./);

  // Asked again, a result changes neither.
  const changes = told;
  await session.replay(session.askedOf("r2")!);
  assert.equal(told, changes);
  assert.equal(session.marks().length, 5);

  assert.equal((await session.act("showOnMap", { how: "remove", ref: "r1/1" })).text, 'r1/1 was taken off the map; shown apart now: r2 (2 feature(s) of "ChicagoCr").');
  assert.equal(await call("markFeatures", { how: "remove", layer: "crimes", objectIds: [12] }), '1 mark(s) taken off; the map now marks 4 feature(s) of "ChicagoCr". It marked 5 feature(s) of "ChicagoCr" before.');
  assert.equal(await call("markFeatures", { how: "clear" }), 'Every mark was taken off the map; it marked 4 feature(s) of "ChicagoCr".');
  assert.equal(await call("showOnMap", { how: "clear" }), 'Every set shown apart was taken off the map: r2 (2 feature(s) of "ChicagoCr").');
  assert.deepEqual(map.calls.slice(-2).map((entry) => [entry.method, ...entry.args]), [["setMarks", []], ["setShown", []]]);
  assert.equal(told, changes + 4);
  assert.doesNotMatch(await session.describeState(), /Marked|Shown on the map/);
  // A still session's map is someone else's: it offers neither.
  assert.ok(!createMapSession(map, { still: true }).tools().some((tool) => tool.name === "markFeatures" || tool.name === "showOnMap"));
});

test("the state a turn is told: view, filter with its counts, hidden layers, selection, earlier results", async () => {
  const { map, session, call } = setup();
  map.rows = [[{ FID: 3 }]];
  map.counts["Year = 2015"] = 9;
  map.counts["1=1"] = 134;
  await call("queryFeatures", { layer: "crimes", description: "2015 年的案件", where: "Year = 2015" });
  map.filters.set("crimes", { where: "Year = 2015" });

  const state = await session.describeState();
  assert.match(state, /Map view: extent \[-87\.940, 41\.640, -87\.520, 42\.020\]/);
  assert.match(state, /Layer "crimes": filtered to Year = 2015 — 9 of 134 features drawn\./);
  assert.match(state, /Selected: 1 feature\(s\) of layer "crimes" \(result r1\)\./);
  assert.match(state, /r1 — 2015 年的案件: 9 features; columns: [^;]*; asked as \{"layer":"crimes","where":"Year = 2015"\}/);
  assert.doesNotMatch(state, /Hidden/);

  map.hidden.add("crimes");
  const hidden = await session.describeState();
  assert.match(hidden, /Hidden, so nothing of them is drawn; they are still queried and filtered: "crimes"\./);
});

test("layers are shown and hidden by id, saying everything that changed; a hidden layer's draws are said to show nothing", async () => {
  const SCHOOLS: LayerInfo = { ...CRIMES, id: "schools", title: "Schools" };
  const PARKS: LayerInfo = { ...CRIMES, id: "parks", title: "Parks" };
  const map = createFakeMap([CRIMES, SCHOOLS, PARKS]);
  const session = createMapSession(map);
  const tools = Object.fromEntries(session.tools().map((tool) => [tool.name, tool]));
  const call = async (name: string, args: Record<string, unknown>) => String(await tools[name]!.invoke(args));

  // Schools and parks in one group the user hid: showing schools shows the group, and parks with it.
  map.hiddenGroups.set("places", ["schools", "parks"]);
  assert.equal(await call("setLayerVisibility", { layers: ["schools", "crimes"], visible: true }),
    'Shown: "Schools". Also shown, with the group holding them: "Parks". Already shown: "ChicagoCr".');
  assert.equal(await call("setLayerVisibility", { layers: ["schools"], visible: true, only: true }), 'Hidden, so only these are shown: "ChicagoCr", "Parks". Already shown: "Schools".');
  assert.deepEqual([map.isVisible("crimes"), map.isVisible("schools"), map.isVisible("parks")], [false, true, false]);
  assert.match(await call("setLayerVisibility", { layers: ["school"], visible: true }), /setLayerVisibility was refused: there is no layer "school"\. Layers: "crimes" \(ChicagoCr\), "schools" \(Schools\), "parks" \(Parks\)/);
  assert.match(await call("setLayerVisibility", { layers: ["parks"], visible: false, only: true }), /refused: "only" goes with "visible": true/);

  // A click shows one as the model would, with no model.
  const clicked = await session.act("setLayerVisibility", { layers: ["crimes"], visible: true });
  assert.deepEqual(clicked, { ok: true, text: 'Shown: "ChicagoCr".' });

  // What is drawn on a hidden layer is said to show nothing; nothing is shown for it.
  map.hidden.add("crimes");
  map.rows = [[{ FID: 3 }]];
  map.counts["Year = 2015"] = 9;
  map.counts["1=1"] = 134;
  assert.match(await call("queryFeatures", { layer: "crimes", description: "2015", where: "Year = 2015" }), /The view moved to them\. They are now the selection\. "ChicagoCr" is hidden on the map, so none of it is drawn until it is shown\./);
  assert.match(await call("setLayerFilter", { layer: "crimes", where: "Year = 2015" }), /9 of 134 features drawn\. "ChicagoCr" is hidden on the map/);
  assert.equal(map.isVisible("crimes"), false);
});

/**
 * A layer whose names are codes and whose aliases say what they mean, as a
 * census layer has: what a field is can only be read from its alias.
 */
const MEASURES = ["household income", "family income", "earnings", "rent", "home value", "travel time to work"];
const GROUPS = ["", " of women", " of men", " under 18", " 65 and over", " in poverty", " with a degree", " renting", " owning"];
const CODED: LayerInfo = {
  ...CRIMES, id: "tracts", title: "Tracts", geometryType: "polygon",
  fields: [CRIMES.fields[0]!, ...MEASURES.flatMap((measure) => ["Median", "Mean", "Aggregate"].flatMap((stat) => GROUPS.map((group) => `${stat} ${measure}${group}`)))
    .map((alias, i) => ({ name: `C_${String(i).padStart(4, "0")}E`, alias, type: "double" as const }))],
};
const codeOf = (alias: string) => CODED.fields.find((field) => field.alias === alias)!.name;

test("the schema omits the object id field and shows what a field means and what the map's pop-up shows; past its budget the largest layer gives up its types, then its fields, keeping what they mean", async () => {
  const { createSchemaIndex, describeLayer } = await import("@agentic-workspace/map/schema-index.js");
  const inline = createSchemaIndex([CRIMES]);
  assert.deepEqual(inline.describeFirst, []);
  const text = await inline.describe("anything");
  assert.match(text, /layer "crimes" — ChicagoCr \(point; object id field FID; outFields holds fields only: a value per feature is a statistic over an expression, grouped by the object id field\)/);
  assert.match(text, / {4}Location_D "Location description": string/);
  assert.match(text, / {4}Primary_Ty: string\n/);
  assert.ok(!/ {4}FID:/.test(text));
  // The map's pop-up label and the service's description are what a coded name means; both are quoted, as data.
  const coded = { ...CRIMES, fields: [...CRIMES.fields, { name: "X_07E", alias: "Households", label: "Households (all)", description: "Occupied housing units.", type: "double" as const }] };
  assert.match(await createSchemaIndex([coded]).describe("anything"), / {4}X_07E "Households" \/ "Households \(all\)": double — "Occupied housing units\."\n?/);
  // What the map's user sees of a feature, as its author chose: the details to show where a question names none.
  const popped = { ...CRIMES, popup: { title: "{Primary_Ty} at {Location_D}", fields: ["Primary_Ty", "Year"] } };
  assert.match(await createSchemaIndex([popped]).describe("anything"),
    / {4}Its pop-up titles a feature "\{Primary_Ty\} at \{Location_D\}", each \{field\} its value, and shows these fields, in order: Primary_Ty, Year\. Asked about a feature with nothing named of it, show these/);

  const whole = describeLayer(CODED).length;
  // Under the whole, the large layer is given by its fields' names and meanings; the small one stays whole.
  const named = createSchemaIndex([CRIMES, CODED], whole);
  assert.deepEqual(named.describeFirst, ["tracts"]);
  const names = await named.describe("anything");
  assert.match(names, / {4}Location_D "Location description": string/);
  assert.match(names, new RegExp(`fields, by name and what they mean[^\n]*${codeOf("Median household income")} "Median household income", `));
  assert.doesNotMatch(names, /C_0000E[^,]*: double/);
  // Under that too, it is outlined: how many fields, and the words they are named by.
  const outlined = await createSchemaIndex([CRIMES, CODED], 3000).describe("anything");
  assert.match(outlined, /162 fields, too many to list: find the ones a question needs with describeLayer's search[^\n]*Words its fields are named by: [^\n]*income/);
  assert.doesNotMatch(outlined, /C_0000E/);
  assert.match(outlined, / {4}Location_D "Location description": string/);
  assert.throws(() => createSchemaIndex([CRIMES, CODED], 500), /this map's 2 layers, even outlined, take \d+ characters, over the 500 a turn carries/);
});

test("a still session moves nothing: it offers only the tools that leave the map as it is and find no place, refuses a click, and follows none of the user's on the map; a selection it starts with is its own, which its queries on the selection see and the map never draws", async () => {
  const map = createFakeMap([CRIMES], [STATION]);
  const session = createMapSession(map, { still: true, describeFirst: ["crimes"] });
  assert.deepEqual(session.tools().map((tool) => tool.name).sort(), ["describeLayer", "getFieldValues", "queryFeatures"]);
  const outcome = await session.act("setLayerFilter", { layer: "crimes", where: "Year = 2015" });
  assert.equal(outcome.ok, false);
  assert.equal(map.clickFollowers(), 0);
  map.click({ layerId: "crimes", objectId: 4 });
  assert.deepEqual(session.selection(), []);
  assert.deepEqual(map.calls, [], "nothing reached the map");

  // The Host's trial of a surface asked on the selection: its sample is the session's own from the start.
  const trial = createMapSession(map, { still: true, selected: [{ layerId: "crimes", objectIds: [4] }] });
  map.rows = [[{ FID: 4, Primary_Ty: "ROBBERY" }]];
  const query = trial.tools().find((tool) => tool.name === "queryFeatures")!;
  assert.match(String(await query.invoke({ layer: "crimes", description: "选中的", selection: true })), /^Result r1/);
  assert.match(map.queries().at(-1)!.where, /FID IN \(4\)/);
  assert.deepEqual(trial.selection(), [{ layerId: "crimes", objectIds: [4] }]);
  assert.ok(!(map.calls as { method: string }[]).some((call) => call.method === "select"), "the map's selection is never given it");
  assert.throws(() => createMapSession(map, { selected: [{ layerId: "crimes", objectIds: [4] }] }), /Only a still session starts with a selection of its own/);
});

test("a session let go follows no more clicks, and what a tool still running would do to the map is dropped; idle settles once what it started has", async () => {
  const map = createFakeMap();
  map.rows = [[{ FID: 4, Primary_Ty: "ROBBERY" }]];
  const session = createMapSession(map);
  assert.equal(map.clickFollowers(), 1);
  const query = session.tools().find((tool) => tool.name === "queryFeatures")!;
  // Let go while the query is out: it is answered, and moves nothing.
  const running = query.invoke({ layer: "crimes", description: "Robberies", where: "Primary_Ty = 'ROBBERY'" });
  session.dispose();
  await running;
  await session.idle();
  assert.equal(map.clickFollowers(), 0);
  map.click({ layerId: "crimes", objectId: 4 });
  assert.deepEqual(map.calls.filter((call) => ["select", "goTo", "setFilter"].includes(call.method)), [], "nothing reached the map");
});

test("a layer not given whole is described before a query or filter uses it, this turn: by name, by a search of what its fields mean, or whole when that fits one reply", async () => {
  const { DESCRIBE_LIMIT } = await import("@agentic-workspace/map/schema-index.js");
  assert.ok(!createMapSession(createFakeMap()).tools().some((tool) => tool.name === "describeLayer"), "a schema given whole needs no describing");

  const map = createFakeMap([CRIMES, CODED]);
  const median = codeOf("Median household income");
  map.counts[`${median} > 1`] = 2;
  const session = createMapSession(map, { describeFirst: ["tracts"] });
  const turn = () => {
    const tools = Object.fromEntries(session.tools().map((tool) => [tool.name, tool]));
    return async (name: string, args: Record<string, unknown>) => String(await tools[name]!.invoke(args));
  };
  let call = turn();
  const near = { layer: "crimes", description: "Cases in the area", spatial: { layer: "tracts", where: `${median} > 1` } };
  assert.match(await call("queryFeatures", near), /^queryFeatures was refused: describe layer "tracts" first with describeLayer/, "a layer given whole needs none");
  assert.match(await call("setLayerFilter", { layer: "tracts", where: `${median} > 1` }), /describe layer "tracts" first/);

  assert.match(await call("describeLayer", { layer: "tracts" }), /refused: layer "tracts" has 163 fields, too many to describe at once; call again with "search"[^\n]*Words its fields are named by: [^\n]*income/);
  assert.match(await call("describeLayer", { layer: "tracts", search: "zebra crossings" }), /refused: no field of layer "tracts" is named by any of the words "zebra crossings"\. Search again with other words/);
  // What a field means finds it; the fields holding more of the words come first.
  const found = await call("describeLayer", { layer: "tracts", search: "median income of households" });
  assert.match(found, new RegExp(`^Layer "tracts", \\d+ of its 163 fields \\(those "median income of households" finds, best first\\), which this turn may now query and filter:\n.*\n {4}${median} "Median household income": double\n`));
  assert.ok(found.length <= DESCRIBE_LIMIT + 300);
  assert.match(await call("queryFeatures", near), /^Result r1 — Cases in the area/);
  assert.match(await call("describeLayer", { layer: "crimes" }), /^Layer "crimes", which this turn may now query and filter:\n[^]* {4}Location_D "Location description": string/);

  call = turn();
  assert.match(await call("queryFeatures", { layer: "tracts", description: "All areas" }), /describe layer "tracts" first/, "a new turn describes again");
  const some = await call("describeLayer", { layer: "tracts", fields: [median.toLowerCase(), median], search: "rent" });
  assert.match(some, new RegExp(`^Layer "tracts", \\d+ of its 163 fields \\(those named, then those "rent" finds, best first\\)[^\n]*\n.*\n {4}${median} "Median household income": double\n {4}${codeOf("Median rent")} "Median rent": double\n`));
});

// --- place, groups, and filters: found on the USA web map ------------------

const STATES: LayerInfo = {
  id: "states",
  title: "USA - States",
  geometryType: "polygon",
  objectIdField: "objectid",
  fields: [
    { name: "objectid", type: "oid" },
    { name: "state_name", type: "string" },
    { name: "ss6.gdb.States.area", type: "double" },
    { name: "st_area(shape)", type: "double" },
  ],
};

const CITIES: LayerInfo = {
  id: "cities",
  title: "USA - Cities",
  geometryType: "point",
  objectIdField: "objectid",
  fields: [
    { name: "objectid", type: "oid" },
    { name: "areaname", type: "string" },
    { name: "st", type: "string" },
    { name: "pop2000", type: "integer" },
  ],
};

function usa() {
  const map = createFakeMap([STATES, CITIES]);
  const session = createMapSession(map);
  const produced: MapResult[] = [];
  const tools = Object.fromEntries(session.tools({ onResult: (result) => produced.push(result) }).map((tool) => [tool.name, tool]));
  const call = async (name: string, args: Record<string, unknown>) => String(await tools[name]!.invoke(args));
  return { map, session, produced, call };
}

test("a field is matched by its name, in any case, whatever characters the name has", async () => {
  const { map, call } = usa();
  // Found live: `primary_ty` meant `Primary_Ty`, and "ss6.gdb.States.area DESC"
  // was refused for not looking like an identifier.
  await call("queryFeatures", { layer: "states", description: "x", outFields: ["STATE_NAME"], orderByFields: ["ss6.gdb.States.area DESC", "ST_AREA(SHAPE) asc"] });
  assert.deepEqual(map.queries()[0]!.outFields, ["state_name"]);
  assert.deepEqual(map.queries()[0]!.orderByFields, ["ss6.gdb.States.area DESC", "st_area(shape) ASC"]);
});

test("every reply from a wide layer of long text stays short: fewer rows and values, said, none cut but a sample's cell", async () => {
  const { LONG_REPLY_CHARACTERS } = await import("@agentic-workspace/core/model/model-usage.js");
  const { SAMPLE_CELL_CHARACTERS } = await import("@agentic-workspace/map/session.js");
  const long = (seed: string, length: number) => `${seed} `.repeat(Math.ceil(length / (seed.length + 1))).slice(0, length);
  const fields = Array.from({ length: 60 }, (_, index) => ({ name: `note_${index}`, type: "string" as const, alias: `Note ${index}`, description: long(`what note ${index} records`, 300) }));
  const notes: LayerInfo = { id: "notes", title: "Notes", geometryType: "point", objectIdField: "objectid", fields: [{ name: "objectid", type: "oid" }, ...fields] };
  const map = createFakeMap([notes]);
  const row = (objectid: number): Record<string, string | number> => ({ objectid, ...Object.fromEntries(fields.map((field) => [field.name, long(`${field.name} of ${objectid}`, 1_500)])) });
  const session = createMapSession(map, { describeFirst: ["notes"] });
  const tools = Object.fromEntries(session.tools().map((tool) => [tool.name, tool]));
  const call = async (name: string, args: Record<string, unknown>) => String(await tools[name]!.invoke(args));
  const replies: string[] = [];
  const reply = async (name: string, args: Record<string, unknown>) => {
    const text = await call(name, args);
    replies.push(text);
    return text;
  };

  assert.match(await reply("describeLayer", { layer: "notes" }), /too many to describe at once/);
  assert.match(await reply("describeLayer", { layer: "notes", search: "note records" }), /Layer "notes", \d+ of its 61 fields/);
  map.counts["1=1"] = 12;
  map.rows = [Array.from({ length: 12 }, (_, index) => row(index + 1))];
  // A feature's whole row: too long for even one, so none is shown, and that is said.
  assert.match(await reply("queryFeatures", { layer: "notes", description: "Every note" }), /Its rows are too long to show here; bind their paths to show them\./);
  // Two columns: each cell cut at its limit, and fewer rows than ten.
  map.rows = [Array.from({ length: 12 }, (_, index) => { const { objectid, note_1, note_2 } = row(index + 1); return { objectid, note_1, note_2 }; })];
  const two = await reply("queryFeatures", { layer: "notes", description: "Two notes", outFields: ["note_1", "note_2"] });
  assert.match(two, /First \d row\(s\), not 10, as its rows are long:/);
  assert.match(two, new RegExp(`A value longer than ${SAMPLE_CELL_CHARACTERS} characters is cut here at "…"; its path holds it whole\\.`));
  // A field's values, never one cut: fewer named, and how many left out.
  map.values = { note_1: Array.from({ length: 100 }, (_, index) => ({ note_1: long(`value ${index}`, 400), count: 100 - index })) };
  const values = await reply("getFieldValues", { fields: [{ layer: "notes", field: "note_1" }] });
  assert.match(values, /has 100 or more distinct value\(s\) across the whole layer, most common first; the values are long, so (\d+) are named here and \d+ left out:/);
  assert.ok(values.includes(JSON.stringify(long("value 0", 400))), "a value is named whole");
  // A where clause matching nothing names the values held, as many as fit.
  map.rows = [[]];
  assert.match(await reply("queryFeatures", { layer: "notes", description: "x", where: "note_1 = 'nothing'" }), /Its most common values: .* \(\d+ more, too long to name here\)\./);
  map.rows = [[row(1)]];
  await reply("setLayerFilter", { layer: "notes", where: "note_2 = 'x'" });

  for (const text of replies) assert.ok(text.length < LONG_REPLY_CHARACTERS, `${text.length} characters: ${text.slice(0, 120)}`);
});

test("a value no field holds is an expression for the service — a statistic, an order, or a column where the service returns one", async () => {
  // Found live: a share of two fields was refused in orderBy, and the model
  // guessed thresholds over six calls instead.
  // Found live: a share of two integer fields came back cut to a whole number (21.0% for 21.6%), so every division is sent
  // as a decimal one, whatever the model wrote; a quoted string is left as it is.
  const share = "pop2000 / ss6.gdb.States.area";
  const sent = "pop2000 / CAST(ss6.gdb.States.area AS FLOAT)";
  const { map, call } = usa();
  await call("queryFeatures", { layer: "cities", description: "x", orderByFields: [`${share} DESC`], num: 5 });
  await call("queryFeatures", { layer: "states", description: "x", groupByFieldsForStatistics: ["state_name"], outStatistics: [{ statisticType: "max", onStatisticField: share, outStatisticFieldName: "share" }], orderByFields: ["share DESC"] });
  assert.deepEqual(map.queries()[0]!.orderByFields, [`${sent} DESC`]);
  assert.deepEqual(map.queries()[1]!.outStatistics, [{ statisticType: "max", onStatisticField: sent, outStatisticFieldName: "share" }]);
  // The divisor is cast, as a hosted service types the column from the expression (`* 1.0` still came back whole): a name,
  // a call, a parenthesis or a CASE … END, nested divisions too; one already cast and a quoted "/" are left.
  const divided = async (field: string, type = "sum") => {
    await call("queryFeatures", { layer: "states", description: "x", outStatistics: [{ statisticType: type, onStatisticField: field, outStatisticFieldName: "v" }] });
    return map.queries().at(-1)!.outStatistics![0]!.onStatisticField;
  };
  assert.equal(await divided("CASE WHEN state_name = 'a/b' THEN 100 ELSE 0 END / COUNT(*)"), "CASE WHEN state_name = 'a/b' THEN 100 ELSE 0 END / CAST(COUNT(*) AS FLOAT)");
  assert.equal(await divided("pop2000 / (pop1990 + pop2000 / 2)"), "pop2000 / CAST((pop1990 + pop2000 / CAST(2 AS FLOAT)) AS FLOAT)");
  assert.equal(await divided("pop2000 / CASE WHEN pop1990 = 0 THEN NULL ELSE pop1990 END"), "pop2000 / CAST(CASE WHEN pop1990 = 0 THEN NULL ELSE pop1990 END AS FLOAT)");
  assert.equal(await divided("CAST(pop2000 AS FLOAT) / CAST(pop1990 AS FLOAT)"), "CAST(pop2000 AS FLOAT) / CAST(pop1990 AS FLOAT)");
  // Found live: an average of a CASE of 100.0 and 0.0 came back 6 for 6.78, as the service types an average over an expression
  // as the expression; over a field it is decimal, and so is the rest.
  assert.equal(await divided("CASE WHEN state_name = 'Ohio' THEN 100.0 ELSE 0.0 END", "avg"), "CAST(CASE WHEN state_name = 'Ohio' THEN 100.0 ELSE 0.0 END AS FLOAT)");
  assert.equal(await divided("CAST(pop2000 + 0 AS FLOAT)", "avg"), "CAST(pop2000 + 0 AS FLOAT)");
  assert.equal(await divided("CAST(pop2000 AS FLOAT) + 1", "avg"), "CAST(CAST(pop2000 AS FLOAT) + 1 AS FLOAT)");
  assert.equal(await divided("ss6.gdb.States.area", "avg"), "ss6.gdb.States.area");
  assert.equal(await divided("pop2000 + 1", "max"), "pop2000 + 1");
  assert.deepEqual(map.queries()[1]!.orderByFields, ["share DESC"]);

  assert.match(await call("queryFeatures", { layer: "states", description: "x", groupByFieldsForStatistics: ["state_name"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "n" }], orderByFields: [`${share} DESC`] }),
    /a statistics result orders by one of its columns: state_name, n\. To rank by a calculated value, make it a statistic/);
  assert.match(await call("queryFeatures", { layer: "states", description: "x", outStatistics: [{ statisticType: "max", onStatisticField: share }] }), /outStatistics\[0\] is over an expression; name its column with "outStatisticFieldName"/);

  // A column the service calculates exists only where the layer says so; an order names it.
  assert.match(await call("queryFeatures", { layer: "states", description: "x", outFields: ["state_name", `${share} AS share`] }),
    /layer "states" does not return calculated columns, so outFields takes fields: objectid, state_name.*\. For a value per feature, make it a statistic over the expression, grouped by objectid/);
  const hosted = createFakeMap([{ ...STATES, outFieldExpressions: true }]);
  const queryHosted = createMapSession(hosted).tools().find((entry) => entry.name === "queryFeatures")!;
  await queryHosted.invoke({ layer: "states", description: "x", outFields: ["state_name", `${share} AS share`], orderByFields: ["share DESC"], num: 5 });
  assert.deepEqual(hosted.queries()[0]!.outFields, ["state_name"]);
  assert.deepEqual(hosted.queries()[0]!.calculated, [{ expression: sent, as: "share" }]);
  assert.deepEqual(hosted.queries()[0]!.orderByFields, ["share DESC"]);
  assert.match(String(await queryHosted.invoke({ layer: "states", description: "x", outFields: [share] })), /is an expression; name its column: "<expression> AS <name>"/);
});

test("a value between a statistics row's statistics, which no statistic is, is an Arcade column worked out on the rows the service answered: ordered by one, every group is asked and the session orders and cuts them; one a feature query asks, that does not compile, reaches for data, reads what the rows lack or fails is refused while the model can fix it, and asked again it is blank; a row is typed by the fields its columns hold, a date a date and a code with its name", async () => {
  // Found live: asked which states' cities rent the most of their homes, the model divided 52 rows' sums itself and drew a
  // table of the three it picked by name, with no share and in no order.
  const { map, session, produced, call } = usa();
  map.rows = [[{ state_name: "A", renters: 1, owners: 3 }, { state_name: "B", renters: 3, owners: 1 }, { state_name: "C", renters: 1, owners: 1 }]];
  const sums = [{ statisticType: "sum", onStatisticField: "ss6.gdb.States.area", outStatisticFieldName: "renters" }, { statisticType: "sum", onStatisticField: "st_area(shape)", outStatisticFieldName: "owners" }];
  const share = { as: "share", expression: "Round(100 * $feature.renters / ($feature.renters + $feature.owners), 1)" };
  const asked = {
    layer: "states", description: "x", groupByFieldsForStatistics: ["state_name"], outStatistics: sums,
    arcade: [share, { as: "most", expression: "IIf($feature.share > 50, 'most', 'fewer')" }], orderByFields: ["share DESC"], num: 2,
  };
  const text = await call("queryFeatures", asked);
  const sent = map.queries().at(-1)!;
  assert.equal(sent.orderByFields, undefined, "the service cannot order by it");
  assert.equal(sent.num, MAX_RESULT_ROWS + 1);
  assert.deepEqual(produced[0]!.rows, [
    { ref: "r1/1", state_name: "B", renters: 3, owners: 1, share: 75, most: "most" },
    { ref: "r1/2", state_name: "C", renters: 1, owners: 1, share: 50, most: "fewer" },
  ]);
  assert.deepEqual(produced[0]!.columns, ["ref", "state_name", "renters", "owners", "share", "most"]);
  assert.equal(produced[0]!.total, 3);
  assert.match(text, /3 groups, of which the first 2 are kept\./);
  assert.equal(produced[0]!.rowConditions![0]!.condition.where, "state_name = 'B'", "a row's ref is still its group");
  assert.deepEqual(session.askedOf("r1")!["arcade"], asked.arcade, "kept with the query, so asked again it is worked out again");

  // Not ordered by one, the service orders and cuts as before.
  await call("queryFeatures", { ...asked, orderByFields: ["renters DESC"] });
  assert.deepEqual(map.queries().at(-1)!.orderByFields, ["renters DESC"]);
  assert.equal(map.queries().at(-1)!.num, 3, "one more than it keeps, to know whether it was cut");

  const refused = async (args: Record<string, unknown>, reason: RegExp) => {
    const before = map.queries().length;
    assert.match(await call("queryFeatures", { ...asked, ...args }), reason);
    return map.queries().length - before;
  };
  assert.equal(await refused({ outStatistics: undefined, groupByFieldsForStatistics: undefined, orderByFields: undefined }, /"arcade" works out a value from each row of a statistics result, between its columns; a value per feature is the service's/), 0);
  assert.equal(await refused({ arcade: [{ as: "share", expression: "100 * $feature.renters /" }] }, /arcade "share" does not compile/), 0);
  assert.equal(await refused({ arcade: [{ as: "n", expression: "Count(FeatureSetByName($map, 'x'))" }], orderByFields: undefined }, /arcade "n" does not compile|arcade "n" reaches for data/), 0);
  assert.equal(await refused({ arcade: [{ as: "share", expression: "$feature.renter / $feature.owners" }] },
    /arcade "share" reads \$feature\.renter, which the rows lack; each has "state_name", "renters", "owners"/), 0);
  assert.equal(await refused({ arcade: [{ as: "renters", expression: "1" }], orderByFields: undefined }, /arcade "renters" is named as another column is/), 0);
  assert.equal(await refused({ arcade: [{ as: "parts", expression: "[$feature.renters, $feature.owners]" }], orderByFields: undefined }, /arcade "parts" gives a list; a column holds a number, a text, true or false, or a date/), 1);

  // A row it cannot be worked out for, the app asking again, is blank: no model is there to fix it.
  map.rows = [[{ state_name: "D", renters: 0, owners: 0 }]];
  const again = await session.requery("r1");
  assert.deepEqual(again.rows.map((row) => row["share"]), [null], "0 of 0 is no share");

  // A row is typed by the fields its columns hold: a date field's least and greatest are dates, so Year and DateDiff work
  // rather than giving nothing, a day alone as one too, held as a string, and a group's code has its name; a statistic named
  // as a field is as it is.
  const coded = createFakeMap([{ ...CRIMES, fields: [
    ...CRIMES.fields.map((field) => (field.name === "Arrest" ? { ...field, codes: [{ code: "Y", name: "Arrested" }] } : field)),
    { name: "Reported", type: "date", dateKind: "date-only" },
  ] }]);
  const typed = createMapSession(coded);
  const query = Object.fromEntries(typed.tools({}).map((tool) => [tool.name, tool]))["queryFeatures"]!;
  coded.rows = [[{ Arrest: "Y", first: Date.UTC(2015, 2, 1), last: Date.UTC(2015, 5, 30), Year: 4, reported: "2016-01-31" }]];
  const reply = String(await query.invoke({
    layer: "crimes", description: "x", groupByFieldsForStatistics: ["Arrest"],
    outStatistics: [{ statisticType: "min", onStatisticField: "Date", outStatisticFieldName: "first" }, { statisticType: "max", onStatisticField: "Date", outStatisticFieldName: "last" }, { statisticType: "count", onStatisticField: "Date", outStatisticFieldName: "Year" },
      { statisticType: "min", onStatisticField: "Reported", outStatisticFieldName: "reported" }],
    arcade: [
      { as: "since", expression: "Year($feature.first)" }, { as: "days", expression: "DateDiff($feature.last, $feature.first, 'days')" },
      { as: "status", expression: "DomainName($feature, 'Arrest')" }, { as: "twice", expression: "$feature.Year * 2" },
      { as: "reportedIn", expression: "Year($feature.reported)" },
    ],
  }));
  assert.match(reply, /since/);
  const [worked] = (await typed.requery("r1")).rows;
  assert.deepEqual([worked!["since"], worked!["days"], worked!["status"], worked!["twice"], worked!["reportedIn"]], [2015, 121, "Arrested", 8, 2016]);
});

test("a spatial source is a layer's features, counted first, refused when empty, and the reply says the relation", async () => {
  const { map, call } = usa();
  map.counts["state_name = 'Colorado'"] = 1;
  map.counts["1=1"] = 48;
  map.rows = [[{ objectid: 1, areaname: "Denver" }]];

  const text = await call("queryFeatures", {
    layer: "cities", description: "科罗拉多的城市",
    spatial: { layer: "states", where: "state_name = 'Colorado'", relation: "inside" },
  });

  const condition = { source: { layerId: "states", where: "state_name = 'Colorado'" }, relation: "inside" };
  assert.deepEqual(map.queries()[0]!.spatial, condition);
  assert.deepEqual(map.calls.filter((entry) => entry.method === "count").map((entry) => entry.args), [
    ["states", "state_name = 'Colorado'", undefined],
    ["cities", "1=1", condition],
  ]);
  assert.match(text, /Only features inside 1 feature of "USA - States" where state_name = 'Colorado'\./);

  const empty = await call("queryFeatures", { layer: "cities", description: "x", spatial: { layer: "states", where: "state_name = 'colorado'" } });
  assert.match(empty, /no feature of layer "states" matches spatial\.where state_name = 'colorado'\. Check the values with getFieldValues/);
  assert.equal(map.queries().length, 1, "nothing more was queried");
});

test("a spatial source is one of layer, selection, place or view, never an earlier result, and a distance is a buffer around it", async () => {
  const { map, call } = usa();
  assert.match(await call("queryFeatures", { layer: "cities", description: "x", spatial: { layer: "states", view: true } }), /needs exactly one source/);
  assert.match(await call("queryFeatures", { layer: "cities", description: "x", spatial: { view: true, distance: 20 } }), /needs "units", one of meters, kilometers, feet, miles/);
  assert.match(await call("queryFeatures", { layer: "cities", description: "x", spatial: { view: true, relation: "touches", distance: 20, units: "miles" } }), /use it with relation "intersects"/);
  assert.match(await call("queryFeatures", { layer: "cities", description: "x", spatial: { result: "r9" } }), /a spatial source names no earlier result/);

  await call("queryFeatures", { layer: "cities", description: "in view", spatial: { view: true } });
  assert.deepEqual(map.queries()[0]!.spatial, { source: { extent: VIEW_EXTENT }, relation: "intersects" }, "the view as it was, kept");

  // What an earlier question found is a source by its definition copied, and the relation is said from the queried
  // features' side.
  map.rows = [[{ objectid: 4, state_name: "Nevada" }], [{ objectid: 30 }]];
  map.counts["state_name = 'Nevada'"] = 1;
  await call("queryFeatures", { layer: "states", description: "内华达", where: "state_name = 'Nevada'" });
  const text = await call("queryFeatures", { layer: "states", description: "内华达的邻州", spatial: { layer: "states", where: "state_name = 'Nevada'", relation: "touches" } });
  assert.deepEqual(map.queries()[2]!.spatial, { source: { layerId: "states", where: "state_name = 'Nevada'" }, relation: "touches" });
  assert.match(text, /Only features sharing a boundary with 1 feature of "USA - States" where state_name = 'Nevada'\./);
  // A statistics row is never a source by its ref: its result's definition with its group's values is.
  assert.match(await call("queryFeatures", { layer: "cities", description: "x", spatial: { ref: "r2/1" } }), /a spatial source names no earlier result: copy its definition as spatial \{ layer, where \} \(a row's, with its group's values in where\)/);
});

test("the top of each group is one query where the service answers it, else one per group, written by the session, not the model", async () => {
  const { map, call } = usa();
  map.rows = [
    [{ st: "AK", count: 3 }, { st: "O'X", count: 1 }],
    [{ objectid: 11, areaname: "Anchorage", st: "AK", pop2000: 260283 }],
    [{ objectid: 12, areaname: "Somewhere", st: "O'X", pop2000: 5 }],
  ];
  const text = await call("queryFeatures", {
    layer: "cities", description: "每州人口最多的城市", outFields: ["areaname", "pop2000"],
    topFilter: { groupByFields: ["st"], orderByFields: ["pop2000 DESC"] },
  });

  const [groups, ...perGroup] = map.queries();
  assert.deepEqual(groups!.groupByFieldsForStatistics, ["st"]);
  assert.deepEqual(perGroup.map((query) => [query.where, query.num, query.orderByFields]), [
    ["(1=1) AND (st = 'AK')", 1, ["pop2000 DESC"]],
    ["(1=1) AND (st = 'O''X')", 1, ["pop2000 DESC"]],
  ]);
  assert.deepEqual(perGroup[0]!.outFields, ["areaname", "pop2000", "st"], "the group's own field is in every row");
  assert.match(text, /2 features\.\nThe top 1 by pop2000 DESC in each of 2 group\(s\) of st\./);
  assert.deepEqual(map.calls.find((entry) => entry.method === "select")?.args, [[["cities", [11, 12]]]]);

  assert.match(await call("queryFeatures", { layer: "cities", description: "x", topFilter: { groupByFields: ["st"] } }), /"topFilter" needs "orderByFields"/);
  // An argument it does not take is refused, naming those it does, never left out unsaid.
  assert.match(await call("queryFeatures", { layer: "cities", description: "x", orderBy: ["pop2000 DESC"] }), /queryFeatures takes no orderBy; its arguments, named as the SDK's Query: layer, description, where, outFields, outStatistics, groupByFieldsForStatistics, arcade, orderByFields, num, spatial, topFilter,/);

  // Where the service answers it, one query, each group's in order of its values.
  const native = createFakeMap([STATES, { ...CITIES, topFeatures: true }]);
  native.rows = [[
    { objectid: 11, areaname: "Anchorage", st: "AK", pop2000: 260283 }, { objectid: 13, areaname: "Juneau", st: "AK", pop2000: 30711 },
    { objectid: 12, areaname: "Somewhere", st: "O'X", pop2000: 5 },
  ]];
  const tools = Object.fromEntries(createMapSession(native).tools({ onResult: () => {} }).map((tool) => [tool.name, tool]));
  const answered = String(await tools["queryFeatures"]!.invoke({
    layer: "cities", description: "每州人口最多的两个城市", outFields: ["areaname", "pop2000"], topFilter: { groupByFields: ["st"], topCount: 2, orderByFields: ["pop2000 DESC"] },
  }));
  assert.deepEqual(native.queries().map((query) => [query.topFilter, query.orderByFields, query.outFields]), [
    [{ groupByFields: ["st"], topCount: 2, orderByFields: ["pop2000 DESC"] }, ["st", "pop2000 DESC"], ["areaname", "pop2000", "st"]],
  ]);
  assert.match(answered, /3 features\.\nThe top 2 by pop2000 DESC in each of 2 group\(s\) of st\./);
  // Its own order is its rows', as the SDK's: the ranking stays the topFilter's.
  await tools["queryFeatures"]!.invoke({
    layer: "cities", description: "x", outFields: ["areaname"], topFilter: { groupByFields: ["st"], orderByFields: ["pop2000 DESC"] }, orderByFields: ["areaname ASC"],
  });
  assert.deepEqual([native.queries().at(-1)!.topFilter!.orderByFields, native.queries().at(-1)!.orderByFields], [["pop2000 DESC"], ["areaname ASC"]]);
});

test("a count per area groups by the layer's own field: groupByArea is refused, and a row is asked again by its result's definition, its place with it", async () => {
  const { map, session, call } = usa();
  assert.match(await call("queryFeatures", {
    layer: "cities", description: "x", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByArea: { layer: "states", labelField: "state_name" },
  }), /"groupByArea" is gone: group by this layer's field naming the area \(groupByFieldsForStatistics\)/);
  assert.equal(map.queries().length, 0, "nothing asked");

  map.counts["state_name = 'Utah'"] = 1;
  map.rows = [[{ st: "UT", count: 7 }]];
  await call("queryFeatures", {
    layer: "cities", description: "每州的城市数", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["st"],
    spatial: { layer: "states", where: "state_name = 'Utah'" },
  });
  const definition = { layer: "cities", spatial: { layer: "states", where: "state_name = 'Utah'" }, groupByFieldsForStatistics: ["st"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] };
  assert.ok((await session.describeState()).includes(`asked as ${JSON.stringify(definition)}`), "its definition, its place with it, to copy");
  map.rows = [[]];
  await call("queryFeatures", { layer: "cities", description: "x", where: "st = 'UT' AND pop2000 > 1000", spatial: definition.spatial });
  assert.deepEqual([map.queries().at(-1)!.where, map.queries().at(-1)!.spatial],
    ["st = 'UT' AND pop2000 > 1000", { source: { layerId: "states", where: "state_name = 'Utah'" }, relation: "intersects" }]);
});

test("a filter may keep a place; queries run inside it, and a second place is refused rather than half-applied; what each counted is recorded in the Host's words", async () => {
  const { map, session, call, produced } = usa();
  const colorado = { source: { layerId: "states", where: "state_name = 'Colorado'" }, relation: "inside" };
  map.counts["state_name = 'Colorado'"] = 1;
  map.counts["pop2000 > 1000"] = 12;
  map.counts["1=1"] = 3500;
  map.counts["(pop2000 > 1000) AND (st = 'CO')"] = 2;
  const set = await call("setLayerFilter", { layer: "cities", where: "pop2000 > 1000", spatial: { layer: "states", where: "state_name = 'Colorado'", relation: "inside" } });
  assert.match(set, /set to pop2000 > 1000, and only features inside 1 feature of "USA - States" where state_name = 'Colorado': 12 of 3500/);
  assert.deepEqual(map.filterOf("cities"), { where: "pop2000 > 1000", spatial: colorado });
  assert.deepEqual(map.calls.at(-1), { method: "goTo", args: ["cities", { where: "pop2000 > 1000", spatial: colorado }] });

  await call("queryFeatures", { layer: "cities", description: "x", where: "st = 'CO'", select: "none", zoom: false });
  assert.deepEqual([map.queries().at(-1)!.where, map.queries().at(-1)!.spatial], ["(pop2000 > 1000) AND (st = 'CO')", colorado]);
  // Its own condition apart from the map's filter, and the filter's place, by field and value, never a where clause or handle.
  assert.deepEqual(produced.at(-1)!.counted, { where: "st is “CO”", filter: "pop2000 is more than 1000, inside 1 feature of “USA - States” where state_name is “Colorado”" });
  // Fields by their alias, then their pop-up label; a code by what it means; a date as written, never moved; what cannot be
  // worded whole is given as written.
  const layer: LayerInfo = { ...CRIMES, fields: [
    { name: "Primary_Ty", alias: "Primary Type", type: "string" }, { name: "Beat", label: "Police beat", type: "integer" }, { name: "Date", type: "date" },
    { name: "Arrest", type: "string", codes: [{ code: "Y", name: "Arrested" }] }, { name: "Block", type: "string" },
  ] };
  for (const [where, words] of [
    ["1=1", undefined], ["Primary_Ty IN ('THEFT', 'MOTOR VEHICLE THEFT') AND Beat >= 1000", "Primary Type is one of “THEFT”, “MOTOR VEHICLE THEFT” and Police beat is at least 1000"],
    ["(Beat = 2015 OR Beat > 12000) AND NOT Arrest = 'Y'", "(Police beat is 2015 or Police beat is more than 12,000) and not (Arrest is “Arrested”)"],
    ["Date >= TIMESTAMP '2020-02-26 00:00:00' AND Date < DATE '2020-03-01'", "Date is on or after 2020-02-26 and Date is before 2020-03-01"],
    ["UPPER(Block) LIKE '%HY28\\%%' ESCAPE '\\'", "Block contains “HY28%”, case aside"], ["Block NOT LIKE '%AVE'", "Block does not end with “AVE”"],
    ["Block IS NULL", "Block has no value"], ["Block LIKE 'A_B'", "where Block LIKE 'A_B'"], ["EXTRACT(YEAR FROM Date) = 2020", "where EXTRACT(YEAR FROM Date) = 2020"],
  ] as const) assert.equal(whereWords(where, layer), words, where);
  assert.match(await call("queryFeatures", { layer: "cities", description: "x", spatial: { view: true } }),
    /already keeps only features inside 1 feature of "USA - States".*cannot add a second place\. Use ignoreFilter/);
  assert.match(await session.describeState(), /filtered to pop2000 > 1000, and only features inside 1 feature of "USA - States" where state_name = 'Colorado' — 12 of 3500/);

  // A subtype sublayer is drawn by its group's layer view, whose place would keep the other sublayers' too: its filter is a
  // where clause alone.
  const sublayer = createFakeMap([{ ...CRIMES, group: "Incidents", placeFilters: false }]);
  const filter = createMapSession(sublayer).tools().find((tool) => tool.name === "setLayerFilter")!;
  assert.match(String(await filter.invoke({ layer: "crimes", where: "Beat = 1", spatial: { view: true } })),
    /keeps features by a where clause only: it is drawn with the other layers of its group "Incidents".*queryFeatures' spatial/);
  assert.equal(sublayer.filterOf("crimes"), null);
  assert.match(String(await filter.invoke({ layer: "crimes", where: "Beat = 1" })), /Filter on "ChicagoCr" set to Beat = 1/);
});

test("a place the geocoder found is a point: near it takes a distance, in it is refused, and the tool needs a geocoder", async () => {
  const blind = createMapSession(createFakeMap()).tools();
  assert.ok(!blind.some((tool) => tool.name === "findPlace"), "no geocoder, no tool");
  assert.doesNotMatch(JSON.stringify(blind.map((tool) => [tool.description, tool.schema])), /findPlace|"place"/, "nor a place to name");
  // The second is inside the first's extent under its name — the same station again — and is not
  // offered; the third is inside it under another name, an alternative, and is.
  const entrance = { ...STATION, point: { ...STATION.point, x: -87.641 } };
  const map = createFakeMap([CRIMES], [STATION, entrance, { ...STATION, name: "Union Station, Chicago Heights", score: 71, acrossKm: 25 }]);
  const session = createMapSession(map);
  const tools = Object.fromEntries(session.tools().map((tool) => [tool.name, tool]));
  const call = async (name: string, args: Record<string, unknown>) => String(await tools[name]!.invoke(args));

  const found = await call("findPlace", { text: "Union Station" });
  assert.deepEqual(map.calls.map((entry) => entry.method), ["geocode"], "finding a place does not move the map");
  assert.match(found, /^Place p1 — Union Station, 225 S Canal St, Chicago, Illinois, 60606 \(POI, score 100, about 1\.4 km across\)\.\nOther candidates: p2 — Union Station, Chicago Heights \(POI, score 71, about 25 km across\)\./);

  map.counts["1=1"] = 7;
  map.rows = [[{ FID: 5 }]];
  const near = await call("queryFeatures", { layer: "crimes", description: "x", spatial: { place: "p1", distance: 2, units: "kilometers" } });
  assert.deepEqual(map.calls.at(-1), { method: "goTo", args: ["crimes", { objectIds: [5], around: STATION.point }] }, "zoomed with the place, not away from it");
  assert.deepEqual(map.queries().at(-1)!.spatial, { source: { point: STATION.point, place: "p1" }, relation: "intersects", distance: { value: 2, units: "kilometers" } });
  assert.match(near, /Only features within 2 kilometers of Union Station, 225 S Canal St.* \(place p1\)\./);
  assert.match(await call("queryFeatures", { layer: "crimes", description: "x", spatial: { place: "p1" } }),
    /is a point the geocoder found, not a boundary\. For features near it, give a distance.*spatial \{ layer, where \}/);
  assert.match(await call("queryFeatures", { layer: "crimes", description: "x", spatial: { place: "p9", distance: 1, units: "miles" } }),
    /there is no place "p9"\. Places found so far: p1, p2/);

  const shown = await session.act("zoomTo", { place: "p1" });
  assert.match(shown.text, /Moved the view to Union Station.* \(place p1\) and marked it\./);
  assert.deepEqual(map.calls.at(-1), { method: "showPlace", args: [STATION] });
  assert.match(await session.describeState(), /Places found \(spatial\.place with a distance, zoomTo place\): p1 — Union Station, 225 S Canal St/);
});

test("the id field asked for by name is the row's objectId, not a second column", async () => {
  const { map, produced, call } = usa();
  map.rows = [[{ objectid: 2456, areaname: "New York" }]];
  // Found live: outFields ["objectid", …] beside the id the port adds made a
  // query naming the field twice, which a MapServer answers with neither.
  await call("queryFeatures", { layer: "cities", description: "x", outFields: ["objectid", "areaname"], num: 1 });
  assert.deepEqual(map.queries()[0]!.outFields, ["areaname"]);
  assert.deepEqual(produced[0]!.columns, ["objectId", "areaname"]);
  assert.deepEqual(produced[0]!.rows, [{ objectId: 2456, areaname: "New York" }]);
});

test("a map whose feature layers lack the baseline stops when it opens, naming what is missing", async () => {
  const { baselineProblem } = await import("@agentic-workspace/map/baseline.js");
  const full = { query: true, statistics: true, orderBy: true, sqlExpressions: true };
  assert.equal(baselineProblem([{ title: "a", supports: full }]), null);
  assert.match(baselineProblem([])!, /no feature layer/);
  assert.match(baselineProblem([{ title: "a", supports: full }, { title: "b", supports: { ...full, statistics: false, sqlExpressions: false } }])!,
    /cannot be used: "b" does not support statistics, sqlExpressions\. Every feature layer needs query, statistics, orderBy, sqlExpressions\./);
});

test("a query that keeps an earlier question's condition, retyped or named by handle, says so and records it; one within the same turn does not", async () => {
  const { map, session, produced, call } = setup();
  const recent = "Date >= DATE '2015-05-01' AND Date <= DATE '2015-05-31'";
  map.counts[recent] = 3;
  await call("queryFeatures", { layer: "crimes", description: "最近 30 天", where: recent });
  const sameTurn = await call("queryFeatures", { layer: "crimes", description: "最近 30 天的抢劫", where: `(${recent}) AND Primary_Ty = 'ROBBERY'` });
  assert.doesNotMatch(sameTurn, /It keeps/);
  assert.equal(produced[1]!.kept, undefined, "a turn's own results are not an earlier question");

  // The next turn: its tools are built again, and r1, r2 are earlier questions'.
  const next = Object.fromEntries(session.tools({ onResult: (result) => produced.push(result) }).map((tool) => [tool.name, tool]));
  const ask = async (args: Record<string, unknown>) => String(await next["queryFeatures"]!.invoke({ layer: "crimes", description: "哪里最需要关注", ...args }));
  map.rows = [[{ Location_D: "STREET", count: 2 }], [{ FID: 1 }]];
  const retyped = await ask({ where: "Date <= DATE '2015-05-31' AND ( date >=  DATE '2015-05-01' )", groupByFieldsForStatistics: ["Location_D"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] });
  assert.deepEqual(produced[2]!.kept, [
    { from: "r2", description: "最近 30 天的抢劫", where: "Date <= DATE '2015-05-31'" },
    { from: "r2", description: "最近 30 天的抢劫", where: "date >=  DATE '2015-05-01'" },
  ]);
  assert.match(retyped, /It keeps what earlier questions asked for — r2 \(最近 30 天的抢劫\): Date <= DATE '2015-05-31'; .*The user is shown this under the answer/);

  // Parts under an OR, or a BETWEEN's AND, are one condition; one not asked before keeps nothing.
  await ask({ where: "Date BETWEEN DATE '2015-05-01' AND DATE '2015-05-31' OR Arrest = 'true'" });
  assert.equal(produced[3]!.kept, undefined);

  // A result its own count cut says so in the Host's words; copied, its condition is kept, never the features it kept.
  map.counts["Primary_Ty = 'ASSAULT'"] = 50;
  map.rows = [[{ FID: 1 }, { FID: 2 }]];
  await ask({ where: "Primary_Ty = 'ASSAULT'", orderByFields: ["Date DESC"], num: 2 });
  assert.deepEqual([produced[4]!.cut, produced[4]!.counted?.cut], ["query", "the first 2 by Date, latest first"]);
  const third = Object.fromEntries(session.tools({ onResult: (result) => produced.push(result) }).map((tool) => [tool.name, tool]));
  map.rows = [[{ FID: 7 }]];
  const copied = String(await third["queryFeatures"]!.invoke({ layer: "crimes", description: "其中逮捕的", where: "Primary_Ty = 'ASSAULT' AND Arrest = 'true'" }));
  assert.match(copied, /r5 \(哪里最需要关注\): Primary_Ty = 'ASSAULT', its condition, not the 2 features it kept\./);
  assert.deepEqual(produced[5]!.kept, [{ from: "r5", description: "哪里最需要关注", where: "Primary_Ty = 'ASSAULT'" }]);
  // Under the answers, in the Host's words: what the cut one counted, and what the copy keeps, never its features.
  assert.deepEqual(countedLines([produced[4]!], [CRIMES]), ["“ChicagoCr”: Primary_Ty is “ASSAULT”; the first 2 by Date, latest first"]);
  assert.equal(keptLine(produced[5]!.kept![0]!, session.results, [CRIMES]), "Kept from an earlier question: “ChicagoCr” where Primary_Ty is “ASSAULT”, not its 2 features");
});

test("a handle is a result's id or a row's ref, and renaming the results moves every place a surface names them", () => {
  assert.deepEqual(parseHandle(" r12/3 "), { id: "r12", n: 12, row: 3 });
  assert.deepEqual(["r0", "r1/0", "r1x", "R1"].map(parseHandle), [undefined, undefined, undefined, undefined]);
  const to = new Map([["r4", "r1"], ["r7", "r2"]]);
  assert.equal(renamedResultsIn('t = Text($/results/r4/total)\nb = Button(Text("x"), action=Event("zoomTo", {result: "r7"}))\nu = Text($/results/r40/total)', to),
    't = Text($/results/r1/total)\nb = Button(Text("x"), action=Event("zoomTo", {result: "r2"}))\nu = Text($/results/r40/total)');
});
