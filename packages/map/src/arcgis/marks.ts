/**
 * What the map draws apart from its layers for the session: features pinned with their names, and sets of features shown
 * in a colour each. Each on a layer of its own that no layer list shows, under the place found and the shapes users draw.
 */

import Color from "@arcgis/core/Color.js";
import type Geometry from "@arcgis/core/geometry/Geometry.js";
import Point from "@arcgis/core/geometry/Point.js";
import type Polygon from "@arcgis/core/geometry/Polygon.js";
import Graphic from "@arcgis/core/Graphic.js";
import GraphicsLayer from "@arcgis/core/layers/GraphicsLayer.js";
import { executeQueryJSON } from "@arcgis/core/rest/query.js";
import Query from "@arcgis/core/rest/support/Query.js";
import SimpleFillSymbol from "@arcgis/core/symbols/SimpleFillSymbol.js";
import SimpleLineSymbol from "@arcgis/core/symbols/SimpleLineSymbol.js";
import SimpleMarkerSymbol from "@arcgis/core/symbols/SimpleMarkerSymbol.js";
import TextSymbol from "@arcgis/core/symbols/TextSymbol.js";
import type MapView from "@arcgis/core/views/MapView.js";

import type { FeatureMark, ShownFeatures } from "../port.js";
import { layerEndpoint, type QueriedLayer } from "./layer-info.js";

/** A map pin, its point at the bottom: 24 units wide, 32 high. */
const PIN = "M12 0C5.4 0 0 5.2 0 11.6 0 20.3 12 32 12 32s12-11.7 12-20.4C24 5.2 18.6 0 12 0zm0 16.4a4.6 4.6 0 1 1 0-9.2 4.6 4.6 0 0 1 0 9.2z";
const PIN_COLOR = "#c92a2a";

export function createMarkLayers(view: MapView, layerOf: (id: string) => QueriedLayer, scoped: (layer: QueriedLayer, where: string) => string) {
  const shownLayer = new GraphicsLayer({ title: "Shown", listMode: "hide" });
  const marksLayer = new GraphicsLayer({ title: "Marks", listMode: "hide" });
  // Names apart from their pins: a name needs the map's fonts, and a pin is drawn whether or not they load.
  const namesLayer = new GraphicsLayer({ title: "Mark names", listMode: "hide" });

  /** Features by id, as their layer's scope keeps them and whatever the map's filter on it draws, in the view's reference. */
  async function shapesOf(layerId: string, objectIds: readonly number[]): Promise<Graphic[]> {
    if (objectIds.length === 0) return [];
    const layer = layerOf(layerId);
    const query = new Query({ objectIds: [...objectIds], where: scoped(layer, "1=1"), outFields: [layer.objectIdField], returnGeometry: true, outSpatialReference: view.spatialReference });
    return (await executeQueryJSON(layerEndpoint(layer), query)).features;
  }

  // One change at a time, in the order asked: a later state never lands under an earlier one still fetching its shapes.
  let changing: Promise<void> = Promise.resolve();
  const inTurn = (change: () => Promise<void>): Promise<void> => {
    changing = changing.then(change, change);
    return changing;
  };

  /** Where a feature's pin stands: the point, or inside the area, or the middle of a line. */
  const pinAt = (geometry: Geometry): Point | undefined => geometry.type === "point" ? geometry as Point
    : geometry.type === "polygon" ? (geometry as Polygon).centroid ?? geometry.extent?.center : geometry.extent?.center;
  const located = new Map<string, Point>();

  function setMarks(marks: readonly FeatureMark[]): Promise<void> {
    return inTurn(async () => {
      const missing = new Map<string, number[]>();
      for (const { layerId, objectId } of marks) {
        if (!located.has(`${layerId}:${objectId}`)) missing.set(layerId, [...missing.get(layerId) ?? [], objectId]);
      }
      await Promise.all([...missing].map(async ([layerId, ids]) => {
        const idField = layerOf(layerId).objectIdField;
        for (const feature of await shapesOf(layerId, ids)) {
          const at = feature.geometry && pinAt(feature.geometry);
          if (at) located.set(`${layerId}:${feature.attributes?.[idField]}`, at);
        }
      }));
      const placed = marks.flatMap((mark) => {
        const at = located.get(`${mark.layerId}:${mark.objectId}`);
        return at ? [{ at, name: mark.name }] : [];
      });
      marksLayer.removeAll();
      namesLayer.removeAll();
      marksLayer.addMany(placed.map(({ at }) => new Graphic({
        geometry: at, symbol: new SimpleMarkerSymbol({ style: "path", path: PIN, color: PIN_COLOR, size: 26, yoffset: 13, outline: { color: "white", width: 1 } }),
      })));
      namesLayer.addMany(placed.map(({ at, name }) => new Graphic({
        geometry: at, symbol: new TextSymbol({ text: name, color: "#1b2b34", haloColor: "white", haloSize: 1.5, yoffset: 30, font: { size: 11, weight: "bold" } }),
      })));
    });
  }

  const drawnSets = new Map<string, { readonly signature: string; readonly graphics: Graphic[] }>();

  function symbolOf(geometry: Geometry, color: string) {
    if (geometry.type === "point" || geometry.type === "multipoint") return new SimpleMarkerSymbol({ style: "circle", color, size: 10, outline: { color: "white", width: 1.5 } });
    if (geometry.type === "polyline") return new SimpleLineSymbol({ color, width: 3 });
    const fill = new Color(color);
    fill.a = 0.25;
    return new SimpleFillSymbol({ color: fill, outline: { color, width: 2 } });
  }

  function setShown(sets: readonly ShownFeatures[]): Promise<void> {
    return inTurn(async () => {
      const wanted = new Map(sets.map((set) => [set.key, { set, signature: JSON.stringify([set.layerId, set.objectIds, set.color]) }]));
      for (const [key, drawn] of [...drawnSets]) {
        if (wanted.get(key)?.signature === drawn.signature) continue;
        shownLayer.removeMany(drawn.graphics);
        drawnSets.delete(key);
      }
      await Promise.all([...wanted].filter(([key]) => !drawnSets.has(key)).map(async ([key, { set, signature }]) => {
        const graphics = (await shapesOf(set.layerId, set.objectIds)).flatMap((feature) => feature.geometry
          ? [new Graphic({ geometry: feature.geometry, symbol: symbolOf(feature.geometry, set.color) })] : []);
        drawnSets.set(key, { signature, graphics });
        shownLayer.addMany(graphics);
      }));
    });
  }

  return {
    layers: [shownLayer, marksLayer, namesLayer],
    setMarks,
    setShown,
    /** Draws none of them. */
    clear: (): Promise<void> => inTurn(async () => {
      marksLayer.removeAll();
      namesLayer.removeAll();
      shownLayer.removeAll();
      drawnSets.clear();
    }),
  };
}
