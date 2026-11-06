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
 * This is the one file that is checked only in a browser. Everything that
 * decides anything is in `session.ts`, against the interface.
 */

import esriConfig from "@arcgis/core/config.js";
import type Extent from "@arcgis/core/geometry/Extent.js";
import type Geometry from "@arcgis/core/geometry/Geometry.js";
import * as unionOperator from "@arcgis/core/geometry/operators/unionOperator.js";
import * as webMercatorUtils from "@arcgis/core/geometry/support/webMercatorUtils.js";
import type FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import type Field from "@arcgis/core/layers/support/Field.js";
import Query from "@arcgis/core/rest/support/Query.js";
import StatisticDefinition from "@arcgis/core/rest/support/StatisticDefinition.js";
import { executeForCount, executeQueryJSON } from "@arcgis/core/rest/query.js";
import MapView from "@arcgis/core/views/MapView.js";
import WebMap from "@arcgis/core/WebMap.js";

import type { FieldInfo, FieldType, GeometrySource, LayerInfo, MapPort, PortQuery, Row, SpatialCondition, SpatialRelation, WebMapBinding } from "../port.js";

export interface OpenedMap {
  readonly view: MapView;
  readonly port: MapPort;
  readonly title: string;
  destroy(): void;
}

/**
 * Scale to show a single point at, where an extent has no size to fit.
 * Neighbourhood-sized: at 1:10,000 a point on a canvas basemap had nothing
 * around it to say where it was.
 */
const POINT_SCALE = 36_000;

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

function fieldInfo(field: Field): FieldInfo {
  const domain = field.domain;
  const codes = domain && domain.type === "coded-value"
    ? domain.codedValues.map((entry) => ({ code: entry.code, name: entry.name }))
    : undefined;
  return {
    name: field.name,
    ...(field.alias && field.alias !== field.name ? { alias: field.alias } : {}),
    type: fieldType(field),
    ...(codes ? { codes } : {}),
  };
}

function layerInfo(layer: FeatureLayer): LayerInfo {
  return {
    id: layer.id,
    title: layer.title ?? layer.id,
    geometryType: layer.geometryType ?? "none",
    objectIdField: layer.objectIdField,
    fields: (layer.fields ?? []).filter((field) => field.type !== "geometry").map(fieldInfo),
  };
}

/** The layer's REST endpoint, which `rest/query` addresses directly. */
function endpoint(layer: FeatureLayer): string {
  return layer.layerId === undefined || layer.layerId === null ? layer.url! : `${layer.url}/${layer.layerId}`;
}

