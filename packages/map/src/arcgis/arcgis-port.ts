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
 * This is the one file that is checked only in a browser. Everything that
 * decides anything is in `session.ts` and `session/`, against the interface.
 */

import esriConfig from "@arcgis/core/config.js";
import EsriError from "@arcgis/core/core/Error.js";
import * as reactiveUtils from "@arcgis/core/core/reactiveUtils.js";
import Extent from "@arcgis/core/geometry/Extent.js";
import type Geometry from "@arcgis/core/geometry/Geometry.js";
import Point from "@arcgis/core/geometry/Point.js";
import Polygon from "@arcgis/core/geometry/Polygon.js";
import SpatialReference from "@arcgis/core/geometry/SpatialReference.js";
import * as geometryJson from "@arcgis/core/geometry/support/jsonUtils.js";
import Graphic from "@arcgis/core/Graphic.js";
import * as projectOperator from "@arcgis/core/geometry/operators/projectOperator.js";
import * as unionOperator from "@arcgis/core/geometry/operators/unionOperator.js";
import * as webMercatorUtils from "@arcgis/core/geometry/support/webMercatorUtils.js";
import type FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import type SubtypeGroupLayer from "@arcgis/core/layers/SubtypeGroupLayer.js";
import type SubtypeSublayer from "@arcgis/core/layers/support/SubtypeSublayer.js";
import type AttachmentInfo from "@arcgis/core/rest/query/support/AttachmentInfo.js";
import esriRequest from "@arcgis/core/request.js";
import GraphicsLayer from "@arcgis/core/layers/GraphicsLayer.js";
import FeatureFilter from "@arcgis/core/layers/support/FeatureFilter.js";
import type Field from "@arcgis/core/layers/support/Field.js";
import type Layer from "@arcgis/core/layers/Layer.js";
import Query from "@arcgis/core/rest/support/Query.js";
import StatisticDefinition from "@arcgis/core/rest/support/StatisticDefinition.js";
import { executeForCount, executeQueryJSON, executeTopFeaturesQuery } from "@arcgis/core/rest/query.js";
import TopFeaturesQuery from "@arcgis/core/rest/support/TopFeaturesQuery.js";
import { addressToLocations } from "@arcgis/core/rest/locator.js";
import PictureMarkerSymbol from "@arcgis/core/symbols/PictureMarkerSymbol.js";
import MapView from "@arcgis/core/views/MapView.js";
import WebMap from "@arcgis/core/WebMap.js";
import SketchViewModel from "@arcgis/core/widgets/Sketch/SketchViewModel.js";

import { baselineProblem } from "../baseline.js";
import { fetchUpTo } from "../paging.js";
import type {
  Condition, DrawnShape, DrawTool, FieldInfo, FieldType, GeometrySource, LayerInfo, MapPort, NumberFormat, PlaceCandidate, PlacePoint, PopupInfo, PortQuery, Row, SpatialCondition, SpatialRelation, ViewExtent, WebMapBinding,
} from "../port.js";
import { zoomScale } from "../zoom.js";
import { compileArcade } from "./arcade.js";
import { legendOf } from "./legend.js";
import { addMapTools } from "./map-tools.js";
import { authorizePortal, type PortalCredential } from "./portal-request.js";

export interface OpenedMap {
  readonly view: MapView;
  readonly port: MapPort;
  readonly title: string;
  readonly snippet?: string;
  destroy(): void;
}

/** A layer the session asks: a feature layer, or a subtype group's sublayer. */
export type QueriedLayer = FeatureLayer | SubtypeSublayer;

/** The layer holding a layer's service, definition expression and layer view: itself, or a sublayer's group. */
function serviceOf(layer: QueriedLayer): FeatureLayer | SubtypeGroupLayer {
  return layer.type === "subtype-sublayer" ? layer.parent! : layer;
}

/** The map's layers the session asks, in the map's order, a subtype group's sublayers in its place; none loaded yet. */
export function queriedLayers(layers: readonly Layer[]): QueriedLayer[] {
  return layers.flatMap((layer): QueriedLayer[] => layer.type === "feature" ? [layer as FeatureLayer]
    : layer.type === "subtype-group" ? (layer as SubtypeGroupLayer).sublayers.toArray() : []);
}

/** The condition keeping a sublayer's features in its group's: its subtype. */
const subtypeClause = (layer: SubtypeSublayer) => `${layer.parent!.subtypeField} = ${layer.subtypeCode}`;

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

/**
 * The service's word for each relation. The service reads a relation from the
 * query geometry's side, so a feature *inside* the source is one the source
 * *contains*.
 */
