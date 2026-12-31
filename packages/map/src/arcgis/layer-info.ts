/**
 * What a layer is to the session: the map's layers it asks, a sublayer's service and subtype, and what is read of each
 * (`LayerInfo`): its fields' meanings, codes and formats, and what its pop-up shows.
 */

import type FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import type Layer from "@arcgis/core/layers/Layer.js";
import type SubtypeGroupLayer from "@arcgis/core/layers/SubtypeGroupLayer.js";
import type Field from "@arcgis/core/layers/support/Field.js";
import type SubtypeSublayer from "@arcgis/core/layers/support/SubtypeSublayer.js";

import type { FieldInfo, FieldType, LayerInfo, NumberFormat, PopupInfo } from "../port.js";

/** A layer the session asks: a feature layer, or a subtype group's sublayer. */
export type QueriedLayer = FeatureLayer | SubtypeSublayer;

/** The layer holding a layer's service, definition expression and layer view: itself, or a sublayer's group. */
export function serviceOf(layer: QueriedLayer): FeatureLayer | SubtypeGroupLayer {
  return layer.type === "subtype-sublayer" ? layer.parent! : layer;
}

/** The map's layers the session asks, in the map's order, a subtype group's sublayers in its place; none loaded yet. */
export function queriedLayers(layers: readonly Layer[]): QueriedLayer[] {
  return layers.flatMap((layer): QueriedLayer[] => layer.type === "feature" ? [layer as FeatureLayer]
    : layer.type === "subtype-group" ? (layer as SubtypeGroupLayer).sublayers.toArray() : []);
}

/** The condition keeping a sublayer's features in its group's: its subtype. */
export const subtypeClause = (layer: SubtypeSublayer) => `${layer.parent!.subtypeField} = ${layer.subtypeCode}`;

/** The layer's REST endpoint, which `rest/query` addresses directly: a sublayer's group's. */
export function layerEndpoint(layer: QueriedLayer): string {
  const service = serviceOf(layer);
  return service.layerId === undefined || service.layerId === null ? service.url! : `${service.url}/${service.layerId}`;
}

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

/** Past this a field's description is cut: it says what the field is, not a document. */
const DESCRIPTION_CHARACTERS = 200;

/**
 * A field's description as the service gives it: ArcGIS Online stores the one
 * an author writes as JSON (`{"value": …, "fieldValueType": …}`), others as text.
 */
function descriptionOf(field: Field): string | undefined {
  const raw = field.description?.trim();
  if (!raw) return undefined;
  let text = raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") text = String((parsed as { value?: unknown }).value ?? "").trim();
  } catch { /* plain text */ }
  if (!text) return undefined;
  return text.length > DESCRIPTION_CHARACTERS ? `${text.slice(0, DESCRIPTION_CHARACTERS - 1)}…` : text;
}

const sameName = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

/**
 * What a field's codes stand for: its coded-value domain, as the layer has it (a sublayer's, for its subtype), else the
 * layer's subtypes or types where the field holds their codes.
 */
function codesOf(layer: QueriedLayer, field: Field): FieldInfo["codes"] {
  const domain = layer.getFieldDomain(field.name) ?? field.domain;
  if (domain?.type === "coded-value") return domain.codedValues.map((entry) => ({ code: entry.code, name: entry.name }));
  const service = serviceOf(layer);
  if (sameName(service.subtypeField, field.name) && service.subtypes?.length) return service.subtypes.map((subtype) => ({ code: subtype.code, name: subtype.name }));
  if (layer.type === "feature" && sameName(layer.typeIdField, field.name) && layer.types?.length) return layer.types.map((type) => ({ code: type.id, name: type.name }));
  return undefined;
}

/** `popup`: the web map's pop-up fields, by name: a label, and a number's format. */
function fieldInfo(layer: QueriedLayer, field: Field, popup: ReadonlyMap<string, PopupField>): FieldInfo {
  const codes = codesOf(layer, field);
  const alias = field.alias && field.alias !== field.name ? field.alias : undefined;
  const label = popup.get(field.name)?.label?.trim();
  const description = descriptionOf(field);
  const type = fieldType(field);
  const dateKind = field.type === "date-only" || field.type === "timestamp-offset" ? field.type : undefined;
  const format = type === "integer" || type === "double" ? numberFormat(popup.get(field.name)?.format) : undefined;
  return {
    name: field.name,
    ...(alias ? { alias } : {}),
    ...(label && label !== field.name && label !== alias ? { label } : {}),
    ...(description && description !== alias && description !== label ? { description } : {}),
    type,
    ...(dateKind ? { dateKind } : {}),
    ...(codes ? { codes } : {}),
    ...(format ? { format } : {}),
  };
}

interface PopupField {
  readonly label?: string | null;
  readonly format?: { readonly places?: number | null; readonly digitSeparator?: boolean | null } | null;
}

/** A pop-up's number format, as far as it says one. */
function numberFormat(format: PopupField["format"]): NumberFormat | undefined {
  const places = typeof format?.places === "number" && Number.isInteger(format.places) && format.places >= 0 ? format.places : undefined;
  const grouping = typeof format?.digitSeparator === "boolean" ? format.digitSeparator : undefined;
  return places === undefined && grouping === undefined ? undefined : { ...(places !== undefined ? { places } : {}), ...(grouping !== undefined ? { grouping } : {}) };
}

