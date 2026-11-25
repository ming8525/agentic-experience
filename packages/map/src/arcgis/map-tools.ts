/**
 * The map's own tools, in its corner beside the zoom: a legend, and a layer
 * list where the user shows and hides layers. They are the user's hand on the
 * map, as a pan is: no model is asked, and a turn is told which layers are
 * hidden (`MapPort.isVisible`). One open at a time.
 */

import "@arcgis/map-components/components/arcgis-expand";
import "@arcgis/map-components/components/arcgis-layer-list";
import "@arcgis/map-components/components/arcgis-legend";
import type MapView from "@arcgis/core/views/MapView.js";

/** A tool folded behind its icon; `content` is drawn when it opens. */
function expand(icon: "legend" | "layers", label: string, content: HTMLElement): HTMLElement {
  const element = document.createElement("arcgis-expand");
  element.expandIcon = icon;
  element.expandTooltip = label;
  element.label = label;
  element.group = "map-tools";
  element.append(content);
  return element;
}

export function addMapTools(view: MapView): void {
  const legend = document.createElement("arcgis-legend");
  const layers = document.createElement("arcgis-layer-list");
  legend.view = view;
  layers.view = view;
  view.ui.add([expand("legend", "Legend", legend), expand("layers", "Layers", layers)], "top-right");
}
