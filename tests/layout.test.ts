/**
 * An app's layout is its own, not the layout library's: set out for dockview
 * with the surfaces that opened, fitted to the pixels it has, read back from it
 * keeping only the app's surfaces, in whole percents, and changed with no screen
 * at all.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { checkLayout, distinctIcons, MAX_OPEN_SURFACES, parseDefinition, SURFACE_ICONS, type LayoutNode, type SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import { checkPanelAt, checkSides, controllerKeys, mapSideOf, gridKeys, movedPanel, PANE_RAIL, withOffGrid, describeLayout, fittedLayout, foldedKeys, LEAST_MAP, LEAST_PANEL, leastExtent, layoutKeys, normalLayout, resizedKeys, resizedPanel, sameLayout, surfaceAdded, surfacePutBack, surfaceReplaced, surfacesKept, withPanel } from "@agentic-workspace/definition/layout.js";
import { dockviewLayout, layoutOf } from "@agentic-workspace/runtime/ui/arrangement.js";
import { createWorkspace, describeWorkspace, type Panel } from "@agentic-workspace/runtime/ui/workspace.js";

/** A panel's surface, where what it draws does not matter: live, and watching nothing. */
const STILL = { data: [], ui: "", mode: "live" } as const;
/** A workspace's panels show no results here, so none is on a layer. */
const noLayer = () => undefined;

