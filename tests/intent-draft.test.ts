/**
 * The builder's first draft of an app's intent: one call, the map's schema in,
 * a few sentences out, and the author's note followed.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { draftIntent, IntentDraftError } from "@agentic-workspace/builder/intent-draft.js";
import { CRIMES } from "./support/fake-map.js";
import { ScriptedModel } from "./support/scripted-model.js";

test("the draft is written from the map's title and schema, with the author's note, and no tools", async () => {
  const model = new ScriptedModel([{ says: "  帮助社区民警了解辖区内的案件类型和分布。\n" }]);
  const intent = await draftIntent(model, { mapTitle: "ChicagoCr", layers: [CRIMES], note: "给社区民警用" });

  assert.equal(intent, "帮助社区民警了解辖区内的案件类型和分布。");
  assert.equal(model.calls, 1);
  assert.deepEqual(model.boundTools, []);
  const asked = model.seen[0]!;
  assert.match(asked, /Web map: ChicagoCr/);
  assert.match(asked, /Primary_Ty/, "the schema is what the draft is written from");
  assert.match(asked, /The author's note: 给社区民警用/);
  // The schema goes in; it must not be asked to come back out, or the intent
  // becomes a copy of the fields that goes stale when the map changes.
  assert.match(asked, /Do not list fields/);
});

test("a map with nothing to ask about, an empty reply and an over-long one are refused, not saved", async () => {
  await assert.rejects(draftIntent(new ScriptedModel([]), { mapTitle: "Basemap only", layers: [] }), /no feature layers/);
  await assert.rejects(draftIntent(new ScriptedModel([{ says: " " }]), { mapTitle: "ChicagoCr", layers: [CRIMES] }), IntentDraftError);
  await assert.rejects(
    draftIntent(new ScriptedModel([{ says: "长".repeat(2001) }]), { mapTitle: "ChicagoCr", layers: [CRIMES] }),
    /2001 characters long, over the 2000/,
  );
});
