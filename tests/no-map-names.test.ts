/**
 * What a model reads that does not come from the map — the system prompt, the
 * tools' names, descriptions and schemas, the surface tool — names no map.
 *
 * Examples drawn from the maps this was tried on teach to the test: a live run
 * of "which highways cross Colorado" proves little if the tool description
 * said `state_name = 'Colorado'`. That happened, and was caught by reading; this
 * catches it by rule. The names are those of every web map run live so far —
 * extend the list with each new one.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { basicCatalog } from "@agentic-ui-experience/ui-runtime";

import { createScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { buildMapSystemPrompt } from "@agentic-workspace/runtime/agent/map-prompt.js";
import { ICON_BUTTON_DESCRIPTION, IconButtonApi } from "@agentic-workspace/runtime/ui/icon-button.js";
import { createFakeMap } from "./support/fake-map.js";

const MAP_NAMES = [
  // ChicagoCr
  "ChicagoCr", "Primary_Ty", "Location_D", "Arrest", "ROBBERY", "BATTERY", "robbery", "robberies", "crime", "crimes",
  // USA_FeatureLayers and USA Census states
  "state_name", "state_abbr", "sub_region", "pop2000", "pop00_sqmi", "areaname", "rte_num1", "toll_rd", "admn_class",
  "Has_Permit", "Parcel_ID", "Date_Created", "AGE_65_UP", "HSE_UNITS",
  "Colorado", "Nevada", "California", "Texas", "Denver", "Houston", "Atlanta", "Interstate", "I-80",
  "highway", "Highway", "parcel", "Parcel",
];

test("nothing fixed that a model reads names a field, value or layer of a map it was tried on", () => {
  const session = createMapSession(createFakeMap([]));
  const scoped = createScopedCatalog({
    source: basicCatalog,
    id: "map-app",
    componentNames: ["Text", "Row", "Column", "List", "Card", "Divider", "Button"],
    customComponents: [IconButtonApi],
    customDescriptions: { IconButton: ICON_BUTTON_DESCRIPTION },
  });
  const read = [
    buildMapSystemPrompt({ intent: "" }),
    ...session.tools().map((tool) => `${tool.name} ${tool.description} ${JSON.stringify(tool.schema)}`),
    scoped.sendTool.description,
    JSON.stringify(scoped.sendTool.parameters),
  ].join("\n");
  const found = MAP_NAMES.filter((name) => new RegExp(`\\b${name.replace(/[-]/g, "\\-")}\\b`).test(read));
  assert.deepEqual(found, []);
});
