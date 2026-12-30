/**
 * The surface kernel's `deriveSurface`: a new surface from a panel's current one
 * and a change, opened as any surface is. A turn offers it through `send_ui`'s
 * `change` (`tests/map-turns.test.ts`). And `surfaceStart`: what a surface made
 * for the app starts from when its author refers to an answer; and what the
 * persistence gate refuses that a panel may hold.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { answerSendUi } from "@agentic-workspace/app-agent/answer-checks.js";
import { boundResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { captureSavedSurface, captureSurface, deriveSurface, measureSurface, openSurface, panelProblems, surfaceStart, type Surface } from "@agentic-workspace/app-agent/surface-kernel.js";
import type { MapResult } from "@agentic-workspace/map/results.js";
import { NO_VALUE, createMapSession } from "@agentic-workspace/map/session.js";
import { CRIMES, STATION, createFakeMap } from "./support/fake-map.js";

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

test("an answer the author refers to starts a surface as its data and Express, renumbered as a saved surface's; one holding what only its conversation had starts it in words, saying why; saved, it holds no fixed day, feature by id or found place, wherever written, each refused with a way out, where a panel may, but for a button's ids", async () => {
  const { map, session, sendUi } = await answered();
  const ui = LIST.replace("d1", "r3");
  assert.deepEqual(surfaceStart({ ui, shows: ["r3"], messages: sendUi.parse({ ui }, "turn-1") }, session), { data: [{ id: "d1", query: BY_TYPE }], ui: LIST });
  // What it is asked again on goes with it, or the surface made from it would stay as it opened.
  assert.deepEqual(surfaceStart({ ui, shows: ["r3"], messages: sendUi.parse({ ui }, "turn-1") }, session, ["layerFilter"]),
    { data: [{ id: "d1", query: BY_TYPE }], ui: LIST, watch: ["layerFilter"] });
  // Within one row of that answer, its definition copied with the row's values: a query of its own, starting the surface alone.
  map.rows = [[{ FID: 1, Primary_Ty: "ROBBERY" }]];
  const copied = { layer: "crimes", description: "其中的案件", where: "Primary_Ty = 'ROBBERY'", outFields: ["Primary_Ty"] };
  await session.tools().find((tool) => tool.name === "queryFeatures")!.invoke(copied);
  const within = "row = Text($Primary_Ty)\nroot = List(_template($/results/r4/rows, row))";
  assert.deepEqual(surfaceStart({ ui: within, shows: ["r4"], messages: sendUi.parse({ ui: within }, "turn-2") }, session),
    { data: [{ id: "d1", query: copied }], ui: within.replace("r4", "d1") });
  // A button naming a row of that answer by its position holds what only its conversation had: it starts in words, saying why.
  const pinned = `${within.replace("root = ", "rows = ")}\nzoom = Button(Text("Zoom"), action=Event("zoomTo", {ref: "r3/1"}))\nroot = Column([rows, zoom])`;
  const start = surfaceStart({ ui: pinned, shows: ["r4"], messages: sendUi.parse({ ui: pinned }, "turn-3") }, session, ["layerFilter"]);
  assert.ok("problems" in start, JSON.stringify(start));
  assert.deepEqual(start.watch, ["layerFilter"]);
  assert.deepEqual(start.asked, ["其中的案件"]);
  assert.match(start.problems.join(" "), /a "zoomTo" button names row r3\/1 by its position/);

  // The persistence gate, over a conversation with a geocoder.
  const found = createFakeMap([CRIMES], [STATION]);
  found.rows = [[{ FID: 4, Primary_Ty: "ROBBERY" }]];
  const talk = createMapSession(found);
  const send = answerSendUi(answerCatalog([]), talk);
  const ask = (args: object) => talk.tools().find((tool) => tool.name === "queryFeatures")!.invoke({ layer: "crimes", description: "案件", ...args });
  let turn = 0;
  /** What the gate, then a panel's check, say of a surface over one query, with a button in each of its rows. */
  const held = async (query: object, event = 'Event("zoomTo", {layer: "crimes", objectId: $objectId})') => {
    await ask(query);
    const id = talk.results.list().at(-1)!.id;
    const inputs = Object.keys((query as { inputs?: object }).inputs ?? {}).map((name) => `AttributeInput(name="${name}", none="任意")`);
    const ui = `row = Row([Text($Primary_Ty), Button(Text("看"), action=${event})])\nroot = Column([${[...inputs, `List(_template($/results/${id}/rows, row))`].join(", ")}])`;
    const drawn = { ui, shows: [id], messages: send.parse({ ui }, `turn-${turn += 1}`) };
    const captured = captureSavedSurface(drawn, { key: "k", title: "案件", purpose: "案件" }, talk);
    return ["problems" in captured ? captured.problems.join("\n") : "saved", panelProblems(drawn, "案件", talk).join("\n")] as const;
  };
  const since = (input: object) => ({ inputs: { since: { field: "Date", ...input } } });
  const filter = (where: string) => `Event("setLayerFilter", {layer: "crimes", where: ${where}})`;

  // A fixed day: what an input starts at, or a button's condition. Relative, with no initial, or bound to the row, it holds.
  assert.deepEqual(await held(since({ operator: "isAfter", initial: "2020-02-01" })),
    ['"案件" starts inputs.since at a fixed day (2020-02-01), which grows stale. Start it relative to the current date (isInTheLast), or with no initial.', ""]);
  assert.match((await held(since({ operator: "isBetween", initial: ["2020-02-01", "2020-03-01"] })))[0], /at a fixed day \(2020-02-01, 2020-03-01\)/);
  assert.deepEqual(await held(since({ operator: "isInTheLast", unit: "days", initial: 30 })), ["saved", ""]);
  assert.deepEqual(await held(since({ operator: "isAfter" })), ["saved", ""]);
  const dated = await held({}, filter(`"Date >= DATE '2020-02-01'"`));
  assert.match(dated[0], /^a "setLayerFilter" button compares a date to a fixed day \(Date >= DATE '2020-02-01'\), which grows stale\. Ask relative/);
  assert.equal(dated[1], "");
  assert.deepEqual(await held({}, filter(`formatString("Date >= DATE '\${Date}' AND Primary_Ty = '\${Primary_Ty}'")`)), ["saved", ""]);

  // Features by object id: in a query's where, its place's or a button's; another field's ids are its author's to catch.
  const byIds = await held({ where: "FID IN (4, 9)" });
  assert.deepEqual(byIds, ['"案件" names features by their object ids (FID IN (4, 9)). Ask on the selection, watching it, or by a condition on a field.', ""]);
  found.counts = { "FID = 4": 1 };
  assert.match((await held({ spatial: { layer: "crimes", where: "FID = 4", distance: 1, units: "kilometers" } }))[0], /names features by their object ids \(FID = 4\)/);
  assert.match((await held({}, filter('"FID = 4"')))[0], /^a "setLayerFilter" button names features by their object ids \(FID = 4\)\. Give it a condition on a field/);
  assert.deepEqual(await held({ where: "Year IN (4, 9)" }), ["saved", ""]);
  // A button's id written as text is one all the same, and a panel asked again may no longer show it.
  const asText = await held({}, 'Event("zoomTo", {layer: "crimes", objectId: "4"})');
  assert.match(asText[0], /a "zoomTo" button names features by their ids/);
  assert.match(asText[1], /a "zoomTo" button names features by their ids, which this panel, asked again, may no longer show/);

  // A whole result: one it shows holds; one asked earlier is not asked again with it, and once opened its number may be another's.
  const shown = `r${talk.results.list().length + 1}`;
  assert.deepEqual(await held({}, `Event("zoomTo", {result: "${shown}"})`), ["saved", ""]);
  const next = `r${talk.results.list().length + 1}`;
  const unshown = await held({}, 'Event("zoomTo", {result: "r1"})');
  for (const said of unshown) assert.equal(said, `a "zoomTo" button names result "r1", which this surface does not show, so it is not asked again with it: name one it shows (${next}), or bind what the button acts on in the surface too.`);

  // A place found: its user sets one instead, by drawing it or picking a feature.
  await talk.tools().find((tool) => tool.name === "findPlace")!.invoke({ text: "station" });
  const near = await held({ spatial: { place: "p1", distance: 1, units: "kilometers" } });
  assert.match(near[0], /near a place found in this conversation.*\{ spatial: \{ drawn: true, distance, units \} \}.*\{ spatial: \{ layer, field \} \}/);
  assert.equal(near[1], "");
  for (const event of ['Event("zoomTo", {place: "p1"})', 'Event("setLayerFilter", {layer: "crimes", spatial: {place: "p1", distance: 1, units: "kilometers"}})']) {
    const button = await held({}, event);
    assert.match(button[0], /button names a place found in this conversation/, event);
    assert.equal(button[1], "");
  }
});

