/**
 * What a model is told about the map tools: each tool's name, description and
 * argument schema. The session (`session.ts`) decides what a call does; this
 * file is only the contract, so its wording changes apart from the logic.
 * No text here names a map (`tests/no-map-names.test.ts`).
 */

import { type DistanceUnit, type SpatialRelation, type StatisticType } from "./port.js";
import { CODE_OPERATORS, DATE_OPERATORS, INPUT_OPERATORS, MAX_RESULT_ROWS, NUMBER_OPERATORS, STRING_OPERATORS, TIME_UNITS } from "./results.js";

export const STATISTIC_TYPES: readonly StatisticType[] = ["count", "sum", "avg", "min", "max", "stddev", "var"];
export const SPATIAL_RELATIONS: readonly SpatialRelation[] = ["intersects", "inside", "contains", "touches"];
export const DISTANCE_UNITS: readonly DistanceUnit[] = ["meters", "kilometers", "feet", "miles"];

/** Groups a top-per-group query runs one query each for. */
export const MAX_GROUPS = 60;
/** Areas a per-area query runs one query each for: as many as a result holds rows, so a ranking covers every area. */
export const MAX_AREAS = MAX_RESULT_ROWS;
/** Periods a date field groups by: the parts standardized SQL extracts on every service. */
export const DATE_PARTS = ["year", "month", "day", "hour"] as const;
/** Features a layer's selection holds at most — one service page; past it, the view still moves to them. */
export const MAX_SELECTED = 1000;

/** How the selection changes: these features become it, join it or leave it; or it is emptied. */
export const SELECT_HOW = ["replace", "add", "remove", "clear"] as const;
export type SelectHow = (typeof SELECT_HOW)[number];

/** How a query or a zoom changes the selection with what it found: `none` leaves it as it is. */
export const SELECT_FOUND = ["replace", "add", "none"] as const;

const SELECT_FOUND_SCHEMA = {
  type: "string",
  enum: [...SELECT_FOUND],
  description: "What becomes of the map's selection, which the user's clicks change too: replace (the default) makes the"
    + " features found the selection; add keeps what was selected and adds them; none leaves it as it is.",
};

export type MapToolName = "describeLayer" | "queryFeatures" | "getFieldValues" | "setLayerFilter" | "clearLayerFilter" | "zoomTo" | "selectFeatures" | "setLayerVisibility" | "findPlace";

/**
 * Whether a still session (`MapSessionOptions.still`) offers a tool: only what leaves the map as it is and needs
 * nothing found in that session. Every tool is named, so a new one is decided here.
 */
export const OFFERED_STILL: Readonly<Record<MapToolName, boolean>> = {
  describeLayer: true,
  queryFeatures: true,
  getFieldValues: true,
  setLayerFilter: false,
  clearLayerFilter: false,
  zoomTo: false,
  selectFeatures: false,
  setLayerVisibility: false,
  // A place found is the session's own: nothing asked later finds it again.
  findPlace: false,
};

export interface MapToolContract {
  readonly name: MapToolName;
  readonly description: string;
  readonly schema: Record<string, unknown>;
}

function contract(name: MapToolName, description: string, schema: Record<string, unknown>): MapToolContract {
  return { name, description, schema };
}

/**
 * The tools in the order a model is given them; `findPlace` and places only
 * where the portal names a geocoder, `describeLayer` only where a layer is not
 * given whole (`schema-index.ts`).
 */
