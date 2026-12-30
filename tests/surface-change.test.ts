/**
 * What the Host makes of a panel's queries for the app it is saved to: each condition told apart, the input asking exactly
 * the same or none, and what the surface agent sends held to it.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { createSurfaceAgent } from "@agentic-workspace/app-agent/surface-agent.js";
import { conditionsOf, planChange, queryProblems, valuesSaid, type ConditionChoice } from "@agentic-workspace/app-agent/surface-change.js";
import { daysHeld } from "@agentic-workspace/app-agent/surface-kernel.js";
import type { LayerInfo } from "@agentic-workspace/map/port.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { fixedConditions } from "@agentic-workspace/map/session/fixed.js";
import { createFakeMap, CRIMES } from "./support/fake-map.js";
import { ScriptedModel } from "./support/scripted-model.js";

const LAYER: LayerInfo = {
  ...CRIMES,
  fields: [...CRIMES.fields, { name: "Day", type: "date", dateKind: "date-only" }, { name: "At", type: "date", dateKind: "timestamp-offset" }, { name: "Rate", type: "double" },
    { name: "Status", type: "integer", codes: [{ code: 1, name: "Open case" }, { code: 2, name: "Closed case" }] }],
};
const AREAS: LayerInfo = { ...CRIMES, id: "areas", title: "Areas" };
const LAYERS = [LAYER, AREAS];

const asInput = (where: string) => fixedConditions(where, LAYER).map(({ input }) => (input ? [input.field, input.operator, input.initial] : null));

test("a where clause is taken apart at its ANDs, from and to on one field one condition; each has the input that counts exactly the same, or none, saying why", () => {
  for (const [where, expected] of [
    ["Primary_Ty = 'THEFT' AND (Year >= 2015 AND Year <= 2020)", [["Primary_Ty", "is", "THEFT"], ["Year", "isBetween", [2015, 2020]]]],
    ["Year >= 2015 AND Arrest IN ('true', 'false') AND Year < 2020", [null, ["Arrest", "isAnyOf", ["true", "false"]]]],
    ["Rate > 5", [null]], ["Rate >= 5", [["Rate", "isAtLeast", 5]]], ["Rate BETWEEN 5 AND 3", [null]], ["Year IN (2015, 2016)", [null]], ["Year IN (2015)", [["Year", "is", 2015]]],
    ["Status IN (1, 2)", [["Status", "isAnyOf", [1, 2]]]], ["Status >= 1", [null]],
    // A moment's day ends as the next begins: only bounds at a day's own edges are days a user picks.
    ["Date >= DATE '2015-01-01' AND Date < DATE '2016-01-01'", [["Date", "isBetween", ["2015-01-01", "2015-12-31"]]]],
    ["Date >= TIMESTAMP '2015-01-01 00:00:00' AND Date <= DATE '2016-01-01'", [null]], ["Date BETWEEN DATE '2015-01-01' AND DATE '2016-01-01'", [null]],
    ["Date >= DATE '2015-01-01'", [["Date", "isAfter", "2014-12-31"]]], ["Date < DATE '2015-03-01'", [["Date", "isBefore", "2015-03-01"]]],
    ["Date > DATE '2015-01-01'", [null]], ["Date < TIMESTAMP '2015-03-01 12:00:00'", [null]], ["At >= DATE '2015-01-01'", [null]],
    ["Day BETWEEN DATE '2015-01-01' AND DATE '2016-01-01'", [["Day", "isBetween", ["2015-01-01", "2016-01-01"]]]], ["Day > DATE '2015-01-01'", [["Day", "isAfter", "2015-01-01"]]],
    ["Day <= DATE '2015-01-01'", [["Day", "isBefore", "2015-01-02"]]], ["Day > DATE '2015-01-01' AND Day < DATE '2015-02-01'", [["Day", "isBetween", ["2015-01-02", "2015-01-31"]]]],
    ["UPPER(Location_D) LIKE '%STREET%'", [["Location_D", "contains", "STREET"]]], ["LOWER(Location_D) LIKE LOWER('Alley%')", [["Location_D", "startsWith", "Alley"]]],
    ["Location_D LIKE '%STREET%'", [null]], ["UPPER(Location_D) LIKE '%Street%'", [null]], ["Primary_Ty <> 'THEFT'", [null]], ["Arrest IS NULL", [null]],
    ["Primary_Ty = 'THEFT' OR Year = 2015", [null]], ["Date > CURRENT_TIMESTAMP - INTERVAL '30' DAY", [null]],
  ] as const) assert.deepEqual(asInput(where), expected, where);
  const [cased] = fixedConditions("CASE WHEN Arrest = 'true' AND Year = 2015 THEN 1 ELSE 0 END = 1 AND Year = 2016", LAYER);
  assert.equal(cased!.stays, true, "a CASE's own AND is not one of the clause's");
  const takes = (where: string) => conditionsOf([{ id: "d1", query: { layer: "crimes", where } }], LAYERS).map(({ takes: each }) => each.join());
  assert.deepEqual(takes("(Primary_Ty = 'THEFT' OR Year = 2015) AND Year = 2016"), ["remove", "input,remove"]);
  assert.deepEqual(takes("CASE WHEN Arrest = 'true' THEN 1 ELSE 0 END = 1"), [""]);
});

test("an input made of a condition is asked as it was, to the edge of its last day", async () => {
  for (const [where, expected] of [
    ["Date >= DATE '2015-01-01' AND Date < DATE '2016-01-01'", "Date >= TIMESTAMP '2015-01-01 00:00:00' AND Date < TIMESTAMP '2016-01-01 00:00:00'"],
    ["Date < DATE '2016-01-01'", "Date < TIMESTAMP '2016-01-01 00:00:00'"], ["Date >= DATE '2015-01-01'", "Date >= TIMESTAMP '2015-01-01 00:00:00'"],
    ["Year >= 2015 AND Year <= 2020", "Year BETWEEN 2015 AND 2020"], ["UPPER(Location_D) LIKE '%STREET%'", "UPPER(Location_D) LIKE '%STREET%'"],
  ] as const) {
    const plan = planned([{ layer: "crimes", description: "Cases", where, outFields: ["Year"] }], "input");
    const map = createFakeMap(LAYERS);
    const session = createMapSession(map, { still: true });
    await session.replay(plan.data[0]!.query);
    assert.equal(map.queries().at(-1)!.where, expected);
  }
});

const dataOf = (queries: readonly object[]) => queries.map((query, index) => ({ id: `d${index + 1}`, query: { ...query } as Record<string, unknown> }));
function planned(queries: readonly object[], choice: ConditionChoice | undefined, problems: Parameters<typeof planChange>[2] = [], kept: readonly string[] = [], which = 0) {
  const data = dataOf(queries);
  const condition = conditionsOf(data, LAYERS)[which];
  return planChange({ data, ui: "" }, new Map(choice && condition ? [[condition.id, choice]] : []), problems, new Set(kept), LAYERS);
}

test("one condition in several queries is one choice and one input; a place found becomes one shape drawn, as far from it; what is sent back is refused with anything less, or anything more, changed", () => {
  const near = { place: "p1", distance: 2, units: "kilometers" };
  const cases = { layer: "crimes", description: "Cases", where: "Primary_Ty = 'THEFT' AND Year = 2015" };
  const plan = planned([cases, { layer: "crimes", description: "Thefts", where: "Primary_Ty IN ('THEFT')", spatial: near }, { layer: "crimes", description: "Near", spatial: near }, { layer: "crimes", description: "Wider", spatial: { ...near, distance: 5 } }], "input");
  const type = { field: "Primary_Ty", operator: "is", initial: "THEFT" };
  const drawn = (distance: number) => ({ spatial: { drawn: true, distance, units: "kilometers" } });
  assert.deepEqual(plan.data.map(({ query: { where, inputs, spatial } }) => [where, inputs, spatial]), [
    ["Year = 2015", { primaryTy: type }, undefined], [undefined, { primaryTy: type, area: drawn(2) }, undefined], [undefined, { area: drawn(2) }, undefined], [undefined, { area2: drawn(5) }, undefined],
  ]);
  assert.deepEqual(plan.values, ["THEFT"]);
  const sent = (index: number, change: object) => plan.data.map((entry, at) => (at === index ? { ...entry, query: { ...entry.query, ...change } } : entry));
  assert.deepEqual(queryProblems(plan, sent(0, { description: "Cases of the type picked" }), LAYERS), []);
  for (const [index, change] of [[0, { where: cases.where }], [0, { where: "Year = 2016" }], [0, { inputs: {} }], [2, { inputs: { area: drawn(1) } }], [2, { num: 5 }]] as const) {
    assert.match(queryProblems(plan, sent(index, change), LAYERS).join(), new RegExp(`^d${index + 1} is not as it was given`), JSON.stringify(change));
  }
  assert.match(queryProblems(plan, plan.data.slice(1), LAYERS).join(), /has 4 data and this has 3/);

  const removed = planned([cases], "remove");
  assert.deepEqual([removed.data[0]!.query["where"], removed.data[0]!.query["inputs"]], ["Year = 2015", undefined]);
  const area = planned([{ layer: "crimes", description: "In it", spatial: { layer: "areas", where: "Year = 7", distance: 1, units: "miles" } }], "input");
  assert.deepEqual(area.data[0]!.query["inputs"], { year: { spatial: { layer: "areas", field: "Year", relation: "intersects", distance: 1, units: "miles" }, initial: 7 } });
});

test("only features by id, and a day that cannot be told apart, are left to the surface agent, that part alone; the days a surface holds may stay, however they are written", () => {
  const ids = planned([{ layer: "crimes", description: "Picked", where: "FID IN (4, 9) AND Year = 2015" }], undefined);
  const as = (query: object) => queryProblems(ids, dataOf([{ layer: "crimes", ...query }]), LAYERS);
  assert.deepEqual(as({ where: "Year = 2015", selection: true }), []);
  assert.deepEqual(as({ where: "Year = 2015 AND Primary_Ty = 'THEFT'" }), []);
  assert.match(as({ where: "FID IN (4, 9) AND Year = 2015" }).join(), /still in its where/);
  assert.match(as({ selection: true }).join(), /was to stay is gone/);
  assert.match(as({ where: "Year = 2015", num: 3 }).join(), /something else of it changed/);

  const either = { layer: "crimes", description: "Either", where: "Date >= DATE '2015-01-01' OR Year = 2016" };
  assert.equal(planned([either], undefined).open.size, 1);
  const kept = [...daysHeld({ data: dataOf([either]), ui: "" }, LAYERS)];
  assert.deepEqual(kept, [JSON.stringify(["crimes", "date", "2015-01-01"])]);
  assert.equal(planned([either], undefined, [], kept).open.size, 0, "kept, it stays");
  const button = `Button(Text("Then"), action=Event("setLayerFilter", {layer: "crimes", where: "Date < TIMESTAMP '2015-01-01 00:00:00'"}))`;
  assert.deepEqual([...daysHeld({ data: [], ui: button }, LAYERS)].filter((day) => kept.includes(day)), kept);
});

test("what was fixed is looked for in words whole, in any script, never where it is too short or common to tell", () => {
  const said = (text: string, ...values: string[]) => valuesSaid(text, values);
  assert.deepEqual(said("Thefts in 2015", "THEFT", "2015"), ["2015"]);
  assert.deepEqual(said("Theft, over 10,000", "THEFT", "10000"), ["THEFT", "10000"]);
  assert.deepEqual(said("2015年的盗窃案件", "2015", "盗窃"), ["2015", "盗窃"]);
  assert.deepEqual(said("Top 5 of 12015, true", "5", "2015", "true"), []);
  // A code is looked for by its name.
  assert.deepEqual(planned([{ layer: "crimes", description: "Open", where: "Status = 1" }], "remove").values, ["Open case"]);
});

test("a surface changed by the builder keeps a fixed day it held, compared otherwise or not; another day is refused", async () => {
  const query = (where: string) => ({ layer: "crimes", description: "Cases", where, outFields: ["Primary_Ty"] });
  const ui = "row = Text($Primary_Ty)\nroot = List(_template($/results/d1/rows, row))";
  const revise = { key: "cases", title: "Cases", purpose: "Cases.", mode: "live" as const, data: [{ id: "d1", query: query("Date >= DATE '2015-01-01'") }], ui };
  const send = (where: string) => ({ calls: "send_ui", args: { say: "x", key: "cases", title: "Cases", purpose: "Cases.", data: [{ query: query(where) }], ui } });
  const map = createFakeMap(LAYERS);
  map.rows = [[{ FID: 1, Primary_Ty: "THEFT" }, { FID: 2, Primary_Ty: "ROBBERY" }]];
  const kept = "Primary_Ty = 'THEFT' AND Date >= TIMESTAMP '2015-01-01 00:00:00'";
  const model = new ScriptedModel([send("Date >= DATE '2015-01-01' AND Date < DATE '2016-01-01'"), send(kept), { says: "Kept." }]);
  map.values["Primary_Ty"] = [{ Primary_Ty: "THEFT", count: 1 }];
  const agent = createSurfaceAgent({ catalog: answerCatalog(), session: createMapSession(map, { still: true }), intent: "cases", model });
  const made = await agent.generate({ instructions: "Only thefts.", schema: "", mapState: "", have: [revise], revise, surfaceId: "s" });
  assert.match(model.seen[1]!, /compares a date to a fixed day \(Date >= DATE '2015-01-01' AND Date < DATE '2016-01-01'\)/);
  assert.equal(made.saved?.data[0]!.query["where"], kept);
});
