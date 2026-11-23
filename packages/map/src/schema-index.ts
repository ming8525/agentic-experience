/**
 * Which layers and fields a turn's model gets to see.
 *
 * A web map's schema is the model's input — it cannot query a field it has
 * not been told exists — and a real one may not fit: two layers of 156
 * demographic fields each made 23k characters. Experience Builder answers that
 * with generated field descriptions and embeddings, ranking what is relevant
 * to each question; that needs a service and stored vectors, and it can miss a
 * field a query needs. `describe` takes the question so such an index can sit
 * behind this seam later.
 *
 * What exists is two tiers. A schema that fits is given whole. One that does
 * not becomes a catalog: every layer, with its fields' names only; the model
 * reads a layer's types, aliases and codes with `describeLayer` before it uses
 * the layer, which the session enforces. Nothing is cut at an arbitrary field:
 * a schema cut there is a model that confidently says a field does not exist.
 * A catalog past the budget too is refused.
 */

import type { FieldInfo, LayerInfo } from "./port.js";

export interface SchemaIndex {
  /** The schema text for a turn. Sees the question so a ranking index can use it. */
  describe(question: string): Promise<string>;
  /** Field names only: a layer must be described (`describeLayer`) before it is used. */
  readonly catalog: boolean;
}

/** Characters of schema text a turn will carry inline. */
export const INLINE_SCHEMA_LIMIT = 16_000;

/**
 * Characters one `describeLayer` reply may hold: under the turn harness's
 * eviction threshold (1500 tokens, ~6000 characters), past which a tool's
 * reply is moved to a file the model would have to page through.
 */
export const DESCRIBE_LIMIT = 5_500;

function describeField(field: FieldInfo): string {
  const alias = field.alias ? ` "${field.alias}"` : "";
  const codes = field.codes?.length
    ? ` — coded: ${field.codes.map((entry) => `${JSON.stringify(entry.code)}=${entry.name}`).join(", ")}`
    : "";
  return `    ${field.name}${alias}: ${field.type}${codes}`;
}

function layerHeader(layer: LayerInfo): string[] {
  const calculated = layer.outFieldExpressions
    ? "; outFields may also hold SQL expressions"
    : "; outFields holds fields only: a value per feature is a statistic over an expression, grouped by the object id field";
  return [
    `  layer "${layer.id}" — ${layer.title} (${layer.geometryType}; object id field ${layer.objectIdField}${calculated})`,
    // Said so a count is read rightly; every query is already within it.
    ...(layer.scope ? [`    The map keeps only features where ${layer.scope}; every query, count and filter is within them. This is the layer as`
      + " the map defines it, not a filter: mention it only when it explains an answer."] : []),
  ];
}

const described = (layer: LayerInfo) => layer.fields.filter((field) => field.type !== "oid");

/** A layer with its fields in full, or only those named. */
export function describeLayer(layer: LayerInfo, fields?: readonly FieldInfo[]): string {
  return [...layerHeader(layer), ...(fields ?? described(layer)).map(describeField)].join("\n");
}

function catalogLayer(layer: LayerInfo): string {
  return [...layerHeader(layer), `    fields: ${described(layer).map((field) => field.name).join(", ")}`].join("\n");
}

/** The schema text a turn carries: whole, or past `limit` a catalog of field names; refused past that too. */
export function schemaOf(layers: readonly LayerInfo[], limit = INLINE_SCHEMA_LIMIT): { readonly text: string; readonly catalog: boolean } {
  const whole = ["Layers in this map, with their fields:", ...layers.map((layer) => describeLayer(layer))].join("\n");
  if (whole.length <= limit) return { text: whole, catalog: false };
  const catalog = [
    "Layers in this map, with their fields' names only: the full schema is too large to give. Before a query or filter"
      + " uses a layer, call describeLayer for it, for its fields' types, aliases and coded values.",
    ...layers.map(catalogLayer),
  ].join("\n");
  if (catalog.length > limit) {
    throw new Error(
      `this map's schema is ${whole.length} characters, and its layers and field names alone ${catalog.length},`
      + ` over the ${limit} a turn carries; it needs an index that selects layers and fields per question`,
    );
  }
  return { text: catalog, catalog: true };
}

export function createSchemaIndex(layers: readonly LayerInfo[], limit = INLINE_SCHEMA_LIMIT): SchemaIndex {
  const { text, catalog } = schemaOf(layers, limit);
  return { describe: async () => text, catalog };
}