const SERVICE_RELATION: Record<SpatialRelation, Query["spatialRelationship"]> = {
  intersects: "intersects",
  inside: "contains",
  contains: "within",
  touches: "touches",
};

function fieldType(field: Field): FieldType {
  switch (field.type) {
    case "oid":
      return "oid";
    case "string":
    case "guid":
    case "global-id":
      return "string";
    case "integer":
    case "small-integer":
    case "big-integer":
      return "integer";
    case "double":
    case "single":
      return "double";
    case "date":
    case "date-only":
    case "timestamp-offset":
      return "date";
    default:
      return "other";
  }
}

/** Past this a field's description is cut: it says what the field is, not a document. */
const DESCRIPTION_CHARACTERS = 200;

/**
 * A field's description as the service gives it: ArcGIS Online stores the one
 * an author writes as JSON (`{"value": …, "fieldValueType": …}`), others as text.
 */
function descriptionOf(field: Field): string | undefined {
  const raw = field.description?.trim();
  if (!raw) return undefined;
  let text = raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") text = String((parsed as { value?: unknown }).value ?? "").trim();
  } catch { /* plain text */ }
  if (!text) return undefined;
  return text.length > DESCRIPTION_CHARACTERS ? `${text.slice(0, DESCRIPTION_CHARACTERS - 1)}…` : text;
}

const sameName = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

/**
 * What a field's codes stand for: its coded-value domain, as the layer has it (a sublayer's, for its subtype), else the
 * layer's subtypes or types where the field holds their codes.
 */
function codesOf(layer: QueriedLayer, field: Field): FieldInfo["codes"] {
  const domain = layer.getFieldDomain(field.name) ?? field.domain;
  if (domain?.type === "coded-value") return domain.codedValues.map((entry) => ({ code: entry.code, name: entry.name }));
  const service = serviceOf(layer);
  if (sameName(service.subtypeField, field.name) && service.subtypes?.length) return service.subtypes.map((subtype) => ({ code: subtype.code, name: subtype.name }));
  if (layer.type === "feature" && sameName(layer.typeIdField, field.name) && layer.types?.length) return layer.types.map((type) => ({ code: type.id, name: type.name }));
  return undefined;
}

/** `popup`: the web map's pop-up fields, by name: a label, and a number's format. */
function fieldInfo(layer: QueriedLayer, field: Field, popup: ReadonlyMap<string, PopupField>): FieldInfo {
  const codes = codesOf(layer, field);
  const alias = field.alias && field.alias !== field.name ? field.alias : undefined;
  const label = popup.get(field.name)?.label?.trim();
  const description = descriptionOf(field);
  const type = fieldType(field);
  const dateKind = field.type === "date-only" || field.type === "timestamp-offset" ? field.type : undefined;
  const format = type === "integer" || type === "double" ? numberFormat(popup.get(field.name)?.format) : undefined;
  return {
    name: field.name,
    ...(alias ? { alias } : {}),
    ...(label && label !== field.name && label !== alias ? { label } : {}),
    ...(description && description !== alias && description !== label ? { description } : {}),
    type,
    ...(dateKind ? { dateKind } : {}),
    ...(codes ? { codes } : {}),
    ...(format ? { format } : {}),
  };
}

interface PopupField {
  readonly label?: string | null;
  readonly format?: { readonly places?: number | null; readonly digitSeparator?: boolean | null } | null;
}

/** A pop-up's number format, as far as it says one. */
function numberFormat(format: PopupField["format"]): NumberFormat | undefined {
  const places = typeof format?.places === "number" && Number.isInteger(format.places) && format.places >= 0 ? format.places : undefined;
  const grouping = typeof format?.digitSeparator === "boolean" ? format.digitSeparator : undefined;
  return places === undefined && grouping === undefined ? undefined : { ...(places !== undefined ? { places } : {}), ...(grouping !== undefined ? { grouping } : {}) };
}

/** At most this many fields a layer's pop-up is said to show. */
const POPUP_FIELDS = 24;

/** The `{field}`s of a pop-up's text, by name; null where one is an expression's or not a field. */
function namedFields(text: string, fields: ReadonlySet<string>): string[] | null {
  const named = [...text.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]!.trim());
  return named.every((name) => fields.has(name)) ? named : null;
}

/**
 * What a layer's pop-up shows of a feature: its title and fields, read from its template as the map's author set it.
 * Its fields are those its fields elements list, shown, and those its text names, in order; none where it is made by a
 * function or none was set, as the SDK's default lists every field.
 */
