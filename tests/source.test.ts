/**
 * The source kernel's `deriveSource`: a new source from a panel's current one
 * and a change, opened as any source is. A turn offers it through `send_ui`'s
 * `change` (`tests/map-turns.test.ts`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { answerSendUi } from "@agentic-workspace/app-agent/answer-checks.js";
import { boundResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { captureSource, deriveSource, type Source } from "@agentic-workspace/app-agent/source.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { createFakeMap } from "./support/fake-map.js";

const BY_TYPE = { layer: "crimes", description: "各类型的案件数", groupBy: ["Primary_Ty"], statistics: [{ type: "count", as: "count" }] };
const LIST = "row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/r1/rows, row))";

/** A conversation's answer, as a turn leaves it: its query asked by the model, its surface accepted; and its source. */
async function answered() {
  const map = createFakeMap();
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 59 }]];
  const session = createMapSession(map);
  const sendUi = answerSendUi(answerCatalog([]), session.results);
  // Two questions before it, so the session's ids are not the source's.
  for (const description of ["一", "二"]) await session.replay({ ...BY_TYPE, description });
  await session.tools().find((tool) => tool.name === "queryFeatures")!.invoke({ ...BY_TYPE });
  const ui = LIST.replace("r1", "r3");
  const messages = sendUi.parse({ ui }, "turn-1");
  const captured = captureSource({ ui, shows: boundResults(messages) }, session);
  assert.ok("source" in captured);
  return { map, session, sendUi, current: captured.source };
}

test("a change to a source's query arguments alone keeps its Express, and asks the query again as a new result", async () => {
  const { map, session, sendUi, current } = await answered();
  assert.deepEqual(current, { queries: [{ id: "r1", args: BY_TYPE }], ui: LIST }, "any panel's source, numbered from r1");
  const arrested = { ...BY_TYPE, description: "有逮捕的各类型案件数", where: "Arrest = 'true'" };
  map.rows = [[{ Primary_Ty: "ROBBERY", count: 4 }]];
  const derived = await deriveSource(current, { queries: { r1: arrested } }, { session, sendUi, surfaceId: "derived" });
  assert.ok("source" in derived, JSON.stringify(derived));
  assert.deepEqual(derived.source, { queries: [{ id: "r1", args: arrested }], ui: LIST } satisfies Source);
  assert.deepEqual(derived.opened.shows, ["r4"], "a new result, not the one it came from");
  assert.equal(session.results.get("r4")?.rows[0]?.["count"], 4);
});

test("a change whose query no longer gives the columns the Express binds is refused, naming what it binds and what the query now gives, in the source's ids", async () => {
  const { session, sendUi, current } = await answered();
  const byArrest = { ...BY_TYPE, description: "各逮捕情况的案件数", groupBy: ["Arrest"] };
  const derived = await deriveSource(current, { queries: { r1: byArrest } }, { session, sendUi, surfaceId: "derived" });
  assert.ok("problems" in derived);
  assert.match(derived.problems.join("\n"), /reads "Primary_Ty" from each row of \/results\/r1\/rows, which its rows do not have \(each row has: ref, Arrest, count\)/);
});

test("a change to a source's Express alone keeps its queries, asked again as new results", async () => {
  const { session, sendUi, current } = await answered();
  const chart = "row = Text($count)\nroot = Column([Text($/results/r1/description), List(_template($/results/r1/rows, row))])";
  const derived = await deriveSource(current, { ui: chart }, { session, sendUi, surfaceId: "derived" });
  assert.ok("source" in derived, JSON.stringify(derived));
  assert.deepEqual(derived.source.queries, current.queries);
  assert.equal(derived.source.ui, chart);
  assert.deepEqual(derived.opened.shows, ["r4"]);
});
