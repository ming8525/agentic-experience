/**
 * A layout (`LayoutNode`) as dockview lays it out, and back: how an app opens
 * its surfaces around the map, and what the author arranged in the Design view.
 *
 * Only dockview's serialized form is touched here, never a live one, so both
 * directions are plain data. A layout is kept in shares and drawn in pixels:
 * what cannot be drawn with every part at its least size is drawn fitted
 * (`fittedLayout`: neighbouring panels become one tab group), and the least
 * sizes never ask for more than the workspace has (`leastWithin`). Read back, a layout keeps only the map and the
 * app's surfaces: anything else is not the app's, and its room goes to its
 * neighbours.
 *
 * Dockview draws only the parts that take room: a pane is a group with no tabs, whose panels draw its icon rail
 * (`Workspace.tsx`), and the controllers on the map are drawn over it, never by dockview.
 */

import type { SerializedDockview } from "dockview-react";
import type { LayoutNode } from "@agentic-workspace/definition/app-definition.js";
import { fittedLayout, LEAST_MAP, leastWithin, normalLayout, panesOf } from "@agentic-workspace/definition/layout.js";

/** The map's panel: always there, alone in its group, with no tab to drag or close. */
export const MAP_PANEL = "map";

/**
 * The least the map is drawn at alone, before any layout: a split or the user's hand stops there, and the layout reads
 * back what it kept. Set out with panels, each part's least comes with the layout (`dockviewLayout`).
 */
export const MIN_MAP = { minimumWidth: LEAST_MAP.width, minimumHeight: LEAST_MAP.height };

type GridNode = SerializedDockview["grid"]["root"];
type Orientation = SerializedDockview["grid"]["orientation"];
const ROW = "HORIZONTAL" as unknown as Orientation;
const COLUMN = "VERTICAL" as unknown as Orientation;

/**
 * `layout` with the surfaces open (key → title), fitted to and laid out over
 * `size`, for `fromJSON`; null when none of its surfaces is open.
 */
export function dockviewLayout(
  layout: LayoutNode | undefined, open: ReadonlyMap<string, string>, size: { readonly width: number; readonly height: number },
): SerializedDockview | null {
  const shown = fittedLayout(normalLayout(layout, (key) => open.has(key)), size);
  if (!shown || !("split" in shown)) return null;
  const least = leastWithin(shown, size);
  const inPanes = new Set(panesOf(shown).flatMap((pane) => pane.tabs));
  let groups = 0;
  // `size` is a part's extent along its parent's split; `across`, the extent its own parts split.
  const grid = (part: LayoutNode, extent: number, across: number): GridNode => "split" in part
    ? { type: "branch", size: extent, data: part.parts.map((inner) => grid(inner, Math.round((across * inner.share!) / 100), extent)) }
    : {
      type: "leaf", size: extent,
      data: "map" in part
        ? { id: `group-${++groups}`, views: [MAP_PANEL], activeView: MAP_PANEL, hideHeader: true, locked: true }
        : part.pane
          ? { id: `group-${++groups}`, views: [...part.tabs], activeView: part.pane.shown, hideHeader: true }
          : { id: `group-${++groups}`, views: [...part.tabs], activeView: part.tabs[0]! },
    };
  const row = shown.split === "row";
  return {
    grid: {
      root: grid(shown, row ? size.height : size.width, row ? size.width : size.height),
      width: size.width, height: size.height, orientation: row ? ROW : COLUMN,
    },
    panels: Object.fromEntries([
      [MAP_PANEL, { id: MAP_PANEL, contentComponent: "map", title: "Map", renderer: "always", minimumWidth: least.map.width, minimumHeight: least.map.height }],
      ...[...open].map(([key, title]) => [key, {
        id: key, contentComponent: "answer", title, params: { key }, renderer: "always",
        minimumWidth: (inPanes.has(key) ? least.pane : least.panel).width, minimumHeight: least.panel.height,
      }]),
    ]),
  };
}

/**
 * The parts of the layout dockview shows, keeping the surfaces `isSurface` names; none when no surface is out beside the
 * map. A group with no tabs is a pane, showing what it shows now; the controllers are not dockview's to say.
 */
export function layoutOf(serialized: SerializedDockview, isSurface: (key: string) => boolean): LayoutNode | undefined {
  const read = (node: GridNode, split: "row" | "column"): LayoutNode => {
    if (node.type === "branch") {
      const across = split === "row" ? "column" : "row";
      return { split, parts: (node.data as GridNode[]).map((child) => read(child, across)), share: node.size ?? 1 };
    }
    const { views, activeView, hideHeader } = node.data as { views: readonly string[]; activeView?: string; hideHeader?: boolean };
    if (views.includes(MAP_PANEL)) return { map: true, share: node.size ?? 1 };
    return { tabs: views, ...(hideHeader ? { pane: { shown: activeView && views.includes(activeView) ? activeView : views[0]! } } : {}), share: node.size ?? 1 };
  };
  return normalLayout(read(serialized.grid.root, serialized.grid.orientation === ROW ? "row" : "column"), isSurface);
}
