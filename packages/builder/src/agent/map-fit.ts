/**
 * How the app's model will see the open map, told to its author.
 *
 * A map whose layers do not fit a turn whole still works: the largest give up
 * their types, then their field lists, and the model reads what it needs per
 * question (`schema-index.ts`). That costs time and leaves room to pick a
 * wrong field, most where a field says nothing but a code. The author is the
 * one who can change it — in the map, not in the app — so the builder says
 * which layers, and how.
 */

import type { LayerInfo } from "@agentic-workspace/map/port.js";
import { schemaOf } from "@agentic-workspace/map/schema-index.js";

/** Layers named when a map is too large: the ones with the most fields. */
const LARGEST = 3;

const fieldsOf = (layer: LayerInfo) => layer.fields.filter((field) => field.type !== "oid");
const quoted = (layers: readonly LayerInfo[]) => layers.map((layer) => `“${layer.title}” (${fieldsOf(layer).length} fields)`).join(", ");

/** What to tell the author about the open map; null when the app's model sees it whole. */
export function mapFit(layers: readonly LayerInfo[]): string | null {
  let schema;
  try {
    schema = schemaOf(layers);
  } catch {
    const largest = [...layers].sort((a, b) => fieldsOf(b).length - fieldsOf(a).length).slice(0, LARGEST);
    return `This map is too large for the app's assistant: even outlined, its ${layers.length} layers do not fit what one question carries.`
      + ` Remove layers it does not need from the web map; the largest are ${quoted(largest)}.`;
  }
  if (schema.describeFirst.length === 0) return null;
  const named = layers.filter((layer) => schema.describeFirst.includes(layer.id) && !schema.outlined.includes(layer.id));
  const outlined = layers.filter((layer) => schema.outlined.includes(layer.id));
  const bare = [...named, ...outlined].reduce((count, layer) => count + fieldsOf(layer).filter((field) => !field.alias && !field.label && !field.description).length, 0);
  const how = [
    ...(named.length > 0 ? [`${quoted(named)} by field names, reading types as it needs them`] : []),
    ...(outlined.length > 0 ? [`${quoted(outlined)} only by searching what the fields mean`] : []),
  ].join("; ");
  return `The app's assistant sees part of this map at a time, so answers take longer and can pick a wrong field: ${how}.`
    + (bare > 0 ? ` ${bare} of their fields say nothing but their names.` : "")
    + " To help, remove layers the app does not need, give coded fields display names in the map's pop-ups, or use a view with fewer fields.";
}
