/**
 * An app's layout is its own, not the layout library's: set out for dockview
 * with the widgets that opened, read back from it keeping only the app's
 * widgets, in whole percents, and changed with no screen at all.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { checkLayout, type LayoutNode, type Widget } from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys, normalLayout, widgetAdded, widgetReplaced, widgetsKept, withWidget } from "@agentic-workspace/definition/layout.js";
import { dockviewLayout, layoutOf, sameLayout } from "@agentic-workspace/runtime/ui/arrangement.js";

test("a layout is set out with the widgets that opened, read back as the app's widgets only in whole percents, and changed with no screen", () => {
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
  assert.equal(dockviewLayout(layout, new Map(), { width: 1000, height: 600 }), null, "nothing opened, nothing to set out");

  // The author widened the map; an answer the preview's conversation set out beside the widgets is not the app's,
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
  assert.deepEqual(checkLayout(read, ["types", "recent"].map((key) => ({ key }) as Widget)), read, "what is read back is what an app keeps");
  assert.ok(sameLayout(read, { ...read!, parts: [{ map: true, share: 64 }, { ...read!.parts[1]!, share: 36 } as LayoutNode] } as LayoutNode), "a pixel's rounding is no change");

  // A split left with one part is that part; one split as its parent joins it; shares round to whole percents.
  assert.deepEqual(normalLayout({ split: "row", parts: [
    { map: true, share: 2 },
    { split: "column", share: 1, parts: [{ split: "row", share: 1, parts: [{ tabs: ["a"], share: 1 }, { tabs: ["b"], share: 1 }] }] },
  ] }), { split: "row", parts: [{ map: true, share: 67 }, { tabs: ["a"], share: 17 }, { tabs: ["b"], share: 16 }] });

  // A new widget goes beside the map, then into the first tab group; with none left, there is no layout.
  const one = withWidget(undefined, "a");
  assert.deepEqual(one, { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["a"], share: 40 }] });
  assert.deepEqual(layoutKeys(withWidget(one, "b")), ["a", "b"]);
  assert.equal(normalLayout(withWidget(one, "b"), (key) => key !== "a" && key !== "b"), undefined);

  // Widgets are written with their layout: a new one under a key of its own, opening with the app; one replaced
  // where it was; the rest kept, the layout without the others.
  const widget = (key: string, title = key) => ({ key, title }) as Widget;
  const added = widgetAdded(widgetAdded({ widgets: [], layout: undefined }, widget("a")), widget("a", "again"));
  assert.deepEqual([added.widget.key, added.widgets.map(({ key }) => key), layoutKeys(added.layout)], ["a-2", ["a", "a-2"], ["a", "a-2"]]);
  const replaced = widgetReplaced(added, widget("a", "changed"));
  assert.deepEqual([replaced.widgets.map(({ title }) => title), replaced.layout], [["changed", "again"], added.layout]);
  assert.deepEqual(widgetsKept(added, (key) => key === "a-2"), { widgets: [added.widgets[1]], layout: { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["a-2"], share: 40 }] } });
});
