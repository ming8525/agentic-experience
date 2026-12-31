/**
 * What a new workspace offers to ask first: a few questions made of its map's layers and fields, with no model and no
 * query. Each rests only on what the map says of itself, so none asks what its layer cannot answer: a field its author
 * drew the layer by, one whose values are coded, a date, a measure its pop-up shows. A field that only might be a category
 * (a plain text one may as well be an address) is left to the overview, whose answer is the model's to choose.
 *
 * An app is not given these: what it opens with is its author's.
 */

import { fieldLabel } from "@agentic-workspace/map/conditions.js";
import type { FieldInfo, LayerInfo } from "@agentic-workspace/map/port.js";

const MAX_QUESTIONS = 3;

/** Dates and measures ArcGIS itself adds to a layer, by their default names: of the record, not of what it is about. */
const KEPT_BY_ARCGIS = /^(creationdate|editdate|created_date|last_edited_date|shape[_.].*|st_(area|length|perimeter).*)$/i;
/** Where a feature is, not how much of anything it has. */
const COORDINATE = /^(x|y|lat|lon|long|latitude|longitude|(x|y|point_?x|point_?y)_?(coord|coordinate)?)$/i;

/** The fields to ask about: those its pop-up shows, where its author set one. */
function askable(layer: LayerInfo): readonly FieldInfo[] {
  const shown = layer.popup && layer.popup.fields.length > 0 ? new Set(layer.popup.fields) : undefined;
  return layer.fields.filter((field) => !KEPT_BY_ARCGIS.test(field.name) && (!shown || shown.has(field.name)));
}

const drawnBy = (layer: LayerInfo, kind: "category" | "number") =>
  layer.drawnBy?.kind === kind ? layer.fields.find((field) => field.name === layer.drawnBy!.field) : undefined;

/** Whether the map keeps the layer's features by this field, which may leave it one value. */
const scopedBy = (layer: LayerInfo, field: FieldInfo) => layer.scope?.toLowerCase().split(/[^\p{L}\p{N}_]+/u).includes(field.name.toLowerCase()) === true;

function categoryOf(layer: LayerInfo): FieldInfo | undefined {
  return drawnBy(layer, "category") ?? askable(layer).find((field) => (field.codes?.length ?? 0) > 1 && !scopedBy(layer, field));
}

function measureOf(layer: LayerInfo): FieldInfo | undefined {
  return drawnBy(layer, "number")
    // Else only a decimal one the map's author shows: a whole number may as well be a year or an id.
    ?? (layer.popup ? askable(layer).find((field) => field.type === "double" && !field.codes && !COORDINATE.test(field.name)) : undefined);
}

const dateOf = (layer: LayerInfo) => askable(layer).find((field) => field.type === "date");

/** The kinds of question a field makes possible, in the order they are offered. */
const KINDS: readonly { field(layer: LayerInfo): FieldInfo | undefined; ask(layer: string, field: string): string }[] = [
  { field: categoryOf, ask: (layer, field) => `Count “${layer}” features by “${field}”.` },
  { field: dateOf, ask: (layer, field) => `Show “${layer}” over time by “${field}”.` },
  { field: measureOf, ask: (layer, field) => `Which “${layer}” have the highest “${field}”?` },
];

/** Up to three questions, each of another kind, and of another layer while there is one not asked about. */
export function exampleQuestions(layers: readonly LayerInfo[]): readonly string[] {
  if (layers.length === 0) return [];
  const asked = new Set<LayerInfo>();
  const fresh = (among: readonly LayerInfo[]) => among.find((layer) => !asked.has(layer)) ?? among[0];
  const questions: string[] = [];
  for (const kind of KINDS) {
    const layer = fresh(layers.filter((each) => kind.field(each)));
    if (!layer) continue;
    asked.add(layer);
    questions.push(kind.ask(layer.title, fieldLabel(kind.field(layer)!)));
  }
  // What any layer answers, whatever its fields.
  for (const ask of [(title: string) => `Give me an overview of “${title}”.`, (title: string) => `How many “${title}” features are in view?`]) {
    if (questions.length >= MAX_QUESTIONS) break;
    const layer = fresh(layers)!;
    asked.add(layer);
    questions.push(ask(layer.title));
  }
  return questions;
}
