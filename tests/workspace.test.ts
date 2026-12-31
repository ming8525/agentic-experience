/**
 * A workspace saved and opened again, with a scripted model, a fake map and headless surfaces: what its record holds and
 * refuses, whose it is, and what comes back with no model, or is kept and said where it cannot.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createSendUi } from "@agentic-workspace/a2ui/express.js";
import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { checkKeptAnswers } from "@agentic-workspace/runtime/agent/kept-answers.js";
import { answerSendUi } from "@agentic-workspace/app-agent/answer-checks.js";
import { WRITE_TEXTS, writeAppTexts, type AppTexts } from "@agentic-workspace/app-agent/app-texts.js";
import { makeSavedSurface } from "@agentic-workspace/app-agent/surface-maker.js";
import { createAppAgent } from "@agentic-workspace/app-agent/app-agent.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { DEFAULT_INTENT, parseDefinition } from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys } from "@agentic-workspace/definition/layout.js";
import { parseWorkspaceRecord, type WorkspaceContent, type WorkspaceRecord } from "@agentic-workspace/definition/workspace-record.js";
import { createWorkspaceLooks } from "@agentic-workspace/definition/workspace-looks.js";
import { createWorkspaceStore, type RecordTable } from "@agentic-workspace/definition/workspace-store.js";
import type { LayerInfo, PlaceCandidate } from "@agentic-workspace/map/port.js";
import { placeCandidate } from "@agentic-workspace/map/place-candidate.js";
import { createSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { createAutosave } from "@agentic-workspace/runtime/agent/autosave.js";
import type { AppDraft, DraftingWith } from "@agentic-workspace/runtime/agent/app-draft.js";
import { createChatRunner } from "@agentic-workspace/runtime/agent/chat-runner.js";
import type { SurfaceRenderer } from "@agentic-workspace/runtime/agent/surface-panels.js";
import { takeBack, type TakenBack } from "@agentic-workspace/runtime/agent/saved-conversation.js";
import type { SavedWorkspaceOpening } from "@agentic-workspace/runtime/agent/saved-workspace.js";
import { readingCard } from "@agentic-workspace/runtime/ui/reading-card.js";
import { createWorkspace, dockId } from "@agentic-workspace/runtime/ui/workspace.js";
import { createFakeMap, CRIMES, STATION } from "./support/fake-map.js";
import { createHeadlessSurface, type HeadlessSurface } from "./support/headless-surface.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

const TOKEN = "SYNTHETIC-token-NOT-REAL";
const CONNECTION = { baseURL: "https://models.example/v1", model: "scripted", token: TOKEN } as ConnectionSettings;
const OWNER = { portal: "https://devext.arcgis.com", username: "alex" };
const MAP = { portal: "https://devext.arcgis.com", itemId: "6ff29945e7264bb8a07bf2f6668a0588" };
/** Another entrance of the station: the same place, given twice. */
const ENTRANCE: PlaceCandidate = { ...STATION, point: { ...STATION.point, x: -87.641 } };
const BEATS: LayerInfo = { ...CRIMES, id: "beats", title: "Beats" };

/** What writes a draft app's texts, as each test gives it: none, unless it does. */
const NO_TEXTS: DraftingWith["writeTexts"] = async () => { throw new Error("no model"); };
let writeTexts = NO_TEXTS;
/** What changes a draft app's panels, and what each change is shown in, `act` doing what was last pressed there. */
let changing = new ScriptedModel([]);
let answered = Promise.resolve();
const previews: { readonly surface: HeadlessSurface; readonly act: () => void }[] = [];

/** Until nothing is being opened or asked with no model. */
async function settled({ saved }: { readonly saved: { getStatus(): { readonly busy: boolean } } }) {
  do await new Promise((resolve) => setTimeout(resolve, 1)); while (saved.getStatus().busy);
}

function room(script: readonly ScriptStep[], opening?: SavedWorkspaceOpening, geocoder: readonly PlaceCandidate[] = [STATION, ENTRANCE], layers: readonly LayerInfo[] = [CRIMES, BEATS], now?: () => Date, taken?: TakenBack<SurfaceRenderer>) {
  const map = createFakeMap(layers, geocoder);
  map.rows = [[{ FID: 4, Primary_Ty: "SECRET-ROW" }]];
  const session = createMapSession(map);
  const model = new ScriptedModel(script);
  const catalog = answerCatalog();
  const workspace = createWorkspace<SurfaceRenderer>();
  const surfaces: HeadlessSurface[] = [];
  const runner = createChatRunner<SurfaceRenderer>({
    session, schema: createSchemaIndex(layers), workspace, readConnection: () => CONNECTION,
    createSurface: () => { const surface = createHeadlessSurface(catalog.catalog); surfaces.push(surface); return surface; },
    createAgent: (_settings, hooks) => createAppAgent({ catalog, session, intent: "cases", model, ...hooks }),
    questionCard: (surfaceId, questions) => readingCard(createSendUi(catalog.catalog), surfaceId, questions), ...(now ? { now } : {}),
    saved: { surfaces: [], sendUi: answerSendUi(catalog, session) }, keeps: { ...(opening ? { opening } : {}), ...(taken ? { taken } : {}), catalogId: catalog.catalog.id, drafting: { sendUiOn: (own) => answerSendUi(catalog, own), writeTexts: (...given) => writeTexts(...given),
      createSurface: (onAction) => {
        const surface = createHeadlessSurface(catalog.catalog);
        const pressed = surface.actions;
        previews.push({ surface, act: () => onAction(pressed.at(-1)!) });
        return surface;
      },
      // Its answer comes whether or not it was cancelled, as one already on its way does.
      changeSurface: async ({ port, intent, change, revise, instructions, readings }) => {
        const made = await makeSavedSurface({ port, catalog, intent, model: changing, asked: readings.map(({ question }) => question) }, { instructions, change, revise, have: [], brief: { readings } });
        await answered;
        return made;
      } } },
  });
  const panel = (key: string) => workspace.getState().panels.find((each) => each.key === key)!;
  return { map, session, model, workspace, surfaces, runner, saved: runner.savedWorkspace!, panel };
}

const query = (args: object): ScriptStep => ({ calls: "queryFeatures", args: { layer: "crimes", outFields: ["Primary_Ty"], select: "none", zoom: false, ...args } });
const place = (key: string, title: string, result: string, controls: Readonly<Record<string, string>> = {}, at?: object): ScriptStep => ({
  calls: "send_ui",
  args: {
    ui: [...Object.entries(controls).map(([name, made]) => `${name} = ${made}`), "row = Text($Primary_Ty)",
      `all = Button(Text("All"), action=Event("zoomTo", {result: "${result}"}))`,
      `root = Column([${[...Object.keys(controls), "all", `List(_template($/results/${result}/rows, row))`].join(", ")}])`].join("\n"),
    place: { key, title, ...(at ? { at } : {}) },
  },
});

/** A workspace with a filter near a place, a panel asked inside it with a text its Run sent, one ignoring it with a shape drawn, and one closed. */
async function made() {
  const one = room([
    { calls: "findPlace", args: { text: "union station" } },
    { calls: "setLayerFilter", args: { layer: "crimes", where: "Year = 2015", spatial: { place: "p1", distance: 2, units: "kilometers" }, description: "2015, by the station" } },
    query({ description: "Typed", inputs: { type: { field: "Primary_Ty", operator: "contains" } } }),
    place("typed", "Typed", "r1", { type: 'AttributeInput(name="type", none="Any")', go: 'Run("Ask")' }),
    query({ description: "Drawn", ignoreFilter: true, where: "Date >= DATE '2015-01-01'", inputs: { area: { spatial: { drawn: true, distance: 1, units: "kilometers" } } } }),
    place("drawn", "Drawn", "r3", { area: 'Draw(name="area", none="None")' }, { side: "bottom", of: "map", share: 30 }),
    query({ description: "Closed", ignoreFilter: true }),
    place("closed", "Closed", "r5"),
  ]);
  /** What the panel `key` draws, whose clicks the page would hand to the runner. */
  const press = async (key: string, use: (surface: HeadlessSurface) => Promise<void>) => {
    const surface = one.panel(key).view as HeadlessSurface;
    await use(surface);
    const action = surface.actions.at(-1)!;
    await one.runner.click(action.name, action.context, action.surfaceId);
    await settled(one);
  };
  await one.runner.ask("near the station");
  assert.equal(one.saved.getStatus().unsent, undefined);
  await (one.panel("typed").view as HeadlessSurface).choose("type", "ROB");
  await settled(one);
  assert.equal(one.saved.getStatus().unsent, true, "typed, and not run yet");
  await press("typed", (surface) => surface.pressRun("go"));
  await one.runner.ask("draw");
  await press("drawn", (surface) => surface.pressDraw("area", "rectangle"));
  await one.runner.ask("one more");
  one.workspace.close("closed");
  await one.session.act("selectFeatures", { how: "replace", layer: "crimes", objectIds: [9, 4] });
  await one.session.act("setLayerVisibility", { layers: ["beats"], visible: false });
  await one.session.act("markFeatures", { how: "add", layer: "crimes", objectIds: [4] });
  await one.session.act("zoomTo", { place: "p1" });
  assert.deepEqual(one.runner.getState().entries.filter((entry) => entry.kind === "error"), []);
  assert.deepEqual(one.panel("typed").shows, ["r2"]);
  assert.deepEqual(one.panel("drawn").shows, ["r4"]);
  return one;
}

/** The record a content makes, as the store reads it back: a copy, held to all it is. */
const recordOf = (content: WorkspaceContent): WorkspaceRecord => {
  const record = parseWorkspaceRecord(JSON.parse(JSON.stringify({ version: 3, id: "w1", title: "Station", savedAt: "2026-12-30T10:00:00Z", ...OWNER, map: MAP, ...content })));
  checkKeptAnswers(record);
  return record;
};
/** What a panel's queries asked of the map since `from`, by their where clause and place. */
const askedOf = (map: ReturnType<typeof createFakeMap>) => map.queries().filter((each) => each.outFields.includes("Primary_Ty")).map(({ where, spatial }) => ({ where, spatial }));

/** The records as a store keeps them, copied in and out as IndexedDB does. */
function memoryRecords() {
  const held = new Map<string, unknown>();
  const keyOf = (owner: { portal: string; username: string }, id: string) => JSON.stringify([owner.portal, owner.username, id]);
  const table: RecordTable = {
    async all(owner) {
      return [...held].flatMap(([key, value]) => {
        const [portal, username, id] = JSON.parse(key) as [string, string, string];
        return portal === owner.portal && username === owner.username ? [{ id, value: structuredClone(value) }] : [];
      });
    },
    async change(owner, id, next) {
      const value = next(structuredClone(held.get(keyOf(owner, id))));
      if (value !== undefined) held.set(keyOf(owner, id), structuredClone(value));
    },
    async remove(owner, id) { held.delete(keyOf(owner, id)); },
  };
  return { table, held };
}

test("a workspace saved holds how it is made and nothing it showed: no row and no token; opened again, with no model and no place looked up again, the filter, selection, marks, place marked, layers, inputs and shape are as they were, each panel asked once with them, where it sat, and its button on what it shows; its panels change as any do, and a new place follows the ids kept", async () => {
  const one = await made();
  assert.equal(one.saved.getStatus().unsaved, true);
  const content = one.saved.content();
  one.saved.kept(content);
  assert.deepEqual(one.saved.getStatus(), { busy: false, unsaved: false, lost: [] });
  await one.map.setViewpoint({ ...one.map.at, scale: 5000 });
  one.map.moveView({ ...one.map.viewExtent(), xmin: -87.9 });
  assert.equal(one.saved.getStatus().unsaved, false, "the view alone is no change");
  const record = recordOf(content);
  assert.deepEqual(record.panels.map(({ key }) => key), ["typed", "drawn"], "one its user closed is apart");
  const text = JSON.stringify(record);
  for (const absent of ["SECRET-ROW", TOKEN]) assert.ok(!text.includes(absent), absent);
  assert.deepEqual([record.conversation.results.results, record.panels.map(({ results }) => results), record.closed.map(({ key, results }) => [key, results])], [[], [["r2"], ["r4"]], [["closed", ["r5"]]]], "each panel the ids it showed, no result of any");
  assert.deepEqual(record.state.places, [{ id: "p1", asked: "union station", candidate: STATION }], "a place is kept as it was found");

  const two = room([
    { calls: "findPlace", args: { text: "union station" } },
    query({ description: "Changed", ignoreFilter: true, where: "Year = 2016" }),
    { calls: "send_ui", args: { change: { panel: "drawn", data: [{ id: "r4", query: { layer: "crimes", description: "Changed", ignoreFilter: true, where: "Year = 2016", outFields: ["Primary_Ty"], inputs: { area: { spatial: { drawn: true, distance: 1, units: "kilometers" } } } } }] } } },
  ], record);
  assert.equal(two.saved.getStatus().busy, true);
  await settled(two);
  await two.runner.ask("find it again");
  assert.deepEqual(two.runner.getState().entries.filter((entry) => entry.kind === "error"), []);
  // Before the turn: nothing of the model, and each panel asked once, as it was last asked.
  const opened = askedOf(two.map);
  const near = { source: { point: STATION.point, place: "p1" }, relation: "intersects", distance: { value: 2, units: "kilometers" } };
  assert.deepEqual(opened.slice(0, 2), askedOf(one.map).filter((_, index) => index === 1 || index === 3));
  assert.deepEqual(opened[0]!.spatial, near);
  assert.deepEqual(two.map.filters.get("crimes"), one.map.filters.get("crimes"));
  assert.deepEqual(two.session.filters(), one.session.filters());
  assert.deepEqual([...two.map.hidden], ["beats"]);
  assert.deepEqual([...two.map.drawnShapes.values()], [...one.map.drawnShapes.values()]);
  assert.deepEqual(two.map.at, record.state.view);
  assert.deepEqual(layoutKeys(two.workspace.getState().layout), layoutKeys(record.layout));
  assert.equal(two.map.calls.filter((call) => call.method === "geocode").length, 1, "the turn's alone");
  assert.deepEqual([one.session.marks(), two.session.marks()].map((marks) => marks.map(({ layerId, objectId, name }) => [layerId, objectId, name])), [[["crimes", 4, "ChicagoCr 4"]], [["crimes", 4, "ChicagoCr 4"]]]);
  assert.deepEqual(two.map.calls.filter(({ method }) => method === "showPlace" || method === "setViewpoint").map(({ method, args }) => [method, args]), [["setViewpoint", [record.state.view]], ["showPlace", [STATION, { stay: true }]]], "marked where it is, the view as it was left");
  // The turn was told the panels as any others; the place it found has an id no panel names.
  assert.match(two.model.seen[0]!, /- key "typed": "Typed", a panel, showing r2/);
  assert.match(two.model.seen[1]!, /^[^]*Place p2 — Union Station/);
  assert.equal(two.panel("drawn").from, "turn-4", "the agent changes a panel opened again");
});

