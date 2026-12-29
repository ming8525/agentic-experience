/**
 * The surface kernel's `deriveSurface`: a new surface from a panel's current one
 * and a change, opened as any surface is. A turn offers it through `send_ui`'s
 * `change` (`tests/map-turns.test.ts`). And `surfaceStart`: what a surface made
 * for the app starts from when its author refers to an answer.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { answerSendUi } from "@agentic-workspace/app-agent/answer-checks.js";
import { boundResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { captureSurface, deriveSurface, measureSurface, surfaceStart, type Surface } from "@agentic-workspace/app-agent/surface-kernel.js";
import type { MapResult } from "@agentic-workspace/map/results.js";
import { NO_VALUE, createMapSession } from "@agentic-workspace/map/session.js";
import { createFakeMap } from "./support/fake-map.js";

const BY_TYPE = { layer: "crimes", description: "各类型的案件数", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] };
const LIST = "row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/d1/rows, row))";

/** A conversation's answer, as a turn leaves it: its query asked by the model, its surface accepted; and what it is made from, live. */
async function answered() {
  const map = createFakeMap();
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 59 }]];
  const session = createMapSession(map);
  const sendUi = answerSendUi(answerCatalog([]), session);
  // Two questions before it, so the session's ids are not the surface's.
  for (const description of ["一", "二"]) await session.replay({ ...BY_TYPE, description });
  await session.tools().find((tool) => tool.name === "queryFeatures")!.invoke({ ...BY_TYPE });
  const ui = LIST.replace("d1", "r3");
  const messages = sendUi.parse({ ui }, "turn-1");
  const captured = captureSurface({ ui, shows: boundResults(messages) }, session, { mode: "live" });
  assert.ok("surface" in captured);
  return { map, session, sendUi, current: captured.surface };
}

test("a change to a surface's query alone keeps its Express, and asks the query again as a new result", async () => {
  const { map, session, sendUi, current } = await answered();
  assert.deepEqual(current, { data: [{ id: "d1", query: BY_TYPE }], ui: LIST, mode: "live" }, "any panel's surface, numbered from d1");
  const arrested = { ...BY_TYPE, description: "有逮捕的各类型案件数", where: "Arrest = 'true'" };
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 4 }]];
  const derived = await deriveSurface(current, { data: [{ id: "d1", query: arrested }] }, { session, sendUi, surfaceId: "derived" });
  assert.ok("surface" in derived, JSON.stringify(derived));
  assert.deepEqual(derived.surface, { data: [{ id: "d1", query: arrested }], ui: LIST, mode: "live" } satisfies Surface);
  assert.deepEqual(derived.drawn.shows, ["r4"], "a new result, not the one it came from");
  assert.equal(session.results.get("r4")?.rows[0]?.["count"], 4);
});

test("a change whose query no longer gives the columns the Express binds is refused, naming what it binds and what the query now gives, in the surface's ids; one giving a piece of data two queries is refused", async () => {
  const { map, session, sendUi, current } = await answered();
  const byArrest = { ...BY_TYPE, description: "各逮捕情况的案件数", groupByFieldsForStatistics: ["Arrest"] };
  map.rows = [[{ Arrest: "true", count: 4 }]];
  const derived = await deriveSurface(current, { data: [{ id: "d1", query: byArrest }] }, { session, sendUi, surfaceId: "derived" });
  assert.ok("problems" in derived);
  assert.match(derived.problems.join("\n"), /reads "Primary_Ty" from each row of \/results\/d1\/rows, which its rows do not have \(each row has: ref, Arrest, count\)/);
  // One piece of data given two new queries is refused before either is asked.
  const asked = session.results.list().length;
  const twice = await deriveSurface(current, { data: [{ id: "d1", query: byArrest }, { id: "d1", query: BY_TYPE }] }, { session, sendUi, surfaceId: "twice" });
  assert.ok("problems" in twice);
  assert.match(twice.problems.join("\n"), /it changes d1 more than once: give each of its data one new query/);
  assert.equal(session.results.list().length, asked);
});

test("a change to a surface's Express alone keeps its data, asked again as new results", async () => {
  const { session, sendUi, current } = await answered();
  const chart = "row = Text($count)\nroot = Column([Text($/results/d1/description), List(_template($/results/d1/rows, row))])";
  const derived = await deriveSurface(current, { ui: chart }, { session, sendUi, surfaceId: "derived" });
  assert.ok("surface" in derived, JSON.stringify(derived));
  assert.deepEqual(derived.surface.data, current.data);
  assert.equal(derived.surface.ui, chart);
  assert.deepEqual(derived.drawn.shows, ["r4"]);
});

