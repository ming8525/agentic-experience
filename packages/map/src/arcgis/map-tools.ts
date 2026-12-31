/**
 * The map's own buttons: zoom, and Home, back to all of what the web map opens on, whatever room the map has now.
 * Nothing else is drawn on the map, so its corners are the workspace's
 * (launchers). The user's hand on them is as a pan is: no model is asked.
 */

// Calcite's tokens: without them the components draw no background.
import "@esri/calcite-components/main.css";
import "@arcgis/map-components/components/arcgis-home";
import "@arcgis/map-components/components/arcgis-zoom";
import Viewpoint from "@arcgis/core/Viewpoint.js";
import type WebMap from "@arcgis/core/WebMap.js";
import type MapView from "@arcgis/core/views/MapView.js";

export function addMapTools(view: MapView, map: WebMap): void {
  const zoom = document.createElement("arcgis-zoom");
  const home = document.createElement("arcgis-home");
  zoom.view = view;
  home.view = view;
  // Left to itself it keeps the scale the view opened at, which crops the extent once panels narrow the map. With no scale, the extent is fitted.
  const opens = map.initialViewProperties?.viewpoint;
  if (opens?.targetGeometry?.type === "extent") home.viewpoint = new Viewpoint({ targetGeometry: opens.targetGeometry.clone(), rotation: opens.rotation });
  // The view's own zoom is the deprecated widget; the components are drawn alike.
  view.ui.remove("zoom");
  view.ui.add([zoom, home], "top-left");
}