test("opened again untouched it is unsaved of nothing; its button acts on the result its panel shows now; what of it is no longer there is said, the rest put back", async () => {
  const one = await made();
  const record = recordOf(one.saved.content());
  const two = room([], record);
  // Two features were selected; the layer answers one of them now.
  await settled(two);
  assert.deepEqual({ ...two.saved.getStatus(), lost: [] }, { busy: false, unsaved: false, lost: [] });
  assert.equal(two.model.calls, 0);
  assert.deepEqual(two.session.selection().map(({ layerId, objectIds }) => [layerId, objectIds]), [["crimes", [4]]]);
  assert.match(JSON.stringify(two.runner.getState().entries), /the selection of “ChicagoCr”: 1 of its 2 features are no longer there/);
  const view = two.panel("drawn").view as HeadlessSurface;
  await view.click("all");
  assert.deepEqual(view.actions.at(-1)!.context, { result: "r4" });
  assert.deepEqual(two.panel("drawn").shows, ["r4"], "the id it had");
  assert.equal(view.read("/inputs/area/drawn"), "Rectangle about 9.8 km across");
  assert.equal((two.panel("typed").view as HeadlessSurface).read("/inputs/type/value"), "ROB");
  // The page fitting the layout to its room is no change of its user's; a hand's is.
  const { layout } = two.workspace.getState();
  assert.ok(layout && "split" in layout);
  const shares = (first: number) => ({ ...layout, parts: layout.parts.map((part, index) => ({ ...part, share: index === 0 ? first : 100 - first })) });
  two.workspace.arranged(shares(60), "page");
  assert.equal(two.saved.getStatus().unsaved, false);
  two.workspace.arranged(shares(40), "hand");
  assert.equal(two.saved.getStatus().unsaved, true);
});

test("a filter that cannot be set again is lost, and the panels asked inside it with it, never opened without it; one ignoring it opens; each is told the user and the next turn, and kept as it was when saved again, unlike a panel closed; tried again once it can be, both are put back; once its user removes the filter, the panel opens without it", async () => {
  const one = await made();
  const record = recordOf(one.saved.content());
  /** Opened on a map whose layer refuses the filter until told otherwise. */
  const broken = (script: readonly ScriptStep[]) => {
    const two = room(script, record);
    const { count } = two.map;
    two.map.count = async (layerId, where, spatial) => { if (where === "Year = 2015") throw new Error("no field Year"); return await count(layerId, where, spatial); };
    return { ...two, mend: () => { two.map.count = count; } };
  };
  const two = broken([{ says: "They did not open." }]);
  await settled(two);
  const { lost, unsaved } = two.saved.getStatus();
  assert.deepEqual([lost.map(({ kind, id }) => [kind, id]), unsaved], [[["filter", "crimes"], ["panel", "typed"]], false]);
  assert.match(lost[0]!.reason, /no field Year/);
  assert.match(lost[0]!.title, /within 2 kilometers of Union Station, 225 S Canal St/);
  assert.match(lost[1]!.reason, /asked inside the filter on “ChicagoCr”/);
  assert.deepEqual(two.workspace.getState().panels.map(({ key }) => key), ["drawn"]);
  assert.deepEqual(askedOf(two.map).map(({ where }) => where), ["Date >= DATE '2015-01-01'"]);
  await two.runner.ask("what is here?");
  assert.match(two.model.seen[0]!, /Layer "crimes": the filter this conversation was saved with could not be set again/);
  assert.match(two.model.seen[0]!, /- key "typed": "Typed", did not open with the saved conversation: it was asked inside the filter/);
  assert.equal(two.runner.getState().entries.filter((entry) => entry.kind === "note" && /was not put back/.test(entry.text)).length, 2);

  two.workspace.close("drawn");
  const again = recordOf(two.saved.content());
  assert.deepEqual([again.panels, again.state.filters, again.state.places], [[record.panels[0]], record.state.filters, record.state.places]);

  await two.saved.retry(lost[1]!);
  assert.deepEqual(two.workspace.getState().panels, [], "still inside a filter that is lost");
  two.saved.remove(lost[0]!);
  await two.saved.retry(lost[1]!);
  assert.deepEqual([two.workspace.getState().panels.map(({ key }) => key), two.saved.getStatus().lost], [["typed"], []]);
  assert.deepEqual(askedOf(two.map).at(-1), { where: "UPPER(Primary_Ty) LIKE '%ROB%'", spatial: undefined });
  assert.deepEqual(recordOf(two.saved.content()).state.filters, []);

  // Set once tried again, the panel opens inside it. A layer gone is a filter lost too, and its marks are left out and said.
  const three = broken([]);
  await settled(three);
  three.mend();
  await three.saved.retry(three.saved.getStatus().lost[0]!);
  await three.saved.retry(three.saved.getStatus().lost[0]!);
  assert.deepEqual(three.saved.getStatus().lost, []);
  assert.deepEqual(three.map.filters.get("crimes"), one.map.filters.get("crimes"));
  const four = room([], { ...record, panels: [], layout: undefined, hand: { put: [], docks: [], shown: [] } }, [STATION], [BEATS]);
  await settled(four);
  assert.match(four.saved.getStatus().lost[0]!.reason, /the map no longer has the layer/);
  assert.deepEqual(four.session.marks(), []);
  assert.match(JSON.stringify(four.runner.getState().entries), /the 1 mark\(s\) on “ChicagoCr”: the map no longer has the layer/);
});

test("marks the map fails to draw again stop nothing: the panels open, the user and the next turn are told why, nothing is unsaved, and it can be saved", async () => {
  const one = await made();
  await one.session.act("markFeatures", { how: "add", layer: "beats", objectIds: [4] });
  const record = recordOf(one.saved.content());
  const two = room([{ says: "They could not be drawn." }], record);
  const { setMarks } = two.map;
  two.map.setMarks = async (marks) => { if (marks.some(({ layerId }) => layerId === "crimes")) throw new Error("no shapes"); await setMarks(marks); };
  two.map.showPlace = async () => { throw new Error("no marker"); };
  await settled(two);
  assert.deepEqual(two.workspace.getState().panels.map(({ key }) => key), ["typed", "drawn"]);
  assert.deepEqual(two.saved.getStatus(), { busy: false, unsaved: false, lost: [] });
  const told = JSON.stringify(two.runner.getState().entries);
  await two.runner.ask("what is here?");
  for (const each of [/the 1 mark\(s\) on “ChicagoCr”: no shapes/, /the mark on “Union Station, 225 S Canal St[^”]*”: no marker/]) {
    assert.match(told, each);
    assert.match(two.model.seen[0]!, each);
  }
  assert.deepEqual(two.session.marks().map(({ layerId }) => layerId), ["beats"], "another layer's are marked");
  const again = recordOf(two.saved.content());
  assert.deepEqual([again.panels.length, again.state.marks.length, again.state.placeShown, again.state.places], [2, 1, undefined, record.state.places]);
});

/** What the chat shows of a conversation: its entries, each surface by all it resolves to. */
const shownIn = ({ runner }: ReturnType<typeof room>) => runner.getState().entries.map((entry) => {
  if (entry.kind !== "assistant") return entry;
  const { example: _, surface, ...rest } = entry;
  return { ...rest, ...(surface ? { surface: { id: surface.id, dialogueText: surface.dialogueText, placed: runner.placedAs(surface.id), tree: runner.placedAs(surface.id) ? undefined : (surface.view as HeadlessSurface).tree() } } : {}) };
});
/** What a turn is told that the conversation made it: its history, what "these" are, and every result by its handle. */
const toldOf = (seen: string) => ({
  history: seen.split("\n").filter((line) => /\[Host: this answer drew|Listed them\.|There are two/.test(line)), these: /What "these".*/.exec(seen)?.[0],
  results: [...seen.matchAll(/^  (r\d+) — /gm)].map((match) => match[1]),
});
const chat = (result: string, say: string, more = ""): ScriptStep => ({
  calls: "send_ui",
  args: { say, ui: ["row = Text($Primary_Ty)", `all = Button(Text("All"), action=Event("zoomTo", {result: "${result}"}))`, 'why = Button(Text("Why"), action=Event("ask", {text: "Why these?"}))', more, `root = Column([Heading("Cases"), all, why${more ? ", more" : ""}, List(_template($/results/${result}/rows, row))])`].filter(Boolean).join("\n") },
});

/** A conversation: an answer drawn, a panel, another showing the answer's own result, one closed, a set shown apart, a text answer. */
async function talked() {
  let minute = 0;
  const one = room([
    query({ description: "Listed cases", where: "Year = 2015" }), chat("r1", "Listed them."),
    query({ description: "Panel cases", where: "Year = 2016" }), place("own", "Own", "r2", {}, { side: "left", of: "map", share: 30 }),
    place("same", "Same as the chat", "r1"),
    query({ description: "Closed cases", where: "Year = 2017" }), place("closed", "Closed", "r3"),
    query({ description: "By type", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], outFields: undefined }), { says: "There are two types." },
    { says: "Those." },
  ], undefined, undefined, undefined, () => new Date(Date.UTC(2026, 11, 30, 19, minute++)));
  one.map.rows = [[{ FID: 1, Primary_Ty: "CHAT-ROW" }], [{ FID: 2, Primary_Ty: "PANEL-ROW" }], [{ FID: 3, Primary_Ty: "CLOSED-ROW" }], [{ Primary_Ty: "THEFT", count: 7 }, { Primary_Ty: "ARSON", count: 1 }], [{ FID: 2 }]];
  for (const text of ["list", "panel", "the same in a panel", "one more"]) await one.runner.ask(text);
  one.workspace.close("closed");
  await one.runner.ask("by type");
  one.map.counts["Year = 2016"] = 1;
  one.map.rows = [[{ FID: 2 }]];
  await one.session.act("showOnMap", { how: "add", result: "r2" });
  assert.deepEqual(one.runner.getState().entries.filter((entry) => entry.kind === "error"), []);
  assert.deepEqual([one.panel("own").shows, one.panel("same").shows], [["r2"], ["r1"]]);
  return one;
}
const savedAgain = (record: WorkspaceRecord, script: readonly ScriptStep[] = [], layers?: readonly LayerInfo[], taken?: TakenBack<SurfaceRenderer>) => {
  const two = room(script, record, undefined, layers, undefined, taken);
  two.map.rows = [[{ FID: 2, Primary_Ty: "NOW" }]];
  return two;
};

