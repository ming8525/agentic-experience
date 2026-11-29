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

import { createSendUi } from "@agentic-workspace/a2ui/express.js";
import { APP_IDEAS_PROMPT } from "@agentic-workspace/builder/agent/builder-ideas.js";
import { builderQuestions } from "@agentic-workspace/builder/agent/builder-opening.js";
import { buildBuilderSystemPrompt } from "@agentic-workspace/builder/agent/builder-prompt.js";
import { APP_CATALOGS } from "@agentic-workspace/definition/app-definition.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { buildMapSystemPrompt, buildMapTurnMessage, type PanelSource } from "@agentic-workspace/app-agent/map-prompt.js";
import { answerSendParameters } from "@agentic-workspace/app-agent/map-agent.js";
import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { widgetSendParameters } from "@agentic-workspace/app-agent/widget-agent.js";
import { buildWidgetSystemPrompt, buildWidgetTurnMessage } from "@agentic-workspace/app-agent/widget-prompt.js";
import { createFakeMap } from "./support/fake-map.js";

const MAP_NAMES = [
  // ChicagoCr
  "ChicagoCr", "Primary_Ty", "Location_D", "Arrest", "ROBBERY", "BATTERY", "robbery", "robberies", "crime", "crimes",
  // USA_FeatureLayers and USA Census states
  "state_name", "state_abbr", "sub_region", "pop2000", "pop00_sqmi", "areaname", "rte_num1", "toll_rd", "admn_class",
  "Has_Permit", "Parcel_ID", "Date_Created", "AGE_65_UP", "HSE_UNITS",
  "Colorado", "Nevada", "California", "Texas", "Denver", "Houston", "Atlanta", "Interstate", "I-80",
  "highway", "Highway", "parcel", "Parcel",
  // Hydrants
  "Hydrants", "hydrant", "hydrants", "FACILITYID", "LOCDESC", "INSTALLDATE", "LASTSERVICE", "MANUFACTURER", "OPERABLE",
  "American Darling", "GPM",
  // US Major Cities
  "USA_Major_Cities", "NAME", "ST", "STFIPS", "PLACEFIP", "AreaClass", "AREALAND", "AREAWATER", "POP_CLASS", "POP2007",
  "Abbeville", "Aberdeen",
  // DC Wards
  "DCWards", "NAMELSAD", "SCHOOL_COUNT",
];

test("nothing fixed that a model reads names a field, value or layer of a map it was tried on", () => {
  const session = createMapSession(createFakeMap([]), { describeFirst: ["x"] });
  // Every catalog an app may name, so what any app's model reads is checked.
  const every = answerCatalog(APP_CATALOGS);
  const sendUi = createSendUi(every.catalog, every);
  const builderUi = createSendUi(builderQuestions.catalog, builderQuestions);
  // What a turn is told besides the map and the conversation: a widget to open, a panel to change.
  const widget = { key: "k", title: "", purpose: "", queries: [{ id: "r1", args: {} }], ui: "" };
  const panel: PanelSource = { key: "k", title: "", source: { queries: [{ id: "r1", args: {} }], ui: "", follows: ["filter"] }, held: new Map([["r1", "r1"]]) };
  const read = [
    APP_IDEAS_PROMPT,
    buildBuilderSystemPrompt({ sendTool: builderUi.name, uiContract: builderUi.prompt }),
    buildMapSystemPrompt({ intent: "", sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: every.examples }),
    buildMapTurnMessage({ userText: "", history: [], schema: "", mapState: "", surfaceId: "t", workspace: "", widgets: { have: [widget] }, panels: [panel] }),
    JSON.stringify(answerSendParameters(sendUi, [widget], true)),
    // The widget-authoring agent: its prompt, what each run is told besides the map, and its send_ui.
    buildWidgetSystemPrompt({ intent: "", sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: every.examples }),
    buildWidgetTurnMessage({ instructions: "", schema: "", mapState: "", have: [], surfaceId: "w" }),
    JSON.stringify(widgetSendParameters(sendUi)),
    ...session.tools().map((tool) => `${tool.name} ${tool.description} ${JSON.stringify(tool.schema)}`),
    sendUi.description,
    JSON.stringify(sendUi.parameters),
  ].join("\n");
  const found = MAP_NAMES.filter((name) => new RegExp(`\\b${name.replace(/[-]/g, "\\-")}\\b`).test(read));
  assert.deepEqual(found, []);
});