test("a layout is set out with the surfaces that opened, fitted to the workspace's pixels, read back as the app's surfaces only in whole percents, and changed with no screen", () => {
  const layout: LayoutNode = { split: "row", parts: [
    { map: true, share: 60 },
    { split: "column", share: 40, parts: [{ tabs: ["types", "gone"], share: 50 }, { tabs: ["recent"], share: 50 }] },
  ] };
  // "gone" did not open: it is left out, and its group keeps the rest.
  const laid = dockviewLayout(layout, new Map([["types", "Types"], ["recent", "Recent"]]), { width: 1000, height: 600 })!;
  assert.equal(String(laid.grid.orientation), "HORIZONTAL");
  assert.deepEqual(laid.grid.root, { type: "branch", size: 600, data: [
    { type: "leaf", size: 600, data: { id: "group-1", views: ["map"], activeView: "map", hideHeader: true, locked: true } },
    { type: "branch", size: 400, data: [
      { type: "leaf", size: 300, data: { id: "group-2", views: ["types"], activeView: "types" } },
      { type: "leaf", size: 300, data: { id: "group-3", views: ["recent"], activeView: "recent" } },
    ] },
  ] });
  assert.deepEqual(Object.keys(laid.panels), ["map", "types", "recent"]);
  assert.ok(Object.values(laid.panels).every((panel) => panel.minimumWidth! > 0 && panel.minimumHeight! > 0), "a split never crushes a panel or the map");
  assert.equal(dockviewLayout(layout, new Map(), { width: 1000, height: 600 }), null, "nothing opened, nothing to set out");

  // Two panels side by side below the map and one to its right need 660 px at their least: in a workspace about
  // 600 px wide the two below become one tab group, and nothing is pushed out of it; with room, it is drawn as kept.
  const crowded: LayoutNode = { split: "row", parts: [
    { split: "column", share: 65, parts: [{ map: true, share: 60 }, { split: "row", share: 40, parts: [{ tabs: ["b1"], share: 50 }, { tabs: ["b2"], share: 50 }] }] },
    { tabs: ["r"], share: 35 },
  ] };
  const narrow = { width: 600, height: 700 };
  assert.equal(leastExtent(crowded).width, Math.max(LEAST_MAP.width, 2 * LEAST_PANEL.width) + LEAST_PANEL.width);
  assert.equal(describeLayout(fittedLayout(crowded, narrow)), 'row(column(map 60%, tabs("b1", "b2") 40%) 65%, "r" 35%)');
  assert.ok(leastExtent(fittedLayout(crowded, narrow)!).width <= narrow.width);
  assert.equal(describeLayout(fittedLayout(crowded, { width: 1100, height: 700 })), describeLayout(crowded));
  const drawn = dockviewLayout(crowded, new Map([["b1", "B1"], ["b2", "B2"], ["r", "R"]]), narrow)!;
  assert.deepEqual(layoutKeys(layoutOf(drawn, () => true)), ["b1", "b2", "r"]);
  assert.equal(describeLayout(layoutOf(drawn, () => true)), 'row(column(map 60%, tabs("b1", "b2") 40%) 65%, "r" 35%)');
  // A fold is only how it is drawn: the workspace keeps its layout, tells a turn both, and, once there is room, draws it
  // as it is again and tells only it.
  const room = createWorkspace<{ dispose(): void }>();
  room.open(["b1", "b2", "r"].map((key) => ({ key, title: key, surface: STILL, view: { dispose() {} }, from: key, surfaceId: key, boundAt: [], shows: [] }) as Panel<{ dispose(): void }>), crowded);
  room.drew(fittedLayout(crowded, narrow));
  assert.equal(describeLayout(room.getState().layout), describeLayout(crowded));
  assert.deepEqual(foldedKeys(room.getState().layout, room.getState().drawn), ["b1", "b2"]);
  assert.match(describeWorkspace(room.getState(), noLayer), /Drawn now, as the screen has too little room for it: row\(column\(map 60%, tabs\("b1", "b2"\) 40%\) 65%, "r" 35%\)\. The arrangement above is kept/);
  room.drew(fittedLayout(crowded, { width: 1100, height: 700 }));
  assert.equal(room.getState().drawn, undefined, "drawn as it is: nothing told beside it");
  assert.doesNotMatch(describeWorkspace(room.getState(), noLayer), /Drawn now/);

  // Narrower than the map and one panel: nothing left to fold, so the least sizes give way to the workspace.
  const tiny = dockviewLayout(crowded, new Map([["b1", "B1"], ["b2", "B2"], ["r", "R"]]), { width: 400, height: 700 })!;
  assert.ok(tiny.panels["map"]!.minimumWidth! + tiny.panels["r"]!.minimumWidth! <= 400, "the least sizes never ask for more than the workspace has");

  // The author widened the map; a panel set out beside the surfaces that is not a surface is not the app's,
  // and its room goes to its neighbours.
  const arranged = structuredClone(laid);
  const [map, column] = arranged.grid.root.data as { size: number; data: unknown[] }[];
  map!.size = 650; column!.size = 350;
  column!.data.push({ type: "leaf", size: 200, data: { id: "group-4", views: ["answer-3"], activeView: "answer-3" } });
  const read = layoutOf(arranged, (key) => key !== "answer-3");
  assert.deepEqual(read, { split: "row", parts: [
    { map: true, share: 65 },
    { split: "column", share: 35, parts: [{ tabs: ["types"], share: 50 }, { tabs: ["recent"], share: 50 }] },
  ] });
  assert.deepEqual(checkLayout(read, ["types", "recent"].map((key) => ({ key }) as SavedSurface)), read, "what is read back is what an app keeps");
  assert.ok(sameLayout(read, { ...read!, parts: [{ map: true, share: 64 }, { ...read!.parts[1]!, share: 36 } as LayoutNode] } as LayoutNode), "a pixel's rounding is no change");

  // A split left with one part is that part; one split as its parent joins it; shares round to whole percents.
  assert.deepEqual(normalLayout({ split: "row", parts: [
    { map: true, share: 2 },
    { split: "column", share: 1, parts: [{ split: "row", share: 1, parts: [{ tabs: ["a"], share: 1 }, { tabs: ["b"], share: 1 }] }] },
  ] }), { split: "row", parts: [{ map: true, share: 67 }, { tabs: ["a"], share: 17 }, { tabs: ["b"], share: 16 }] });

  // A new surface goes where a new panel goes, a wide one below the map, or where it is asked; put back the same way;
  // with none left, there is no layout.
  const wide = { wide: (each: SavedSurface) => each.key === "t" };
  const one = surfaceAdded({ surfaces: [], layout: undefined }, { key: "a" } as SavedSurface, wide);
  assert.deepEqual(one.layout, { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["a"], share: 40 }] });
  const three = surfaceAdded(surfaceAdded(one, { key: "b" } as SavedSurface, wide), { key: "t" } as SavedSurface, wide);
  assert.equal(describeLayout(three.layout), 'row(column(map 65%, "t" 35%) 60%, column("a" 50%, "b" 50%) 40%)');
  assert.equal(describeLayout(surfaceAdded(one, { key: "b" } as SavedSurface, { at: { tabWith: "a" } }).layout), 'row(map 60%, tabs("a", "b") 40%)');
  assert.equal(describeLayout(surfacePutBack({ surfaces: three.surfaces, layout: normalLayout(three.layout, (key) => key !== "t") }, "t", wide)), describeLayout(three.layout));
  assert.equal(normalLayout(three.layout, (key) => key === "t" ? false : key !== "a" && key !== "b"), undefined);

  // Surfaces are written with their layout: a new one under a key of its own, opening with the app; one replaced
  // where it was; the rest kept, the layout without the others.
  const surface = (key: string, title = key) => ({ key, title }) as SavedSurface;
  const added = surfaceAdded(surfaceAdded({ surfaces: [], layout: undefined }, surface("a")), surface("a", "again"));
  assert.deepEqual([added.surface.key, added.surfaces.map(({ key }) => key), layoutKeys(added.layout)], ["a-2", ["a", "a-2"], ["a", "a-2"]]);
  const replaced = surfaceReplaced(added, surface("a", "changed"));
  assert.deepEqual([replaced.surfaces.map(({ title }) => title), replaced.layout], [["changed", "again"], added.layout]);
  assert.deepEqual(surfacesKept(added, (key) => key === "a-2"), { surfaces: [added.surfaces[1]], layout: { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["a-2"], share: 40 }] } });
});