test("a conversation saved is the one opened again, with no model and nothing asked for its answers: each says and draws what it did with its own data, above one divider; its buttons act on its results; the next turn has the same history, the same these and the same results, panels under the ids they had with the data of now; no panel's data is kept, open or closed", async () => {
  const one = await talked();
  const record = recordOf(one.saved.content());
  const text = JSON.stringify(record);
  for (const absent of ["PANEL-ROW", "CLOSED-ROW", TOKEN]) assert.ok(!text.includes(absent), absent);
  assert.ok(text.includes("CHAT-ROW"));
  const { results } = record.conversation;
  assert.deepEqual([results.results.map(({ id }) => id), results.lapsed.map(({ id }) => id), results.next], [["r1", "r4"], ["r2", "r3"], 5], "the chat's kept, the panels' only how they were asked");

  const two = savedAgain(record, [{ says: "Those." }]);
  await settled(two);
  assert.equal(two.model.calls, 0);
  assert.deepEqual(askedOf(two.map).map(({ where }) => where), ["Year = 2016", "Year = 2015"], "each open panel once: no answer, and none closed");
  assert.deepEqual([two.panel("own").shows, two.panel("same").shows], [["r2"], ["r5"]], "one the chat holds keeps its id there, and its panel has another");
  const [before, after] = [shownIn(one), shownIn(two)];
  const divider = after.findIndex(({ kind }) => kind === "divider");
  assert.deepEqual(after.slice(0, divider), before);
  assert.match(JSON.stringify(after[divider]), /^\{"kind":"divider","text":"Saved Dec 30, \d+:00\s[AP]M\. Earlier answers keep their original data; panels show current data\."\}$/);
  assert.equal(after.length, divider + 1);
  assert.equal(two.saved.getStatus().unsaved, false);
  assert.match(JSON.stringify((two.panel("same").view as HeadlessSurface).tree()), /NOW/);
  assert.match(JSON.stringify(after), /CHAT-ROW/);

  // The same question, before and after: told the same of what was said and drawn, and what is not as it was.
  await one.runner.ask("which of those?");
  await two.runner.ask("which of those?");
  const [was, is] = [one, two].map(({ model }) => model.seen.at(-1)!);
  assert.equal(toldOf(was!).history.length, 6, "four that drew, one's words, and one in words alone");
  assert.deepEqual(toldOf(is!).history, toldOf(was!).history);
  assert.equal(toldOf(is!).these, toldOf(was!).these);
  assert.deepEqual(toldOf(is!).results.sort(), ["r1", "r2", "r3", "r4", "r5"]);
  assert.match(is!, /Of these, r1, r4 ran before this conversation was opened again/);
  assert.match(is!, /Named in this conversation with no result now:\n  r3 — Closed cases: a panel's, not kept[^]*asked as \{"layer":"crimes","where":"Year = 2017"/);
  assert.match(is!, /- key "closed": "Closed", closed by the user/);
  assert.match(is!, /Shown on the map apart from their layers[^\n]*r2 — Panel cases: 1 feature/);

  // An answer's button acts on its own result; one asking is a reply to it.
  const [first] = two.runner.getState().entries.filter((entry) => entry.kind === "assistant" && entry.surface?.id === "turn-1");
  const view = (first as unknown as { surface: { view: HeadlessSurface } }).surface.view;
  const queries = two.map.queries().length;
  two.map.counts["Year = 2015"] = 1;
  await view.click("all");
  const pressed = view.actions.at(-1)!;
  await two.runner.click(pressed.name, pressed.context, pressed.surfaceId);
  assert.deepEqual(two.map.queries().slice(queries).map(({ where }) => where), ["Year = 2015"]);
  await view.click("why");
  await two.runner.click("ask", view.actions.at(-1)!.context, "turn-1");
  assert.deepEqual(two.runner.getState().entries.filter((entry) => entry.kind === "user").slice(-1), [{ kind: "user", text: "Why these?", replyTo: { question: "list", answer: "Listed them." } }]);
});

test("a conversation is taken back from its record alone, whole before there is a map, and is only read until its workspace is set out: what is asked, pressed or shown meanwhile is done neither then nor after; the conversation goes on in the same entries, with nothing unsaved on the way", async () => {
  const record = recordOf((await talked()).saved.content());
  const catalog = answerCatalog();
  const taken = takeBack<SurfaceRenderer>(record, {
    catalogId: catalog.catalog.id, createSurface: () => createHeadlessSurface(catalog.catalog),
    questionCard: (surfaceId, questions) => readingCard(createSendUi(catalog.catalog), surfaceId, questions),
  });
  const before = taken.transcript.getState();
  assert.deepEqual([before.busy, before.opening, before.entries.at(-1)!.kind], [true, true, "divider"]);
  const drawn = before.entries.find((entry) => entry.kind === "assistant" && entry.surface?.id === "turn-1") as unknown as { surface: { view: HeadlessSurface } };
  assert.match(JSON.stringify(drawn.surface.view.tree()), /CHAT-ROW/);
  assert.deepEqual(taken.drawnBy("turn-2")?.placed, { key: "own", title: "Own" });

  const two = savedAgain(record, [{ says: "Those." }], undefined, taken);
  const unsaved: boolean[] = [];
  two.saved.subscribe(() => unsaved.push(two.saved.getStatus().unsaved));
  await drawn.surface.view.click("all");
  const pressed = drawn.surface.view.actions.at(-1)!;
  await Promise.all([two.runner.ask("which?"), two.runner.click(pressed.name, pressed.context, pressed.surfaceId), two.runner.click("ask", { text: "Why these?" }, "turn-1"), two.runner.show("closed")]);
  assert.equal(two.runner.getState().opening, true);
  await settled(two);
  const after = two.runner.getState();
  assert.deepEqual([after.busy, after.opening, two.model.calls], [false, undefined, 0]);
  assert.deepEqual(askedOf(two.map).map(({ where }) => where), ["Year = 2016", "Year = 2015"], "its open panels alone");
  assert.deepEqual(two.workspace.getState().panels.map(({ key }) => key).sort(), ["own", "same"]);
  assert.ok(before.entries.length === after.entries.length && before.entries.every((entry, index) => entry === after.entries[index]), "the same entries, none added");
  assert.ok(unsaved.length > 0 && !unsaved.includes(true));
  await two.runner.ask("which?");
  assert.equal(two.model.calls, 1);
});

test("saved again and opened again a conversation is still the one it was, with one divider and none of the notes an opening makes; what is said since is unsaved, and a panel asked again on what it watches is not; a turn's ids go on from those there", async () => {
  const one = await talked();
  const record = recordOf(one.saved.content());
  const two = savedAgain({ ...record, state: { ...record.state, layers: [{ layerId: "gone", title: "Gone", visible: false }] } }, [{ says: "Hello." }]);
  await settled(two);
  assert.match(JSON.stringify(two.runner.getState().entries.at(-1)), /Not put back as saved: “Gone”/);
  const again = recordOf(two.saved.content());
  assert.deepEqual(again.conversation.entries, record.conversation.entries);
  assert.deepEqual(again.conversation.results.results, record.conversation.results.results);
  assert.deepEqual([again.closed, again.panels.map(({ from }) => from)], [record.closed, ["turn-2", "turn-3"]]);
  assert.equal(two.saved.getStatus().unsaved, false);
  const content = two.saved.content();
  await two.runner.ask("hello");
  assert.equal(two.saved.getStatus().unsaved, true);
  two.saved.kept(content);
  assert.equal(two.saved.getStatus().unsaved, true, "said while it was being written, it is not in it");
  two.saved.kept(two.saved.content());
  assert.equal(two.saved.getStatus().unsaved, false);

  const three = savedAgain(recordOf(two.saved.content()), [query({ description: "New" }), chat("r6", "Listed anew.")]);
  await settled(three);
  await three.runner.ask("list anew");
  const { entries } = three.runner.getState();
  assert.deepEqual([entries.filter(({ kind }) => kind === "divider").length, entries.filter((entry) => entry.kind === "error")], [1, []]);
  const drawn = entries.flatMap((entry) => (entry.kind === "assistant" && entry.surface ? [entry.surface.id] : []));
  assert.equal(new Set(drawn).size, drawn.length);
  assert.equal(drawn.length, 5);
});

test("a panel closed is asked only as its user opens it, under the id it had, its words those of the answer that placed it; one that does not open is told as holding nothing, and a reply to an answer that showed it lists how it was asked; a panel asked again before it was saved has the id it showed last, and its first is told as asked again since", async () => {
  const one = await talked();
  const record = recordOf(one.saved.content());
  const two = savedAgain(record, [{ says: "Closed ones." }]);
  await settled(two);
  await two.runner.show("closed");
  assert.deepEqual(two.panel("closed").shows, ["r3"]);
  assert.deepEqual(askedOf(two.map).at(-1)!.where, "Year = 2017");
  await two.runner.click("ask", { text: "And these?" }, two.panel("closed").surfaceId);
  assert.deepEqual(two.runner.getState().entries.filter((entry) => entry.kind === "user").slice(-1), [{ kind: "user", text: "And these?", replyTo: { question: "Closed", answer: "" } }]);
  assert.match(two.model.seen[0]!, /^  r3 — Closed cases: /m);
  assert.doesNotMatch(two.model.seen[0]!, /no result now/);

  const three = savedAgain(record, [{ says: "It holds nothing." }]);
  const { query: asking } = three.map;
  three.map.query = async (layerId, spec) => { if (spec.where === "Year = 2016" && spec.outFields.includes("Primary_Ty")) throw new Error("gone"); return await asking(layerId, spec); };
  await settled(three);
  assert.deepEqual(three.saved.getStatus().lost.map(({ id }) => id), ["own"]);
  const placedOwn = three.runner.getState().entries.find((entry) => entry.kind === "assistant" && entry.surface?.id === "turn-2") as { quote: { question: string; answer: string } };
  await three.runner.ask("how many of these?", placedOwn.quote);
  assert.match(three.model.seen[0]!, /Named in this conversation with no result now:\n  r2 — Panel cases/);
  assert.match((await three.session.act("zoomTo", { result: "r2" })).text, /was refused: r2 \(Panel cases\) was a panel's result, not kept/);
  assert.deepEqual(recordOf(three.saved.content()).conversation.results.lapsed.map(({ id }) => id), ["r2", "r3", "r5"], "still said how it was asked");

  // Asked again on the filter it watches, then saved: the panel's id is the later.
  const four = room([query({ description: "Watched" }), { calls: "send_ui", args: { ...(place("w", "W", "r1") as { args: object }).args, place: { key: "w", title: "W", watch: ["layerFilter"] } } }]);
  await four.runner.ask("watch");
  await four.session.act("setLayerFilter", { layer: "crimes", where: "Year = 2015" });
  await settled(four);
  assert.deepEqual(four.panel("w").shows, ["r2"]);
  const five = savedAgain(recordOf(four.saved.content()), [{ says: "So." }]);
  await settled(five);
  await five.runner.ask("which?");
  assert.deepEqual(five.panel("w").shows, ["r2"]);
  assert.match(five.model.seen[0]!, /  r1 — Watched: a panel's[^\n]*its panel was asked again since, and shows r2 in its place/);
});

test("the Host's question which reading was meant is opened again as it stood: open, its choice goes on; once answered, no longer; and what was asked is not asked again", async () => {
  const asks = query({ description: "Thefts", where: "Primary_Ty = 'THEFT'" });
  const one = room([asks]);
  const values = { Primary_Ty: [{ Primary_Ty: "THEFT", count: 5 }, { Primary_Ty: "MOTOR VEHICLE THEFT", count: 3 }] };
  one.map.values = values;
  one.map.rows = [[{ FID: 4, Primary_Ty: "THEFT" }], [{ Primary_Ty: "MOTOR VEHICLE THEFT", count: 3 }], [{ FID: 4, Primary_Ty: "THEFT" }]];
  await one.runner.ask("thefts?");
  const two = savedAgain(recordOf(one.saved.content()), [asks, chat("r1", "Listed them."), { says: "Done." }]);
  two.map.values = values;
  await settled(two);
  assert.deepEqual(shownIn(two).slice(0, -1), shownIn(one));
  await two.runner.click("chooseReading", { q: 0, c: 0 }, "turn-1");
  assert.deepEqual(two.runner.getState().entries.filter((entry) => entry.kind === "error"), []);
  assert.deepEqual(two.runner.getState().entries.filter((entry) => entry.kind === "user").map(({ text }) => text), ["thefts?", "Primary_Ty “THEFT” only"]);
  assert.equal(two.runner.getState().entries.filter((entry) => entry.kind === "assistant" && entry.surface?.dialogueText?.includes("was asked")).length, 1, "asked once");
  const three = savedAgain(recordOf(two.saved.content()));
  await settled(three);
  const { length } = three.runner.getState().entries;
  await three.runner.click("chooseReading", { q: 0, c: 1 }, "turn-1");
  assert.equal(three.runner.getState().entries.length, length);
  assert.match(JSON.stringify(shownIn(three)), /Chosen: “THEFT” only/);
});

test("with a layer gone, the earlier answers show what they did and it is said once; their buttons are refused with why, the map untouched, and the next turn is told", async () => {
  const one = await talked();
  const record = recordOf(one.saved.content());
  const two = savedAgain(record, [{ says: "It is gone." }], [BEATS]);
  await settled(two);
  assert.match(JSON.stringify(shownIn(two)), /CHAT-ROW/);
  const notes = two.runner.getState().entries.flatMap((entry) => (entry.kind === "note" ? [entry.text] : []));
  assert.equal(notes.filter((note) => /“ChicagoCr”: no longer in the map; the earlier answers about it show what they did/.test(note)).length, 1);
  assert.equal(notes.filter((note) => /the features shown apart as “Panel cases”: the map no longer has the layer/.test(note)).length, 1);
  const moved = two.map.calls.length;
  await two.runner.click("zoomTo", { result: "r1" }, "turn-1");
  assert.match(JSON.stringify(two.runner.getState().entries.at(-1)), /was refused: there is no layer/);
  assert.equal(two.map.calls.length, moved);
  await two.runner.ask("what happened?");
  assert.match(two.model.seen[0]!, /“ChicagoCr”: no longer in the map/);
});

test("an answer listing the map's layers shows them as they were then, its symbols too, and one near a place found acts on it again, the place not looked up", async () => {
  const LEGEND = [{ label: "Case", symbol: "data:image/png;base64,AAAA" }];
  const one = room([
    { calls: "send_ui", args: { say: "The layers.", ui: ["entry = Row([Swatch($symbol), Text($label)])", 'row = Column([Text($title), Text(formatString("shown ${shown}")), List(_template($legend, entry))])', "root = List(_template($/layers/rows, row))"].join("\n") } },
    { calls: "findPlace", args: { text: "union station" } },
    query({ description: "Near", where: "Year = 2015", spatial: { place: "p1", distance: 2, units: "kilometers" } }), chat("r1", "Near it."),
    { calls: "queryFeatures", args: { layer: "crimes", description: "Types near", spatial: { place: "p1", distance: 2, units: "kilometers" }, groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } },
    { calls: "send_ui", args: { say: "Types.", ui: 'root = Filter(options=$/results/r2/rows, key="Primary_Ty", all="All")' } },
    { calls: "send_ui", args: { say: "First.", ui: 'root = Text(formatString("${/layers/rows/0/title} is first, near ${/results/r1/total}"))' } },
  ]);
  one.map.legends.set("crimes", LEGEND);
  one.map.rows = [[{ FID: 1, Primary_Ty: "THEFT" }], [{ Primary_Ty: "THEFT", count: 7 }]];
  for (const text of ["layers", "near", "types", "first"]) await one.runner.ask(text);
  assert.deepEqual(one.runner.getState().entries.filter((entry) => entry.kind === "error"), []);
  const two = room([], recordOf(one.saved.content()));
  two.map.setVisible("crimes", false);
  await settled(two);
  const entries = shownIn(two);
  assert.deepEqual(entries.slice(0, -1), shownIn(one));
  assert.match(JSON.stringify(entries), /shown true/);
  assert.equal(two.map.calls.filter(({ method }) => method === "geocode").length, 0);
  two.map.counts["(Year = 2015)"] = 1;
  const near = { source: { point: STATION.point, place: "p1" }, relation: "intersects", distance: { value: 2, units: "kilometers" } };
  await two.runner.click("setLayerFilter", { ref: "r2/1" }, "turn-3");
  assert.deepEqual(two.map.filters.get("crimes"), { where: "Primary_Ty = 'THEFT'", spatial: near }, "the place comes from those found, as the row's own");
  assert.deepEqual(two.session.chosenRows("r2"), [0]);
});

test("a button a model gave a result or a place there never was keeps nothing from being saved: opened again it is refused as it was", async () => {
  const one = room([
    query({ description: "A" }), { calls: "send_ui", args: { say: "One.", ui: 'gone = Button(Text("Go"), action=Event("zoomTo", {result: "r9"}))\nroot = Column([gone, Text($/results/r1/description)])' } },
    query({ description: "B" }), { calls: "send_ui", args: { say: "Two.", place: { key: "k", title: "K" }, ui: 'gone = Button(Text("Go"), action=Event("zoomTo", {place: "p9"}))\nroot = Column([gone, Text($/results/r2/description)])' } },
  ]);
  for (const text of ["one", "two"]) await one.runner.ask(text);
  const two = savedAgain(recordOf(one.saved.content()));
  await settled(two);
  for (const { runner } of [one, two]) await runner.click("zoomTo", { result: "r9" }, "turn-1");
  const last = ({ runner }: typeof one) => runner.getState().entries.at(-1);
  assert.match(JSON.stringify(last(two)), /was refused: \\"r9\\" is not a result/);
  assert.deepEqual(last(two), last(one));
});

test("a conversation is read back whole or refused with why: only what the catalog draws, what a click answers, an address a link may have, and data it holds", async () => {
  const one = await talked();
  const record = recordOf(one.saved.content());
  type Loose = { conversation: { entries: { kind: string; surface?: { id: string; answer?: { components: Record<string, unknown>[] }; placed?: { shows: string[] } }; quote?: { targets: string[] } }[]; results: { next: number; results: { id: string; rows: unknown[] }[]; lapsed: unknown[]; these: { id: string }[] } }; panels: { results: string[]; from: string }[] };
  const changed = (change: (record: Loose) => void) => { const copy = structuredClone(record) as unknown as Loose; change(copy); return copy; };
  const drawn = (copy: Loose) => copy.conversation.entries.find((entry) => entry.surface?.answer)!.surface!.answer!.components;
  const add = (component: Record<string, unknown>) => changed((copy) => { drawn(copy).push({ id: "extra", ...component }); });
  const bad: [Loose, RegExp][] = [
    [add({ component: "Script", src: "x" }), /“extra” is a Script, which the catalog does not have/],
    [add({ component: "Text", text: "x", html: "<b>" }), /“extra” is no Text the catalog draws/],
    [add({ component: "Link", text: "Go", url: "javascript:alert(1)" }), /which is no web address/],
    [add({ component: "Picture", url: "data:text/html,x" }), /which is no web address/],
    [add({ component: "Button", child: "extra", action: { event: { name: "runCode", context: {} } } }), /it sends “runCode”, which nothing answers/],
    [add({ component: "Button", child: "nowhere", action: { event: { name: "ask", context: { text: "x" } } } }), /holds “nowhere”, which is not there/],
    [add({ component: "Text", text: { "@call": "fetchUrl", args: {} } }), /fetchUrl/],
    [add({ component: "Text", text: { "@path": "/results/r9/total" } }), /draws r9, which the record does not hold/],
    [add({ component: "Text", text: { "@path": "/results/r2/total" } }), /draws r2, which the record does not hold/],
    [add({ component: "Text", text: { "@path": "/layers/rows/0/title" } }), /layers is missing/],
    [changed((copy) => { drawn(copy).push(drawn(copy)[0]!); }), /more than once/],
    [changed(({ conversation }) => { conversation.results.results[0]!.rows = [{ objectId: { a: 1 } }]; }), /rows\[0\]\.objectId is not a value/],
    [changed(({ conversation }) => { conversation.results.next = 3; }), /next is 3, which r4 is not before/],
    [changed(({ conversation }) => { conversation.results.lapsed = []; }), /names r2, which its conversation neither holds/],
    [changed(({ conversation }) => { conversation.results.these = [{ ...conversation.results.these[0]!, id: "r8" }]; }), /names r8/],
    [changed(({ panels }) => { panels[0]!.results = []; }), /results has 0 ids for 1 data/],
    [changed(({ panels }) => { panels[0]!.from = "turn-9"; }), /placed by turn-9, which is no answer/],
    [changed(({ conversation }) => { Object.assign(conversation, { token: TOKEN }); }), /has "token", which is not read/],
  ];
  for (const [value, why] of bad) {
    assert.throws(() => recordOf(value as unknown as WorkspaceContent), ({ message }: Error) => {
      assert.match(message, why);
      assert.doesNotMatch(message, /workspace/i, "its user reads it");
      return true;
    });
  }
});

test("whatever a geocoder leaves empty or adds, a place found can be saved", async () => {
  const wkid = { wkid: 102100 };
  const bare = placeCandidate("the station", { address: " ", attributes: { Match_addr: "", Addr_type: "" }, score: null, location: { x: 1, y: 2, z: 3, m: 4, spatialReference: wkid } });
  assert.deepEqual(bare, { name: "the station", kind: "unknown", score: 0, point: { x: 1, y: 2, spatialReference: wkid } });
  const full = placeCandidate("the station", {
    address: "Union Station", attributes: { Match_addr: "", Addr_type: "POI" }, score: 98, acrossKm: 1.4,
    location: { x: 1, y: 2, spatialReference: wkid }, extent: { xmin: 0, ymin: 1, xmax: 2, ymax: 3, zmin: 0, zmax: 9, spatialReference: wkid },
  });
  assert.deepEqual(full, { name: "Union Station", kind: "POI", score: 98, point: { x: 1, y: 2, spatialReference: wkid }, extent: { xmin: 0, ymin: 1, xmax: 2, ymax: 3, spatialReference: wkid }, acrossKm: 1.4 });
  assert.equal(placeCandidate("nowhere", { location: { x: "NaN", y: "NaN", spatialReference: wkid } }), undefined);
  const one = room([{ calls: "findPlace", args: { text: "the station" } }, { says: "Found." }], undefined, [bare!, full!]);
  await one.runner.ask("find it");
  assert.deepEqual(recordOf(one.saved.content()).state.places.map(({ candidate }) => candidate), [bare, full]);
});

test("the panels are left as their user's hand left them: which it put where they are, in order, docks folded, the tab each group shows and the launcher's panel open; none of it is unsaved, and a panel that does not open is in none of it", async () => {
  const at = [{ side: "left", of: "map", share: 30 }, { tabWith: "a" }, { side: "bottom", of: "map", share: 30 }, { tabWith: "c" }] as const;
  const one = room([
    ...["a", "b", "c", "d"].flatMap((key, index) => [query({ description: key, ...(key === "b" ? { where: "Year = 2016" } : {}) }), place(key, key.toUpperCase(), `r${index + 1}`, {}, at[index])]),
  ]);
  for (const text of ["one", "two", "three", "four"]) await one.runner.ask(text);
  assert.deepEqual(one.runner.getState().entries.filter((entry) => entry.kind === "error"), []);
  const layout = { split: "row", parts: [{ tabs: ["a", "b"], pane: { shown: "a" }, share: 30 }, { map: true, controllers: [{ corner: "top-left", keys: ["c", "d"] }], share: 70 }] } as const;
  one.workspace.arranged(layout, "hand", ["d", "a"]);
  one.saved.kept(one.saved.content());
  one.workspace.drawing.docks.set(dockId(["a", "b"]), true);
  one.workspace.drawing.shown = ["b"];
  one.workspace.show("a");
  one.workspace.openLauncher("d");
  assert.equal(one.saved.getStatus().unsaved, false);
  const record = recordOf(one.saved.content());
  assert.deepEqual(record.hand, { put: ["d", "a"], focused: "a", docks: [{ panels: ["a", "b"], folded: true }], shown: ["b"], launcher: "d" });

  const two = room([{ says: "So it is." }], record);
  await settled(two);
  assert.deepEqual([two.workspace.hand(), two.saved.getStatus().unsaved], [record.hand, false]);
  await two.runner.ask("what did I put?");
  assert.match(two.model.seen[0]!, /Put where they are by the user's hand: "d", "a"\./);

  const three = room([], record);
  const { query: asking } = three.map;
  three.map.query = async (layerId, spec) => { if (spec.where === "Year = 2016") throw new Error("gone"); return await asking(layerId, spec); };
  await settled(three);
  assert.deepEqual(three.saved.getStatus().lost.map(({ id }) => id), ["b"]);
  assert.deepEqual(three.workspace.hand(), { ...record.hand, docks: [{ panels: ["a"], folded: true }], shown: [] });
  assert.doesNotThrow(() => recordOf(three.saved.content()));
});

test("an opening that fails part way is never saved over what it was opened from: what was not reached is not in what the workspace holds, so none of it is given to be kept, with why, and opened again it is whole", async () => {
  const { table } = memoryRecords();
  const store = createWorkspaceStore(table);
  const one = await made();
  const first = await store.save(OWNER, { ...one.saved.content(), map: MAP }, { title: "Station" });
  assert.ok("saved" in first);
  const { id, savedAt } = first.saved;
  const breaks: ((two: ReturnType<typeof room>) => void)[] = [
    // Before any filter or panel.
    ({ map }) => { map.setVisible = () => { throw new Error("the map broke"); }; },
    // The panels made, none set out.
    ({ workspace }) => { workspace.open = () => { throw new Error("the map broke"); }; },
  ];
  for (const breakIt of breaks) {
    const two = room([{ says: "Hello." }], first.saved);
    breakIt(two);
    await settled(two);
    assert.deepEqual(two.saved.getStatus(), { busy: false, unsaved: false, lost: [], failed: "the map broke" });
    assert.match(JSON.stringify(two.runner.getState().entries), /not opened whole: the map broke\. What was saved is unchanged; open it again/);
    // As the page saves: what the workspace holds, under the record's id.
    const save = async () => await store.save(OWNER, { ...two.saved.content(), map: MAP }, { id, savedAt });
    await assert.rejects(save, /was not opened whole \(the map broke\); open it again/);
    await two.runner.ask("hello");
    await assert.rejects(save, /was not opened whole/, "nor after a turn");
    assert.deepEqual(await store.get(OWNER, id), { id, workspace: first.saved });
  }
  const again = room([], first.saved);
  await settled(again);
  assert.deepEqual(again.workspace.getState().panels.map(({ key }) => key), ["typed", "drawn"]);
});

test("a record is its owner's, read strictly and refused with why; one saved or deleted in another tab since is not overwritten or made again unasked, and keeps a name given meanwhile", async () => {
  const { table, held } = memoryRecords();
  let minute = 0, ids = 0;
  const store = createWorkspaceStore(table, { now: () => new Date(Date.UTC(2026, 11, 30, 10, minute += 1)), newId: () => `w${ids += 1}` });
  const one = await made();
  const content = { ...one.saved.content(), map: MAP };
  const first = await store.save(OWNER, content, { title: "Station" });
  assert.ok("saved" in first);
  const { id, savedAt } = first.saved;
  const read = await store.get(OWNER, id);
  assert.ok(read && "workspace" in read);
  assert.deepEqual(read.workspace, first.saved);

  for (const other of [{ ...OWNER, username: "sam" }, { ...OWNER, portal: "https://other.example" }]) {
    assert.deepEqual([await store.list(other), await store.get(other, id)], [[], null]);
  }

  await store.rename(OWNER, id, "By the station");
  const second = await store.save(OWNER, content, { id, savedAt });
  assert.ok("saved" in second);
  assert.equal(second.saved.title, "By the station");
  // This tab last knew the first: another saved since.
  assert.deepEqual(await store.save(OWNER, content, { id, savedAt }), { refused: "newer" });
  assert.ok("saved" in await store.save(OWNER, content, { id, savedAt: "any" }));
  await store.remove(OWNER, id);
  assert.deepEqual(await store.save(OWNER, content, { id, savedAt: "any" }), { refused: "deleted" });
  assert.deepEqual(await store.list(OWNER), []);

  const good = first.saved;
  const [typed, drawn] = good.panels;
  const { state } = good;
  const bad: [unknown, RegExp][] = [
    [null, /not an object/], [{ ...good, version: 1 }, /format version 1/], [{ ...good, token: TOKEN }, /has "token", which is not read/],
    [{ ...good, username: undefined }, /username is missing/], [{ ...good, savedAt: "soon" }, /savedAt is not a time/],
    [{ ...good, panels: [typed, typed] }, /"typed" more than once/], [{ ...good, panels: [typed] }, /layout names "drawn", which is not one of the chat's panels/],
    [{ ...good, panels: [{ ...typed, rows: [] }, drawn] }, /panels\[0\] has "rows"/],
    [{ ...good, panels: [{ ...typed, surface: { ...typed!.surface, ui: typed!.surface.ui.replaceAll("d1", "d2") } }, drawn] }, /names d2, which its data does not make/],
    [{ ...good, panels: [{ ...typed, inputs: { type: { values: [{}] } } }, drawn] }, /inputs\.type\.values\[0\] is not a value/],
    [{ ...good, state: { ...state, places: [] } }, /names the place p1, which it does not hold/],
    [{ ...good, state: { ...state, places: [{ ...state.places[0], candidate: { ...STATION, point: undefined } }] } }, /candidate\.point is missing/],
    [{ ...good, state: { ...state, places: [{ id: "p1", asked: "union station", nameHash: "0".repeat(64) }] } }, /places\[0\] has "nameHash"/],
    [{ ...good, state: { ...state, placeShown: "p7" } }, /names the place p7, which it does not hold/],
    [{ ...good, state: { ...state, marks: [state.marks[0], state.marks[0]] } }, /marks has "crimes 4" more than once/],
    [{ ...good, hand: { ...good.hand, launcher: "elsewhere" } }, /hand\.launcher is "elsewhere", which is no open panel's key/],
    [{ ...good, state: { ...state, filters: [{ ...state.filters[0], condition: { where: "1=1", spatial: { source: { point: STATION.point }, relation: "intersects" } } }] } }, /has "point", which is not read/],
    [{ ...good, id: "elsewhere" }, /another chat's/],
  ];
  for (const [value, why] of bad) {
    held.set(JSON.stringify([OWNER.portal, OWNER.username, "bad"]), value);
    const refused = await store.get(OWNER, "bad");
    assert.ok(refused && "error" in refused, String(why));
    assert.match(refused.error, why);
    assert.doesNotMatch(refused.error, /workspace/i, "its user reads it");
  }
  assert.deepEqual((await store.list(OWNER)).map((entry) => [entry.id, "error" in entry]), [["bad", true]], "listed still, to be deleted");
});

/** What `localStorage` is to the looks; `full` refuses what is written. */
function memoryStorage() {
  const held = new Map<string, string>();
  return {
    held, full: false,
    getItem: (key: string) => held.get(key) ?? null,
    setItem(key: string, value: string) { if (this.full) throw new DOMException("full", "QuotaExceededError"); held.set(key, value); },
    removeItem: (key: string) => void held.delete(key),
  };
}

/** A page keeping `one` in a store, as its page does: what it wrote, and what each write waits for or fails with. */
function keeping(one: ReturnType<typeof room>, records = memoryRecords(), opened?: WorkspaceRecord, storage = memoryStorage()) {
  let second = 0;
  const store = createWorkspaceStore(records.table, { looks: createWorkspaceLooks(storage), now: () => new Date(Date.now() + (second += 1000)) });
  const writes: { readonly as: object; readonly said: number }[] = [];
  const made: string[] = [];
  const gate = { before: async () => {} };
  const autosave = createAutosave<WorkspaceRecord>({
    ...(opened ? { opened } : {}), delay: 20, lookDelay: 5, onLeft: (record, look) => store.left(OWNER, record, look), titleFrom: (question) => question, onMade: ({ id }) => made.push(id),
    async save(content, as) {
      writes.push({ as, said: content.conversation.entries.filter(({ kind }) => kind === "user").length });
      await gate.before();
      return await store.save(OWNER, { ...content, map: MAP }, as);
    },
  });
  autosave.follow(one.saved);
  const phase = () => autosave.getState().phase;
  /** Past the wait after a change by hand, and what it wrote. */
  const quiet = async () => {
    await new Promise((resolve) => setTimeout(resolve, 45));
    await autosave.settle();
  };
  const listed = async () => (await store.list(OWNER)).map((entry) => ("workspace" in entry ? entry.workspace : assert.fail(entry.error)));
  return { autosave, store, storage, records, writes, made, gate, phase, quiet, listed };
}
/** Until a turn just asked is on its way. */
async function answering(one: ReturnType<typeof room>) {
  while (!one.saved.getStatus().busy) await Promise.resolve();
}
const show = (one: ReturnType<typeof room>, visible: boolean) => one.session.act("setLayerVisibility", { layers: ["beats"], visible });

test("a workspace is kept once something was asked, as each turn ends, failed or not, and once its user's hand rests, never while something is asked: in one record, whatever changes or fails as it is first written; what fails is tried again as asked or with the next change alone", async () => {
  const one = room([{ says: "Hello." }, { says: "Again." }, { says: "More." }]);
  const kept = keeping(one);
  await show(one, false);
  await kept.quiet();
  assert.deepEqual([kept.writes, kept.phase(), kept.autosave.loses()], [[], "quiet", undefined], "nothing was asked");

  // The first write fails; nothing is tried until asked, and then what comes as it is written is written after it.
  kept.gate.before = async () => { throw new Error("no room"); };
  const asking = one.runner.ask("hello");
  await answering(one);
  assert.deepEqual([kept.autosave.pending(), kept.autosave.loses()], [false, "answer"]);
  await asking;
  await kept.autosave.settle();
  assert.deepEqual(kept.autosave.getState(), { phase: "failed", reason: "no room", unsent: false });
  await kept.quiet();
  await one.map.setViewpoint({ ...one.map.at, scale: 5000 });
  await kept.quiet();
  assert.deepEqual([kept.writes.length, kept.autosave.loses(), await kept.listed()], [1, "changes", []], "not by the clock, nor as the view moves");
  let release = () => {};
  kept.gate.before = () => new Promise<void>((resolve) => { release = resolve; });
  kept.autosave.retry();
  assert.equal(kept.phase(), "saving");
  await show(one, true);
  kept.autosave.retry();
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.equal(kept.writes.length, 2, "one at a time");
  kept.gate.before = async () => {};
  release();
  await kept.quiet();
  const [first] = await kept.listed();
  assert.deepEqual([kept.writes.length, kept.made, (await kept.listed()).length], [3, [first!.id], 1], "one record, its address taken once");
  assert.deepEqual([first!.title, first!.state.layers, kept.phase(), kept.autosave.loses()], ["hello", [], "saved", undefined]);

  // Failed again, the next change tries it.
  kept.gate.before = async () => { throw new Error("no room"); };
  await show(one, false);
  await kept.quiet();
  assert.equal(kept.phase(), "failed");
  kept.gate.before = async () => {};
  await show(one, true);
  await show(one, false);
  await kept.quiet();
  assert.equal(kept.writes.length, 5, "changes close together are one write");
  // A change, then a turn: nothing is written until it ends, then all of it at once.
  await show(one, true);
  await one.runner.ask("again");
  await kept.autosave.settle();
  assert.deepEqual([kept.writes.length, kept.writes.at(-1)!.said, kept.phase()], [6, 2, "saved"]);
  await kept.quiet();
  assert.equal(kept.writes.length, 6);
  // Failed, the next turn tries it too.
  kept.gate.before = async () => { throw new Error("no room"); };
  await show(one, false);
  await kept.quiet();
  kept.gate.before = async () => {};
  await one.runner.ask("more");
  await kept.autosave.settle();
  assert.deepEqual([kept.phase(), (await kept.listed()).map(({ conversation }) => conversation.entries.length)], ["saved", [6]]);

  // A first turn that fails is something asked all the same.
  const failing = room([]);
  const other = keeping(failing);
  await failing.runner.ask("does it work?");
  await other.autosave.settle();
  assert.match(JSON.stringify(failing.runner.getState().entries), /The turn failed/);
  assert.deepEqual((await other.listed()).map(({ title }) => title), ["does it work?"]);
});

test("a workspace opened is not written until something of it changes: not as its panels are asked again, the page fits its layout or it was not opened whole; what could not be put back is kept as it was", async () => {
  const one = await made();
  const records = memoryRecords();
  const store = createWorkspaceStore(records.table);
  const first = await store.save(OWNER, { ...one.saved.content(), map: MAP }, { title: "Station" });
  assert.ok("saved" in first);
  const before = structuredClone([...records.held]);

  // Its layer refuses the filter it was saved with, so the panel asked inside it does not open either.
  const two = room([], first.saved);
  const { count } = two.map;
  two.map.count = async (layerId, where, spatial) => { if (where === "Year = 2015") throw new Error("no field Year"); return await count(layerId, where, spatial); };
  const kept = keeping(two, records, first.saved);
  assert.equal(kept.phase(), "quiet");
  await settled(two);
  await kept.quiet();
  two.map.moveView({ ...two.map.viewExtent(), xmin: -87.9 });
  await settled(two);
  const { layout } = two.workspace.getState();
  assert.ok(layout && "split" in layout);
  const shares = (share: number) => ({ ...layout, parts: layout.parts.map((part, index) => ({ ...part, share: index === 0 ? share : 100 - share })) });
  two.workspace.arranged(shares(60), "page");
  await kept.quiet();
  assert.deepEqual([kept.phase(), kept.writes, [...records.held]], ["saved", [], before]);
  // Fitted while a change of its user's is being written, it is that same layout still.
  two.workspace.arranged(shares(40), "hand");
  let release = () => {};
  kept.gate.before = () => new Promise<void>((resolve) => { release = resolve; });
  await new Promise((resolve) => setTimeout(resolve, 45));
  two.workspace.arranged(shares(45), "page");
  release();
  await kept.quiet();
  assert.deepEqual([kept.phase(), kept.writes.length], ["saved", 1]);
  const [written] = await kept.listed();
  const kindOf = (record: WorkspaceRecord) => [record.panels.find(({ key }) => key === "typed"), record.state.filters];
  assert.deepEqual([two.saved.getStatus().lost.length, kindOf(written!)], [2, kindOf(first.saved)]);

  // One not opened whole is never written, whatever is done in it.
  const now = structuredClone([...records.held]);
  const [record] = await kept.listed();
  const broken = room([{ says: "Hello." }], record);
  broken.map.setVisible = () => { throw new Error("the map broke"); };
  const never = keeping(broken, records, record);
  await settled(broken);
  await broken.runner.ask("hello");
  never.autosave.retry();
  await never.quiet();
  assert.deepEqual([never.phase(), never.writes, [...records.held]], ["quiet", [], now]);
});

test("a workspace another tab changed or deleted is written no more, and goes on; kept apart it is a record of its own with what is here as that is chosen, once its answer is there, the other as it was; one only renamed elsewhere is no such thing, and keeps that name", async () => {
  const one = room([{ says: "Hello." }, { says: "On." }, { says: "And on." }, { says: "Still." }]);
  const kept = keeping(one);
  await one.runner.ask("hello");
  await kept.autosave.settle();
  const [first] = await kept.listed();
  await kept.store.rename(OWNER, first!.id, "Renamed elsewhere");
  await show(one, false);
  await kept.quiet();
  assert.deepEqual([kept.phase(), kept.autosave.getState().record!.title, (await kept.listed()).map(({ title }) => title)], ["saved", "Renamed elsewhere", ["Renamed elsewhere"]]);

  // Saved by another tab.
  const [mine] = await kept.listed();
  const { state, panels, closed, hand, conversation } = mine!;
  const theirs = await kept.store.save(OWNER, { state, panels, closed, hand, conversation, map: MAP }, { id: mine!.id, savedAt: "any" });
  assert.ok("saved" in theirs);
  await one.runner.ask("go on");
  await kept.autosave.settle();
  const writes = kept.writes.length;
  assert.deepEqual([kept.phase(), kept.autosave.getState().elsewhere, kept.autosave.loses()], ["elsewhere", "newer", "changes"]);
  await one.runner.ask("and on");
  await show(one, true);
  await kept.quiet();
  assert.deepEqual([kept.writes.length, kept.phase()], [writes, "elsewhere"], "used on, and not written");
  assert.deepEqual(await kept.listed(), [theirs.saved]);
  // What is here as it is chosen, not what comes as it is written.
  let release = () => {};
  kept.gate.before = () => new Promise<void>((resolve) => { release = resolve; });
  kept.autosave.separate("Mine (copy)");
  assert.equal(kept.phase(), "saving");
  await show(one, false);
  kept.gate.before = async () => {};
  release();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const copy = (await kept.listed()).find(({ title }) => title === "Mine (copy)")!;
  assert.deepEqual(copy.state.layers, []);
  await kept.quiet();
  assert.deepEqual([kept.made.at(-1), (await kept.listed()).map(({ title }) => title).sort(), kept.phase()], [copy.id, ["Mine (copy)", "Renamed elsewhere"], "saved"]);
  assert.notDeepEqual((await kept.listed()).find(({ id }) => id === copy.id)!.state.layers, [], "goes on in the copy");
  assert.deepEqual((await kept.store.get(OWNER, theirs.saved.id)), { id: theirs.saved.id, workspace: theirs.saved });

  // Deleted by another tab; chosen while it answers, it waits for the answer.
  await kept.store.remove(OWNER, copy.id);
  await show(one, true);
  await kept.quiet();
  assert.equal(kept.autosave.getState().elsewhere, "deleted");
  const asking = one.runner.ask("still there?");
  await answering(one);
  const before = kept.writes.length;
  kept.autosave.separate("Mine (copy)");
  assert.deepEqual([kept.writes.length, kept.phase()], [before, "saving"]);
  await asking;
  await kept.quiet();
  const again = (await kept.listed()).find(({ title }) => title === "Mine (copy)")!;
  assert.deepEqual([kept.writes.length, kept.phase(), again.conversation.entries.length, again.id !== copy.id], [before + 1, "saved", 8, true]);
});

test("how a workspace is left is kept beside its record, which stays as it is, and it is opened so: as it is left, and what came as the record was written with that one; not while it is opened, nor what the page drew, nor with a change in no record; one for an older record, damaged, of a panel gone or with no room for it harms nothing", async () => {
  const one = await made();
  const kept = keeping(one);
  await one.runner.ask("hello");
  await kept.quiet();
  assert.deepEqual(kept.storage.held.size, 0, "it is as its record");
  const [record] = await kept.listed();
  const id = record!.id;
  const before = structuredClone([...kept.records.held]);
  const opened = async () => { const found = await kept.store.get(OWNER, id); assert.ok(found && "workspace" in found); return found.workspace; };
  const at = (scale: number) => ({ ...one.map.at, scale });
  const look = async (scale: number) => { await one.map.setViewpoint(at(scale)); one.map.moveView({ ...one.map.viewExtent() }); };
  const rest = () => new Promise((resolve) => setTimeout(resolve, 15));
  const shows = (page: ReturnType<typeof room>, key: string) => { page.workspace.drawing.shown = [key]; page.workspace.drawnByHand(); };

  // Looked at alone: the record as it was, nothing said, nothing asked as it is left.
  await look(5000);
  assert.deepEqual([kept.phase(), kept.autosave.pending(), kept.autosave.loses()], ["saved", false, undefined]);
  await rest();
  shows(one, "typed");
  kept.autosave.keepLook();
  assert.deepEqual([[...kept.records.held], kept.phase()], [before, "saved"]);
  const left = await opened();
  assert.deepEqual([left.state, left.hand.shown, left.savedAt], [{ ...record!.state, view: at(5000) }, ["typed"], record!.savedAt]);

  // Moved as a change is being written, it is of the record written; a change not written yet keeps it waiting.
  let release = () => {};
  kept.gate.before = () => new Promise<void>((resolve) => { release = resolve; });
  await show(one, true);
  await look(6000);
  kept.autosave.keepLook();
  assert.equal((await opened()).state.view.scale, 5000);
  await new Promise((resolve) => setTimeout(resolve, 45));
  await look(7000);
  shows(one, "drawn");
  await rest();
  kept.gate.before = async () => {};
  release();
  await kept.quiet();
  const [next] = await kept.listed();
  assert.deepEqual([next!.state.view.scale, next!.savedAt > record!.savedAt], [6000, true]);
  const newer = await opened();
  assert.deepEqual([newer.state.view.scale, newer.hand.shown], [7000, ["drawn"]]);
  // A tab still at the older record leaves this one's alone.
  kept.store.left(OWNER, record!, { view: at(1), hand: record!.hand });
  assert.equal((await opened()).state.view.scale, 7000);

  // Opened, and drawn by the page as it can: nothing until its user's hand, or the view, is elsewhere than it was opened.
  const stored = structuredClone([...kept.storage.held]);
  const two = room([{ says: "Hello." }], newer);
  const again = keeping(two, kept.records, newer, kept.storage);
  two.map.moveView({ ...two.map.viewExtent(), xmin: -87.9 });
  again.autosave.keepLook();
  await settled(two);
  assert.equal(two.map.at.scale, 7000);
  two.workspace.drawing.shown = ["typed"];
  two.map.moveView({ ...two.map.viewExtent(), xmin: -87.8 });
  await rest();
  again.autosave.keepLook();
  assert.deepEqual([...again.storage.held], stored);
  await two.map.setViewpoint(at(8000));
  again.autosave.keepLook();
  const viewed = await opened();
  assert.deepEqual([viewed.state.view.scale, viewed.hand.shown], [8000, ["drawn"]], "the view its user moved, not the tab the page showed");

  // Nothing of it is of a record it cannot be: older, damaged, or with a panel closed since, which alone is left out.
  const key = [...kept.storage.held.keys()][0]!;
  const put = (value: unknown) => kept.storage.held.set(key, typeof value === "string" ? value : JSON.stringify(value));
  const { savedAt } = next!;
  for (const bad of ["{", "null", { savedAt: record!.savedAt, look: { view: at(1), hand: next!.hand } }, { savedAt, look: { view: { ...at(1), scale: "near" }, hand: next!.hand } }, { savedAt, look: { view: at(1) } }]) {
    put(bad);
    assert.deepEqual(await opened(), next, JSON.stringify(bad));
  }
  put({ savedAt, look: { view: at(9000), hand: { put: ["gone", "typed"], focused: "gone", docks: [{ panels: ["gone", "drawn"], folded: true }], shown: ["gone"], launcher: "gone" } } });
  assert.deepEqual([(await opened()).state.view.scale, (await opened()).hand], [9000, { put: ["typed"], docks: [{ panels: ["drawn"], folded: true }], shown: [] }]);

  // No room for it: said to no one, and what is asked is saved all the same.
  again.storage.full = true;
  await two.map.setViewpoint(at(10_000));
  again.autosave.keepLook();
  assert.equal(again.phase(), "saved");
  await two.runner.ask("hello");
  await two.map.setViewpoint(at(11_000));
  await again.quiet();
  assert.deepEqual([again.phase(), again.writes.length], ["saved", 1]);
  again.storage.full = false;
  await again.store.remove(OWNER, id);
  assert.equal(again.storage.held.size, 0, "gone with its record");
});

test("how a workspace is left is kept of none it cannot be: nothing asked in it, not opened whole, or changed in another tab since", async () => {
  const one = room([{ says: "Hello." }, { says: "On." }]);
  const kept = keeping(one);
  const look = async (page: ReturnType<typeof room>, of: ReturnType<typeof keeping>, scale: number) => {
    await page.map.setViewpoint({ ...page.map.at, scale });
    of.autosave.keepLook();
  };
  await look(one, kept, 5000);
  assert.equal(kept.storage.held.size, 0, "nothing was asked");
  await one.runner.ask("hello");
  await kept.autosave.settle();
  const [record] = await kept.listed();
  const broken = room([], { ...record!, state: { ...record!.state, layers: [{ layerId: "beats", title: "Beats", visible: false }] } });
  broken.map.setVisible = () => { throw new Error("the map broke"); };
  const never = keeping(broken, kept.records, record, kept.storage);
  await settled(broken);
  assert.ok(broken.saved.getStatus().failed);
  await look(broken, never, 6000);
  assert.equal(kept.storage.held.size, 0);
  const { state, panels, closed, hand, conversation } = record!;
  await kept.store.save(OWNER, { state, panels, closed, hand, conversation, map: MAP }, { id: record!.id, savedAt: "any" });
  await show(one, false);
  await kept.quiet();
  assert.equal(kept.phase(), "elsewhere");
  await look(one, kept, 7000);
  assert.equal(kept.storage.held.size, 0);
});

/** Until what a draft asks of the map and the model has come. */
const drafted = () => new Promise((resolve) => setTimeout(resolve, 40));
const APP = { title: "Station", named: false, map: MAP };

test("saved as an app, a panel is held to what a saved surface is: a fixed day is saved only once its author keeps it, a place found never, features by id never; what is left out leaves a valid layout; the app opens with no filter, holding nothing shown, set or asked, and the workspace is as it was", async () => {
  const one = room([
    { calls: "findPlace", args: { text: "union station" } },
    query({ description: "Dated", where: "Date >= DATE '2015-01-01'" }), place("dated", "Dated", "r1", {}, { side: "left", of: "map", share: 30 }),
    query({ description: "Near", spatial: { place: "p1", distance: 2, units: "kilometers" }, where: "Date >= DATE '2015-01-01'" }), place("near", "Near", "r2", {}, { side: "bottom", of: "dated", share: 50 }),
    query({ description: "By id", where: "FID IN (4, 9)" }), place("ids", "By id", "r3", {}, { tabWith: "near" }),
    query({ description: "Typed", inputs: { type: { field: "Primary_Ty", operator: "contains" } } }),
    place("typed", "Typed", "r4", { type: 'AttributeInput(name="type", none="Any")', go: 'Run("Ask")' }, { side: "right", of: "map", share: 30 }),
  ]);
  for (const text of ["one", "two", "three", "four"]) await one.runner.ask(text);
  assert.deepEqual(one.runner.getState().entries.filter((entry) => entry.kind === "error"), []);
  const typed = one.panel("typed").view as HeadlessSurface;
  await typed.choose("type", "SET-BY-ITS-USER");
  await typed.pressRun("go");
  const action = typed.actions.at(-1)!;
  await one.runner.click(action.name, action.context, action.surfaceId);
  await settled(one);
  const before = [one.saved.content(), one.saved.getStatus()];

  const draft = one.saved.draftApp(APP);
  await drafted();
  const panel = (key: string) => draft.getState().panels.find((each) => each.key === key)!;
  assert.deepEqual(draft.getState().panels.map(({ key, open }) => [key, open]).sort(), [["dated", true], ["ids", true], ["near", true], ["typed", false]]);
  assert.match(panel("dated").dates.join(), /^"Dated" compares a date to a fixed day \(Date >= DATE '2015-01-01'\), which grows stale\.$/, "what it is, not what a model is told to do");
  assert.deepEqual(panel("dated").problems, []);
  assert.deepEqual(panel("dated").conditions, ["“ChicagoCr”: Date is on or after 2015-01-01"]);
  assert.match(panel("near").problems.join(), /near a place found/);
  assert.match(panel("ids").problems.join(), /object ids/);
  assert.deepEqual(panel("typed").conditions, ["“ChicagoCr”: every feature"], "what its user set is no condition of it");
  assert.match(panel("typed").notes.join(), /is not saved/);
  assert.throws(() => draft.definition(), /Still to settle: “Dated”, “Near”, “By id”/);
  // Keeping the days lets nothing else through.
  for (const key of ["dated", "near", "ids"]) draft.keepDates(key, true);
  assert.deepEqual([panel("dated").open, panel("near").open, panel("ids").open], [false, true, true]);
  draft.leaveOut("near", true);
  draft.leaveOut("ids", true);
  const app = draft.definition();
  assert.deepEqual(parseDefinition(JSON.parse(JSON.stringify(app))), app);
  assert.deepEqual([app.title, app.intent, app.starters], ["Station", DEFAULT_INTENT, undefined], "no texts came: each has its default");
  assert.deepEqual(app.surfaces!.map(({ key, purpose }) => [key, purpose]).sort(), [["dated", "Dated"], ["typed", "Typed"]]);
  assert.deepEqual(layoutKeys(app.layout).sort(), ["dated", "typed"]);
  const text = JSON.stringify(app);
  for (const absent of ["SECRET-ROW", "SET-BY-ITS-USER", TOKEN, STATION.name, "union station", "p1", "r1"]) assert.ok(!text.includes(absent), absent);
  draft.keepDates("dated", false);
  assert.throws(() => draft.definition(), /Still to settle: “Dated”/);
  draft.leaveOut("dated", true);
  draft.leaveOut("typed", true);
  assert.match(draft.getState().blocked!, /Every panel is left out/);
  assert.deepEqual([one.saved.content(), one.saved.getStatus()], before);
});

test("a map filter is written into the panels asked inside it, each then asking exactly what it did, and checked again with it: a fixed day it brings waits for its author, features by id and a place found leave only the panel without it, for them to confirm; where a panel to be saved sets that filter, it is without it, until its author says otherwise", async () => {
  /** A panel asked inside `filter`, and one ignoring it; `more`: another panel. */
  const inside = async (filter: object, more: readonly ScriptStep[] = []) => {
    const one = room([
      { calls: "findPlace", args: { text: "union station" } }, { calls: "setLayerFilter", args: { layer: "crimes", description: "Filtered", ...filter } },
      query({ description: "Arrests", where: "Arrest = 'true'" }), place("arrests", "Arrests", "r1"), ...more,
    ]);
    one.map.counts["Beat = 3"] = 1;
    one.map.rows = [[{ FID: 4, Primary_Ty: "THEFT", count: 1 }]];
    await one.runner.ask("one");
    if (more.length > 0) await one.runner.ask("two");
    assert.deepEqual(one.runner.getState().entries.filter((entry) => entry.kind === "error"), []);
    const draft = one.saved.draftApp(APP);
    const asked = askedOf(one.map).length;
    await drafted();
    const panel = (key = "arrests") => draft.getState().panels.find((each) => each.key === key)!;
    return { ...one, draft, panel, first: askedOf(one.map)[0]!, again: askedOf(one.map).slice(asked) };
  };

  const near = { layer: "beats", where: "Beat = 3", distance: 1, units: "kilometers" };
  const kept = await inside({ where: "Year = 2015 OR Year = 2016", spatial: near });
  assert.deepEqual([kept.panel().filter!.choice, kept.panel().filter!.asked, kept.panel().open], ["keep", undefined, false]);
  assert.deepEqual(kept.again, [kept.first], "asked again with it written in, on a map with none, it is the same question");
  assert.match(kept.panel().conditions.join(), /Year is 2015 or Year is 2016.* and Arrest is “true”/);
  const [surface] = kept.draft.definition().surfaces!;
  assert.deepEqual([surface!.data[0]!.query["where"], surface!.data[0]!.query["spatial"]], ["(Year = 2015 OR Year = 2016) AND (Arrest = 'true')", { ...near, relation: "intersects" }]);
  kept.draft.setFilter("arrests", "without");
  assert.equal(kept.draft.definition().surfaces![0]!.data[0]!.query["where"], "Arrest = 'true'");

  // The data changed since: said, and saved all the same.
  const changed = await inside({ where: "Year = 2015" });
  changed.map.rows = [[{ FID: 5, Primary_Ty: "OTHER" }]];
  const later = changed.saved.draftApp(APP);
  assert.match(later.getState().blocked!, /Still to settle: “Arrests”/, "while it is being asked");
  await drafted();
  assert.deepEqual([later.getState().panels[0]!.filter!.asked, later.getState().blocked], ["differs", undefined]);

  // The filter is checked with the panel: its day is the author's to keep, or to leave with the filter.
  const dated = await inside({ where: "Date >= DATE '2015-01-01'" });
  assert.deepEqual([dated.panel().open, dated.panel().dates.length], [true, 1]);
  dated.draft.setFilter("arrests", "without");
  assert.deepEqual([dated.panel().open, dated.panel().dates.length], [false, 0]);
  dated.draft.setFilter("arrests", "keep");
  dated.draft.keepDates("arrests", true);
  assert.match(JSON.stringify(dated.draft.definition().surfaces), /DATE '2015-01-01'/);

  for (const [filter, why] of [
    [{ where: "FID IN (4, 9)" }, /object ids/],
    [{ spatial: { place: "p1", distance: 2, units: "kilometers" } }, /a place looked up in this chat/],
    [{ spatial: { view: true } }, /map's view when it was set/],
  ] as const satisfies readonly (readonly [object, RegExp])[]) {
    const { draft, panel } = await inside(filter);
    assert.match(panel().filter!.cannotKeep!, why);
    assert.deepEqual([panel().filter!.choice, panel().open, panel().problems], [undefined, true, []], "without it only as its author says");
    draft.setFilter("arrests", "without");
    assert.equal(draft.definition().surfaces![0]!.data[0]!.query["where"], "Arrest = 'true'");
  }

  // A control that sets the layer's filter is in the app: as long as it is, and its author has not said, the filter is its user's.
  const types: ScriptStep = { calls: "queryFeatures", args: { layer: "crimes", description: "Types", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], ignoreFilter: true } };
  const control = await inside({ where: "Primary_Ty = 'THEFT'" }, [types, { calls: "send_ui", args: { ui: 'root = Filter(options=$/results/r2/rows, key="Primary_Ty", all="All")', place: { key: "types", title: "Types" } } }]);
  assert.deepEqual([control.panel().filter!.choice, control.panel().filter!.setBy], ["without", "Types"]);
  control.draft.leaveOut("types", true);
  assert.deepEqual([control.panel().filter!.choice, control.panel().filter!.setBy], ["keep", undefined]);
  control.draft.leaveOut("types", false);
  assert.equal(control.panel().filter!.choice, "without");
  control.draft.setFilter("arrests", "keep");
  control.draft.leaveOut("types", true);
  control.draft.leaveOut("types", false);
  assert.equal(control.panel().filter!.choice, "keep", "what its author said stays");
});

test("an app's texts are one request, told how its panels are made and never what they show; a panel inside a filter has a purpose for each choice; what its author wrote is never replaced, one no saved surface may have is its title, and one they write so is theirs to change", async () => {
  const one = room([
    { calls: "setLayerFilter", args: { layer: "crimes", where: "Year = 2015", description: "2015" } }, query({ description: "Cases" }), place("cases", "Cases", "r1"),
    query({ description: "Others", ignoreFilter: true }), place("others", "Others", "r2"),
  ]);
  await one.runner.ask("SECRET-QUESTION");
  await one.runner.ask("two");
  const model = new ScriptedModel([{ calls: WRITE_TEXTS, args: {
    panels: [{ key: "cases", purpose: "Lists cases.", withFixed: "Lists the cases of 2015." }, { key: "others", purpose: "Lists the 59 cases." }],
    title: " Cases by type ", intent: "Help with cases.", starters: ["Which types are there?", "Where are they?", " ", "What is new?", "One too many?"],
  } }]);
  let send = () => {};
  const sent = new Promise<void>((resolve) => { send = resolve; });
  writeTexts = async (panels, layers, signal) => { await sent; return await writeAppTexts(panels, layers, { model }, signal); };
  try {
    const draft = one.saved.draftApp(APP);
    draft.setIntent("My own.");
    await drafted();
    const purposes = () => draft.getState().panels.map(({ purpose }) => purpose);
    assert.deepEqual([draft.getState().texts, draft.getState().blocked, purposes()], ["writing", undefined, ["Cases", "Others"]], "it may be saved meanwhile");
    assert.deepEqual([draft.getState().title, draft.getState().titled, draft.definition().title], ["Station", "map", "Station"]);
    send();
    await drafted();
    assert.equal(draft.getState().texts, "written");
    assert.deepEqual([draft.getState().title, draft.getState().titled, draft.definition().title], ["Cases by type", "written", "Cases by type"]);
    assert.deepEqual(purposes(), ["Lists the cases of 2015.", "Others"], "a number no query asks is not saved");
    assert.deepEqual([draft.getState().intent, draft.getState().starters], ["My own.", ["Which types are there?", "Where are they?", "What is new?"]]);
    draft.setFilter("cases", "without");
    assert.equal(purposes()[0], "Lists cases.");
    draft.setPurpose("cases", "Mine, of 59.");
    assert.match(draft.getState().panels[0]!.purposeProblem!, /states? 59/);
    draft.setPurpose("cases", "Mine.");
    draft.setFilter("cases", "keep");
    assert.equal(purposes()[0], "Mine.");
    draft.setStarter(1, "");
    assert.deepEqual(draft.definition().starters, ["Which types are there?", "What is new?"]);
    assert.equal(model.calls, 1);
    assert.match(model.seen[0]!, /"title":"Cases","alsoFixed":"Year is 2015"/);
    for (const absent of ["SECRET-ROW", "SECRET-QUESTION", "Arrest"]) assert.ok(!model.seen[0]!.includes(absent), absent);
  } finally {
    writeTexts = NO_TEXTS;
  }
});

test("an app's title is its author's, a box they emptied too, else the chat's name, else the one written, which says no condition or number, else the map's; one that comes late, or never, changes nothing they wrote and holds nothing up", async () => {
  const one = room([query({ description: "Thefts", where: "Year = 2015 AND Primary_Ty = 'THEFT'" }), place("cases", "Cases", "r1")]);
  await one.runner.ask("one");
  const texts = (title?: string): AppTexts => ({ purposes: new Map(), starters: [], ...(title !== undefined ? { title } : {}) });
  const titleOf = async (written: AppTexts | "failed" | "pending", named = false, by: (draft: AppDraft) => void = () => {}) => {
    let send = () => {};
    const sent = new Promise<void>((resolve) => { send = resolve; });
    writeTexts = async () => { await sent; if (written === "failed") throw new Error("down"); return written as AppTexts; };
    const draft = one.saved.draftApp({ ...APP, named });
    by(draft);
    if (written !== "pending") send();
    await drafted();
    const { title, titled, blocked } = draft.getState();
    draft.dispose();
    return [title, titled, blocked];
  };
  try {
    assert.deepEqual(await titleOf(texts("Cases in the city")), ["Cases in the city", "written", undefined]);
    assert.deepEqual(await titleOf(texts("Cases in the city"), true), ["Station", "author", undefined], "the chat's name");
    assert.deepEqual(await titleOf(texts("Cases in the city"), false, (draft) => draft.setTitle("Mine")), ["Mine", "author", undefined]);
    assert.deepEqual(await titleOf(texts("Cases in the city"), true, (draft) => draft.setTitle("")), ["", "author", "Give the app a title."], "emptied is changed");
    for (const said of ["Theft cases", "Cases of 2015", "The 59 cases", undefined]) assert.deepEqual(await titleOf(texts(said)), ["Station", "map", undefined], said);
    for (const none of ["failed", "pending"] as const) assert.deepEqual(await titleOf(none), ["Station", "map", undefined], none);
  } finally {
    writeTexts = NO_TEXTS;
  }
});

test("a draft goes on where its panels are as they were, laid out and named as the workspace is now; where one changed, another takes over what its author wrote of the app and nothing set of a panel, and says so", async () => {
  const one = room([query({ description: "Cases" }), place("cases", "Cases", "r1"), query({ description: "Others" }), place("others", "Others", "r2")]);
  await one.runner.ask("one");
  writeTexts = async () => ({ purposes: new Map(), title: "Written", intent: "Written.", starters: ["a?", "b?", "c?"] });
  try {
    const first = one.saved.draftApp(APP);
    // Begun before those written come, the author's own stay first.
    first.addStarter();
    first.setStarter(0, "Mine?");
    assert.deepEqual(first.getState().waiting, { title: true, intent: true, starters: true });
    await drafted();
    assert.deepEqual([first.getState().starters, first.getState().waiting], [["Mine?", "a?", "b?"], { title: false, intent: false, starters: false }]);
    first.removeStarter(1);
    first.setPurpose("cases", "Mine.");
    assert.equal(one.saved.draftApp({ ...APP, title: "Named", named: true }, first), first);
    assert.deepEqual([first.getState().title, first.getState().panels[0]!.purpose, first.getState().renewed], ["Named", "Mine.", false]);
    first.setIntent("My own.");
    await one.runner.ask("two");
    const next = one.saved.draftApp(APP, first);
    assert.notEqual(next, first);
    await drafted();
    const { title, intent, starters, renewed, touched, panels } = next.getState();
    assert.deepEqual([title, intent, starters, renewed, touched], ["Written", "My own.", ["Mine?", "b?"], true, true]);
    assert.deepEqual(panels.map(({ key, purpose }) => [key, purpose]), [["cases", "Cases"], ["others", "Others"]]);
    for (let n = 0; n < 9; n += 1) next.addStarter();
    assert.equal(next.getState().starters.length, 5);
    assert.deepEqual(next.definition().starters, ["Mine?", "b?"], "a blank one is not saved");
    for (const draft of [first, next]) draft.dispose();
  } finally {
    writeTexts = NO_TEXTS;
  }
});

/** The surface agent's call for a changed panel. */
const changed = (key: string, title: string, data: readonly object[], ui: string, more: object = {}): ScriptStep => ({
  calls: "send_ui", args: { say: "Changed.", key, title, purpose: `${title}.`, data: data.map((each) => ({ query: { layer: "crimes", outFields: ["Primary_Ty"], select: "none", zoom: false, ...each } })), ui, ...more },
});
const LISTED = 'row = Text($Primary_Ty)\nall = Button(Text("All"), action=Event("zoomTo", {result: "d1"}))\n';
const listed = (...controls: readonly string[]) => `${LISTED}root = Column([${[...controls, "all", "List(_template($/results/d1/rows, row))"].join(", ")}])`;

/** A draft of a workspace of `panels`, inside `filter` where there is one, and `script` for what changes them. */
async function drafting(panels: readonly (readonly [key: string, title: string, args: object, controls?: Readonly<Record<string, string>>])[], script: readonly ScriptStep[], before: readonly ScriptStep[] = []) {
  const one = room([...before, ...panels.flatMap(([key, title, args, controls], index) => [query({ description: title, ...args }), place(key, title, `r${index + 1}`, controls)])]);
  for (const [key] of panels) await one.runner.ask(key);
  assert.deepEqual(one.runner.getState().entries.filter((entry) => entry.kind === "error"), []);
  changing = new ScriptedModel(script);
  answered = Promise.resolve();
  const draft = one.saved.draftApp(APP);
  await drafted();
  const panel = (key: string) => draft.getState().panels.find((each) => each.key === key)!;
  const condition = (key: string, words: RegExp) => panel(key).choices.find((each) => words.test(each.words))!.id;
  const savedOf = (key: string) => draft.definition().surfaces!.find((surface) => surface.key === key)!;
  return { ...one, draft, panel, condition, savedOf };
}

test("a panel near a place found is fixed for the app alone: the Host writes the shape its users draw, as far from it, and a query the model changes is refused; shown first, on a map with no filter, nothing of it reaching the map; used it is saved, and undone or discarded the panel is as it was", async () => {
  const near = { where: "Year = 2015", spatial: { place: "p1", distance: 2, units: "kilometers" } };
  const area = (distance: number) => ({ description: "Cases within the shape drawn", where: "Year = 2015", inputs: { area: { spatial: { drawn: true, distance, units: "kilometers" } } } });
  const ui = listed('Draw(name="area", tools=["point"], none="Draw a point")');
  const one = await drafting([["near", "Near", near]], [changed("near", "Cases near a point", [area(5)], ui), changed("near", "Cases near a point", [area(2)], ui.replace(', tools=["point"]', "")), changed("other", "Cases near a point", [area(2)], ui, { watch: [] })],
    [{ calls: "findPlace", args: { text: "union station" } }]);
  const before = [one.saved.content(), one.saved.getStatus()];
  const was = one.panel("near");
  assert.match(was.fixes!.join(), /draw the place on the map themselves, asked within the same distance.*shows everything, so its numbers will be different/, "said before it is asked for");
  assert.deepEqual([was.canChange, was.open], [true, true]);
  const calls = one.map.calls.length;
  await one.draft.change("near");
  assert.equal(changing.calls, 3);
  assert.match(changing.seen[1]!, /d1 is not as it was given: only its description may be reworded/);
  assert.match(changing.seen[2]!, /Draw\(name="area"\) offers no point/);
  for (const absent of ["SECRET-ROW", TOKEN, "one more"]) assert.ok(!changing.seen[0]!.includes(absent), absent);
  const made = one.panel("near").changed!;
  assert.deepEqual([made.title.now, one.panel("near").open, one.panel("near").title], ["Cases near a point", true, "Near"], "shown, and not used");
  assert.throws(() => one.draft.definition(), /Still to settle/);
  const shown = previews.at(-1)!;
  assert.ok(shown.surface.nodes().some((node) => node["text"] === "SECRET-ROW"), "with the map's data");
  await shown.surface.click("all");
  shown.act();
  await drafted();
  assert.deepEqual(one.map.calls.slice(calls).map(({ method }) => method).filter((method) => ["goTo", "select", "setFilter", "setMarks", "setShown", "draw", "showPlace", "openPopup"].includes(method)), []);
  assert.deepEqual([one.saved.content(), one.saved.getStatus()], before);

  one.draft.useChange("near");
  assert.deepEqual([one.panel("near").open, one.panel("near").title, one.panel("near").problems], [false, "Cases near a point", []]);
  const saved = one.savedOf("near");
  assert.deepEqual([saved.key, saved.data[0]!.query["inputs"], saved.data[0]!.query["spatial"]], ["near", area(2).inputs, undefined]);
  assert.ok(!JSON.stringify(one.draft.definition()).includes("SECRET-ROW"));
  one.draft.dropChange("near");
  const { problems, title, changed: gone, used, choices } = one.panel("near");
  assert.deepEqual([problems, title, gone, used, choices], [was.problems, was.title, undefined, undefined, was.choices]);

  // Failed to the end, it says why, and may be tried again.
  await one.draft.change("near");
  assert.match(one.panel("near").failed!, /nothing|answer/);
  assert.deepEqual([one.panel("near").problems, one.panel("near").canChange], [was.problems, true]);
  assert.deepEqual([one.saved.content(), one.saved.getStatus()], before);
  one.draft.dispose();
});

test("a condition made an input starts at what it was, asks the same numbers and is asked again in its preview with no model; words still saying it are told the model once, then its author, who may use it and name it; one taken out may leave its number in the title, said; an author's own purpose stays", async () => {
  const where = "Date >= DATE '2015-01-01' AND Date < DATE '2016-01-01' AND Arrest = 'true'";
  const picked = { description: "Cases in the days picked", where: "Arrest = 'true'", inputs: { date: { field: "Date", operator: "isBetween", initial: ["2015-01-01", "2015-12-31"] } } };
  const ui = listed('AttributeInput(name="date", none="Any day")');
  const one = await drafting([["cases", "Cases in 2015", { where }], ["years", "2015 cases", { where: "Year = 2015" }]], [
    changed("cases", "Cases in 2015", [picked], ui), { says: "It is the first it shows." }, changed("years", "2015 cases", [{ description: "Cases" }], listed()), { says: "Kept." },
  ]);
  assert.deepEqual(one.panel("cases").choices.map(({ words, takes, choice }) => [words, takes.join(), choice]), [
    ["“ChicagoCr”: Date is on or after 2015-01-01 and Date is before 2016-01-01", "input,remove", "fixed"], ["“ChicagoCr”: Arrest is “true”", "input,remove", "fixed"],
  ]);
  assert.deepEqual([one.panel("cases").canChange, one.panel("cases").fixes, one.panel("years").open], [false, undefined, false], "a day of its own is kept, given or taken out, never fixed");
  one.draft.setPurpose("cases", "Mine.");
  one.draft.setCondition("cases", one.condition("cases", /Date/), "input");
  const asked = askedOf(one.map).length;
  await one.draft.change("cases");
  assert.match(changing.seen[1]!, /Its title still says “2015”, which is no longer fixed/);
  const { look, title, purpose } = one.panel("cases").changed!;
  assert.match(look.join(" "), /Its title still says “2015”.*What it answers is as you wrote it/);
  assert.deepEqual([title.now, purpose.now], ["Cases in 2015", "Mine."]);
  const dated = askedOf(one.map).slice(asked).map((each) => each.where).filter((each) => /Date (?:>=|<)/.test(each));
  assert.deepEqual([...new Set(dated)], ["(Arrest = 'true') AND (Date >= TIMESTAMP '2015-01-01 00:00:00' AND Date < TIMESTAMP '2016-01-01 00:00:00')"], "the same days, made, tried and shown");
  one.draft.useChange("cases");
  assert.deepEqual([one.panel("cases").open, one.panel("cases").dates], [false, []], "the day it starts at is its author's choice");
  one.draft.setPanelTitle("cases", "Cases, 59 of them");
  assert.match(one.panel("cases").used!.title.problem!, /state 59/);
  assert.throws(() => one.draft.definition(), /Still to settle/);
  one.draft.setPanelTitle("cases", "Cases by day");
  assert.deepEqual(one.panel("cases").used!.look.filter((line) => /title/.test(line)), []);
  assert.deepEqual([one.savedOf("cases").title, one.savedOf("cases").purpose, one.savedOf("cases").data[0]!.query["inputs"]], ["Cases by day", "Mine.", picked.inputs]);

  one.draft.setCondition("years", one.condition("years", /Year/), "remove");
  assert.throws(() => one.draft.definition(), /Still to settle: “2015 cases”/, "chosen, and not made yet");
  await one.draft.change("years");
  assert.match(one.panel("years").changed!.look.join(), /Its title still says “2015”/);
  one.draft.useChange("years");
  assert.deepEqual([one.savedOf("years").title, one.savedOf("years").data[0]!.query["where"]], ["2015 cases", undefined]);

  const calls = changing.calls, preview = previews.at(-2)!;
  await preview.surface.choose(preview.surface.nodes().find((node) => node["type"] === "AttributeInput")!["componentId"] as string, ["2016-01-01", "2016-01-31"]);
  await preview.surface.pressRun(preview.surface.nodes().find((node) => node["type"] === "AttributeInput")!["componentId"] as string);
  preview.act();
  await drafted();
  assert.match(askedOf(one.map).at(-1)!.where, /Date < TIMESTAMP '2016-02-01 00:00:00'/);
  assert.equal(changing.calls, calls);
  one.draft.dispose();
});

test("what its author writes of a change goes with it: discarded or undone, the purpose is what it was before the change was first asked for, theirs or the model's, and the next is shown under its own title; made again for a reading, what they wrote stays", async () => {
  const where = "Arrest = 'true'";
  const both = "Primary_Ty IN ('THEFT', 'MOTOR VEHICLE THEFT')";
  const made = (title: string) => changed("cases", title, [{ description: "Cases" }], listed());
  const thefts = (title: string, asked = "Primary_Ty = 'THEFT'") => changed("ids", title, [{ description: "Thefts", where: asked }], listed());
  const one = await drafting([["cases", "Arrests", { where }], ["ids", "Picked", { where: "FID IN (4, 9)" }]], [
    made("All cases"), made("Every case"), made("Cases"), thefts("Thefts"), thefts("All thefts", both), thefts("Thefts again"),
  ]);
  const { draft, panel } = one;
  const words = (key: string) => { const { changed: shown, used, purpose } = panel(key); const { title, purpose: now } = (shown ?? used)!; return [title.now, shown ? now.now : purpose]; };
  const write = (key: string) => { draft.setPurpose(key, "Of the change."); draft.setPanelTitle(key, "My title"); };
  const make = async () => { draft.setCondition("cases", one.condition("cases", /Arrest/), "remove"); await draft.change("cases"); };
  const given = panel("cases").purpose;

  await make();
  write("cases");
  assert.deepEqual(words("cases"), ["My title", "Of the change."]);
  draft.dropChange("cases");
  assert.deepEqual([panel("cases").title, panel("cases").purpose], ["Arrests", given], "never written, it is the one given again");

  draft.setPurpose("cases", "Mine.");
  await make();
  assert.deepEqual(words("cases"), ["Every case", "Mine."], "the new one's title");
  write("cases");
  draft.dropChange("cases");
  assert.deepEqual([panel("cases").title, panel("cases").purpose], ["Arrests", "Mine."], "what they wrote before it stays");

  await make();
  draft.useChange("cases");
  write("cases");
  assert.deepEqual(words("cases"), ["My title", "Of the change."]);
  draft.dropChange("cases");
  assert.deepEqual([panel("cases").title, panel("cases").purpose], ["Arrests", "Mine."]);

  // Made again for a reading, it is one change still; stopped then, it goes whole.
  one.map.values["Primary_Ty"] = [{ Primary_Ty: "THEFT", count: 5 }, { Primary_Ty: "MOTOR VEHICLE THEFT", count: 3 }];
  one.map.rows = [[{ FID: 4, Primary_Ty: "MOTOR VEHICLE THEFT", count: 3 }]];
  const before = panel("ids").purpose;
  await draft.change("ids");
  write("ids");
  const all = () => panel("ids").changed!.questions[0]!.options.length - 1;
  await draft.answerReading("ids", 0, all());
  assert.deepEqual([words("ids"), panel("ids").changed!.questions], [["My title", "Of the change."], []]);
  draft.dropChange("ids");
  assert.deepEqual([panel("ids").title, panel("ids").purpose], ["Picked", before]);
  await draft.change("ids");
  assert.deepEqual(words("ids"), ["Thefts again", "Thefts again."]);
  write("ids");
  let send = () => {};
  answered = new Promise((resolve) => { send = resolve; });
  const running = draft.answerReading("ids", 0, all());
  draft.cancelChange("ids");
  send();
  await running;
  assert.deepEqual([panel("ids").changed, panel("ids").title, panel("ids").purpose], [undefined, "Picked", before]);
  answered = Promise.resolve();
  draft.dispose();
});

test("features by id become what the surface agent asks instead, whose reading its author is asked before it is used; what comes back after it is cancelled, left out or closed is let go; while it is made its conditions and filter stay", async () => {
  const thefts = { description: "Thefts", where: "Primary_Ty = 'THEFT'" };
  const one = await drafting([["ids", "Picked", { where: "FID IN (4, 9)" }]], [
    changed("ids", "Thefts", [thefts], listed()), changed("ids", "All thefts", [{ ...thefts, where: "Primary_Ty IN ('THEFT', 'MOTOR VEHICLE THEFT')" }], listed()),
    ...Array.from({ length: 3 }, () => changed("ids", "Thefts", [thefts], listed())),
  ]);
  one.map.values["Primary_Ty"] = [{ Primary_Ty: "THEFT", count: 5 }, { Primary_Ty: "MOTOR VEHICLE THEFT", count: 3 }];
  one.map.rows = [[{ FID: 4, Primary_Ty: "MOTOR VEHICLE THEFT", count: 3 }]];
  await one.draft.change("ids");
  const [question] = one.panel("ids").changed!.questions;
  assert.match(question!.words, /by “THEFT”/);
  one.draft.useChange("ids");
  assert.equal(one.panel("ids").used, undefined, "not before it is answered");
  await one.draft.answerReading("ids", 0, question!.options.length - 1);
  assert.match(changing.seen.at(-1)!, /“THEFT” and “MOTOR VEHICLE THEFT”: all of these/);
  assert.deepEqual([one.panel("ids").changed!.title.now, one.panel("ids").changed!.questions], ["All thefts", []]);
  one.draft.dropChange("ids");

  for (const stop of [() => one.draft.cancelChange("ids"), () => { one.draft.leaveOut("ids", true); one.draft.leaveOut("ids", false); }, () => one.draft.dispose()]) {
    let send = () => {};
    answered = new Promise((resolve) => { send = resolve; });
    const running = one.draft.change("ids");
    assert.equal(one.panel("ids").changing, true);
    one.draft.setCondition("ids", one.panel("ids").choices[0]!.id, "remove");
    one.draft.keepDates("ids", true);
    assert.deepEqual([one.panel("ids").choices[0]!.choice, one.panel("ids").datesKept], ["fixed", false]);
    const shown = previews.length;
    stop();
    send();
    await running;
    assert.deepEqual([one.panel("ids").changed, previews.length], [undefined, shown]);
  }
  answered = Promise.resolve();
});

test("a panel changed keeps the filter choice it was changed from, whatever other panels do; one whose change sets the layer's filter no more leaves the others to be judged again, and undone, once more", async () => {
  const types: ScriptStep = { calls: "queryFeatures", args: { layer: "crimes", description: "Types", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], ignoreFilter: true, where: "Year = 2016" } };
  const one = room([
    { calls: "setLayerFilter", args: { layer: "crimes", where: "Primary_Ty = 'THEFT'", description: "Thefts" } },
    query({ description: "Arrests", where: "Arrest = 'true'" }), place("arrests", "Arrests", "r1"), query({ description: "Others" }), place("others", "Others", "r2"),
    types, { calls: "send_ui", args: { ui: 'root = Filter(options=$/results/r3/rows, key="Primary_Ty", all="All")', place: { key: "types", title: "Types" } } },
  ]);
  one.map.rows = [[{ FID: 4, Primary_Ty: "THEFT", count: 1 }]];
  for (const text of ["one", "two", "three"]) await one.runner.ask(text);
  assert.deepEqual(one.runner.getState().entries.filter((entry) => entry.kind === "error"), []);
  const { layer: _, ...counted } = types.args as Record<string, unknown>;
  changing = new ScriptedModel([
    changed("arrests", "Cases", [{ description: "Cases" }], listed()),
    { calls: "send_ui", args: { say: "x", key: "types", title: "Types", purpose: "Types.", data: [{ query: { layer: "crimes", ...counted, where: undefined } }], ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/d1/rows, row))" } },
  ]);
  const draft = one.saved.draftApp(APP);
  await drafted();
  const panel = (key: string) => draft.getState().panels.find((each) => each.key === key)!;
  const choices = () => ["arrests", "others"].map((key) => panel(key).filter!.choice);
  assert.deepEqual(choices(), ["without", "without"]);
  draft.setCondition("arrests", panel("arrests").choices[0]!.id, "remove");
  const asked = askedOf(one.map).length;
  await draft.change("arrests");
  assert.deepEqual([...new Set(askedOf(one.map).slice(asked).map((each) => each.where))], ["1=1"], "made and shown as the app asks it, outside the map's filter");
  draft.useChange("arrests");
  draft.setFilter("arrests", "keep");
  draft.leaveOut("types", true);
  assert.deepEqual([choices(), panel("arrests").filter!.locked], [["without", "keep"], true]);
  draft.leaveOut("types", false);
  assert.deepEqual(choices(), ["without", "without"]);
  draft.setCondition("types", panel("types").choices[0]!.id, "remove");
  await draft.change("types");
  assert.deepEqual([panel("types").failed, choices()], [undefined, ["without", "without"]], "not before it is used");
  draft.useChange("types");
  assert.deepEqual(choices(), ["without", "keep"]);
  draft.dropChange("types");
  assert.deepEqual(choices(), ["without", "without"]);
  draft.dropChange("arrests");
  draft.leaveOut("types", true);
  assert.deepEqual([choices(), panel("arrests").filter!.locked], [["keep", "keep"], undefined]);
  draft.dispose();
});
