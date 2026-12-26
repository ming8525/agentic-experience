/**
 * Arcade, the SDK's: an expression compiled for one profile, a row as
 * `$feature`. What a surface may do with it is decided where it is checked
 * (`a2ui/src/arcade.ts`); this only compiles and runs. A row may be typed by
 * fields (`typedBy`): a bare row's date is a number, so `Year` gives NaN, and
 * a code has no name.
 */

import { createArcadeExecutor } from "@arcgis/core/arcade.js";
import Graphic from "@arcgis/core/Graphic.js";
import FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import Field from "@arcgis/core/layers/support/Field.js";

import type { FieldInfo } from "../port.js";

const PROFILE = { variables: [{ name: "$feature", type: "feature" as const }] };

const FIELD_TYPES: Readonly<Record<FieldInfo["type"], string | undefined>> = {
  oid: "esriFieldTypeOID", string: "esriFieldTypeString", integer: "esriFieldTypeInteger", double: "esriFieldTypeDouble", date: "esriFieldTypeDate", other: undefined,
};

/** A date field's type where its value is a string, which as a date Arcade would refuse, failing every expression on the row. */
const DATE_KINDS: Readonly<Record<NonNullable<FieldInfo["dateKind"]>, string>> = {
  "date-only": "esriFieldTypeDateOnly", "timestamp-offset": "esriFieldTypeTimestampOffset",
};

/** A field's stand-in for its row's objectId, which a layer must name; no row has a column of it. */
const STAND_IN_ID = "__arcade_oid";

const layers = new WeakMap<readonly FieldInfo[], FeatureLayer>();

/** A layer that types a row by `fields`, never loaded nor drawn: a column none of them names is as it is. */
function typedBy(fields: readonly FieldInfo[]): FeatureLayer {
  let layer = layers.get(fields);
  if (!layer) {
    const typed = fields.flatMap((field) => {
      const type = field.type === "oid" ? undefined : field.dateKind ? DATE_KINDS[field.dateKind] : FIELD_TYPES[field.type];
      if (!type) return [];
      const domain = field.codes ? { domain: { type: "codedValue", name: field.name, codedValues: field.codes.map(({ code, name }) => ({ code, name })) } } : {};
      return [Field.fromJSON({ name: field.name, alias: field.name, type, ...domain })];
    });
    layer = new FeatureLayer({ source: [], geometryType: "point", objectIdField: STAND_IN_ID, fields: [Field.fromJSON({ name: STAND_IN_ID, type: "esriFieldTypeOID" }), ...typed] });
    layers.set(fields, layer);
  }
  return layer;
}

/** An expression compiled: the fields it reads, whether it reaches for data, and a run on one row. Throws Arcade's message. */
export async function compileArcade(expression: string) {
  const executor = await createArcadeExecutor(expression, PROFILE);
  return {
    fieldsUsed: executor.fieldsUsed.map((field) => field.toLowerCase()),
    isAsync: executor.isAsync,
    run: (row: Readonly<Record<string, unknown>>, fields?: readonly FieldInfo[]): unknown => executor.execute({
      $feature: new Graphic({ attributes: { ...row }, ...(fields && fields.length > 0 ? { layer: typedBy(fields) } : {}) }),
    }),
  };
}