function popupOf(layer: QueriedLayer): PopupInfo | undefined {
  const template = layer.popupTemplate;
  if (!template || layer.popupEnabled === false) return undefined;
  // The object id identifies a feature to the service; no answer shows it as a detail.
  const fields = new Set((layer.fields ?? []).flatMap((field) => (field.type === "oid" ? [] : [field.name])));
  type Element = { readonly type?: string; readonly text?: string | null; readonly fieldInfos?: readonly { readonly fieldName?: string | null; readonly visible?: boolean | null }[] | null };
  const content = template.content as unknown;
  const elements: readonly Element[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content as Element[] : [];
  const shown = (infos: Element["fieldInfos"]) => (infos ?? []).flatMap((info) => (info.fieldName && info.visible !== false && fields.has(info.fieldName) ? [info.fieldName] : []));
  const listed = elements.flatMap((element) => element.type === "fields"
    ? shown(element.fieldInfos?.length ? element.fieldInfos : template.fieldInfos)
    : element.type === "text" && element.text ? namedFields(element.text, fields) ?? [] : []);
  const title = typeof template.title === "string" && template.title.trim() && namedFields(template.title, fields) ? template.title.trim() : undefined;
  const ordered = [...new Set(listed)].slice(0, POPUP_FIELDS);
  return ordered.length > 0 || title ? { ...(title ? { title } : {}), fields: ordered } : undefined;
}

/** A flag of the service's `advancedQueryCapabilities`, whose casing services disagree on. */
function advertises(layer: QueriedLayer, name: string): boolean {
  const capabilities = (serviceOf(layer).sourceJSON as { advancedQueryCapabilities?: Record<string, unknown> } | undefined)?.advancedQueryCapabilities ?? {};
  return Object.entries(capabilities).some(([key, value]) => key.toLowerCase() === name.toLowerCase() && value === true);
}

function layerInfo(layer: QueriedLayer, scope: string): LayerInfo {
  // What the map's author named each field in its pop-up, and how it shows a number; whether the pop-up shows it does not
  // decide what the model may use.
  const popup = new Map((layer.popupTemplate?.fieldInfos ?? []).flatMap((info) => info.fieldName ? [[info.fieldName, info as PopupField] as const] : []));
  const shows = popupOf(layer);
  return {
    id: layer.id,
    title: layer.title ?? layer.id,
    geometryType: layer.geometryType ?? "none",
    objectIdField: layer.objectIdField,
    fields: (layer.fields ?? []).filter((field) => field.type !== "geometry").map((field) => fieldInfo(layer, field, popup)),
    ...(advertises(layer, "supportsOutFieldSQLExpression") ? { outFieldExpressions: true } : {}),
    ...(layer.capabilities?.operations?.supportsQueryTopFeatures ? { topFeatures: true as const } : {}),
    ...(scope ? { scope } : {}),
    ...(layer.parent && "type" in layer.parent && (layer.parent.type === "group" || layer.parent.type === "subtype-group") ? { group: layer.parent.title ?? layer.parent.id } : {}),
    // Its group's layer view draws one place filter for all its sublayers alike.
    ...(layer.type === "subtype-sublayer" ? { placeFilters: false as const } : {}),
    ...(shows ? { popup: shows } : {}),
    ...(layer.capabilities?.data?.supportsAttachment ? { attachments: true as const } : {}),
  };
}

/** A where clause within a scope: both hold. */
function within(scope: string, where: string): string {
  const own = where.trim();
  if (!scope) return own;
  return !own || own === "1=1" ? scope : `(${scope}) AND (${own})`;
}

/**
 * Each field once, whatever its case. Found live: a MapServer given
 * `objectid,objectid` returns neither, and every locate button in the answer
 * then carried no id.
 */
function uniqueFields(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.filter((name) => {
    const key = name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * A service orders by a plain field's statistic by its output name, but refuses
 * the name of anything over an expression — a statistic or a calculated
 * column; it takes the expression itself: `MAX(<expression>) DESC`.
 */
function serviceOrderTerm(layer: QueriedLayer, term: string, spec: PortQuery): string {
  const match = /^(.*?)(\s+(?:ASC|DESC))?$/i.exec(term.trim())!;
  const direction = match[2] ?? "";
  const column = spec.calculated?.find((entry) => entry.as === match[1]);
  if (column) return `${column.expression}${direction}`;
  const stat = spec.statistics?.find((entry) => entry.as === match[1]);
  if (!stat || (layer.fields ?? []).some((field) => field.name.toLowerCase() === stat.field.toLowerCase())) return term;
  return `${stat.type.toUpperCase()}(${stat.field})${direction}`;
}

const calculatedNamed = (spec: PortQuery, name: string) => spec.calculated?.find((entry) => entry.as === name);

/**
 * The row under the names the query gave the groups it calculates: a service names a group over an expression `EXPR_1`,
 * `EXPR_2`… in the order the expressions were grouped by. A column answered in another case (found live: a service asked
 * for `school_count` answered `SCHOOL_COUNT`) is read by the session, for every port (`rowsAsAsked`).
 */
function namedColumns(spec: PortQuery, attributes: Record<string, unknown>): Row {
  if (spec.statistics && spec.groupBy) {
    spec.groupBy.filter((name) => calculatedNamed(spec, name)).forEach((name, index) => {
      const serviceName = `EXPR_${index + 1}`;
      if (!(serviceName in attributes)) return;
      attributes[name] = attributes[serviceName];
      delete attributes[serviceName];
    });
  }
  return attributes;
}

/** The layer's REST endpoint, which `rest/query` addresses directly: a sublayer's group's. */
export function layerEndpoint(layer: QueriedLayer): string {
  const service = serviceOf(layer);
  return service.layerId === undefined || service.layerId === null ? service.url! : `${service.url}/${service.layerId}`;
}

export interface OpenMapOptions {
  readonly readCredential: () => PortalCredential;
  readonly signal: AbortSignal;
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
      view = new MapView({ container, map });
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
  addMapTools(view);
  /** Where the web map opens, for a conversation that starts over. */
  const start = view.viewpoint.clone();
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
  map.add(drawnLayer);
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

  /** Source shapes, by source: a conversation asks about the same state or road more than once. */
  const shapes = new Map<string, Promise<Geometry>>();

  type FeaturesSource = Extract<GeometrySource, { layerId: string }>;

  const shapeKey = (source: FeaturesSource) => "objectIds" in source
    ? `${source.layerId}#${source.objectIds.join(",")}` : JSON.stringify(source);

  function keepShape(key: string, shape: Promise<Geometry>): Promise<Geometry> {
    shape.catch(() => shapes.delete(key));
    shapes.set(key, shape);
    return shape;
  }

  async function fetchShape(source: FeaturesSource): Promise<Geometry> {
    const layer = layerOf(source.layerId);
    const query = new Query({ returnGeometry: true, outSpatialReference: view.spatialReference });
    if ("objectIds" in source) query.objectIds = [...source.objectIds];
    else query.where = scoped(layer, source.where);
    const { features } = await executeQueryJSON(layerEndpoint(layer), query);
    const geometries = features.map((feature) => feature.geometry).filter((geometry): geometry is NonNullable<typeof geometry> => !!geometry);
    if (geometries.length === 0) throw new Error(`no feature of "${layer.title}" with a shape matches the spatial source`);
    const combined = geometries.length === 1 ? geometries[0] : unionOperator.unionExecuteMany(geometries);
    if (!combined) throw new Error(`the shapes of "${layer.title}" could not be combined`);
    return combined as Geometry;
  }

  /** One geometry for a source, in the view's spatial reference: its features' shapes combined. */
  function shapeOf(source: GeometrySource): Promise<Geometry> {
    if ("extent" in source) return Promise.resolve(Extent.fromJSON(source.extent));
    if ("point" in source) return Promise.resolve(Point.fromJSON(source.point));
    if ("drawn" in source) return Promise.resolve(geometryJson.fromJSON(source.drawn.geometry) as Geometry);
    const key = shapeKey(source);
    return shapes.get(key) ?? keepShape(key, fetchShape(source));
  }

  /**
   * A filter's place is drawn by the layer view (a FeatureFilter, as the SDK's
   * own feature effects do); its where clause, within the scope, is the
   * layer's definitionExpression.
   */
  async function placeFilter(spatial: SpatialCondition): Promise<FeatureFilter> {
    return new FeatureFilter({
      geometry: await shapeOf(spatial.source) as FeatureFilter["geometry"],
      spatialRelationship: SERVICE_RELATION[spatial.relation] as FeatureFilter["spatialRelationship"],
      ...(spatial.distance ? { distance: spatial.distance.value, units: spatial.distance.units } : {}),
    });
  }

  async function applySpatial<Q extends Query | TopFeaturesQuery>(query: Q, spatial: SpatialCondition | undefined): Promise<Q> {
    if (!spatial) return query;
    query.geometry = await shapeOf(spatial.source) as Query["geometry"];
    query.spatialRelationship = SERVICE_RELATION[spatial.relation];
    if (spatial.distance) {
      query.distance = spatial.distance.value;
      query.units = spatial.distance.units;
      // A hosted layer stored in feet measures a distance 3.28 times too far
      // unless the query names an output spatial reference that is not: 1 km
      // around a point counted the parks within 3,281 m. Degrees measure right.
      query.outSpatialReference = SpatialReference.WGS84;
    }
    return query;
  }

  async function buildQuery(layer: QueriedLayer, spec: PortQuery, num: number | undefined): Promise<Query> {
    const query = new Query({
      where: scoped(layer, spec.where),
      outFields: spec.statistics ? undefined : [
        ...uniqueFields([layer.objectIdField, ...spec.outFields]),
        ...(spec.calculated ?? []).map((column) => `${column.expression} AS ${column.as}`),
      ],
      returnGeometry: false,
    });
    if (spec.orderBy) query.orderByFields = spec.orderBy.map((term) => serviceOrderTerm(layer, term, spec));
    if (num !== undefined) query.num = num;
    if (spec.statistics) {
      query.outStatistics = spec.statistics.map((stat) => new StatisticDefinition({
        statisticType: stat.type,
        onStatisticField: stat.field,
        outStatisticFieldName: stat.as,
      }));
      if (spec.groupBy) query.groupByFieldsForStatistics = spec.groupBy.map((name) => calculatedNamed(spec, name)?.expression ?? name);
    }
    return applySpatial(query, spec.spatial);
  }

  /** The first features of each group, in one query the service answers (`queryTopFeatures`). */
  async function buildTopQuery(layer: QueriedLayer, spec: PortQuery & Required<Pick<PortQuery, "top">>, num: number | undefined): Promise<TopFeaturesQuery> {
    const query = new TopFeaturesQuery({
      where: scoped(layer, spec.where),
      outFields: uniqueFields([layer.objectIdField, ...spec.outFields]),
      topFilter: { groupByFields: [...spec.top.groupBy], topCount: spec.top.count, orderByFields: spec.top.orderBy.map((term) => serviceOrderTerm(layer, term, spec)) },
      returnGeometry: false,
    });
    if (spec.orderBy) query.orderByFields = spec.orderBy.map((term) => serviceOrderTerm(layer, term, spec));
    if (num !== undefined) query.num = num;
    return applySpatial(query, spec.spatial);
  }

  /**
   * The features' extent in the view's spatial reference. The service answers
   * in the layer's own, which `goTo` would project but a measurement against
   * the view's extent must not: a MapServer in degrees made five cities look a
   * few metres wide, and the view zoomed all the way in.
   */
  async function extentOf(layer: QueriedLayer, query: Query): Promise<Extent | null> {
    query.outSpatialReference = view.spatialReference;
    const { extent } = await serviceOf(layer).queryExtent(query);
    if (!extent) return null;
    if (extent.spatialReference.equals(view.spatialReference)) return extent;
    if (!projectOperator.projectIsLoaded()) await projectOperator.projectLoad();
    return (projectOperator.projectExecute(extent, view.spatialReference) as Extent | null) ?? null;
  }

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
        return candidates.flatMap((candidate) => {
          if (!candidate.location) return [];
          const attributes = (candidate.attributes ?? {}) as Record<string, unknown>;
          return [{
            name: String(attributes["Match_addr"] ?? candidate.address ?? text),
            kind: String(attributes["Addr_type"] ?? "unknown"),
            score: candidate.score ?? 0,
            point: candidate.location.toJSON() as PlacePoint,
            ...(candidate.extent ? { extent: candidate.extent.toJSON() as ViewExtent, acrossKm: acrossKm(candidate.extent) } : {}),
          }];
        });
      },
    } : {}),
    async showPlace(place) {
      const point = Point.fromJSON(place.point);
      view.graphics.removeAll();
      view.graphics.add(new Graphic({ geometry: point, symbol: marker }));
      await view.goTo(place.extent ? Extent.fromJSON(place.extent) : point);
    },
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
      view.graphics.removeAll();
      await Promise.all([...filters.keys()].map((layerId) => port.setFilter(layerId, null)));
      for (const [layer, visible] of shownAtStart) layer.visible = visible;
      await view.goTo(start);
    },
    layers: layers.map((layer) => layerInfo(layer, scopes.get(layer.id) ?? "")),
    async query(layerId, spec) {
      const layer = layerOf(layerId);
      const { top } = spec;
      const rows = await fetchUpTo(spec.num, async (num) => {
        const result = top
          ? await buildTopQuery(layer, { ...spec, top }, num).then((query) => executeTopFeaturesQuery(layerEndpoint(layer), query, query.outSpatialReference ?? view.spatialReference))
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
    async goTo(layerId, target) {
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
      await view.goTo({ center: extent.center, scale: zoomScale(fit, view.scale, layer) });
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
