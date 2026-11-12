/**
 * Which layers and fields a turn's model gets to see.
 *
 * A web map's schema is the model's input — it cannot query a field it has
 * not been told exists — and a real one does not fit: ten layers of a
 * hundred fields each is the ordinary case. Experience Builder answers that
 * with generated field descriptions and embeddings, ranking what is relevant
 * to each question. That is the right shape at that size, and this is the
 * seam it goes behind: `describe` takes the question.
 *
 * What exists today is the inline index: everything, as long as it fits. It
 * refuses past its budget rather than truncating, because a schema cut at an
 * arbitrary field is a model that confidently says a field does not exist.
 * The embedding index replaces it when a map large enough to need one is
 * here to test it against.
 */

import type { FieldInfo, LayerInfo } from "./port.js";

export interface SchemaIndex {
  /** The schema text for a turn. Sees the question so a ranking index can use it. */
  describe(question: string): Promise<string>;
}

/** Characters of schema text a turn will carry inline. */
export const INLINE_SCHEMA_LIMIT = 16_000;

function describeField(field: FieldInfo): string {
  const alias = field.alias ? ` "${field.alias}"` : "";
  const codes = field.codes?.length
    ? ` — coded: ${field.codes.map((entry) => `${JSON.stringify(entry.code)}=${entry.name}`).join(", ")}`
    : "";
  return `    ${field.name}${alias}: ${field.type}${codes}`;
}

export function describeLayer(layer: LayerInfo): string {
  const calculated = layer.outFieldExpressions
    ? "; outFields may also hold SQL expressions"
    : "; outFields holds fields only: a value per feature is a statistic over an expression, grouped by the object id field";
  return [
    `  layer "${layer.id}" — ${layer.title} (${layer.geometryType}; object id field ${layer.objectIdField}${calculated})`,
    // Said so a count is read rightly; every query is already within it.
    ...(layer.scope ? [`    The map keeps only features where ${layer.scope}; every query, count and filter is within them. This is the layer as`
      + " the map defines it, not a filter: mention it only when it explains an answer."] : []),
    ...layer.fields.filter((field) => field.type !== "oid").map(describeField),
  ].join("\n");
}

export function createInlineSchemaIndex(layers: readonly LayerInfo[], limit = INLINE_SCHEMA_LIMIT): SchemaIndex {
  const text = ["Layers in this map, with their fields:", ...layers.map(describeLayer)].join("\n");
  if (text.length > limit) {
    throw new Error(
      `this map's schema is ${text.length} characters, over the ${limit} an inline index carries;`
      + " it needs an index that selects layers and fields per question",
    );
  }
  return { describe: async () => text };
}
