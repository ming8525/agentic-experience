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
  /** The web map's name for it (its pop-up's label), when it says more than the name and the alias. */
  readonly label?: string;
  /** What the service says the field holds, when it says anything. */
  readonly description?: string;
  readonly type: FieldType;
  /** A date field holding a day alone or a moment with its offset, each a string, rather than a moment in milliseconds. */
  readonly dateKind?: "date-only" | "timestamp-offset";
  /** A coded-value domain, when the field has one: the stored code and what it means. */
  readonly codes?: readonly { readonly code: string | number; readonly name: string }[];
  /** How the web map's pop-up shows a number field, when it says: its decimals, and whether its digits are grouped. */
  readonly format?: NumberFormat;
}

export interface NumberFormat {
  readonly places?: number;
  readonly grouping?: boolean;
}

export interface LayerInfo {
  /** The operational layer's id in the web map. Stable for the life of the map. */
  readonly id: string;
  readonly title: string;
  readonly geometryType: string;
  readonly objectIdField: string;
  readonly fields: readonly FieldInfo[];
  /**
   * Whether a feature query may return SQL expressions as columns
   * (`supportsOutFieldSQLExpression`). True only when the service says so.
   */
  readonly outFieldExpressions?: boolean;
  /** Whether its service answers the first features of each group in one query (`supportsQueryTopFeatures`). */
  readonly topFeatures?: true;
  /**
   * Which of the service's features the web map keeps in this layer — its
   * author's definition expression. The layer is these features: every query,
   * count and filter is within them, and nothing in a conversation clears it.
   */
  readonly scope?: string;
  /** The title of the group layer holding it in the web map, when one does: a subtype group, for its sublayers. */
  readonly group?: string;
  /**
   * False where a filter on it cannot keep features by place, only by a where clause: a subtype sublayer, drawn by its
   * group's layer view, whose one place filter would keep its other sublayers' features by it too.
   */
  readonly placeFilters?: false;
  /** What the web map's pop-up shows of a feature, when it has one the map's author set. */
  readonly popup?: PopupInfo;
  /** The field the service names a feature by (its `displayField`), where it names one other than the object id. */
  readonly displayField?: string;
  /** The one field the map draws it by, when it does: its values each a symbol, or a number by size, colour or class. */
  readonly drawnBy?: { readonly field: string; readonly kind: "category" | "number" };
  /** Whether its features may hold files attached to them (`supportsAttachment`), such as photos. */
  readonly attachments?: true;
}

/** A layer's pop-up, as far as it is fields: what a map's user sees of a feature, as its author chose. */
export interface PopupInfo {
  /** Its title as written, each `{field}` a field's value; none where it has none, or it is made otherwise. */
  readonly title?: string;
  /** The fields it shows, in order, by name. */
  readonly fields: readonly string[];
}

/** A feature pinned on the map with the Host's name for it. */
export interface FeatureMark {
  readonly layerId: string;
  readonly objectId: number;
  readonly name: string;
}

/** Features drawn apart from their layer, as a set: `key` names it while it stays drawn. */
export interface ShownFeatures {
  readonly key: string;
  readonly layerId: string;
  readonly objectIds: readonly number[];
  /** A CSS colour, `#rrggbb`. */
  readonly color: string;
}

/** One entry of a layer's legend: what the map's author called a class of its symbols, and the symbol as an image. */
export interface LegendEntry {
  readonly label: string;
  /** The symbol drawn as an image (`data:image/...`), made by the map, never a model; "" where it could not be drawn. */
  readonly symbol: string;
}

export type StatisticType = "count" | "sum" | "avg" | "min" | "max" | "stddev" | "var";

/** One statistic, named as the SDK's `StatisticDefinition`. */
export interface StatisticSpec {
  readonly statisticType: StatisticType;
  /** A field, or a SQL expression over fields when the layer evaluates them. */
  readonly onStatisticField: string;
  /** The output column's name. */
  readonly outStatisticFieldName: string;
}

/**
 * How a layer's features relate to a source geometry, said from the side of the
 * features being queried: "inside" Colorado, "touches" Nevada. The service says
 * it from the other side (a city inside a state is the state *containing* it),
 * and a model given that vocabulary gets it backwards; the port translates.
 */
export type SpatialRelation = "intersects" | "inside" | "contains" | "touches";

export type DistanceUnit = "meters" | "kilometers" | "feet" | "miles";

/** A view's extent as it was, in the port's own terms; the session only keeps it. */
export interface ViewExtent {
  readonly xmin: number;
  readonly ymin: number;
  readonly xmax: number;
  readonly ymax: number;
  readonly spatialReference: Readonly<Record<string, unknown>>;
}

/** A point, in the port's own terms; the session only keeps it. */
export interface PlacePoint {
  readonly x: number;
  readonly y: number;
  readonly spatialReference: Readonly<Record<string, unknown>>;
}

/**
 * What the geocoder found for a name. A point, not a boundary: the extent is
 * only for showing it. Found with a single unstored request, so it may be shown
 * and used for this conversation; a saved workspace keeps it all the same, as a
 * demo (`saved-state.ts`).
 */
