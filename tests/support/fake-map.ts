/**
 * A map port with no map behind it.
 *
 * It does not evaluate SQL — that is the service's job, and pretending to
 * would test a toy parser. It records every call, answers a query with rows
 * the test chose, and answers a count from a table of where clauses, so a test
 * can assert both what the session asked for and what it did with the answer.
 */

import { compileArcade } from "@agentic-workspace/map/arcgis/arcade.js";
import type { Condition, DrawnShape, LayerInfo, LegendEntry, MapPort, PlaceCandidate, PortQuery, Row, ViewExtent, Viewpoint, ViewState } from "@agentic-workspace/map/port.js";

/** A layer shaped like the ChicagoCr sample: truncated names, a date, a string boolean. */
export const CRIMES: LayerInfo = {
  id: "crimes",
  title: "ChicagoCr",
  geometryType: "point",
  objectIdField: "FID",
  fields: [
    { name: "FID", type: "oid" },
    { name: "Date", type: "date" },
    { name: "Primary_Ty", type: "string" },
    { name: "Location_D", type: "string", alias: "Location description" },
    { name: "Arrest", type: "string" },
    { name: "Year", type: "integer" },
  ],
};

export const VIEW_EXTENT: ViewExtent = { xmin: -87.94, ymin: 41.64, xmax: -87.52, ymax: 42.02, spatialReference: { wkid: 4326 } };

export const JUNE_6_2015 = Date.UTC(2015, 5, 6);

export interface FakeMap extends MapPort {
  readonly calls: { readonly method: string; readonly args: readonly unknown[] }[];
  /** Rows the next queries return, in order; the last one repeats. */
  rows: Row[][];
  /**
   * A field's common values, by field name, as the session reads them (all features, counted per the field, the 100 most
   * common first): answered from here, none where a test gives none, and recorded apart as "values", not taking `rows`.
   */
  values: Record<string, Row[]>;
  /** Counts by exact where clause; anything else counts 0. */
  counts: Record<string, number>;
  /** Thrown by the next query, once. */
  failNext: Error | null;
  filters: Map<string, Condition>;
  /** Layers hidden. */
  hidden: Set<string>;
  /** Groups hidden, each with the layers it holds. */
  hiddenGroups: Map<string, readonly string[]>;
  /** Each layer's legend; none where a test gives none. */
  legends: Map<string, readonly LegendEntry[]>;
  queries(): PortQuery[];
  /** The view comes to rest on `extent`, as a pan would leave it. */
  moveView(extent: ViewExtent): void;
  /** Where the view is, as it is saved and put back. */
  at: Viewpoint;
  /** The user clicks the map, on a feature or on nothing. */
  click(hit: { readonly layerId: string; readonly objectId: number } | null): void;
  /** How many follow the user's clicks now. */
  clickFollowers(): number;
  /** What the user draws next, when a drawing is started; undefined: they press Escape. */
  drawNext: DrawnShape | undefined;
  /** The shapes drawn on the map now, by the key each was drawn for. */
  drawnShapes: Map<string, DrawnShape>;
}

/** A rectangle a user drew over the sample map's centre. */
export const DRAWN_RECTANGLE: DrawnShape = {
  tool: "rectangle",
  geometry: { rings: [[[-87.7, 41.85], [-87.6, 41.85], [-87.6, 41.9], [-87.7, 41.9], [-87.7, 41.85]]], spatialReference: { wkid: 4326 } },
  acrossKm: 9.8,
};

/** A geocoder's best answer for a landmark near the sample map: a point, with an extent to show it in. */
export const STATION: PlaceCandidate = {
  name: "Union Station, 225 S Canal St, Chicago, Illinois, 60606",
  kind: "POI",
  score: 100,
  point: { x: -87.64, y: 41.879, spatialReference: { wkid: 4326 } },
  extent: { xmin: -87.645, ymin: 41.874, xmax: -87.635, ymax: 41.884, spatialReference: { wkid: 4326 } },
  acrossKm: 1.4,
};