test("a live surface asked on the selection or in the view is refused unless its watch or a Run asks it again, saying which it can have; a change, which keeps the watch, is told so; a slice is asked once", async () => {
  const { map, session, sendUi, current } = await answered();
  map.rows = [[{ FID: 4, Primary_Ty: "ROBBERY", count: 59 }]];
  const WHOLE = { layer: "crimes", description: "案件", zoom: false, select: "none" };
  const SELECTED = { ...WHOLE, description: "选中的", selection: true }, IN_VIEW = { ...WHOLE, description: "视图内的", spatial: { view: true } };
  let opens = 0;
  /** What opening says of a surface over these queries, a list each, with a Run or none. */
  const opened = async (queries: readonly Record<string, unknown>[], { watch, run = false, mode = "live" }: { watch?: Surface["watch"]; run?: boolean; mode?: Surface["mode"] } = {}) => {
    const parts = [...queries.map((_, index) => `List(_template($/results/d${index + 1}/rows, row))`), ...run ? ['Run("查询")'] : []];
    const surface: Surface = {
      data: queries.map((query, index) => ({ id: `d${index + 1}`, query })), ui: `row = Text($Primary_Ty)\nroot = Column([${parts.join(", ")}])`, mode, ...(watch ? { watch } : {}),
    };
    return await openSurface(surface, { session, sendUi, surfaceId: `open-${opens += 1}` }).then(() => "opened", (error: Error) => error.message);
  };
  assert.match(await opened([SELECTED]), /^watch: r\d+ ran on the map's selection, but nothing asks again .* Give watch \["selection"\], or a Run/);
  assert.match(await opened([{ ...WHOLE, spatial: { selection: "crimes", distance: 1, units: "kilometers" } }]), /Give watch \["selection"\]/);
  assert.match(await opened([IN_VIEW], { watch: ["layerFilter"] }), /^watch: r\d+ ran inside the view, .* Give watch \["layerFilter","view"\]/);
  // Beside a result not asked on it, a watch would be refused: Run, or a surface each.
  const mixed = await opened([SELECTED, WHOLE]);
  assert.match(mixed, /Its other results did not, so it cannot watch the selection: give it a Run, .*or make them separate surfaces/);
  assert.doesNotMatch(mixed, /Give watch/);
  assert.equal(await opened([SELECTED], { watch: ["selection"] }), "opened");
  assert.equal(await opened([IN_VIEW], { watch: ["view"] }), "opened");
  assert.equal(await opened([SELECTED, IN_VIEW, WHOLE], { run: true }), "opened");
  assert.equal(await opened([WHOLE]), "opened", "the layer's filter needs no watch");
  assert.equal(await opened([SELECTED], { mode: "slice" }), "opened");

  const changed = await deriveSurface(current, { data: [{ id: "d1", query: { ...BY_TYPE, spatial: { view: true } } }] }, { session, sendUi, surfaceId: "changed" });
  assert.ok("problems" in changed);
  assert.match(changed.problems.join(), /^watch: d1 ran inside the view, .* Give it a Run, .* A change keeps what the surface watches; to watch something else, or nothing, draw a new surface\.$/);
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
