/**
 * The map, as far as a conversation needs it.
 *
 * Everything that touches `@arcgis/core` sits behind this interface, for two
 * reasons. The tools that turn a model's call into a query — validating
 * names, folding in the active filter, formatting dates, writing the result
 * where a surface can bind it — are the part worth testing, and they can be
 * tested against a fake without a browser, a network or the SDK. And the map
 * is a capability of the app rather than a component of it: nothing above
 * this line knows whether the features come from a hosted service, a
 * client-side layer or a test.
 *
 * It knows layers and fields, never a particular map. Which map is the app's
 * binding; what is in it is read from here at runtime.
 */

export type FieldType = "oid" | "string" | "integer" | "double" | "date" | "other";

export interface FieldInfo {
  readonly name: string;
  /** Only when it says more than the name; many services alias a field to itself. */
  readonly alias?: string;
  readonly type: FieldType;
  /** A coded-value domain, when the field has one: the stored code and what it means. */
  readonly codes?: readonly { readonly code: string | number; readonly name: string }[];
}

export interface LayerInfo {
  /** The operational layer's id in the web map. Stable for the life of the map. */
  readonly id: string;
  readonly title: string;
  readonly geometryType: string;
  readonly objectIdField: string;
  readonly fields: readonly FieldInfo[];
}

export type StatisticType = "count" | "sum" | "avg" | "min" | "max" | "stddev" | "var";

export interface StatisticSpec {
  readonly type: StatisticType;
  readonly field: string;
  /** The output column's name. */
  readonly as: string;
}

/** One query, already validated against the layer's fields. */
export interface PortQuery {
  readonly where: string;
  readonly outFields: readonly string[];
  readonly orderBy?: readonly string[];
  readonly num?: number;
  readonly groupBy?: readonly string[];
  readonly statistics?: readonly StatisticSpec[];
  /** Restrict to the view's current extent. */
  readonly inView?: boolean;
}

export type Row = Readonly<Record<string, unknown>>;

/** The current view, in WGS84, rounded for a prompt rather than for geometry. */
export interface ViewState {
  readonly extent: readonly [xmin: number, ymin: number, xmax: number, ymax: number];
  readonly scale: number;
}

export interface MapPort {
  readonly layers: readonly LayerInfo[];
  /** Attribute rows; a feature row always carries the layer's object id field. */
  query(layerId: string, query: PortQuery): Promise<readonly Row[]>;
  count(layerId: string, where: string, inView?: boolean): Promise<number>;
  /** Sets or clears (null) what the layer draws. */
  setFilter(layerId: string, where: string | null): Promise<void>;
  filterOf(layerId: string): string | null;
  /** Replaces whatever is highlighted with these features. An empty list clears it. */
  highlight(layerId: string, objectIds: readonly number[]): Promise<void>;
  /** Moves the view to these features, or to everything `where` matches. */
  goTo(layerId: string, target: { readonly objectIds: readonly number[] } | { readonly where: string }): Promise<void>;
  viewState(): ViewState;
}

/** Which web map: all an app stores about its map. */
export interface WebMapBinding {
  /** e.g. https://devext.arcgis.com */
  readonly portal: string;
  readonly itemId: string;
}
