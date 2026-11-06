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
import * as webMercatorUtils from "@arcgis/core/geometry/support/webMercatorUtils.js";
import type FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import type Field from "@arcgis/core/layers/support/Field.js";
import Query from "@arcgis/core/rest/support/Query.js";
import StatisticDefinition from "@arcgis/core/rest/support/StatisticDefinition.js";
import { executeForCount, executeQueryJSON } from "@arcgis/core/rest/query.js";
import MapView from "@arcgis/core/views/MapView.js";
import WebMap from "@arcgis/core/WebMap.js";

import type { FieldInfo, FieldType, LayerInfo, MapPort, PortQuery, Row } from "../port.js";

export interface WebMapBinding {
  /** e.g. https://devext.arcgis.com */
  readonly portal: string;
  readonly itemId: string;
}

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

  function buildQuery(layer: FeatureLayer, spec: PortQuery): Query {
    const query = new Query({
      where: spec.where,
      outFields: spec.statistics ? undefined : [layer.objectIdField, ...spec.outFields],
      returnGeometry: false,
    });
    if (spec.orderBy) query.orderByFields = [...spec.orderBy];
    if (spec.num !== undefined) query.num = spec.num;
    if (spec.statistics) {
      query.outStatistics = spec.statistics.map((stat) => new StatisticDefinition({
        statisticType: stat.type,
        onStatisticField: stat.field,
        outStatisticFieldName: stat.as,
      }));
      if (spec.groupBy) query.groupByFieldsForStatistics = [...spec.groupBy];
    }
    if (spec.inView) {
      query.geometry = view.extent;
      query.spatialRelationship = "intersects";
    }
    return query;
  }

  async function extentOf(layer: FeatureLayer, query: Query): Promise<Extent | null> {
    const { extent } = await layer.queryExtent(query);
    return extent ?? null;
  }

  const port: MapPort = {
    layers: layers.map(layerInfo),
    async query(layerId, spec) {
      const layer = layerOf(layerId);
      const result = await executeQueryJSON(endpoint(layer), buildQuery(layer, spec));
      return result.features.map((feature) => ({ ...feature.attributes }) as Row);
    },
    async count(layerId, where, inView) {
      const layer = layerOf(layerId);
      const query = new Query({ where });
      if (inView) {
        query.geometry = view.extent;
        query.spatialRelationship = "intersects";
      }
      return executeForCount(endpoint(layer), query);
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
