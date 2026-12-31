/**
 * The port over a real web map, with `@arcgis/core`.
 *
 * Queries go to the layer's service directly (`rest/query`) rather than through
 * `FeatureLayer.queryFeatures`, which folds in the layer's own
 * `definitionExpression`. That would make "how many features are there" answer
 * with the filtered count, and would leave the session unable to say what a
 * filter hid. So the port's queries ignore filters, and the session decides
 * when one applies — and tells the model it did.
 *
 * What the web map's author wrote as a layer's definition expression is not a
 * filter but the layer itself (`LayerInfo.scope`): read once when the map
 * opens, and put into every query, count, shape and filter here, so the
 * session never sees the features it leaves out and cannot clear it.
 *
 * A subtype group's sublayers are layers here, each its group's features of one
 * subtype: asked of the group's service, scoped to its code, and filtered
 * through the group's definition expression, which its layer view draws.
 *
 * This file, `layer-info.ts` and `queries.ts` are checked only in a browser.
 * Everything that decides anything is in `session.ts` and `session/`, against
 * the interface.
 */

import esriConfig from "@arcgis/core/config.js";
import EsriError from "@arcgis/core/core/Error.js";
import * as reactiveUtils from "@arcgis/core/core/reactiveUtils.js";
import Extent from "@arcgis/core/geometry/Extent.js";
import Point from "@arcgis/core/geometry/Point.js";
import Polygon from "@arcgis/core/geometry/Polygon.js";
import Graphic from "@arcgis/core/Graphic.js";
import * as webMercatorUtils from "@arcgis/core/geometry/support/webMercatorUtils.js";
import type FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import type SubtypeGroupLayer from "@arcgis/core/layers/SubtypeGroupLayer.js";
import type AttachmentInfo from "@arcgis/core/rest/query/support/AttachmentInfo.js";
import esriRequest from "@arcgis/core/request.js";
import GraphicsLayer from "@arcgis/core/layers/GraphicsLayer.js";
import Query from "@arcgis/core/rest/support/Query.js";
import { executeForCount, executeQueryJSON, executeTopFeaturesQuery } from "@arcgis/core/rest/query.js";
import { addressToLocations } from "@arcgis/core/rest/locator.js";
import PictureMarkerSymbol from "@arcgis/core/symbols/PictureMarkerSymbol.js";
import MapView from "@arcgis/core/views/MapView.js";
import WebMap from "@arcgis/core/WebMap.js";
import SketchViewModel from "@arcgis/core/widgets/Sketch/SketchViewModel.js";

import { baselineProblem } from "../baseline.js";
import { fetchUpTo } from "../paging.js";
import { placeCandidate } from "../place-candidate.js";
import type {
  Condition, DrawnShape, DrawTool, MapPort, PlaceCandidate, PlacePoint, ViewExtent, WebMapBinding,
  Viewpoint,
} from "../port.js";
import { zoomScale } from "../zoom.js";
import { compileArcade } from "./arcade.js";
import { layerEndpoint, layerInfo, queriedLayers, serviceOf, subtypeClause, type QueriedLayer } from "./layer-info.js";
import { legendOf } from "./legend.js";
import { addMapTools } from "./map-tools.js";
import { authorizePortal, type PortalCredential } from "./portal-request.js";
import { createMarkLayers } from "./marks.js";
import { createQueries, namedColumns, within } from "./queries.js";

export interface OpenedMap {
  readonly view: MapView;
  readonly port: MapPort;
  readonly title: string;
  readonly snippet?: string;
  destroy(): void;
}

/** Candidates a geocode asks for: enough to tell a clear match from an ambiguous name. */
const PLACE_CANDIDATES = 3;

/** The portal's geocoder, by its helper services: the World Geocoding Service when listed. */
function geocoderOf(map: WebMap): string | undefined {
  const services = (map.portalItem?.portal?.helperServices as { geocode?: { name?: string; url?: string }[] } | undefined)?.geocode ?? [];
  return (services.find((service) => service.name === "ArcGIS World Geocoding Service") ?? services[0])?.url;
}

