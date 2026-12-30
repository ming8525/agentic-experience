/**
 * A workspace saved and opened again, with a scripted model, a fake map and headless surfaces: what its record holds and
 * refuses, whose it is, and what comes back with no model, or is kept and said where it cannot.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { answerSendUi } from "@agentic-workspace/app-agent/answer-checks.js";
import { createAppAgent } from "@agentic-workspace/app-agent/app-agent.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { layoutKeys } from "@agentic-workspace/definition/layout.js";
import { parseWorkspaceRecord, type WorkspaceContent, type WorkspaceRecord } from "@agentic-workspace/definition/workspace-record.js";
import { createWorkspaceStore, type RecordTable } from "@agentic-workspace/definition/workspace-store.js";
import type { LayerInfo, PlaceCandidate } from "@agentic-workspace/map/port.js";
import { createSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { createChatRunner } from "@agentic-workspace/runtime/agent/chat-runner.js";
import type { SurfaceRenderer } from "@agentic-workspace/runtime/agent/surface-panels.js";
import { createWorkspace } from "@agentic-workspace/runtime/ui/workspace.js";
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

/** Until nothing is being opened or asked with no model. */
async function settled({ saved }: { readonly saved: { getStatus(): { readonly busy: boolean } } }) {
  do await new Promise((resolve) => setTimeout(resolve, 1)); while (saved.getStatus().busy);
}

function room(script: readonly ScriptStep[], opening?: WorkspaceContent, geocoder: readonly PlaceCandidate[] = [STATION, ENTRANCE], layers: readonly LayerInfo[] = [CRIMES, BEATS]) {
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
    questionCard: () => [],
    saved: { surfaces: [], sendUi: answerSendUi(catalog, session) }, keeps: opening ? { opening } : {},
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
  assert.deepEqual(one.saved.unsent(), []);
  await (one.panel("typed").view as HeadlessSurface).choose("type", "ROB");
  assert.deepEqual(one.saved.unsent(), ["Typed"], "typed, and not run yet");
  await press("typed", (surface) => surface.pressRun("go"));
  await one.runner.ask("draw");
  await press("drawn", (surface) => surface.pressDraw("area", "rectangle"));
  await one.runner.ask("one more");
  one.workspace.close("closed");
  await one.session.act("selectFeatures", { how: "replace", layer: "crimes", objectIds: [9, 4] });
  await one.session.act("setLayerVisibility", { layers: ["beats"], visible: false });
  assert.deepEqual(one.runner.getState().entries.filter((entry) => entry.kind === "error"), []);
  assert.deepEqual(one.panel("typed").shows, ["r2"]);
  assert.deepEqual(one.panel("drawn").shows, ["r4"]);
  return one;
}

const recordOf = (content: WorkspaceContent): WorkspaceRecord => parseWorkspaceRecord({ version: 1, id: "w1", title: "Station", savedAt: "2026-12-30T10:00:00Z", ...OWNER, map: MAP, ...content });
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