export interface PlaceCandidate {
  /** The geocoder's name for it: "Union Station, 225 S Canal St, Chicago, Illinois". */
  readonly name: string;
  /** What kind of match: POI, PointAddress, Locality… */
  readonly kind: string;
  /** 0–100. */
  readonly score: number;
  readonly point: PlacePoint;
  readonly extent?: ViewExtent;
  /** Roughly how far the extent spans, in kilometres: a canyon is not a station. */
  readonly acrossKm?: number;
}

/** How a user draws a shape on the map: a rectangle dragged, a polygon clicked corner by corner, a circle dragged from its centre, a point. */
export type DrawTool = "rectangle" | "polygon" | "circle" | "point";

export const DRAW_TOOLS: readonly DrawTool[] = ["rectangle", "polygon", "circle", "point"];

/** A shape a user drew on the map, in the port's own terms; the session only keeps it. */
export interface DrawnShape {
  readonly tool: DrawTool;
  readonly geometry: Readonly<Record<string, unknown>>;
  /** Roughly how far it spans, in kilometres; none for a point. */
  readonly acrossKm?: number;
}

/**
 * Where a spatial condition's shape comes from. Never a geometry the model
 * drew: it names features, and the port fetches and combines their shapes, or
 * the shape a user drew. The view is taken when it is named, so a condition
 * kept for later — a filter, a row to zoom to — means the place it meant then.
 */
export type GeometrySource =
  | { readonly layerId: string; readonly where: string }
  | { readonly layerId: string; readonly objectIds: readonly number[] }
  | { readonly extent: ViewExtent }
  /** `place`: the place found it is the point of, by its id, so it may be kept as that and found again, never as the point. */
  | { readonly point: PlacePoint; readonly place?: string }
  | { readonly drawn: DrawnShape };

export interface SpatialCondition {
  readonly source: GeometrySource;
  readonly relation: SpatialRelation;
  /** Buffers the source first: features within this distance of it. */
  readonly distance?: { readonly value: number; readonly units: DistanceUnit };
}

/**
 * Which features: a where clause and, optionally, a place. What a filter
 * keeps, what a result was asked for, what one row of it stands for.
 */
export interface Condition {
  readonly where: string;
  readonly spatial?: SpatialCondition;
}

/** One query, already validated against the layer's fields, named as the SDK's `Query`. */
export interface PortQuery {
  readonly where: string;
  readonly outFields: readonly string[];
  /**
   * Columns the service calculates: per feature in a feature query; in a
   * statistics query, groups that `groupByFieldsForStatistics` names. An order may name one.
   */
  readonly calculated?: readonly { readonly expression: string; readonly as: string }[];
  readonly orderByFields?: readonly string[];
  readonly num?: number;
  readonly groupByFieldsForStatistics?: readonly string[];
  readonly outStatistics?: readonly StatisticSpec[];
  readonly spatial?: SpatialCondition;
  /**
   * The first `topCount` features of each group of `groupByFields`, as its `orderByFields` rank them; the query's own
   * orders them all. Asked only of a layer whose service answers it (`LayerInfo.topFeatures`).
   */
  readonly topFilter?: { readonly groupByFields: readonly string[]; readonly topCount: number; readonly orderByFields: readonly string[] };
}

export type Row = Readonly<Record<string, unknown>>;

/** An Arcade expression compiled, a row as `$feature`: the columns it reads (lower case), whether it reaches for data, a run. */
export interface ArcadeRun {
  readonly fieldsUsed: readonly string[];
  readonly isAsync: boolean;
  /**
   * Its value for one row; throws Arcade's message when it fails. `fields` type the row's columns that hold their values,
   * so a date is a date and a code has its name (`DomainName`); a column of none is as it is, so a date is a number.
   */
  run(row: Row, fields?: readonly FieldInfo[]): unknown;
}

/** Where the view is, to be put back there whatever room the map then has. */
export interface Viewpoint {
  readonly center: PlacePoint;
  readonly scale: number;
  readonly rotation: number;
}

/** The current view, in WGS84, rounded for a prompt rather than for geometry. */
export interface ViewState {
  readonly extent: readonly [xmin: number, ymin: number, xmax: number, ymax: number];
  readonly scale: number;
}