/** Roughly how far an extent spans corner to corner, in kilometres (haversine over its geographic corners). */
function acrossKm(extent: Extent): number | undefined {
  const geographic = extent.spatialReference.isWebMercator ? webMercatorUtils.webMercatorToGeographic(extent) as Extent : extent;
  if (!geographic.spatialReference.isGeographic) return undefined;
  const radians = Math.PI / 180;
  const [lat1, lat2] = [geographic.ymin * radians, geographic.ymax * radians];
  const h = Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(((geographic.xmax - geographic.xmin) * radians) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** How long after a drawing ends a click on the map is still the drawing's, not a click selecting a feature. */
const DRAWING_CLICK_MS = 400;

/** How far a shape around a feature reaches past it (`shapeAround`): a share of its size, and at least this around a point. */
const AROUND_SHARE = 0.1;
const AROUND_LEAST = { degrees: 0.0005, units: 50 };

/** Margin around features zoomed to, so the outermost are not on the view's edge. */
const FIT_MARGIN = 1.3;

export interface OpenMapOptions {
  readonly readCredential: () => PortalCredential;
  readonly signal: AbortSignal;
  /** Where the map looks as it opens, else where the web map does. */
  readonly view?: Viewpoint;
}

/** A failed load owns its half-open map too; it must not survive a retry or a map switch. */
async function loadWebMap(container: HTMLDivElement, binding: WebMapBinding, options: OpenMapOptions) {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([options.signal, lifetime.signal]);
  const removeAuth = authorizePortal(binding.portal, options.readCredential, signal);
  const map = new WebMap({ portalItem: { id: binding.itemId, portal: { url: binding.portal, authMode: "anonymous" } } });
  let view: MapView | undefined;
  let disposed = false;
  let timedOut = false;
  const destroy = () => {
    if (disposed) return;
    disposed = true;
    lifetime.abort();
    removeAuth();
    view?.destroy();
    map.destroy();
  };
  let aborted!: () => void;
  const cancellation = new Promise<never>((_resolve, reject) => {
    aborted = () => { destroy(); reject(new DOMException("Map loading cancelled.", "AbortError")); };
    signal.addEventListener("abort", aborted, { once: true });
  });
  const timer = setTimeout(() => { timedOut = true; destroy(); }, esriConfig.request.timeout || 62_000);
  try {
    const loaded = (async () => {
      signal.throwIfAborted();
      await map.load({ signal });
      signal.throwIfAborted();
      // A subtype group, loaded with its sublayers, which it makes from its service's subtypes.
      const services = map.allLayers.filter((layer) => layer.type === "feature" || layer.type === "subtype-group").toArray() as (FeatureLayer | SubtypeGroupLayer)[];
      await Promise.all(services.map(async (layer) => {
        try { await (layer.type === "subtype-group" ? layer.loadAll() : layer.load({ signal })); }
        catch {
          signal.throwIfAborted();
          throw new Error(`Layer “${layer.title ?? layer.id}” could not load. Check its service, your access to it and the connection.`);
        }
      }));
      signal.throwIfAborted();
      const layers = queriedLayers(services);
      const problem = baselineProblem(layers.map((layer) => ({
        title: layer.title ?? layer.id,
        supports: {
          query: layer.capabilities?.operations?.supportsQuery === true,
          statistics: layer.capabilities?.query?.supportsStatistics === true,
          orderBy: layer.capabilities?.query?.supportsOrderBy === true,
          sqlExpressions: layer.capabilities?.query?.supportsSqlExpression === true,
        },
      })));
      if (problem) throw new Error(problem);
      // Do not require loadAll: a failed basemap need not stop a usable feature layer.
      const { view: at } = options;
      view = new MapView({ container, map, ...(at ? { center: Point.fromJSON(at.center), scale: at.scale, rotation: at.rotation } : {}) });
      await view.when();
      signal.throwIfAborted();
      return { map, view, layers, destroy, title: map.portalItem?.title ?? binding.itemId, snippet: map.portalItem?.snippet?.trim() || undefined };
    })();
    return await Promise.race([loaded, cancellation]);
  } catch (error) {
    destroy();
    if (options.signal.aborted) throw new DOMException("Map loading cancelled.", "AbortError");
    if (timedOut) throw new Error("The map took too long to load. Check the connection and retry.");
    // Portal errors were sanitized by our interceptor; raw SDK errors are not shown.
    if (error instanceof Error) throw error;
    const cause = error instanceof EsriError ? error.details?.error ?? error : error;
    if (cause instanceof EsriError && cause.name === "portal:request") throw new Error(cause.message);
    throw new Error("The web map could not load. Check your access and connection, then retry.");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", aborted);
  }
}

/** Loads a web map into a container and returns the port over its feature layers. */
export async function openWebMap(container: HTMLDivElement, binding: WebMapBinding, options: OpenMapOptions): Promise<OpenedMap> {
  const { map, view, layers, destroy, title, snippet } = await loadWebMap(container, binding, options);
  addMapTools(view, map);
  /** Where the web map opens, for a conversation that starts over. */
  const start = ((options.view && map.initialViewProperties?.viewpoint) || view.viewpoint).clone();
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  /** Each layer's legend, drawn once: no tool changes a renderer. */
  const legends = new Map(await Promise.all(layers.map(async (layer) => [layer.id, await legendOf(layer)] as const)));
  /** Each service's definition expression as the web map came, its author's: a subtype group's is its sublayers'. */
  const ownScopes = new Map([...new Set(layers.map(serviceOf))].map((service) => [service, service.definitionExpression?.trim() ?? ""]));
  /** Each layer's scope: its service's as it came, and a sublayer's subtype. */
  const scopes = new Map(layers.map((layer) => {
    const own = ownScopes.get(serviceOf(layer)) ?? "";
    return [layer.id, layer.type === "subtype-sublayer" ? within(own, subtypeClause(layer)) : own];
  }));
  const scoped = (layer: QueriedLayer, where: string) => within(scopes.get(layer.id) ?? "", where);
  /** What the map draws of each layer and group, as the web map came; a sublayer is shown or hidden as a layer is. */
  const shown = () => [...map.allLayers.toArray(), ...layers.filter((layer) => layer.type === "subtype-sublayer")];
  const shownAtStart = new Map(shown().map((layer) => [layer, layer.visible]));
  /** This conversation's filter on each layer; what the layer draws is it within the scope. */
  const filters = new Map<string, Condition>();
  const filterListeners = new Set<(layerId: string) => void>();
  const viewListeners = new Set<() => void>();
  const visibilityListeners = new Set<() => void>();
  const clickListeners = new Set<(hit: { readonly layerId: string; readonly objectId: number } | null) => void>();

  // Once a pan or zoom ends, and only when it ends somewhere else: a view at rest is what a panel asks about.
  let restedAt = JSON.stringify(view.extent.toJSON());
  reactiveUtils.watch(() => view.stationary, (stationary) => {
    // A view being destroyed, as when another map opens, has no extent left.
    if (!stationary || !view.extent) return;
    const extent = JSON.stringify(view.extent.toJSON());
    if (extent === restedAt) return;
    restedAt = extent;
    for (const listener of viewListeners) listener();
  });
  // Whoever shows or hides a layer or a group: what each layer draws follows from them all.
  reactiveUtils.watch(() => shown().map((layer) => layer.visible).join(), () => {
    for (const listener of visibilityListeners) listener();
  });
  // Shapes users draw, each kept under the key it was drawn for, on a layer of their own that no layer list shows.
  const drawnLayer = new GraphicsLayer({ title: "Drawn", listMode: "hide" });
  // Under them, what the session marks and shows apart, then the place found.
  const marks = createMarkLayers(view, layerOf, scoped);
  const placeLayer = new GraphicsLayer({ title: "Place", listMode: "hide" });
  map.addMany([...marks.layers, placeLayer, drawnLayer]);
  const sketch = new SketchViewModel({ view, layer: drawnLayer, updateOnGraphicClick: false });
  /** The drawing under way, and when the last one ended: the clicks that draw select nothing. */
  let drawing: { readonly key: string; readonly tool: DrawTool; readonly done: (shape: DrawnShape | undefined) => void } | undefined;
  let drawingEnded = 0;
  const drawnUnder = (key: string) => drawnLayer.graphics.filter((graphic) => graphic.attributes?.["key"] === key).toArray();
  sketch.on("create", (event) => {
    const now = drawing;
    if (!now || (event.state !== "complete" && event.state !== "cancel")) return;
    if (event.state === "cancel") {
      // A drawing started meanwhile cancels this one, which is already let go; only the user's Escape ends one.
      setTimeout(() => {
        if (drawing !== now || sketch.activeTool) return;
        drawing = undefined;
        drawingEnded = Date.now();
        now.done(undefined);
      });
      return;
    }
    drawing = undefined;
    drawingEnded = Date.now();
    const geometry = event.graphic?.geometry;
    if (!event.graphic || !geometry) { now.done(undefined); return; }
    drawnLayer.removeMany(drawnUnder(now.key).filter((graphic) => graphic !== event.graphic));
    event.graphic.attributes = { key: now.key };
    const extent = geometry.extent;
    now.done({ tool: now.tool, geometry: geometry.toJSON() as DrawnShape["geometry"], ...(extent && extent.width > 0 ? { acrossKm: acrossKm(extent) } : {}) });
  });
  /** Lets go of the drawing under way, if any, as drawing nothing. */
  function dropDrawing(): void {
    const was = drawing;
    drawing = undefined;
    if (!was) return;
    drawingEnded = Date.now();
    sketch.cancel();
    was.done(undefined);
  }

  // The topmost feature of a layer the session knows, or nothing; a pan's drag is not a click, nor is drawing.
  view.on("click", (event) => {
    if (clickListeners.size === 0 || drawing || Date.now() - drawingEnded < DRAWING_CLICK_MS) return;
    void view.hitTest(event, { include: [...ownScopes.keys()] }).then(({ results }) => {
      let hit: { layerId: string; objectId: number } | null = null;
      for (const result of results) {
        if (result.type !== "graphic") continue;
        // A subtype group's feature is its sublayer's.
        const drawn = result.graphic.layer;
        const of = drawn?.type === "subtype-group" ? (drawn as SubtypeGroupLayer).findSublayerForFeature(result.graphic) : drawn;
        const layer = byId.get(String(of?.id ?? ""));
        const objectId = layer && result.graphic.attributes?.[layer.objectIdField];
        if (layer && typeof objectId === "number") { hit = { layerId: layer.id, objectId }; break; }
      }
      for (const listener of clickListeners) listener(hit);
    }, () => undefined);
  });

  function layerOf(id: string): QueriedLayer {
    const layer = byId.get(id);
    if (!layer) throw new Error(`no feature layer "${id}"`);
    return layer;
  }

  /** The attachments asked of each layer in one turn of the page's work: a list draws its rows' pictures together, asked at once. */
  const attachmentsAsked = new Map<string, { readonly ids: Set<number>; readonly infos: Promise<Record<string, AttachmentInfo[]>> }>();

  /** A feature's first attached image, asked with the others drawn with it, then fetched through the map's requests. */
  async function attachedImage(layerId: string, objectId: number): Promise<Blob | undefined> {
    const layer = layerOf(layerId);
    let batch = attachmentsAsked.get(layerId);
    if (!batch) {
      const ids = new Set<number>();
      const infos = new Promise((resolve) => setTimeout(resolve, 0)).then(() => {
        attachmentsAsked.delete(layerId);
        return layer.queryAttachments({ objectIds: [...ids] });
      });
      batch = { ids, infos };
      attachmentsAsked.set(layerId, batch);
    }
    batch.ids.add(objectId);
    const image = (await batch.infos)[String(objectId)]?.find((info) => info.contentType?.toLowerCase().startsWith("image/"));
    if (!image?.url) return undefined;
    const { data } = await esriRequest(image.url, { responseType: "blob" });
    return data instanceof Blob && data.type.toLowerCase().startsWith("image/") ? data : undefined;
  }

  const { shapeOf, placeFilter, applySpatial, buildQuery, buildTopQuery, extentOf } = createQueries(view, layerOf, scoped);

  const geocoder = geocoderOf(map);
  // The SDK's own search pin, as its goToAddress draws: a found place must not
  // look like a feature, and a plain circle did, on a layer drawn in circles.
  const assets = esriConfig.assetsPath?.endsWith("/") ? esriConfig.assetsPath : `${esriConfig.assetsPath}/`;
  const marker = new PictureMarkerSymbol({ url: `${assets}esri/images/search/search-symbol-32.png`, width: 24, height: 24 });

  const port: MapPort = {
    ...(geocoder ? {
      async geocode(text: string): Promise<readonly PlaceCandidate[]> {
        const candidates = await addressToLocations(geocoder, {
          address: { SingleLine: text },
          location: view.center,
          maxLocations: PLACE_CANDIDATES,
          outFields: ["Addr_type", "Match_addr"],
          outSpatialReference: view.spatialReference,
          forStorage: false,
        });
        return candidates.flatMap(({ address, attributes, score, location, extent }) => placeCandidate(text, {
          address, attributes, score, location: location?.toJSON(), ...(extent ? { extent: extent.toJSON(), acrossKm: acrossKm(extent) } : {}),
        }) ?? []);
      },
    } : {}),
    async showPlace(place, options) {
      const point = Point.fromJSON(place.point);
      placeLayer.removeAll();
      placeLayer.add(new Graphic({ geometry: point, symbol: marker }));
      if (!options?.stay) await view.goTo(place.extent ? Extent.fromJSON(place.extent) : point);
    },
    setMarks: marks.setMarks,
    setShown: marks.setShown,
    draw(key, tool, ready) {
      // One drawing at a time: another started lets the earlier go, as drawing nothing.
      dropDrawing();
      return new Promise((done) => {
        const entry = { key, tool, done };
        drawing = entry;
        void sketch.create(tool);
        // The tool loads before it takes a drag: until it is active, a drag would draw nothing.
        void reactiveUtils.whenOnce(() => sketch.activeTool === tool).then(() => { if (drawing === entry) ready?.(); });
      });
    },
    undraw(key) {
      if (drawing?.key === key) dropDrawing();
      drawnLayer.removeMany(drawnUnder(key));
    },
    drawAgain(key, shape) {
      port.undraw(key);
      const point = shape.tool === "point";
      drawnLayer.add(new Graphic({
        geometry: point ? Point.fromJSON(shape.geometry) : Polygon.fromJSON(shape.geometry), symbol: point ? sketch.pointSymbol : sketch.polygonSymbol, attributes: { key },
      }));
    },
    async shapeAround(layerId, objectId) {
      const geometry = await shapeOf({ layerId, objectIds: [objectId] }).catch(() => undefined);
      const point = geometry?.type === "point" ? geometry as Point : undefined;
      const box = point ? new Extent({ xmin: point.x, ymin: point.y, xmax: point.x, ymax: point.y, spatialReference: point.spatialReference }) : geometry?.extent;
      if (!box) return undefined;
      const pad = Math.max(box.spatialReference.isGeographic ? AROUND_LEAST.degrees : AROUND_LEAST.units, AROUND_SHARE * Math.max(box.width, box.height));
      const around = new Extent({ xmin: box.xmin - pad, ymin: box.ymin - pad, xmax: box.xmax + pad, ymax: box.ymax + pad, spatialReference: box.spatialReference });
      const across = acrossKm(around);
      return { tool: "rectangle", geometry: Polygon.fromExtent(around).toJSON() as DrawnShape["geometry"], ...(across !== undefined ? { acrossKm: across } : {}) };
    },
    compileArcade,
    async reset() {
      dropDrawing();
      drawnLayer.removeAll();
      view.selectionManager.clear();
      placeLayer.removeAll();
      await marks.clear();
      await Promise.all([...filters.keys()].map((layerId) => port.setFilter(layerId, null)));
      for (const [layer, visible] of shownAtStart) layer.visible = visible;
      await view.goTo(start);
    },
    layers: layers.map((layer) => layerInfo(layer, scopes.get(layer.id) ?? "")),
    async query(layerId, spec) {
      const layer = layerOf(layerId);
      const { topFilter } = spec;
      const rows = await fetchUpTo(spec.num, async (num) => {
        const result = topFilter
          ? await buildTopQuery(layer, { ...spec, topFilter }, num).then((query) => executeTopFeaturesQuery(layerEndpoint(layer), query, query.outSpatialReference ?? view.spatialReference))
          : await executeQueryJSON(layerEndpoint(layer), await buildQuery(layer, spec, num));
        return {
          rows: result.features.map((feature) => namedColumns(spec, { ...feature.attributes })),
          exceededTransferLimit: result.exceededTransferLimit === true,
        };
      });
      return [...rows];
    },
    async count(layerId, where, spatial) {
      const layer = layerOf(layerId);
      return executeForCount(layerEndpoint(layer), await applySpatial(new Query({ where: scoped(layer, where) }), spatial));
    },
    async setFilter(layerId, filter) {
      const layer = layerOf(layerId);
      if (layer.type === "subtype-sublayer") {
        if (filter?.spatial) throw new Error(`a filter on "${layer.title}" cannot keep features by place: its group's layer view draws one for all its sublayers`);
        if (filter) filters.set(layerId, filter);
        else filters.delete(layerId);
        // Each filtered sublayer of the group keeps its features its filter keeps, the others all of theirs.
        const group = layer.parent!;
        const kept = group.sublayers.toArray().flatMap((each) => {
          const where = filters.get(each.id)?.where.trim();
          return where && where !== "1=1" ? [`NOT (${subtypeClause(each)}) OR (${where})`] : [];
        });
        group.definitionExpression = within(ownScopes.get(group) ?? "", kept.map((each) => `(${each})`).join(" AND "));
      } else {
        const filterView = filter?.spatial ? await placeFilter(filter.spatial) : null;
        layer.definitionExpression = scoped(layer, filter?.where ?? "");
        if (filter) filters.set(layerId, filter);
        else filters.delete(layerId);
        (await view.whenLayerView(layer)).filter = filterView;
      }
      for (const listener of filterListeners) listener(layerId);
    },
    onFilterChange(listener) {
      filterListeners.add(listener);
      return () => filterListeners.delete(listener);
    },
    onVisibilityChange(listener) {
      visibilityListeners.add(listener);
      return () => visibilityListeners.delete(listener);
    },
    onFeatureClick(listener) {
      clickListeners.add(listener);
      return () => clickListeners.delete(listener);
    },
    legend: (layerId) => legends.get(layerId) ?? [],
    attachedImage,
    isVisible(layerId) {
      // Hidden itself, or in a group the user hid.
      for (let at: { visible?: boolean; parent?: unknown } | undefined = layerOf(layerId); at; at = at.parent as typeof at) {
        if (at.visible === false) return false;
      }
      return true;
    },
    setVisible(layerId, visible) {
      const layer = layerOf(layerId);
      layer.visible = visible;
      // Shown, it is drawn only once every group holding it is shown too.
      if (visible) for (let at = layer.parent as { visible?: boolean; parent?: unknown } | undefined; at && "visible" in at; at = at.parent as typeof at) at.visible = true;
    },
    filterOf(layerId) {
      layerOf(layerId);
      return filters.get(layerId) ?? null;
    },
    // The SDK's selection, which draws itself; its sources are the map's layers once the view is ready.
    async select(selection) {
      await view.when();
      const manager = view.selectionManager;
      manager.clear();
      for (const { layerId, objectIds } of selection) {
        const layer = layerOf(layerId);
        if (!manager.sources.includes(layer)) manager.sources.add(layer);
        manager.replace(layer, [...objectIds]);
      }
    },
    async goTo(layerId, target, options) {
      const layer = layerOf(layerId);
      const query = "objectIds" in target
        ? new Query({ objectIds: [...target.objectIds] })
        : await applySpatial(new Query({ where: scoped(layer, target.where) }), target.spatial);
      const found = await extentOf(layer, query);
      if (!found) return;
      // Features near a found place are shown with it: the place asked for, or the one the condition is measured from.
      const point = "objectIds" in target ? target.around : target.spatial && "point" in target.spatial.source ? target.spatial.source.point : undefined;
      const around = point ? Point.fromJSON(point) : null;
      const extent = around && around.spatialReference.equals(found.spatialReference) ? found.clone().union(new Extent({
        xmin: around.x, ymin: around.y, xmax: around.x, ymax: around.y, spatialReference: around.spatialReference,
      })) : found;
      // The scale that fits the features, measured against the view's own
      // extent and scale; a point has none, and keeps the view's.
      const fit = extent.width === 0 && extent.height === 0
        ? null
        : view.scale * FIT_MARGIN * Math.max(extent.width / view.extent.width, extent.height / view.extent.height);
      await view.goTo({ center: extent.center, scale: options?.keepScale ? view.scale : zoomScale(fit, view.scale, layer) });
    },
    async openPopup(layerId, objectId) {
      const layer = layerOf(layerId);
      // As its scope keeps it, whether or not the map's filter on the layer draws it.
      const query = new Query({ objectIds: [objectId], where: scoped(layer, "1=1"), outFields: ["*"], returnGeometry: true, outSpatialReference: view.spatialReference });
      const { features: [feature] } = await executeQueryJSON(layerEndpoint(layer), query);
      const geometry = feature?.geometry;
      if (!feature || !geometry) return false;
      // The layer's own pop-up, as a click on the feature would show it; a sublayer's feature may not carry it.
      feature.popupTemplate ??= layer.popupTemplate ?? null;
      const location = geometry.type === "point" ? geometry as Point : geometry.extent?.center;
      if (!location) return false;
      if (!view.extent.contains(location)) await view.goTo({ center: location, scale: view.scale });
      view.openPopup({ features: [feature], location });
      return true;
    },
    viewState() {
      const extent = view.extent;
      const geographic = extent.spatialReference.isWebMercator
        ? webMercatorUtils.webMercatorToGeographic(extent) as Extent
        : extent;
      return {
        extent: [geographic.xmin, geographic.ymin, geographic.xmax, geographic.ymax],
        scale: view.scale,
      };
    },
    viewpoint() {
      return { center: view.center.toJSON() as PlacePoint, scale: view.scale, rotation: view.rotation };
    },
    async setViewpoint({ center, scale, rotation }) {
      await view.goTo({ center: Point.fromJSON(center), scale, rotation }, { animate: false });
    },
    viewExtent() {
      return view.extent.toJSON() as ViewExtent;
    },
    onViewChange(listener) {
      viewListeners.add(listener);
      return () => viewListeners.delete(listener);
    },
  };

  return {
    view,
    port,
    title,
    snippet,
    destroy,
  };
}