test("a panel is set out off any side of the map or of a panel, or as a tab beside one; the workspace holds where each panel sits, the Host splits before it tabs, the model's moves are checked and made all or none, and a turn is told the arrangement and, until the model moves them, what the user's hand put where it is", () => {
  const beside: LayoutNode = { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["a"], share: 40 }] };
  assert.deepEqual(withPanel(undefined, "a", { side: "right", of: "map", share: 40 }), beside);
  assert.deepEqual(withPanel(beside, "b", { side: "left", of: "map", share: 25 }), { split: "row", parts: [{ tabs: ["b"], share: 15 }, { map: true, share: 45 }, { tabs: ["a"], share: 40 }] });
  assert.deepEqual(withPanel(beside, "b", { side: "bottom", of: "a", share: 50 }), { split: "row", parts: [{ map: true, share: 60 }, { split: "column", share: 40, parts: [{ tabs: ["a"], share: 50 }, { tabs: ["b"], share: 50 }] }] });
  assert.deepEqual(withPanel(beside, "b", { tabWith: "a" }), { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["a", "b"], share: 40 }] });
  assert.equal(withPanel(beside, "b", { tabWith: "nope" }), beside, "a key it does not hold places nothing");
  assert.equal(describeLayout(withPanel(beside, "b", { tabWith: "a" })), 'row(map 60%, tabs("a", "b") 40%)');
  // A width is the nearest row's, a height the nearest column's, whatever split holds the panel itself.
  const stacked: LayoutNode = { split: "row", parts: [{ map: true, share: 60 }, { split: "column", share: 40, parts: [{ tabs: ["a"], share: 50 }, { tabs: ["b"], share: 50 }] }] };
  assert.equal(describeLayout(resizedPanel(stacked, "a", { width: 30 })), 'row(map 70%, column("a" 50%, "b" 50%) 30%)');
  assert.equal(describeLayout(resizedPanel(stacked, "a", { height: 30 })), 'row(map 60%, column("a" 30%, "b" 70%) 40%)');
  // A hand resized a panel when its own share changed where it is: not when its split was resized whole, nor when a drag reshaped it.
  assert.deepEqual(resizedKeys(beside, { ...beside, parts: [{ map: true, share: 70 }, { tabs: ["a"], share: 30 }] }), ["a"]);
  assert.deepEqual(resizedKeys(stacked, resizedPanel(stacked, "a", { height: 30 })), ["a", "b"]);
  assert.deepEqual(resizedKeys(stacked, resizedPanel(stacked, "a", { width: 30 })), [], "the column resized whole");
  assert.deepEqual(resizedKeys(stacked, { split: "column", parts: [{ split: "row", share: 70, parts: [{ map: true, share: 60 }, { tabs: ["b"], share: 40 }] }, { tabs: ["a"], share: 30 }] }), [], "b reshaped as a left");
  assert.throws(() => resizedPanel({ split: "column", parts: [{ map: true, share: 65 }, { tabs: ["a"], share: 35 }] }, "a", { width: 30 }), /"a" already takes the workspace's whole width: no row sets it beside another part\./);

  const room = createWorkspace<{ dispose(): void }>();
  const panel = (key: string, edge?: "bottom") => ({ key, title: key, surface: STILL, view: { dispose() {} }, from: key, surfaceId: key, boundAt: [], shows: [], ...(edge ? { edge } : {}) }) as Panel<{ dispose(): void }>;
  room.place(panel("a"));
  room.place(panel("b"));
  room.place(panel("t", "bottom"));
  assert.deepEqual(room.getState().layout, { split: "row", parts: [
    { split: "column", share: 60, parts: [{ map: true, share: 65 }, { tabs: ["t"], share: 35 }] },
    { split: "column", share: 40, parts: [{ tabs: ["a"], share: 50 }, { tabs: ["b"], share: 50 }] },
  ] }, "beside the map, then splitting the panel there; something wide below the map");
  assert.match(describeWorkspace(room.getState(), noLayer), /Arranged around the map: row\(column\(map 65%, "t" 35%\) 60%, column\("a" 50%, "b" 50%\) 40%\)\. A row sets its parts side by side, left to right/);
  // Split while both halves keep a quarter of the height, then a tab beside the panel last placed.
  for (const key of ["c", "d", "e"]) room.place(panel(key));
  assert.equal(describeLayout(room.getState().layout), 'row(column(map 65%, "t" 35%) 60%, column("a" 25%, "c" 25%, "b" 25%, tabs("d", "e") 25%) 40%)');

  // Where the model asks; an open panel moved with at.
  room.drop(["c", "d", "e", "t"]);
  room.place(panel("f"), { side: "left", of: "map", share: 25 });
  assert.deepEqual(room.getState().layout, { split: "row", parts: [{ tabs: ["f"], share: 15 }, { map: true, share: 45 }, { split: "column", share: 40, parts: [{ tabs: ["a"], share: 50 }, { tabs: ["b"], share: 50 }] }] });
  room.place(panel("b"), { tabWith: "f" });
  assert.equal(describeLayout(room.getState().layout), 'row(tabs("f", "b") 15%, map 45%, "a" 40%)');

  // Moves are all made or none, and a refusal names what is open.
  assert.throws(() => room.arrange([{ panel: "a", width: 30 }, { panel: "gone", at: { side: "top", of: "map" } }]), /moves\[1\]\.panel "gone" is not open: "f", "b", "a"\./);
  assert.throws(() => room.arrange([{ panel: "a", at: { side: "top", of: "a" } }]), /moves\[0\]\.at\.of "a" is the panel being placed: give the map, an open panel: "f", "b"; a sidebar: left, right; or a launcher: top-left, top-right, bottom-center, bottom-left, bottom-right\./);
  assert.equal(describeLayout(room.getState().layout), 'row(tabs("f", "b") 15%, map 45%, "a" 40%)');
  assert.throws(() => room.arrange([{ panel: "a", share: 30 }]), /moves\[0\]: give \{panel, at\} to move it, or \{panel, width\} or \{panel, height\} to resize it\./);
  assert.equal(describeLayout(room.arrange([{ panel: "a", at: { side: "top", of: "map" } }, { panel: "f", width: 30 }])), 'row(tabs("f", "b") 30%, column("a" 35%, map 65%) 70%)');

  // What the page fitted is not the user's hand; what the hand put somewhere is told each turn, until the model moves it.
  const byHand = () => room.getState().panels.flatMap((each) => (each.byHand !== undefined ? [each.key] : []));
  room.arranged({ split: "row", parts: [{ tabs: ["f", "b"], share: 30 }, { split: "column", share: 70, parts: [{ tabs: ["a"], share: 30 }, { map: true, share: 70 }] }] }, "page");
  assert.deepEqual(byHand(), []);
  // A drag puts only what it moved; the panel beside it, shifted, was not put anywhere. A sash puts what it resized.
  room.arranged({ split: "row", parts: [{ split: "column", share: 70, parts: [{ tabs: ["a"], share: 30 }, { map: true, share: 70 }] }, { tabs: ["f", "b"], share: 30 }] }, "hand", ["f", "b"]);
  // Told in the order the hand put them, not the panels' ("a", "b", "f").
  assert.match(describeWorkspace(room.getState(), noLayer), /Put where they are by the user's hand: "f", "b"\./);
  const read = room.getState();
  room.arranged(room.getState().layout, "hand", ["f"]);
  assert.equal(room.getState(), read, "a drag told after its layout was read");
  room.arranged({ split: "row", parts: [{ split: "column", share: 70, parts: [{ tabs: ["a"], share: 40 }, { map: true, share: 60 }] }, { tabs: ["f", "b"], share: 30 }] }, "hand");
  assert.match(describeWorkspace(room.getState(), noLayer), /Put where they are by the user's hand: "f", "b", "a"\./);
  room.arrange([{ panel: "a", height: 40 }]);
  assert.match(describeWorkspace(room.getState(), noLayer), /Put where they are by the user's hand: "f", "b"\./);
  room.place(panel("b"), { side: "right", of: "map", share: 30 });
  assert.match(describeWorkspace(room.getState(), noLayer), /Put where they are by the user's hand: "f"\./);
  // The mark is the panel's: placed again where it is, with no at, it keeps it.
  room.place(panel("f"));
  assert.deepEqual(byHand(), ["f"]);


  // Closed, a panel leaves the layout and its room goes to its neighbours.
  room.close("a");
  assert.equal(describeLayout(room.getState().layout), 'row(map 49%, "b" 21%, "f" 30%)');
  // Closed, its mark goes with it: set out anew, it is not where the hand put it.
  room.close("f");
  assert.doesNotMatch(describeWorkspace(room.getState(), noLayer), /by the user's hand/);
  room.place(panel("f"));
  assert.deepEqual(byHand(), []);

  // Brought forward is told as it happens, never kept: each placing, the same key as often as it is placed, a show marked
  // shown; the state has the change by then, and its listeners hear of it after.
  const heard: string[] = [];
  const unfocus = room.onFocus(({ key, shown }) => heard.push(`${key}${shown ? " shown" : ""}${room.getState().panels.some((each) => each.key === key) ? "" : " missing"}`));
  const unsubscribe = room.subscribe(() => heard.push("state"));
  room.place(panel("g"));
  room.place(panel("g"));
  room.show("g");
  room.arrange([{ panel: "g", width: 20 }]);
  unfocus();
  unsubscribe();
  room.place(panel("g"));
  assert.deepEqual(heard, ["g", "state", "g", "state", "g shown", "state", "state"]);
  assert.equal("focus" in room.getState(), false);
});

test("a pane shares one area among its panels, showing one; a controller on a map corner takes no room; both are checked as saved, named to a turn, set out with dockview drawing only what takes room, and hold a key the workspace can replace", () => {
  const surfaces = ["a", "b", "c", "d", "e"].map((key) => ({ key }) as SavedSurface);
  const layout: LayoutNode = { split: "row", parts: [
    { map: true, share: 65, controllers: [{ corner: "top-left", keys: ["d", "e"] }] },
    { tabs: ["a", "b", "c"], pane: { shown: "b" }, share: 35 },
  ] };
  assert.deepEqual(checkLayout(layout, surfaces), layout);
  // The map alone with a controller is a layout: every surface is out, and none takes room.
  const onMap: LayoutNode = { map: true, controllers: [{ corner: "bottom-right", keys: ["a"] }] };
  assert.deepEqual(checkLayout(onMap, surfaces), onMap);
  const refused = (value: unknown) => { try { checkLayout(value, surfaces); return ""; } catch (error) { return (error as Error).message; } };
  assert.equal(refused({ ...layout, parts: [layout.parts[0], { tabs: ["a", "b"], pane: { shown: "c" }, share: 35 }] }), 'layout.parts[1].pane must be {shown}, one of its tabs: "a", "b".');
  assert.equal(refused({ map: true, controllers: [{ corner: "middle", keys: ["a"] }] }), "layout.controllers[0].corner must be one of top-left, top-right, bottom-center, bottom-left, bottom-right.");
  assert.equal(refused({ map: true, controllers: [{ corner: "top-left", keys: ["a"] }, { corner: "top-left", keys: ["b"] }] }), "layout.controllers has the corner top-left more than once.");
  assert.equal(refused({ map: true, controllers: [{ corner: "top-left", keys: [] }] }), "layout.controllers[0].keys must list at least one surface's key.");
  assert.equal(refused({ ...layout, parts: [{ map: true, share: 65, controllers: [{ corner: "top-left", keys: ["a"] }] }, layout.parts[1]] }), 'layout names "a" more than once.');
  assert.equal(refused({ map: true }), "layout must set out at least one surface: split from the map, in a launcher on it, or in a sidebar.");

  // A surface's icon is the Host's set: one outside it is refused with the set; none is the Host's to pick.
  const definition = (icon: unknown) => parseDefinition({
    map: { portal: "https://example.com/portal", itemId: "0123456789abcdef0123456789abcdef" }, intent: "Cases.",
    surfaces: [{ key: "a", title: "A", purpose: "Cases by type.", mode: "live", data: [{ id: "r1", query: { layer: "l" } }], ui: "root = Text(\"A\")", ...(icon === undefined ? {} : { icon }) }],
    layout: { map: true, controllers: [{ corner: "top-right", keys: ["a"] }] },
  });
  assert.equal(definition("chart").surfaces![0]!.icon, "chart");
  // Drawn together, no two look alike: a repeat takes an unused icon near its own; one with none, the Host's pick.
  assert.deepEqual(distinctIcons(["chart", "chart", undefined, "stat", "trend"]), ["chart", "share", "stat", "gauge", "trend"]);
  assert.equal(definition(undefined).surfaces![0]!.icon, undefined);
  assert.throws(() => definition("rocket"), new RegExp(`surfaces\\[0\\]\\.icon "rocket" is not one of the icons: ${SURFACE_ICONS.join(", ")}; or leave it out\\.`));

  // Keys: all it opens, those taking room, those in controllers.
  assert.deepEqual([layoutKeys(layout), gridKeys(layout), controllerKeys(layout)], [["d", "e", "a", "b", "c"], ["a", "b", "c"], ["d", "e"]]);
  // Named to a turn, with what each is.
  assert.equal(describeLayout(layout), 'row(map 65% with launcher top-left("d", "e"), dock("a", "b", "c"; showing "b") 35%)');
  const room = createWorkspace<{ dispose(): void }>();
  const panel = (key: string) => ({ key, title: key, surface: STILL, view: { dispose() {} }, from: key, surfaceId: key, boundAt: [], shows: [] }) as Panel<{ dispose(): void }>;
  room.open(["a", "b", "c", "d", "e"].map(panel), layout);
  assert.deepEqual(room.getState().layout, layout, "a controller's surfaces open with the app");
  assert.match(describeWorkspace(room.getState(), noLayer), /dock\(\.\.\.\) is one area showing one of its panels at a time, the user choosing which by an icon rail on its outer side, away from the map\. A launcher is a row of icons on a corner of the map or at its bottom center, taking no room/);

  // Dockview draws the parts that take room: a pane as a group with no tabs showing its shown key; no controller panel.
  const laid = dockviewLayout(layout, new Map(["a", "b", "c"].map((key) => [key, key])), { width: 1000, height: 600 })!;
  assert.deepEqual((laid.grid.root.data as { data: unknown }[])[1]!.data, { id: "group-2", views: ["a", "b", "c"], activeView: "b", hideHeader: true });
  assert.deepEqual(Object.keys(laid.panels), ["map", "a", "b", "c"]);
  assert.equal(laid.panels["a"]!.minimumWidth, LEAST_PANEL.width + PANE_RAIL, "a pane's least width counts its rail");
  assert.equal(dockviewLayout(onMap, new Map(), { width: 1000, height: 600 }), null, "the map alone: nothing for dockview to set out");
  // Read back, a pane shows what the user shows now, which is no change to the layout; the controllers come from the workspace.
  const switched = structuredClone(laid);
  ((switched.grid.root.data as { data: { activeView: string } }[])[1]!.data).activeView = "c";
  const read = layoutOf(switched, () => true);
  assert.deepEqual(read, { split: "row", parts: [{ map: true, share: 65 }, { tabs: ["a", "b", "c"], pane: { shown: "c" }, share: 35 }] });
  assert.deepEqual(withOffGrid(read, layout), { ...read!, parts: [layout.parts[0], read!.parts[1]] } as LayoutNode);
  assert.ok(sameLayout(withOffGrid(read, layout), layout), "which panel a pane shows is the user's");
  assert.equal(sameLayout(read, layout), false, "a controller gone is a change");
  assert.deepEqual(withOffGrid(undefined, onMap), onMap);

  // A pane needs room for its rail too, and folded with a neighbour the two are one pane still showing what it showed.
  assert.equal(leastExtent(layout.parts[1]!).width, LEAST_PANEL.width + PANE_RAIL);
  const crowded: LayoutNode = { split: "row", parts: [{ map: true, share: 50 }, { tabs: ["a", "b"], pane: { shown: "b" }, share: 25 }, { tabs: ["c"], share: 25 }] };
  assert.equal(describeLayout(fittedLayout(crowded, { width: 600, height: 600 })), 'row(map 50%, dock("a", "b", "c"; showing "b") 50%)');
  // Left without its shown key, a pane shows its first; a controller left with none goes, and the map alone with no
  // controller is no layout.
  assert.equal(describeLayout(normalLayout(layout, (key) => key !== "b")), 'row(map 65% with launcher top-left("d", "e"), dock("a", "c"; showing "a") 35%)');
  assert.equal(describeLayout(normalLayout(layout, (key) => key !== "d" && key !== "e")), 'row(map 65%, dock("a", "b", "c"; showing "b") 35%)');
  assert.equal(normalLayout(onMap, () => false), undefined);

  // A key in a controller is the workspace's like any other: replaced where it is, closed out of it; it takes no room,
  // so nothing goes beside it, and it has no size.
  room.place({ ...panel("d"), title: "changed" });
  assert.deepEqual(room.getState().layout, layout);
  assert.equal(room.getState().panels.find((each) => each.key === "d")!.title, "changed");
  assert.throws(() => room.arrange([{ panel: "d", width: 30 }]), /"d" is in a launcher on the map, which takes no room: it has no width or height to give\./);
  assert.throws(() => checkPanelAt({ tabWith: "e" }, layout, "x", "place.at"), /place\.at\.tabWith "e" is in the launcher on top-left, which takes no room: to join it give \{controller: "top-left"\}; else give the map, an open panel: "a", "b", "c" \(in a dock: \("a", "b", "c"\)\); a sidebar: left, right; or a launcher: top-left \(holding "d", "e"\), top-right, bottom-center, bottom-left, bottom-right\./);
  room.place(panel("x"), { tabWith: "a" });
  assert.equal(describeLayout(room.getState().layout), 'row(map 65% with launcher top-left("d", "e"), dock("a", "b", "c", "x"; showing "b") 35%)');
  room.close("e");
  assert.deepEqual(controllerKeys(room.getState().layout), ["d"]);

  // Placed into them: a new pane off a side, a tab joining it, a controller made on a corner and joined; moved out again.
  const beside: LayoutNode = { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["a"], share: 40 }] };
  const paned = withPanel(beside, "b", { side: "bottom", of: "a", share: 50, pane: true });
  assert.equal(describeLayout(paned), 'row(map 60%, column("a" 50%, dock("b"; showing "b") 50%) 40%)');
  assert.equal(describeLayout(withPanel(paned, "c", { tabWith: "b" })), 'row(map 60%, column("a" 50%, dock("b", "c"; showing "b") 50%) 40%)');
  assert.deepEqual(withPanel(undefined, "a", { controller: "bottom-left" }), { map: true, controllers: [{ corner: "bottom-left", keys: ["a"] }] });
  const held = withPanel(withPanel(beside, "b", { controller: "top-right" }), "c", { controller: "top-right" });
  assert.equal(describeLayout(held), 'row(map 60% with launcher top-right("b", "c"), "a" 40%)');
  assert.equal(describeLayout(movedPanel(held, "a", { controller: "bottom-left" })), 'map with launcher top-right("b", "c") and launcher bottom-left("a")');
  assert.equal(describeLayout(movedPanel(held, "b", { tabWith: "a" })), 'row(map 60% with launcher top-right("c"), tabs("a", "b") 40%)');
  assert.deepEqual(checkPanelAt({ side: "left", of: "map", pane: true }, beside, "x", "at"), { side: "left", of: "map", share: 40, pane: true });
  // A pane holds two or more: made from an open panel's group with the new one, refused alone, and a plain panel once a
  // close leaves it one.
  assert.equal(describeLayout(withPanel(beside, "b", { tabWith: "a", pane: true })), 'row(map 60%, dock("a", "b"; showing "a") 40%)');
  assert.equal(refused({ split: "row", parts: [{ map: true, share: 60 }, { tabs: ["a"], pane: { shown: "a" }, share: 40 }] }), 'layout has "a" alone in a dock: a dock holds two panels or more. To start one, give the same {side, of, share?, pane: true} at to'
    + ' two or more panels in one call; or give one {tabWith: an open panel, pane: true}, making that panel\'s group a dock with it. Or put an'
    + ' open one with it ({tabWith: "a"}), or leave pane out.');
  // An app opens with at most MAX_OPEN_SURFACES, the limit named; more may be on demand.
  const many = Array.from({ length: MAX_OPEN_SURFACES + 1 }, (_, i) => ({ key: `w${i}`, title: `W${i}`, purpose: "p", mode: "live" as const, data: [{ id: "r1", query: { layer: "l" } }], ui: "root = Text(\"A\")" }));
  const opening = (count: number): LayoutNode => ({ split: "row", parts: [{ map: true, share: 60 }, { tabs: many.slice(0, count).map((surface) => surface.key), share: 40 }] });
  assert.deepEqual(checkLayout(opening(MAX_OPEN_SURFACES), many), opening(MAX_OPEN_SURFACES));
  assert.throws(() => checkLayout(opening(MAX_OPEN_SURFACES + 1), many), new RegExp(`layout: the app would open with ${MAX_OPEN_SURFACES + 1} surfaces; it opens with at most ${MAX_OPEN_SURFACES}\\.`));
  const two = createWorkspace<{ dispose(): void }>();
  two.open(["a", "b"].map(panel), { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["a", "b"], pane: { shown: "a" }, share: 40 }] });
  assert.throws(() => two.arrange([{ panel: "b", at: { side: "bottom", of: "a", pane: true } }]), /The arrangement has "b" alone in a dock: a dock holds two panels or more/);
  // Two or more given the same new pane in one call share it.
  const three = createWorkspace<{ dispose(): void }>();
  three.open(["a", "b", "c"].map(panel), { split: "row", parts: [{ map: true, share: 60 }, { split: "column", parts: [{ tabs: ["a"], share: 34 }, { tabs: ["b"], share: 33 }, { tabs: ["c"], share: 33 }], share: 40 }] });
  three.arrange([{ panel: "b", at: { side: "left", of: "map", pane: true } }, { panel: "c", at: { side: "left", of: "map", pane: true } }]);
  assert.equal(describeLayout(three.getState().layout), 'row(dock("b", "c"; showing "b") 24%, map 36%, "a" 40%)');
  two.close("b");
  assert.equal(describeLayout(two.getState().layout), 'row(map 60%, "a" 40%)');
  const refusal = (value: unknown) => { try { checkPanelAt(value, held, "x", "at"); return ""; } catch (error) { return (error as Error).message; } };
  assert.equal(refusal({ controller: "top-right", tabWith: "a" }), "at: give one of {side, of, share?, pane?}, {tabWith, pane?}, {edge, collapsed?} or {controller}.");
  assert.equal(refusal({ side: "left", of: "map", pane: "yes" }), "at.pane must be true, to start a dock there, or left out.");
  assert.equal(refusal({ side: "left", of: "b" }), 'at.of "b" is in the launcher on top-right, which takes no room: to join it give {controller: "top-right"}; else give the map, an open panel: "a"; a sidebar: left, right; or a launcher: top-left, top-right (holding "b", "c"), bottom-center, bottom-left, bottom-right.');
});