export interface MapPort {
  readonly layers: readonly LayerInfo[];
  /** Attribute rows; a feature row always carries the layer's object id field. */
  query(layerId: string, query: PortQuery): Promise<readonly Row[]>;
  count(layerId: string, where: string, spatial?: SpatialCondition): Promise<number>;
  /** Sets or clears (null) what the layer draws, within its scope: a where clause and a place. */
  setFilter(layerId: string, filter: Condition | null): Promise<void>;
  /** The filter this conversation set. The web map's own expression is the layer's scope, not a filter. */
  filterOf(layerId: string): Condition | null;
  /**
   * Whether the layer is shown: it, or a group holding it, may be hidden by a
   * tool or a click. A hidden layer is still queried; nothing of it is drawn.
   */
  isVisible(layerId: string): boolean;
  /** Shows the layer, and any group holding it that is hidden, or hides the layer alone. */
  setVisible(layerId: string, visible: boolean): void;
  /** The layer's legend as the map draws it, read once when it opened: an entry per class of its renderer, none where it has none. */
  legend(layerId: string): readonly LegendEntry[];
  /** Calls `listener` each time a layer, or a group holding one, is shown or hidden, whoever did it. */
  onVisibilityChange(listener: () => void): () => void;
  /** Calls `listener` with a layer's id each time its filter is set or cleared, whoever did it. */
  onFilterChange(listener: (layerId: string) => void): () => void;
  /**
   * Calls `listener` each time the user clicks the map: with the feature of a
   * layer the click hit, topmost first, or with null when it hit none.
   */
  onFeatureClick(listener: (hit: { readonly layerId: string; readonly objectId: number } | null) => void): () => void;
  /** Makes the map's selection exactly these: each layer's features listed, and none of any other layer. */
  select(selection: readonly { readonly layerId: string; readonly objectIds: readonly number[] }[]): Promise<void>;
  /**
   * Moves the view to these features, or to everything a condition matches;
   * with `around`, or a condition measured from a point, to them and that
   * point together. `keepScale`: centres them at the view's scale, as a pan.
   */
  goTo(layerId: string, target: { readonly objectIds: readonly number[]; readonly around?: PlacePoint } | Condition, options?: { readonly keepScale?: boolean }): Promise<void>;
  /**
   * Opens the web map's pop-up of one feature, as a click on it would, panning to it first where it is out of the view;
   * false where the layer holds no such feature.
   */
  openPopup(layerId: string, objectId: number): Promise<boolean>;
  viewState(): ViewState;
  viewpoint(): Viewpoint;
  /** Puts the view back where `viewpoint` said it was. */
  setViewpoint(viewpoint: Viewpoint): Promise<void>;
  /** The view's extent now, to keep as a spatial source. */
  viewExtent(): ViewExtent;
  /** Calls `listener` each time the view comes to rest somewhere new, whoever moved it. */
  onViewChange(listener: () => void): () => void;
  /**
   * Candidates for one name from the portal's geocoder, best first, weighted
   * toward the view; absent when the portal names no geocoder. One name per
   * request, never asked for storage — a batch or a stored geocode costs credits.
   */
  readonly geocode?: (text: string) => Promise<readonly PlaceCandidate[]>;
  /** Marks a place, replacing any marked before, and moves the view to it, unless told to `stay`. */
  showPlace(place: PlaceCandidate, options?: { readonly stay?: boolean }): Promise<void>;
  /** Pins each feature with its name, apart from its layer and the place marked, in place of the marks drawn before. */
  setMarks(marks: readonly FeatureMark[]): Promise<void>;
  /** Draws each set's features apart from their layer, in its colour, in place of the sets drawn before; a set kept keeps its shapes. */
  setShown(sets: readonly ShownFeatures[]): Promise<void>;
  /**
   * Lets the user draw a shape on the map with `tool`, kept drawn under `key` in place of the one it held; undefined when
   * the drawing is cancelled (Escape, or another drawing started). `ready` is called once the map takes the drawing, so
   * nothing says to draw before a drag would draw. While a drawing is under way, a click on the map selects nothing.
   */
  draw(key: string, tool: DrawTool, ready?: () => void): Promise<DrawnShape | undefined>;
  /** Draws a shape a user drew before under `key`, as `draw` left it. */
  drawAgain(key: string, shape: DrawnShape): void;
  /** Takes away the shape drawn under `key`, or the drawing under way for it. */
  undraw(key: string): void;
  /**
   * A rectangle a user could have drawn around one feature: its extent, padded, as `draw` gives it, drawn nowhere. The
   * Host's trial of a surface's Draw (`app-agent/surface-trial.ts`); undefined when the feature has no shape.
   */
  shapeAround(layerId: string, objectId: number): Promise<DrawnShape | undefined>;
  /**
   * A feature's first image attached to it, as the service sends it; undefined where it has none. Asked of a layer that holds
   * attachments, through the map's own requests, so the credential goes only as they send it; never an address to draw.
   */
  attachedImage(layerId: string, objectId: number): Promise<Blob | undefined>;
  /** Compiles an Arcade expression on a row, the SDK's; throws Arcade's message. Absent where nothing runs Arcade. */
  readonly compileArcade?: (expression: string) => Promise<ArcadeRun>;
  /**
   * The map as it opened, for a new conversation: no filter, selection,
   * place mark, feature marks, features shown apart or drawn shape, the web map's own view and layers shown, its tools closed. Each layer keeps its scope.
   */
  reset(): Promise<void>;
}

/** Which web map: all an app stores about its map. */
export interface WebMapBinding {
  /** e.g. https://devext.arcgis.com */
  readonly portal: string;
  readonly itemId: string;
}
