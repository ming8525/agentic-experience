/**
 * The map's own tools, in its corner beside the zoom: a legend, and a layer
 * list where the user shows and hides layers. Each opens below its button and
 * within the map, however narrow it is, scrolling what does not fit. The user's hand on them is as a
 * pan is: no model is asked, and a turn is told which layers are hidden
 * (`MapPort.isVisible`) and which tool is open. A turn may open one too
 * (`MapPort.openTool`). One open at a time; it never takes the keyboard from the chat.
 */

import "@arcgis/map-components/components/arcgis-expand";
import "@arcgis/map-components/components/arcgis-layer-list";
import "@arcgis/map-components/components/arcgis-legend";
import type MapView from "@arcgis/core/views/MapView.js";

import type { MapCornerTool } from "../port.js";

/** Space kept between an open tool and the map's edge, and the widest one is drawn. */
const MARGIN = 12;
const MAX_WIDTH = 320;

/** A tool folded behind its icon; `content` is drawn when it opens. */
function expand(icon: MapCornerTool, label: string, content: HTMLElement): HTMLElementTagNameMap["arcgis-expand"] {
  const element = document.createElement("arcgis-expand");
  element.expandIcon = icon;
  element.expandTooltip = label;
  element.label = label;
  element.group = "map-tools";
  element.placement = "bottom-end";
  // Beside a chat, not over it: an open tool never holds the keyboard, or what the user types next goes to it.
  element.focusTrapDisabled = true;
  element.append(content);
  return element;
}

export interface MapTools {
  opened(): MapCornerTool | null;
  open(tool: MapCornerTool | null): void;
}

export function addMapTools(view: MapView): MapTools {
  const legend = document.createElement("arcgis-legend");
  const layers = document.createElement("arcgis-layer-list");
  legend.view = view;
  layers.view = view;
  const tools: Record<MapCornerTool, HTMLElementTagNameMap["arcgis-expand"]> = { legend: expand("legend", "Legend", legend), layers: expand("layers", "Layers", layers) };
  view.ui.add([tools.legend, tools.layers], "top-right");
  // What a tool opens is as large as the map leaves below its button, so it never covers the page beside the map.
  const fit = () => {
    const map = view.container?.getBoundingClientRect();
    if (!map || map.height === 0) return;
    for (const [name, content] of [["legend", legend], ["layers", layers]] as const) {
      const below = map.bottom - tools[name].getBoundingClientRect().bottom;
      content.style.display = "block";
      content.style.overflow = "auto";
      content.style.maxHeight = `${Math.max(120, below - MARGIN * 2)}px`;
      content.style.maxWidth = `${Math.max(160, Math.min(MAX_WIDTH, map.width - MARGIN * 2))}px`;
    }
  };
  if (view.container) new ResizeObserver(fit).observe(view.container);
  return {
    opened: () => (Object.keys(tools) as MapCornerTool[]).find((tool) => tools[tool].expanded) ?? null,
    open(tool) {
      for (const [name, element] of Object.entries(tools)) element.expanded = name === tool;
    },
  };
}