test("a workspace saved holds how it is made and nothing it showed: no row, no token, no place's name or point; opened again, with no model, the filter, selection, layers, inputs and shape are as they were, each panel asked once with them, where it sat, and its button on what it shows; its panels change as any do, and a new place follows the ids kept", async () => {
  const one = await made();
  assert.equal(one.saved.getStatus().unsaved, true);
  const content = one.saved.content();
  one.saved.kept(content);
  assert.deepEqual(one.saved.getStatus(), { busy: false, unsaved: false, lost: [] });
  await one.map.setViewpoint({ ...one.map.at, scale: 5000 });
  one.map.moveView({ ...one.map.viewExtent(), xmin: -87.9 });
  assert.equal(one.saved.getStatus().unsaved, false, "the view alone is no change");
  const record = recordOf(content);
  assert.deepEqual(record.panels.map(({ key }) => key), ["typed", "drawn"], "one its user closed is not kept");
  const text = JSON.stringify(record);
  for (const absent of ["SECRET-ROW", TOKEN, STATION.name, "-87.64", "41.879", "r1", "r2", "r4"]) assert.ok(!text.includes(absent), absent);
  assert.match(text, /"asked":"union station"/);

  const two = room([
    { calls: "findPlace", args: { text: "union station" } },
    query({ description: "Changed", ignoreFilter: true, where: "Year = 2016" }),
    { calls: "send_ui", args: { change: { panel: "drawn", data: [{ id: "r2", query: { layer: "crimes", description: "Changed", ignoreFilter: true, where: "Year = 2016", outFields: ["Primary_Ty"], inputs: { area: { spatial: { drawn: true, distance: 1, units: "kilometers" } } } } }] } } },
  ], record);
  assert.equal(two.saved.getStatus().busy, true);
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
  assert.equal(two.map.calls.filter((call) => call.method === "geocode").length, 2, "one to open, one the turn's");
  // The turn was told the panels as any others; the place it found has an id no panel names.
  assert.match(two.model.seen[0]!, /- key "typed": "Typed", a panel, showing r1/);
  assert.match(two.model.seen[1]!, /^[^]*Place p2 — Union Station/);
  assert.equal(two.panel("drawn").from, "turn-1", "the agent changes a panel opened again");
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
  assert.deepEqual(view.actions.at(-1)!.context, { result: "r2" });
  assert.deepEqual(two.panel("drawn").shows, ["r2"]);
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

test("a place not found again, or found twice, loses its filter and the panels asked inside it, never opened without it; one ignoring it opens; each is told the user and the next turn, and kept as it was when saved again, unlike a panel closed; once its user removes the filter, the panel opens without it", async () => {
  const one = await made();
  const record = recordOf(one.saved.content());
  const elsewhere: PlaceCandidate = { ...STATION, point: { ...STATION.point, x: -90 } };
  for (const [geocoder, why] of [[[{ ...STATION, name: "Another" }], /no longer gives the one that was taken/], [[STATION, elsewhere], /gives more than one of the name/]] as const) {
    const two = room([{ says: "They did not open." }], record, geocoder);
    await two.runner.ask("what is here?");
    const { lost, unsaved } = two.saved.getStatus();
    assert.deepEqual([lost.map(({ kind, id }) => [kind, id]), unsaved], [[["filter", "crimes"], ["panel", "typed"]], false]);
    assert.match(lost[0]!.reason, why);
    assert.match(lost[0]!.title, /within 2 kilometers of “union station”/);
    assert.match(lost[1]!.reason, /asked inside the filter on “ChicagoCr”/);
    assert.deepEqual(two.workspace.getState().panels.map(({ key }) => key), ["drawn"]);
    assert.deepEqual(askedOf(two.map).map(({ where }) => where), ["Date >= DATE '2015-01-01'"]);
    assert.match(two.model.seen[0]!, /Layer "crimes": the filter this workspace was saved with could not be set again/);
    assert.match(two.model.seen[0]!, /- key "typed": "Typed", did not open with the saved workspace: it was asked inside the filter/);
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
  }

  // Found again once tried again, the filter is set, and the panel opens inside it. A layer gone is a filter lost too.
  const candidates: PlaceCandidate[] = [];
  const three = room([], record, candidates);
  await settled(three);
  candidates.push(STATION);
  await three.saved.retry(three.saved.getStatus().lost[0]!);
  await three.saved.retry(three.saved.getStatus().lost[0]!);
  assert.deepEqual(three.saved.getStatus().lost, []);
  assert.deepEqual(three.map.filters.get("crimes"), one.map.filters.get("crimes"));
  const four = room([], { ...record, panels: [] , layout: undefined }, [STATION], [BEATS]);
  await settled(four);
  assert.match(four.saved.getStatus().lost[0]!.reason, /the map no longer has the layer/);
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
    [null, /not an object/], [{ ...good, version: 2 }, /format version 2/], [{ ...good, token: TOKEN }, /has "token", which is not read/],
    [{ ...good, username: undefined }, /username is missing/], [{ ...good, savedAt: "soon" }, /savedAt is not a time/],
    [{ ...good, panels: [typed, typed] }, /"typed" more than once/], [{ ...good, panels: [typed] }, /layout names "drawn", which is not one of the workspace's panels/],
    [{ ...good, panels: [{ ...typed, rows: [] }, drawn] }, /panels\[0\] has "rows"/],
    [{ ...good, panels: [{ ...typed, surface: { ...typed!.surface, ui: typed!.surface.ui.replaceAll("d1", "d2") } }, drawn] }, /names d2, which its data does not make/],
    [{ ...good, panels: [{ ...typed, inputs: { type: { values: [{}] } } }, drawn] }, /inputs\.type\.values\[0\] is not a value/],
    [{ ...good, state: { ...state, places: [] } }, /names the place p1, which it does not hold/],
    [{ ...good, state: { ...state, places: [{ ...state.places[0], point: STATION.point }] } }, /places\[0\] has "point"/],
    [{ ...good, state: { ...state, filters: [{ ...state.filters[0], condition: { where: "1=1", spatial: { source: { point: STATION.point }, relation: "intersects" } } }] } }, /has "point", which is not read/],
    [{ ...good, id: "elsewhere" }, /another workspace's/],
  ];
  for (const [value, why] of bad) {
    held.set(JSON.stringify([OWNER.portal, OWNER.username, "bad"]), value);
    const refused = await store.get(OWNER, "bad");
    assert.ok(refused && "error" in refused, String(why));
    assert.match(refused.error, why);
  }
  assert.deepEqual((await store.list(OWNER)).map((entry) => [entry.id, "error" in entry]), [["bad", true]], "listed still, to be deleted");
});