/** `geocoder`: what every geocode answers; without it the portal names no geocoder. */
export function createFakeMap(layers: readonly LayerInfo[] = [CRIMES], geocoder?: readonly PlaceCandidate[]): FakeMap {
  const calls: { method: string; args: unknown[] }[] = [];
  const filterListeners = new Set<(layerId: string) => void>();
  const viewListeners = new Set<() => void>();
  const visibilityListeners = new Set<() => void>();
  const shownOrHidden = () => { for (const listener of visibilityListeners) listener(); };
  const clickListeners = new Set<(hit: { readonly layerId: string; readonly objectId: number } | null) => void>();
  let extent = VIEW_EXTENT;
  const view: ViewState = { extent: [-87.94, 41.64, -87.52, 42.02], scale: 144_448 };
  const fake: FakeMap = {
    layers,
    calls,
    rows: [[]],
    values: {},
    counts: {},
    failNext: null,
    filters: new Map(),
    hidden: new Set(),
    hiddenGroups: new Map(),
    legends: new Map(),
    queries: () => calls.filter((call) => call.method === "query").map((call) => call.args[1] as PortQuery),
    async query(layerId, query) {
      const [stat] = query.outStatistics ?? [];
      if (query.where === "1=1" && query.groupByFieldsForStatistics?.length === 1 && query.outFields.length === 1 && query.outStatistics?.length === 1
        && stat?.statisticType === "count" && stat.outStatisticFieldName === "count" && query.orderByFields?.join() === "count DESC" && query.num === 100 && !query.spatial) {
        calls.push({ method: "values", args: [layerId, query] });
        return fake.values[query.groupByFieldsForStatistics[0]!] ?? [];
      }
      calls.push({ method: "query", args: [layerId, query] });
      if (fake.failNext) {
        const error = fake.failNext;
        fake.failNext = null;
        throw error;
      }
      const rows = fake.rows.length > 1 ? fake.rows.shift()! : fake.rows[0]!;
      // As a service answers a feature query: every field asked on every row, null where the feature has no value.
      return query.outStatistics ? rows : rows.map((row) => ({ ...Object.fromEntries(query.outFields.map((name) => [name, null])), ...row }));
    },
    async count(layerId, where, inView) {
      calls.push({ method: "count", args: [layerId, where, inView] });
      return fake.counts[where] ?? 0;
    },
    async setFilter(layerId, filter) {
      calls.push({ method: "setFilter", args: [layerId, filter] });
      if (filter) fake.filters.set(layerId, filter);
      else fake.filters.delete(layerId);
      for (const listener of filterListeners) listener(layerId);
    },
    onFilterChange(listener) {
      filterListeners.add(listener);
      return () => filterListeners.delete(listener);
    },
    filterOf: (layerId) => fake.filters.get(layerId) ?? null,
    isVisible: (layerId) => !fake.hidden.has(layerId) && ![...fake.hiddenGroups.values()].some((held) => held.includes(layerId)),
    setVisible(layerId, visible) {
      calls.push({ method: "setVisible", args: [layerId, visible] });
      if (!visible) {
        fake.hidden.add(layerId);
      } else {
        fake.hidden.delete(layerId);
        for (const [group, held] of fake.hiddenGroups) if (held.includes(layerId)) fake.hiddenGroups.delete(group);
      }
      shownOrHidden();
    },
    legend: (layerId) => fake.legends.get(layerId) ?? [],
    async attachedImage(layerId, objectId) {
      calls.push({ method: "attachedImage", args: [layerId, objectId] });
      return undefined;
    },
    onVisibilityChange(listener) {
      visibilityListeners.add(listener);
      return () => visibilityListeners.delete(listener);
    },
    onFeatureClick(listener) {
      clickListeners.add(listener);
      return () => clickListeners.delete(listener);
    },
    clickFollowers: () => clickListeners.size,
    click(hit) {
      for (const listener of clickListeners) listener(hit);
    },
    async select(selection) {
      calls.push({ method: "select", args: [selection.map(({ layerId, objectIds }) => [layerId, objectIds])] });
    },
    async goTo(layerId, target, options) {
      calls.push({ method: "goTo", args: options ? [layerId, target, options] : [layerId, target] });
    },
    async openPopup(layerId, objectId) {
      calls.push({ method: "openPopup", args: [layerId, objectId] });
      return true;
    },
    viewState: () => view,
    at: { center: { x: -87.73, y: 41.83, spatialReference: { wkid: 4326 } }, scale: 144_448, rotation: 0 },
    viewpoint: () => fake.at,
    async setViewpoint(viewpoint) {
      calls.push({ method: "setViewpoint", args: [viewpoint] });
      fake.at = viewpoint;
    },
    viewExtent: () => extent,
    onViewChange(listener) {
      viewListeners.add(listener);
      return () => viewListeners.delete(listener);
    },
    moveView(to) {
      extent = to;
      for (const listener of viewListeners) listener();
    },
    ...(geocoder ? {
      async geocode(text: string) {
        calls.push({ method: "geocode", args: [text] });
        return geocoder;
      },
    } : {}),
    async showPlace(place, options) {
      calls.push({ method: "showPlace", args: options ? [place, options] : [place] });
    },
    async setMarks(marks) {
      calls.push({ method: "setMarks", args: [marks.map(({ layerId, objectId, name }) => [layerId, objectId, name])] });
    },
    async setShown(sets) {
      calls.push({ method: "setShown", args: [sets.map(({ key, layerId, objectIds, color }) => [key, layerId, objectIds, color])] });
    },
    drawNext: DRAWN_RECTANGLE,
    drawnShapes: new Map(),
    async draw(key, tool, ready) {
      calls.push({ method: "draw", args: [key, tool] });
      ready?.();
      const shape = fake.drawNext && { ...fake.drawNext, tool };
      if (shape) fake.drawnShapes.set(key, shape);
      return shape;
    },
    drawAgain(key, shape) {
      calls.push({ method: "drawAgain", args: [key] });
      fake.drawnShapes.set(key, shape);
    },
    undraw(key) {
      calls.push({ method: "undraw", args: [key] });
      fake.drawnShapes.delete(key);
    },
    async shapeAround(layerId, objectId) {
      calls.push({ method: "shapeAround", args: [layerId, objectId] });
      return DRAWN_RECTANGLE;
    },
    compileArcade,
    async reset() {
      calls.push({ method: "reset", args: [] });
      fake.filters.clear();
      fake.hidden.clear();
      fake.hiddenGroups.clear();
      fake.drawnShapes.clear();
      shownOrHidden();
      extent = VIEW_EXTENT;
    },
  };
  return fake;
}
