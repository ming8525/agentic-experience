import Map from "@arcgis/core/Map.js";
import GeoJSONLayer from "@arcgis/core/layers/GeoJSONLayer.js";
import MapView from "@arcgis/core/views/MapView.js";

/** A local world overview before a web map is bound. Never exposed as an app layer or model context. */
export function openDefaultBasemap(container: HTMLDivElement, url: string) {
  const layer = new GeoJSONLayer({
    url, copyright: "Natural Earth", popupEnabled: false,
    renderer: { type: "simple", symbol: { type: "simple-fill", color: "#e5ebe3", outline: { color: "#a3b2ac", width: 0.6 } } },
  });
  const map = new Map({ basemap: { baseLayers: [layer] } });
  const view = new MapView({ container, map,
    extent: { xmin: -183, ymin: -60, xmax: 183, ymax: 84, spatialReference: { wkid: 4326 } },
    spatialReference: { wkid: 4326 }, background: { color: "#d0e4ec" },
    constraints: { minScale: 240_000_000, maxScale: 5_000_000, snapToZoom: false } });
  return { ready: view.whenLayerView(layer), destroy: () => view.destroy() };
}
