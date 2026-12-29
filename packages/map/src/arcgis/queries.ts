/**
 * What the port asks a layer's service with: a where clause within the layer's scope, a source's shape, a query or a
 * top-features query with its place, a features' extent, and the answer read back under the names the query gave.
 */

import Extent from "@arcgis/core/geometry/Extent.js";
import type Geometry from "@arcgis/core/geometry/Geometry.js";
import Point from "@arcgis/core/geometry/Point.js";
import SpatialReference from "@arcgis/core/geometry/SpatialReference.js";
import * as geometryJson from "@arcgis/core/geometry/support/jsonUtils.js";
import * as projectOperator from "@arcgis/core/geometry/operators/projectOperator.js";
import * as unionOperator from "@arcgis/core/geometry/operators/unionOperator.js";
import FeatureFilter from "@arcgis/core/layers/support/FeatureFilter.js";
import Query from "@arcgis/core/rest/support/Query.js";
import StatisticDefinition from "@arcgis/core/rest/support/StatisticDefinition.js";
import { executeQueryJSON } from "@arcgis/core/rest/query.js";
import TopFeaturesQuery from "@arcgis/core/rest/support/TopFeaturesQuery.js";
import type MapView from "@arcgis/core/views/MapView.js";

import type { GeometrySource, PortQuery, Row, SpatialCondition, SpatialRelation } from "../port.js";
import { layerEndpoint, serviceOf, type QueriedLayer } from "./layer-info.js";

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

/** A where clause within a scope: both hold. */
export function within(scope: string, where: string): string {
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
  const stat = spec.outStatistics?.find((entry) => entry.outStatisticFieldName === match[1]);
  if (!stat || (layer.fields ?? []).some((field) => field.name.toLowerCase() === stat.onStatisticField.toLowerCase())) return term;
  return `${stat.statisticType.toUpperCase()}(${stat.onStatisticField})${direction}`;
}

const calculatedNamed = (spec: PortQuery, name: string) => spec.calculated?.find((entry) => entry.as === name);

/**
 * The row under the names the query gave the groups it calculates: a service names a group over an expression `EXPR_1`,
 * `EXPR_2`… in the order the expressions were grouped by. A column answered in another case (found live: a service asked
 * for `school_count` answered `SCHOOL_COUNT`) is read by the session, for every port (`rowsAsAsked`).
 */
export function namedColumns(spec: PortQuery, attributes: Record<string, unknown>): Row {
  if (spec.outStatistics && spec.groupByFieldsForStatistics) {
    spec.groupByFieldsForStatistics.filter((name) => calculatedNamed(spec, name)).forEach((name, index) => {
      const serviceName = `EXPR_${index + 1}`;
      if (!(serviceName in attributes)) return;
      attributes[name] = attributes[serviceName];
      delete attributes[serviceName];
    });
  }
  return attributes;
}

/**
 * The port's questions to the services over a view: `layerOf` reads a layer by id, `scoped` puts a where clause within
 * its scope.
 */
export function createQueries(view: MapView, layerOf: (id: string) => QueriedLayer, scoped: (layer: QueriedLayer, where: string) => string) {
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
      outFields: spec.outStatistics ? undefined : [
        ...uniqueFields([layer.objectIdField, ...spec.outFields]),
        ...(spec.calculated ?? []).map((column) => `${column.expression} AS ${column.as}`),
      ],
      returnGeometry: false,
    });
    if (spec.orderByFields) query.orderByFields = spec.orderByFields.map((term) => serviceOrderTerm(layer, term, spec));
    if (num !== undefined) query.num = num;
    if (spec.outStatistics) {
      query.outStatistics = spec.outStatistics.map((stat) => new StatisticDefinition({ ...stat }));
      if (spec.groupByFieldsForStatistics) {
        query.groupByFieldsForStatistics = spec.groupByFieldsForStatistics.map((name) => calculatedNamed(spec, name)?.expression ?? name);
      }
    }
    return applySpatial(query, spec.spatial);
  }

  /** The first features of each group, in one query the service answers (`queryTopFeatures`). */
  async function buildTopQuery(layer: QueriedLayer, spec: PortQuery & Required<Pick<PortQuery, "topFilter">>, num: number | undefined): Promise<TopFeaturesQuery> {
    const query = new TopFeaturesQuery({
      where: scoped(layer, spec.where),
      outFields: uniqueFields([layer.objectIdField, ...spec.outFields]),
      topFilter: { ...spec.topFilter, groupByFields: [...spec.topFilter.groupByFields], orderByFields: spec.topFilter.orderByFields.map((term) => serviceOrderTerm(layer, term, spec)) },
      returnGeometry: false,
    });
    if (spec.orderByFields) query.orderByFields = spec.orderByFields.map((term) => serviceOrderTerm(layer, term, spec));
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

  return { shapeOf, placeFilter, applySpatial, buildQuery, buildTopQuery, extentOf };
}
