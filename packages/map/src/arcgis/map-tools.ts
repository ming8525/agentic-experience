/**
 * The map's own buttons: zoom, and Home, back to where the web map opens.
 * Nothing else is drawn on the map, so its corners are the workspace's
 * (launchers). The user's hand on them is as a pan is: no model is asked.
 */

// Calcite's tokens: without them the components draw no background.
import "@esri/calcite-components/main.css";
import "@arcgis/map-components/components/arcgis-home";
import "@arcgis/map-components/components/arcgis-zoom";
import type MapView from "@arcgis/core/views/MapView.js";

export function addMapTools(view: MapView): void {
  const zoom = document.createElement("arcgis-zoom");
  const home = document.createElement("arcgis-home");
  zoom.view = view;
  home.view = view;
  // The view's own zoom is the deprecated widget; the components are drawn alike.
  view.ui.remove("zoom");
  view.ui.add([zoom, home], "top-left");
}
