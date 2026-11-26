/**
 * A layout (`LayoutNode`) as dockview lays it out, and back: how an app opens
 * its widgets around the map, and what the author arranged in the preview.
 *
 * Only dockview's serialized form is touched here, never a live one, so both
 * directions are plain data. Read back, a layout keeps only the map and the
 * app's widgets: an answer set out beside them in the preview's conversation
 * is not the app's, and its room goes to its neighbours.
 */

import type { SerializedDockview } from "dockview-react";
import type { LayoutNode } from "@agentic-workspace/definition/app-definition.js";
import { normalLayout } from "@agentic-workspace/definition/layout.js";

/** The map's panel: always there, alone in its group, with no tab to drag or close. */
export const MAP_PANEL = "map";

type GridNode = SerializedDockview["grid"]["root"];
type Orientation = SerializedDockview["grid"]["orientation"];
const ROW = "HORIZONTAL" as unknown as Orientation;
const COLUMN = "VERTICAL" as unknown as Orientation;

/**
 * `layout` with the widgets open (key → title), laid out over `size`, for
 * `fromJSON`; null when none of its widgets is open.
 */
export function dockviewLayout(
  layout: LayoutNode | undefined, open: ReadonlyMap<string, string>, size: { readonly width: number; readonly height: number },
): SerializedDockview | null {
  const shown = normalLayout(layout, (key) => open.has(key));
  if (!shown || !("split" in shown)) return null;
  let groups = 0;
  // `size` is a part's extent along its parent's split; `across`, the extent its own parts split.
  const grid = (part: LayoutNode, extent: number, across: number): GridNode => "split" in part
    ? { type: "branch", size: extent, data: part.parts.map((inner) => grid(inner, Math.round((across * inner.share!) / 100), extent)) }
    : {
      type: "leaf", size: extent,
      data: "map" in part
        ? { id: `group-${++groups}`, views: [MAP_PANEL], activeView: MAP_PANEL, hideHeader: true, locked: true }
        : { id: `group-${++groups}`, views: [...part.tabs], activeView: part.tabs[0]! },
    };
  const row = shown.split === "row";
  return {
    grid: {
      root: grid(shown, row ? size.height : size.width, row ? size.width : size.height),
      width: size.width, height: size.height, orientation: row ? ROW : COLUMN,
    },
    panels: Object.fromEntries([
      [MAP_PANEL, { id: MAP_PANEL, contentComponent: "map", title: "Map", renderer: "always" }],
      ...[...open].map(([key, title]) => [key, { id: key, contentComponent: "answer", title, params: { key }, renderer: "always" }]),
    ]),
  };
}

/** The layout dockview shows, keeping the widgets `isWidget` names; none when no widget is out beside the map. */
export function layoutOf(serialized: SerializedDockview, isWidget: (key: string) => boolean): LayoutNode | undefined {
  const read = (node: GridNode, split: "row" | "column"): LayoutNode => {
    if (node.type === "branch") {
      const across = split === "row" ? "column" : "row";
      return { split, parts: (node.data as GridNode[]).map((child) => read(child, across)), share: node.size ?? 1 };
    }
    const views = (node.data as { views: readonly string[] }).views;
    return views.includes(MAP_PANEL) ? { map: true, share: node.size ?? 1 } : { tabs: views, share: node.size ?? 1 };
  };
  return normalLayout(read(serialized.grid.root, serialized.grid.orientation === ROW ? "row" : "column"), isWidget);
}

/** One layout and another, the same but for a share a pixel's rounding moved by a percent. */
export function sameLayout(one: LayoutNode | undefined, other: LayoutNode | undefined): boolean {
  if (!one || !other) return one === other;
  if (Math.abs((one.share ?? 0) - (other.share ?? 0)) > 1) return false;
  if ("map" in one || "map" in other) return "map" in one && "map" in other;
  if ("tabs" in one || "tabs" in other) return "tabs" in one && "tabs" in other && one.tabs.join() === other.tabs.join();
  return one.split === other.split && one.parts.length === other.parts.length && one.parts.every((part, index) => sameLayout(part, other.parts[index]));
}
