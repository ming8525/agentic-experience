/**
 * A layout (`LayoutNode`) as dockview lays it out, and back: how an app opens
 * its widgets around the map, and what the author arranged in the Design view.
 *
 * Only dockview's serialized form is touched here, never a live one, so both
 * directions are plain data. Read back, a layout keeps only the map and the
 * app's widgets: anything else is not the app's, and its room goes to its
 * neighbours.
 */

import type { SerializedDockview } from "dockview-react";
import type { LayoutNode } from "@agentic-workspace/definition/app-definition.js";
import { LEAST_MAP, LEAST_PANEL, normalLayout } from "@agentic-workspace/definition/layout.js";

/** The map's panel: always there, alone in its group, with no tab to drag or close. */
export const MAP_PANEL = "map";

/** The least a panel, or the map, is drawn at: a split or the user's hand stops there, and the layout reads back what it kept. */
export const MIN_PANEL = { minimumWidth: LEAST_PANEL.width, minimumHeight: LEAST_PANEL.height };
export const MIN_MAP = { minimumWidth: LEAST_MAP.width, minimumHeight: LEAST_MAP.height };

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
      [MAP_PANEL, { id: MAP_PANEL, contentComponent: "map", title: "Map", renderer: "always", ...MIN_MAP }],
      ...[...open].map(([key, title]) => [key, { id: key, contentComponent: "answer", title, params: { key }, renderer: "always", ...MIN_PANEL }]),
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