/** A result as a session would hold it, for measuring. */
function held(kind: MapResult["kind"], columns: readonly string[], rows: readonly Record<string, unknown>[], total = rows.length): MapResult {
  return { id: "r1", layerId: "0", description: "d", kind, condition: { where: "1=1" }, total, columns, rows };
}

test("an answer the author refers to starts a surface as its data and Express, renumbered as a saved surface's; one holding what only its conversation had starts it in words, saying why", async () => {
  const { map, session, sendUi } = await answered();
  const ui = LIST.replace("d1", "r3");
  assert.deepEqual(surfaceStart({ ui, shows: ["r3"], messages: sendUi.parse({ ui }, "turn-1") }, session), { data: [{ id: "d1", query: BY_TYPE }], ui: LIST });
  // Within one row of that answer, its definition copied with the row's values: a query of its own, starting the surface alone.
  map.rows = [[{ FID: 1, Primary_Ty: "ROBBERY" }]];
  const copied = { layer: "crimes", description: "其中的案件", where: "Primary_Ty = 'ROBBERY'", outFields: ["Primary_Ty"] };
  await session.tools().find((tool) => tool.name === "queryFeatures")!.invoke(copied);
  const within = "row = Text($Primary_Ty)\nroot = List(_template($/results/r4/rows, row))";
  assert.deepEqual(surfaceStart({ ui: within, shows: ["r4"], messages: sendUi.parse({ ui: within }, "turn-2") }, session),
    { data: [{ id: "d1", query: copied }], ui: within.replace("r4", "d1") });
  // A button naming a row of that answer by its position holds what only its conversation had: it starts in words, saying why.
  const pinned = `${within.replace("root = ", "rows = ")}\nzoom = Button(Text("Zoom"), action=Event("zoomTo", {ref: "r3/1"}))\nroot = Column([rows, zoom])`;
  const start = surfaceStart({ ui: pinned, shows: ["r4"], messages: sendUi.parse({ ui: pinned }, "turn-3") }, session);
  assert.ok("problems" in start, JSON.stringify(start));
  assert.deepEqual(start.asked, ["其中的案件"]);
  assert.match(start.problems.join(" "), /a "zoomTo" button names row r3\/1 by its position/);
});

test("a surface's results are measured, and what is likely weak flagged as advice: nothing matched, one group, one value, mostly null", () => {
  const grouped = { groupByFieldsForStatistics: ["Type"] };
  const measured = (result: MapResult, asked?: Record<string, unknown>) => measureSurface([{ result, ...(asked ? { asked } : {}) }]).flags;

  assert.deepEqual(measured(held("features", ["objectId", "Type"], [], 0)), ["empty"]);
  assert.deepEqual(measured(held("statistics", ["ref", "Type", "count"], [{ ref: "r1/1", Type: "A", count: 3 }]), grouped), ["single"], "a breakdown of one group");
  assert.deepEqual(measured(held("statistics", ["ref", "count"], [{ ref: "r1/1", count: 3 }]), { outStatistics: [] }), [], "a headline count is one row, not one group");
  assert.deepEqual(measured(held("features", ["objectId", "Type", "n"], [{ objectId: 1, Type: "A", n: 1 }, { objectId: 2, Type: "A", n: 2 }])), ["single"], "a column with one value");
  assert.deepEqual(measured(held("statistics", ["ref", "Type", "count"], [
    { ref: "r1/1", Type: "A", count: 3 }, { ref: "r1/2", Type: NO_VALUE, count: 4 }, { ref: "r1/3", Type: null, count: 5 },
  ]), grouped), ["mostlyNull"], "a group with no value counts as null");

  const clear = measureSurface([{ result: held("features", ["objectId", "Type", "n"], [{ objectId: 1, Type: "A", n: 1 }, { objectId: 2, Type: "B", n: null }], 9) }]);
  assert.deepEqual(clear.flags, []);
  assert.deepEqual(clear.results[0], {
    id: "r1", kind: "features", total: 9, rows: 2, whole: false, grouped: false,
    columns: [{ name: "Type", distinct: 2, nullShare: 0 }, { name: "n", distinct: 1, nullShare: 0.5 }],
    flags: [],
  }, "measured on the rows kept, which it says are not all");
});