/** Loads a web map into a container and returns the port over its feature layers. */
export async function openWebMap(container: HTMLDivElement, binding: WebMapBinding): Promise<OpenedMap> {
  esriConfig.portalUrl = binding.portal;
  const map = new WebMap({ portalItem: { id: binding.itemId } });
  const view = new MapView({ container, map });
  await view.when();
  await map.loadAll();

  const layers = map.allLayers
    .filter((layer): layer is FeatureLayer => layer.type === "feature")
    .toArray();
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  const highlights: { remove(): void }[] = [];

  function layerOf(id: string): FeatureLayer {
    const layer = byId.get(id);
    if (!layer) throw new Error(`no feature layer "${id}"`);
    return layer;
  }

  /** Source shapes, by source: a conversation asks about the same state or road more than once. */
  const shapes = new Map<string, Promise<Geometry>>();

  /** One geometry for a source, in the view's spatial reference: its features' shapes combined. */
  function shapeOf(source: GeometrySource): Promise<Geometry> {
    if ("view" in source) return Promise.resolve(view.extent.clone());
    const key = JSON.stringify(source);
    let shape = shapes.get(key);
    if (!shape) {
      shape = (async () => {
        const layer = layerOf(source.layerId);
        const query = new Query({ returnGeometry: true, outSpatialReference: view.spatialReference });
        if ("objectIds" in source) query.objectIds = [...source.objectIds];
        else query.where = source.where;
        const { features } = await executeQueryJSON(endpoint(layer), query);
        const geometries = features.map((feature) => feature.geometry).filter((geometry): geometry is NonNullable<typeof geometry> => !!geometry);
        if (geometries.length === 0) throw new Error(`no feature of "${layer.title}" with a shape matches the spatial source`);
        const combined = geometries.length === 1 ? geometries[0] : unionOperator.executeMany(geometries);
        if (!combined) throw new Error(`the shapes of "${layer.title}" could not be combined`);
        return combined as Geometry;
      })();
      shape.catch(() => shapes.delete(key));
      shapes.set(key, shape);
    }
    return shape;
  }

  async function applySpatial(query: Query, spatial: SpatialCondition | undefined): Promise<Query> {
    if (!spatial) return query;
    query.geometry = await shapeOf(spatial.source) as Query["geometry"];
    query.spatialRelationship = SERVICE_RELATION[spatial.relation];
    if (spatial.distance) {
      query.distance = spatial.distance.value;
      query.units = spatial.distance.units;
    }
    return query;
  }

  async function buildQuery(layer: FeatureLayer, spec: PortQuery): Promise<Query> {
    const query = new Query({
      where: spec.where,
      outFields: spec.statistics ? undefined : [layer.objectIdField, ...spec.outFields],
      returnGeometry: false,
    });
    if (spec.orderBy) query.orderByFields = [...spec.orderBy];
    // A spatial query asks for no record count and is cut here instead. Found
    // live: a MapServer asked for 200 cities within 20 miles of a road answered
    // 96 of 455, flagged exceededTransferLimit; without the count it returned
    // all 455, up to its page size, which is more than a result keeps.
    if (spec.num !== undefined && !spec.spatial) query.num = spec.num;
    if (spec.statistics) {
      query.outStatistics = spec.statistics.map((stat) => new StatisticDefinition({
        statisticType: stat.type,
        onStatisticField: stat.field,
        outStatisticFieldName: stat.as,
      }));
      if (spec.groupBy) query.groupByFieldsForStatistics = [...spec.groupBy];
    }
    return applySpatial(query, spec.spatial);
  }

  async function extentOf(layer: FeatureLayer, query: Query): Promise<Extent | null> {
    const { extent } = await layer.queryExtent(query);
    return extent ?? null;
  }

  const port: MapPort = {
    layers: layers.map(layerInfo),
    async query(layerId, spec) {
      const layer = layerOf(layerId);
      const result = await executeQueryJSON(endpoint(layer), await buildQuery(layer, spec));
      const rows = result.features.map((feature) => ({ ...feature.attributes }) as Row);
      return spec.num !== undefined ? rows.slice(0, spec.num) : rows;
    },
    async count(layerId, where, spatial) {
      const layer = layerOf(layerId);
      return executeForCount(endpoint(layer), await applySpatial(new Query({ where }), spatial));
    },
    async setFilter(layerId, where) {
      layerOf(layerId).definitionExpression = where ?? "";
    },
    filterOf(layerId) {
      return layerOf(layerId).definitionExpression || null;
    },
    async highlight(layerId, objectIds) {
      for (const handle of highlights.splice(0)) handle.remove();
      if (objectIds.length === 0) return;
      const layerView = await view.whenLayerView(layerOf(layerId));
      highlights.push(layerView.highlight([...objectIds]));
    },
    async goTo(layerId, target) {
      const layer = layerOf(layerId);
      // `queryExtent` on the layer, not the service: the extent comes back in
      // the view's spatial reference, which is what `goTo` wants.
      const query = "objectIds" in target
        ? new Query({ objectIds: [...target.objectIds] })
        : new Query({ where: target.where });
      const extent = await extentOf(layer, query);
      if (!extent) return;
      if (extent.width === 0 && extent.height === 0) {
        await view.goTo({ center: extent.center, scale: POINT_SCALE });
      } else {
        await view.goTo(extent.expand(1.3));
      }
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
  };

  return {
    view,
    port,
    title: map.portalItem?.title ?? binding.itemId,
    destroy: () => view.destroy(),
  };
}