test("an edge pane runs the app's full height, one a side, and may hold one panel; how it opens is saved, while the user's hand on its rail is told to the next turn and never saved; a controller may sit at the map's bottom center", () => {
  const surfaces = ["a", "b", "c", "d"].map((key) => ({ key }) as SavedSurface);
  const refused = (value: unknown) => { try { checkLayout(value, surfaces); return ""; } catch (error) { return (error as Error).message; } };
  // One panel is an edge pane; a second at the same side joins it, shown; the other side is a pane of its own.
  const left = withPanel(undefined, "a", { edge: "left" });
  assert.deepEqual(left, { map: true, edges: [{ side: "left", keys: ["a"], shown: "a" }] });
  assert.deepEqual(checkLayout(left, surfaces), left);
  const both = withPanel(withPanel(withPanel(left, "b", { edge: "left", collapsed: true }), "c", { edge: "right" }), "d", { side: "right", of: "map", share: 40 });
  assert.equal(describeLayout(both), 'left sidebar("a", "b"; showing "b"; collapsed) | row(map 60%, "d" 40%) | right sidebar("c"; showing "c"; expanded)');
  // Saved as it opens: collapsed or not, the panel it shows; refused with two on one side, or showing what it lacks.
  assert.deepEqual(checkLayout(both, surfaces), both);
  const edges = [{ side: "left", keys: ["a"], shown: "a" }, { side: "left", keys: ["b"], shown: "b" }];
  assert.equal(refused({ map: true, edges }), "layout.edges has a sidebar on the left more than once: one sidebar a side.");
  assert.equal(refused({ map: true, edges: [{ side: "left", keys: ["a"], shown: "b" }] }), 'layout.edges[0].shown must be one of its keys: "a".');
  assert.equal(refused({ map: true, edges: [{ side: "top", keys: ["a"], shown: "a" }] }), "layout.edges[0].side must be one of left, right.");
  // Its panels take no room in the grid, so nothing goes beside them and they have no size; dockview never draws them.
  assert.deepEqual([layoutKeys(both), gridKeys(both)], [["a", "b", "c", "d"], ["d"]]);
  assert.throws(() => checkPanelAt({ tabWith: "a" }, both, "x", "at"), /at\.tabWith "a" is not open: give the map, an open panel: "d"; a sidebar: left \(holding "a", "b"\), right \(holding "c"\); or a launcher/);
  assert.throws(() => resizedPanel(both, "a", { width: 30 }), /"a" is in the left sidebar, which is full height at a width of the app's own/);
  assert.equal(describeLayout(normalLayout(both, (key) => key === "d")), 'row(map 60%, "d" 40%)', "a pane left with none goes");
  // Given its own edge again, a panel stays where it is, shown, and the pane opens as asked; moved out, a pane left with
  // none goes. Which panel it shows is the user's: no change to the layout; collapsed or not is one.
  assert.equal(describeLayout(movedPanel(both, "a", { edge: "left", collapsed: false })), 'left sidebar("a", "b"; showing "a"; expanded) | row(map 60%, "d" 40%) | right sidebar("c"; showing "c"; expanded)');
  assert.equal(describeLayout(movedPanel(both, "c", { side: "bottom", of: "d", share: 50 })), 'left sidebar("a", "b"; showing "b"; collapsed) | row(map 60%, column("d" 50%, "c" 50%) 40%)');
  assert.ok(sameLayout(movedPanel(both, "a", { edge: "left" }), both));
  assert.equal(sameLayout(movedPanel(both, "a", { edge: "left", collapsed: false }), both), false);
  // Read back from dockview, the edge panes come from the workspace.
  assert.deepEqual(withOffGrid({ split: "row", parts: [{ map: true, share: 60 }, { tabs: ["d"], share: 40 }] }, both), both);
  // One set of icons a side: a dock and a sidebar never share a side of the map, refused naming both and what to do;
  // opposite or below it, they may. A stored app that has them is not refused: it loads as saved.
  const docked = (side: "right" | "bottom") => withPanel(withPanel(left, "c", { side, of: "map", share: 40, pane: true }), "d", { tabWith: "c" });
  assert.equal(mapSideOf(docked("right"), "d"), "right");
  assert.equal(mapSideOf(docked("bottom"), "d"), "below");
  assert.doesNotThrow(() => checkSides(docked("right")));
  assert.doesNotThrow(() => checkSides(withPanel(docked("bottom"), "b", { edge: "right" })));
  const shared = withPanel(docked("right"), "b", { edge: "right" });
  assert.throws(() => checkSides(shared), /^Error: layout has a dock \("c", "d"\) right of the map and the right sidebar \("b"\): one set of icons a side\. Put them in one sidebar \(\{edge: "right"\}\), or the dock on the left of the map or below it, or the sidebar on the left \(\{edge: "left"\}\)\.$/);
  assert.deepEqual(checkLayout(shared, surfaces), shared);
  const sides = createWorkspace<{ dispose(): void }>();
  sides.open(["a", "b", "c", "d"].map((key) => ({ key, title: key, surface: STILL, view: { dispose() {} }, from: key, surfaceId: key, boundAt: [], shows: [] }) as Panel<{ dispose(): void }>), withPanel(docked("right"), "b", { side: "bottom", of: "map", share: 30 })!);
  const before = sides.getState().layout;
  assert.throws(() => sides.arrange([{ panel: "a", at: { edge: "right" } }]), /The arrangement has a dock \("c", "d"\) right of the map and the right sidebar \("a"\)/);
  assert.equal(sides.getState().layout, before, "all or none");

  // In a conversation: the user's hand on a rail shows another panel, or collapses or expands the pane; what it folds is
  // told to the next turn until the model places into or opens that pane.
  const room = createWorkspace<{ dispose(): void }>();
  const panel = (key: string) => ({ key, title: key, surface: STILL, view: { dispose() {} }, from: key, surfaceId: key, boundAt: [], shows: [] }) as Panel<{ dispose(): void }>;
  room.open(["a", "b", "c", "d"].map(panel), both!);
  room.edge("left", { shown: "a" });
  assert.match(describeLayout(room.getState().layout), /^left sidebar\("a", "b"; showing "a"; expanded\)/, "a click on another icon shows it, expanding the pane");
  room.edge("right", { collapsed: true });
  assert.match(describeWorkspace(room.getState(), noLayer), /right sidebar\("c"; showing "c"; collapsed\)/);
  assert.match(describeWorkspace(room.getState(), noLayer), /Collapsed or expanded by the user's hand, as the arrangement says: the left and right sidebars\./);
  assert.match(describeWorkspace(room.getState(), noLayer), /a sidebar is full height on the app's left or right edge/);
  room.arrange([{ panel: "c", at: { edge: "right", collapsed: false } }]);
  assert.match(describeWorkspace(room.getState(), noLayer), /Collapsed or expanded by the user's hand, as the arrangement says: the left sidebar\./);
  room.place(panel("x"), { edge: "left", collapsed: true });
  assert.doesNotMatch(describeWorkspace(room.getState(), noLayer), /by the user's hand/);
  assert.match(describeLayout(room.getState().layout), /^left sidebar\("a", "b", "x"; showing "x"; collapsed\)/);
  // Shown again by a turn, a panel in an edge pane is the one it shows, expanded.
  room.show("a");
  assert.match(describeLayout(room.getState().layout), /^left sidebar\("a", "b", "x"; showing "a"; expanded\)/);

  // A controller may sit at the map's bottom center.
  assert.deepEqual(checkPanelAt({ controller: "bottom-center" }, both, "x", "at"), { controller: "bottom-center" });
  const centered: LayoutNode = { map: true, controllers: [{ corner: "bottom-center", keys: ["a"] }] };
  assert.deepEqual(checkLayout(centered, surfaces), centered);
  assert.equal(describeLayout(centered), 'map with launcher bottom-center("a")');
});