export function toolContracts(geocode: boolean, catalog = false): MapToolContract[] {
  const LAYER = { type: "string", description: "The layer's id, as listed in the schema." } as const;
  const SPATIAL = {
    type: "object",
    description: "Only features related by place to a source: features of a layer (chosen by where; the source layer's"
      + " filter does not apply), an earlier feature result, the features a statistics row counted, those selected on the map, or the"
      + " current view. For questions of in, through, near, bordering, or in view.",
    properties: {
      layer: { type: "string", description: "Source: a layer id. May be the queried layer itself (its neighbours)." },
      where: { type: "string", description: "With layer: a where clause choosing which of its features. Omit for all." },
      result: { type: "string", description: "Source: an earlier feature result's id, e.g. r2." },
      ref: { type: "string", description: "Source: a statistics row's ref, copied from its ref column — the features it counted, e.g. one area of a breakdown by area." },
      selection: { type: "string", description: "Source: a layer id — its features selected on the map now, whoever selected them." },
      view: { type: "boolean", description: "Source: the current map view." },
      ...(geocode ? { place: { type: "string", description: "Source: a place findPlace found, e.g. p1 — a point, so give a distance." } } : {}),
      relation: {
        type: "string",
        enum: [...SPATIAL_RELATIONS],
        description: "From the queried features' side: intersects (overlap or cross — the default), inside (within"
          + " the source), contains (enclose the source), touches (share a boundary only — neighbours, excluding the source itself).",
      },
      distance: { type: "number", description: "With intersects: features within this distance of the source." },
      units: { type: "string", enum: [...DISTANCE_UNITS] },
    },
  } as const;
  const REF = { type: "string", description: "A statistics row's ref, copied from its ref column, never composed: the features that row counted." } as const;
  const RESULT = { type: "string", description: "An earlier result's id, as a reply or the map state gave it: the features of the rows it kept." } as const;


  return [
    ...(catalog ? [contract(
      "describeLayer",
      "A layer's fields in full: each one's type, names, description and coded values. A query or filter on a layer the"
      + " schema does not give whole is refused until the layer is described in this turn. Describe each layer you will"
      + " use, in parallel. Name the fields you will use, or search for them by words of what they mean — in the"
      + " language the fields are named in, with other words if none match; omit both for all, where a layer is small enough.",
      {
        type: "object",
        properties: {
          layer: LAYER,
          fields: { type: "array", items: { type: "string" }, description: "These fields, by name." },
          search: { type: "string", description: "Words of what the fields mean, e.g. a measure and who or what it counts. Fields holding more of them come first." },
        },
        required: ["layer"],
      },
    )] : []),
    contract(
      "queryFeatures",
      "Query a layer. Without statistics it returns features (rows of attributes), selects them on the map and"
      + " moves the view to them. With statistics it returns aggregate rows, one per group when groupBy is given."
      + " The result is kept under an id, and its rows are put in this turn's surface data model for you to bind.",
      {
        type: "object",
        properties: {
          layer: LAYER,
          description: { type: "string", description: 'What the result is, as a short noun phrase in the user\'s language, keeping every condition and the field it was on, so it can be reused later without the query.' },
          where: { type: "string", description: "SQL-92 where clause over the layer's fields. Omit for every feature. String values are exact and case-sensitive; one the field does not hold is refused, naming those it does." },
          outFields: {
            type: "array",
            items: { type: "string" },
            description: "Feature queries only: the fields each row carries. Defaults to every field. Only where the schema"
              + ' says outFields may hold SQL expressions, an entry may be "<expression> AS <name>" for a value per feature that'
              + " no field holds; orderBy may name it. Elsewhere, use a statistic over the expression, grouped by the object id field.",
          },
          statistics: {
            type: "array",
            description: "Aggregate instead of listing features.",
            items: {
              type: "object",
              properties: {
                type: { type: "string", enum: [...STATISTIC_TYPES] },
                field: {
                  type: "string",
                  description: "The field to aggregate, or a SQL expression over fields for a value per feature that no field"
                    + " holds, e.g. a share: <part> * 100 / <whole>. Division and averages are decimal. For count, omit it.",
                },
                as: { type: "string", description: "The output column name, e.g. count or avg_age." },
              },
              required: ["type", "as"],
            },
          },
          groupBy: {
            type: "array",
            items: {
              anyOf: [
                { type: "string" },
                {
                  type: "object",
                  properties: { field: { type: "string" }, part: { type: "string", enum: [...DATE_PARTS] } },
                  required: ["field", "part"],
                },
              ],
            },
            description: "With statistics: one row per distinct combination of these fields. A date field's period groups by"
              + ' { field, part }: "per month" is { field: "<date field>", part: "month" }, a column named <field>_month (1–12);'
              + " add the year as a second entry to keep years apart.",
          },
          arcade: {
            type: "array",
            description: "With statistics: columns worked out from each row once the service answers, for a value between its"
              + " statistics that no statistic is, e.g. one sum's share of another. Never for what a statistic can be (a share of"
              + " features is a statistic over an expression). Arcade, not SQL or JavaScript: $feature is the row, its columns as"
              + " $feature.<column>, with the arcade columns before it. A date field's column is a date (Year, DateDiff), and"
              + " DomainName($feature, \"<group field>\") names a group's code.",
            items: {
              type: "object",
              properties: {
                as: { type: "string", description: "The column's name." },
                expression: { type: "string", description: "e.g. Round(100 * $feature.<part> / $feature.<whole>, 1)" },
              },
              required: ["as", "expression"],
            },
          },
          orderBy: {
            type: "array",
            items: { type: "string" },
            description: 'e.g. ["<field> DESC"]. Feature queries may also order by a SQL expression over fields. With statistics,'
              + ' a column of the result: ["count DESC"]; to rank groups by a calculated value, make it a statistic, or an arcade'
              + " column, and order by its name.",
          },
          limit: { type: "integer", description: `At most this many rows (and never more than ${MAX_RESULT_ROWS}). For "top 5", orderBy plus limit 5.` },
          spatial: SPATIAL,
          top: {
            type: "object",
            description: "Feature queries: the first `count` features by orderBy within each group of groupBy values. Needs"
              + " orderBy. Do not page through statistics to do this yourself.",
            properties: { groupBy: { type: "array", items: { type: "string" } }, count: { type: "integer", description: "Per group; default 1." } },
            required: ["groupBy"],
          },
          groupByArea: {
            type: "object",
            description: `With statistics: one row per feature of another layer (at most ${MAX_AREAS}), aggregating this layer's`
              + " features that intersect it — for counts per area when no field of this layer names the area. The row is labelled with labelField.",
            properties: {
              layer: { type: "string" },
              labelField: { type: "string", description: "A field of that layer naming each area." },
              where: { type: "string", description: "Which of its features make the rows. Omit for all." },
            },
            required: ["layer", "labelField"],
          },
          base: {
            type: "string",
            description: "Query within the features of an earlier result (its id) or of a statistics row (its ref) — for"
              + ' "these", "of them" — instead of within the layer\'s filter. where and spatial narrow it further. Omit to'
              + " query the whole layer.",
          },
          inputs: {
            type: "object",
            description: "What a panel's user sets to narrow the query, by a name of yours (\"state\"), with one control for it in the panel;"
              + " queries naming one are narrowed together, and until it is set they run without it, or with its initial (a value the field holds,"
              + " several for isAnyOf, or a text) where the panel should start at one."
              + ` Each is { field, operator }, a value of one of this layer's fields: a string field takes ${STRING_OPERATORS.join(", ")} (is and isAnyOf picked`
              + ` from its values, contains and startsWith typed), a field holding codes ${CODE_OPERATORS.join(", ")}, a number field ${NUMBER_OPERATORS.join(", ")}`
              + ` (isBetween from and to), a date field ${DATE_OPERATORS.join(", ")} (days; isInTheLast with a unit, ${TIME_UNITS.join(", ")}, its user setting`
              + " how many); with AttributeInput(name). Or { spatial: { drawn: true,"
              + " relation?, distance?, units? } }, a shape they draw on the map, with Draw(name); or { spatial: { layer, field, relation?, distance?, units? } },"
              + " a value they pick of another layer's field, those features the place, with AttributeInput(name). At most one place, and then no spatial.",
            additionalProperties: {
              type: "object",
              properties: {
                field: { type: "string" },
                operator: { type: "string", enum: [...INPUT_OPERATORS] },
                unit: { type: "string", enum: [...TIME_UNITS], description: "isInTheLast's unit, counted back from when the query is asked." },
                initial: { description: "What it is set to until its user sets it: a value of the field, several for isAnyOf, from and to for isBetween, how many for isInTheLast; not for a shape drawn." },
                spatial: {
                  type: "object",
                  properties: {
                    drawn: { type: "boolean" }, layer: { type: "string" }, field: { type: "string" },
                    relation: { type: "string", enum: [...SPATIAL_RELATIONS] }, distance: { type: "number" }, units: { type: "string", enum: [...DISTANCE_UNITS] },
                  },
                },
              },
            },
          },
          ignoreFilter: {
            type: "boolean",
            description: "Query the whole layer instead of inside its active filter. Use it to answer about features the"
              + " filter hides, rather than clearing a filter the user set. The map keeps drawing the filter.",
          },
          selection: {
            type: "boolean",
            description: "Only this layer's features selected on the map now, whoever selected them — for what the user picked, or a panel"
              + ' of details that follows the selection (watch ["selection"]). Nothing selected: no rows. It never changes the selection.',
          },
          select: SELECT_FOUND_SCHEMA,
          zoom: { type: "boolean", description: "Feature queries move the view to their features unless this is false, e.g. when the user asked to keep the view." },
        },
        required: ["layer", "description"],
      },
    ),
    contract(
      "getFieldValues",
      "The distinct values of one field across the whole layer, with how many features have each.",
      { type: "object", properties: { layer: LAYER, field: { type: "string" } }, required: ["layer", "field"] },
    ),
    contract(
      "setLayerFilter",
      "Make the map draw only some features of a layer, and move the view to them: those of a statistics row (ref),"
      + " of an earlier result (result), or those matching where and/or spatial on layer. Replaces any filter the"
      + " layer had. Later queries on the layer run inside it.",
      {
        type: "object",
        properties: {
          layer: LAYER,
          description: { type: "string", description: "With where or spatial: what the filter keeps, as a short noun phrase in the user's language, keeping every"
            + " condition; the app's panels name the filter by it. A ref or result is named by its own." },
          where: { type: "string" },
          spatial: SPATIAL,
          ref: REF,
          result: RESULT,
        },
      },
    ),
    contract(
      "clearLayerFilter",
      "Draw every feature of the layer again.",
      { type: "object", properties: { layer: LAYER }, required: ["layer"] },
    ),
    contract(
      "zoomTo",
      "Move the view to some features and select them: by layer and objectIds, or the features of a statistics"
      + ` row (ref) or of an earlier result (result). Past ${MAX_SELECTED} features the view moves and the selection stays.`
      + " A layer alone moves to what the map draws of it, selecting nothing."
      + (geocode ? " Or move to a place findPlace found (place), and mark it." : ""),
      {
        type: "object",
        properties: {
          layer: LAYER, objectIds: { type: "array", items: { type: "integer" } }, ref: REF, result: RESULT, select: SELECT_FOUND_SCHEMA,
          ...(geocode ? { place: { type: "string", description: "A place's id from findPlace, e.g. p1." } } : {}),
        },
      },
    ),
    contract(
      "selectFeatures",
      "Change the map's selection, the one the user's clicks change too, without moving the view: replace it with some"
      + " features, add them to it, remove them from it, or clear it. By layer and objectIds, or the features of a"
      + ` statistics row (ref) or of an earlier result (result). A layer's selection holds at most ${MAX_SELECTED}.`,
      {
        type: "object",
        properties: {
          how: { type: "string", enum: [...SELECT_HOW], description: "clear needs nothing else." },
          layer: LAYER, objectIds: { type: "array", items: { type: "integer" } }, ref: REF, result: RESULT,
        },
        required: ["how"],
      },
    ),
    contract(
      "setLayerVisibility",
      "Show or hide layers on the map. A hidden layer draws nothing — its features, its filter, its selection — but is still"
      + " queried and filtered. Showing a layer in a hidden group shows the group too, and the reply names any other layer"
      + " that shows with it. Hide a layer only when the user asks; a layer they hid stays hidden unless they ask to see it.",
      {
        type: "object",
        properties: {
          layers: { type: "array", items: { type: "string" }, description: "The layers' ids, as listed in the schema." },
          visible: { type: "boolean", description: "true shows them, false hides them." },
          only: { type: "boolean", description: "With visible true: show these and hide every other layer, for \"show only …\"." },
        },
        required: ["layers", "visible"],
      },
    ),
    // Offered only where the portal names a geocoder.
    ...(geocode ? [contract(
      "findPlace",
      "Find a place the user names that no layer holds — an address, a landmark, a neighbourhood — with the"
      + " portal's geocoder, weighted toward the current view. One name per call. Returns places as ids (p1…) with"
      + " the geocoder's name for each; it does not move the map.",
      { type: "object", properties: { text: { type: "string", description: "The name or address, as the user said it." } }, required: ["text"] },
    )] : []),
  ];
}