/** At most this many fields a layer's pop-up is said to show. */
const POPUP_FIELDS = 24;

/** The `{field}`s of a pop-up's text, by name; null where one is an expression's or not a field. */
function namedFields(text: string, fields: ReadonlySet<string>): string[] | null {
  const named = [...text.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]!.trim());
  return named.every((name) => fields.has(name)) ? named : null;
}

/**
 * What a layer's pop-up shows of a feature: its title and fields, read from its template as the map's author set it.
 * Its fields are those its fields elements list, shown, and those its text names, in order; none where it is made by a
 * function or none was set, as the SDK's default lists every field.
 */
function popupOf(layer: QueriedLayer): PopupInfo | undefined {
  const template = layer.popupTemplate;
  if (!template || layer.popupEnabled === false) return undefined;
  // The object id identifies a feature to the service; no answer shows it as a detail.
  const fields = new Set((layer.fields ?? []).flatMap((field) => (field.type === "oid" ? [] : [field.name])));
  type Element = { readonly type?: string; readonly text?: string | null; readonly fieldInfos?: readonly { readonly fieldName?: string | null; readonly visible?: boolean | null }[] | null };
  const content = template.content as unknown;
  const elements: readonly Element[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content as Element[] : [];
  const shown = (infos: Element["fieldInfos"]) => (infos ?? []).flatMap((info) => (info.fieldName && info.visible !== false && fields.has(info.fieldName) ? [info.fieldName] : []));
  const listed = elements.flatMap((element) => element.type === "fields"
    ? shown(element.fieldInfos?.length ? element.fieldInfos : template.fieldInfos)
    : element.type === "text" && element.text ? namedFields(element.text, fields) ?? [] : []);
  const title = typeof template.title === "string" && template.title.trim() && namedFields(template.title, fields) ? template.title.trim() : undefined;
  const ordered = [...new Set(listed)].slice(0, POPUP_FIELDS);
  return ordered.length > 0 || title ? { ...(title ? { title } : {}), fields: ordered } : undefined;
}

/** The field its renderer tells features apart by; none where it draws all alike, by several, a ratio or an expression. */
function drawnByOf(layer: QueriedLayer): LayerInfo["drawnBy"] {
  const renderer = layer.renderer;
  const by = renderer?.type === "unique-value" && !renderer.field2 ? { field: renderer.field, kind: "category" as const }
    : renderer?.type === "class-breaks" && !renderer.normalizationField ? { field: renderer.field, kind: "number" as const } : undefined;
  const field = by?.field ? layer.fields?.find((each) => sameName(by.field, each.name)) : undefined;
  return by && field ? { field: field.name, kind: by.kind } : undefined;
}

/** A flag of the service's `advancedQueryCapabilities`, whose casing services disagree on. */
function advertises(layer: QueriedLayer, name: string): boolean {
  const capabilities = (serviceOf(layer).sourceJSON as { advancedQueryCapabilities?: Record<string, unknown> } | undefined)?.advancedQueryCapabilities ?? {};
  return Object.entries(capabilities).some(([key, value]) => key.toLowerCase() === name.toLowerCase() && value === true);
}

export function layerInfo(layer: QueriedLayer, scope: string): LayerInfo {
  // What the map's author named each field in its pop-up, and how it shows a number; whether the pop-up shows it does not
  // decide what the model may use.
  const popup = new Map((layer.popupTemplate?.fieldInfos ?? []).flatMap((info) => info.fieldName ? [[info.fieldName, info as PopupField] as const] : []));
  const shows = popupOf(layer);
  const drawnBy = drawnByOf(layer);
  // A sublayer is named as its group's features are.
  const named = (layer as { displayField?: string | null }).displayField ?? (layer.parent as { displayField?: string | null } | undefined)?.displayField;
  const displayField = named && named !== layer.objectIdField && (layer.fields ?? []).some((field) => field.name === named) ? named : undefined;
  return {
    id: layer.id,
    title: layer.title ?? layer.id,
    geometryType: layer.geometryType ?? "none",
    objectIdField: layer.objectIdField,
    fields: (layer.fields ?? []).filter((field) => field.type !== "geometry").map((field) => fieldInfo(layer, field, popup)),
    ...(advertises(layer, "supportsOutFieldSQLExpression") ? { outFieldExpressions: true } : {}),
    ...(layer.capabilities?.operations?.supportsQueryTopFeatures ? { topFeatures: true as const } : {}),
    ...(scope ? { scope } : {}),
    ...(layer.parent && "type" in layer.parent && (layer.parent.type === "group" || layer.parent.type === "subtype-group") ? { group: layer.parent.title ?? layer.parent.id } : {}),
    // Its group's layer view draws one place filter for all its sublayers alike.
    ...(layer.type === "subtype-sublayer" ? { placeFilters: false as const } : {}),
    ...(shows ? { popup: shows } : {}),
    ...(displayField ? { displayField } : {}),
    ...(drawnBy ? { drawnBy } : {}),
    ...(layer.capabilities?.data?.supportsAttachment ? { attachments: true as const } : {}),
  };
}
