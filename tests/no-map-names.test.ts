/**
 * What a model reads that does not come from the map — the system prompt, the
 * tools' names, descriptions and schemas, the surface tool — names no map, and calls nothing a workspace.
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
import { ASK_AUTHOR_SCHEMA } from "@agentic-workspace/builder/agent/builder-ask.js";
import { buildBuilderSystemPrompt } from "@agentic-workspace/builder/agent/builder-prompt.js";
import { coverageAdvice } from "@agentic-workspace/builder/agent/builder-surfaces.js";
import { coverageOf, INTERACTION_KINDS, INTERACTION_WORDS, SIGNAL_WORDS } from "@agentic-workspace/app-agent/surface-interactions.js";
import { APP_CATALOGS } from "@agentic-workspace/definition/app-definition.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { buildAppSystemPrompt, buildAppTurnMessage, type TurnSurface } from "@agentic-workspace/app-agent/app-prompt.js";
import { APP_TEXTS_PROMPT } from "@agentic-workspace/app-agent/app-texts.js";
import { answerSendParameters } from "@agentic-workspace/app-agent/app-agent.js";
import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { surfaceSendParameters } from "@agentic-workspace/app-agent/surface-agent.js";
import { buildSurfaceSystemPrompt, buildSurfaceTurnMessage } from "@agentic-workspace/app-agent/surface-prompt.js";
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
  // Chicago Crime, Jan–Feb 2020
  "Descriptio", "Community_", "DIST_LABEL", "Community Areas", "Police District", "AUSTIN",
  // Chicago Public Schools, Transit and Parks
  "Primary_Category", "Overall_Rating", "Is_High_School", "Community_Areas", "LONGNAME", "PARK_CLASS",
  "CTA", "CPD", "Union Station", "Level 1+", "school", "park",
  // Marine Life, a subtype group
  "MarineLife", "Whale", "whale", "Turtle", "turtle", "Manatee", "manatee", "REGION", "SANCTUARY", "TURTLE_SPECIES",
  "Carolinian", "Jacksonville",
];

test("nothing fixed that a model reads names a field, value or layer of a map it was tried on", async () => {
  const session = createMapSession(createFakeMap([]), { describeFirst: ["x"] });
  // Every catalog an app may name, so what any app's model reads is checked.
  const every = answerCatalog(APP_CATALOGS);
  const sendUi = createSendUi(every.catalog, every);
  // What a turn is told besides the map and the conversation: a surface to open, a panel to change.
  const surface = { key: "k", title: "", purpose: "", mode: "live" as const, data: [{ id: "d1", query: {} }], ui: "" };
  const made = { surface: { mode: "live" as const, data: [{ id: "d1", query: {} }], ui: "", watch: ["layerFilter" as const] }, held: new Map([["d1", "r1"]]) };
  // Every form a key is told in: a panel drawing its saved surface or the conversation's own on a saved key, closed either
  // way or the conversation's own past the bound, and a saved surface no slot holds, not opened, failed or in the chat.
  const surfaces: TurnSurface[] = [
    { key: "k", saved: surface, slot: { open: true, title: "", drawsSaved: true, shows: ["r1"], watch: { on: ["layerFilter", "view", "selection"], layers: ["x"] }, made } },
    { key: "o", saved: surface, slot: { open: true, title: "", drawsSaved: false, shows: ["r2"], made } },
    { key: "s", saved: surface, slot: { open: false, title: "", drawsSaved: true, shows: ["r3"] } },
    ...["a", "b", "c", "d", "e", "f"].map((key): TurnSurface => ({ key, slot: { open: false, title: "", drawsSaved: false, shows: ["r4"] } })),
    { key: "n", saved: surface },
    { key: "g", saved: surface, failed: "" },
    { key: "h", saved: surface, inChat: true },
  ];
  // What the map state and the session's replies say in their own words around the map's names: a result cut by its own
  // count, its definition and what "these" refer to; a refusal of a query naming an earlier result or an unknown argument.
  const layer = { id: "x", title: "X", geometryType: "point" as const, objectIdField: "oid", fields: [{ name: "oid", type: "oid" as const }, { name: "n", type: "integer" as const }] };
  const stated = createFakeMap([layer]);
  stated.rows = [[{ oid: 1, n: 3 }, { oid: 2, n: 2 }]];
  stated.counts = { "1=1": 5 };
  const statedSession = createMapSession(stated);
  const tools = Object.fromEntries(statedSession.tools({ onResult: () => {} }).map((tool) => [tool.name, tool]));
  const replies = [
    await tools["queryFeatures"]!.invoke({ layer: "x", description: "y", orderByFields: ["n DESC"], num: 2 }),
    await tools["queryFeatures"]!.invoke({ layer: "x", description: "y", base: "r1" }),
    await tools["queryFeatures"]!.invoke({ layer: "x", description: "y", spatial: { result: "r1" } }),
    await tools["queryFeatures"]!.invoke({ layer: "x", description: "y", limit: 2 }),
  ].map(String);
  const state = await statedSession.describeState();
  assert.match(state, /What "these" and "of them" refer to: r1[^]*asked as \{[^]*Its own count kept only these 2 features/, "the texts checked are there");
  assert.match(replies.slice(1).join("\n"), /"base" is gone[^]*a spatial source names no earlier result[^]*queryFeatures takes no limit/);
  const read = [
    state,
    ...replies,
    APP_IDEAS_PROMPT, APP_TEXTS_PROMPT,
    buildBuilderSystemPrompt(),
    JSON.stringify(ASK_AUTHOR_SCHEMA),
    // The builder's advice on what an app's surfaces let its users do, every kind lacking, and the words for what offers one.
    coverageAdvice(coverageOf([]), INTERACTION_KINDS, true),
    JSON.stringify(INTERACTION_WORDS), JSON.stringify(SIGNAL_WORDS),
    buildAppSystemPrompt({ intent: "", sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: every.examples }),
    buildAppTurnMessage({ userText: "", history: [], schema: "", mapState: "", surfaceId: "t", workspace: "", saved: [surface], surfaces }),
    buildAppTurnMessage({ userText: "", history: [], schema: "", mapState: "", surfaceId: "t", saved: [surface], surfaces: surfaces.filter(({ slot }) => !slot) }),
    JSON.stringify(answerSendParameters(sendUi, [surface], true)),
    // The surface agent: its prompt, what each run is told besides the map, and its send_ui.
    buildSurfaceSystemPrompt({ intent: "", sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: every.examples }),
    buildSurfaceTurnMessage({ instructions: "", schema: "", mapState: "", have: [], surfaceId: "w" }),
    JSON.stringify(surfaceSendParameters(sendUi)),
    ...session.tools().map((tool) => `${tool.name} ${tool.description} ${JSON.stringify(tool.schema)}`),
    sendUi.description,
    JSON.stringify(sendUi.parameters),
  ].join("\n");
  const found = MAP_NAMES.filter((name) => new RegExp(`\\b${name.replace(/[-]/g, "\\-")}\\b`).test(read));
  assert.deepEqual(found, []);
  // What a model reads it says: "workspace" is the code's word, which no user is shown.
  assert.doesNotMatch(read, /workspace/i);
});
