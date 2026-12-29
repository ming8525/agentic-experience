/**
 * The values a layer's fields hold, as the web map scopes it: read once a page, named to a model, and checked against
 * what a model's where clause compares (`refuseUnheld`).
 */

import type { FieldInfo, LayerInfo, MapPort, Row } from "../port.js";
import type { MapSessionHooks } from "../session.js";
import { MAX_FIELDS_READ } from "../session-tools.js";
import { quoteList, record, Refusal, requiredString } from "./args.js";
import type { Named } from "./named.js";
import { commonValues, fitting, formatDate, VALUES_CHARACTERS } from "./replies.js";
import type { SessionContext } from "./context.js";
import { fieldNamed } from "./terms.js";
import { comparedValues } from "./where.js";

/** Distinct values a field is read for at most, most common first. */
const MAX_DISTINCT_VALUES = 100;

/** The characters one `getFieldValues` reply names values in, shared by the fields it read, each given at most `VALUES_CHARACTERS`. */
const READ_CHARACTERS = 12_000;

/** Fields of a where clause checked when it matched nothing, and the values named for each. */
export const MAX_CHECKED_FIELDS = 3;
export const NAMED_VALUES = 20;

/** A field's compared values no feature of its layer holds, those it excluded among them, and the field's most common values. */
interface Unheld {
  readonly field: FieldInfo;
  readonly rows: readonly Row[];
  readonly missing: readonly string[];
  readonly excluded: readonly string[];
}

/**
 * Each open map's fields' most common values, read once for the life of the page, whichever conversation asks: across the
 * whole layer, so no filter, turn or conversation changes them.
 */
const VALUES_READ = new WeakMap<MapPort, Map<string, Promise<readonly Row[]>>>();

/** `page`: the map as the page opened it, whose values are read once whichever session asks (`VALUES_READ`). */
export function createValues(s: SessionContext, page: MapPort, named: Named) {
  const { port } = s;
  const { layerNamed } = named;

  /** A field's values across the whole layer, most common first, with how many features have each. */
  function distinctValues(layer: LayerInfo, field: FieldInfo): Promise<readonly Row[]> {
    return port.query(layer.id, {
      where: "1=1",
      outFields: [field.name],
      groupByFieldsForStatistics: [field.name],
      outStatistics: [{ statisticType: "count", onStatisticField: layer.objectIdField, outStatisticFieldName: "count" }],
      orderByFields: ["count DESC"],
      num: MAX_DISTINCT_VALUES,
    });
  }

  /** Each field's most common values, read once a page (`VALUES_READ`). */
  const valuesRead = VALUES_READ.get(page) ?? new Map<string, Promise<readonly Row[]>>();
  VALUES_READ.set(page, valuesRead);
  function valuesOf(layer: LayerInfo, field: FieldInfo): Promise<readonly Row[]> {
    const key = `${layer.id}\u0000${field.name}`;
    let read = valuesRead.get(key);
    if (!read) {
      read = distinctValues(layer, field);
      valuesRead.set(key, read);
      read.catch(() => valuesRead.delete(key));
    }
    return read;
  }

  /**
   * When a where clause matched nothing: each string value it compares that no
   * feature of the layer holds, and the values the field does hold. A model
   * that guessed a value learns it here, in the same reply, rather than taking
   * the zero for an answer; a model's own clause is refused before it is asked
   * (`refuseUnheld`), so this is for one asked again with no model.
   */
  async function unseenValues(layer: LayerInfo, where: string | undefined): Promise<string[]> {
    if (!where) return [];
    try {
      return (await unheldOf(layer, where)).map((each) => unheldText(layer, each));
    } catch {
      return []; // Advice, not the answer: a failed lookup leaves the reply as it was.
    }
  }

  /**
   * Refuses a model's where clause that compares a string field with a value no feature of the layer holds
   * (`unheldOf`), naming those it does, before anything is asked: no result is made, no filter set. A failed read lets it
   * through, as `unseenValues` does: the read is advice and never decides the answer, and a clause matching nothing is
   * told the same as it is asked.
   */
  async function refuseUnheld(layer: LayerInfo, where: string | undefined, what: "query" | "filter"): Promise<void> {
    if (!where) return;
    let unheld: Unheld[];
    try {
      unheld = await unheldOf(layer, where);
    } catch {
      return;
    }
    if (unheld.length === 0) return;
    throw new Refusal(`${unheld.map((each) => unheldText(layer, each)).join(" ")}`
      + ` ${what === "query" ? "Nothing was asked" : "No filter was set"}: compare with values the field holds.`);
  }

  /**
   * The string values a where clause compares (`comparedValues`) that no feature of the layer holds, for its first
   * `MAX_CHECKED_FIELDS` string fields. Held means in the layer as the web map scopes it, never within the conversation's
   * filter, a place or the rest of the clause: a held value counting nothing there is a result of none. The field's most
   * common values are read once a page; past them, one grouped count asks for the rest.
   */
  async function unheldOf(layer: LayerInfo, where: string): Promise<Unheld[]> {
    const found: Unheld[] = [];
    for (const [name, compared] of [...comparedValues(where)].slice(0, MAX_CHECKED_FIELDS)) {
      const field = layer.fields.find((each) => each.name.toLowerCase() === name.toLowerCase());
      if (!field || field.type !== "string") continue;
      const rows = await valuesOf(layer, field);
      // A layer holding no features holds no value to name: a query of it answers none, which says so.
      if (rows.length === 0) continue;
      const held = new Set(rows.map((row) => row[field.name]));
      let unseen = [...new Set(compared.map(({ value }) => value))].filter((value) => !held.has(value));
      // Past the most common values, a value may still be there: ask the service.
      if (unseen.length > 0 && rows.length >= MAX_DISTINCT_VALUES) {
        const there = await port.query(layer.id, {
          where: `${field.name} IN (${unseen.map((value) => `'${value.replaceAll("'", "''")}'`).join(", ")})`,
          outFields: [field.name], groupByFieldsForStatistics: [field.name], outStatistics: [{ statisticType: "count", onStatisticField: layer.objectIdField, outStatisticFieldName: "count" }],
        });
        const counted = new Set(there.filter((row) => Number(row["count"]) > 0).map((row) => row[field.name]));
        unseen = unseen.filter((value) => !counted.has(value));
      }
      if (unseen.length === 0) continue;
      found.push({
        field, rows, missing: unseen,
        excluded: unseen.filter((value) => compared.some((each) => each.value === value && each.negated)),
      });
    }
    return found;
  }

  /**
   * What a reply says of a field's values no feature holds: which, that excluding one excludes nothing, then those that
   * differ only in case and the most common.
   */
  function unheldText(layer: LayerInfo, { field, rows, missing, excluded }: Unheld): string {
    const held = rows.map((row) => row[field.name]).filter((value): value is string => typeof value === "string");
    const near = missing.flatMap((value) => held.filter((each) => each.toLowerCase() === value.toLowerCase()));
    return `No feature of "${layer.title}" has ${field.name} ${quoteList(missing.map((value) => JSON.stringify(value)))}; values are exact and case-sensitive.`
      + (excluded.length > 0 ? ` So excluding ${quoteList(excluded.map((value) => JSON.stringify(value)))} (<>, != or NOT IN) excludes nothing.` : "")
      + (near.length ? ` The layer has ${quoteList(near.map((value) => JSON.stringify(value)))}.` : "")
      + ` Its most common values: ${commonValues(rows.slice(0, NAMED_VALUES).map((row) => `${JSON.stringify(row[field.name])} (${String(row["count"])})`))}.`;
  }

  /** `getFieldValues`: each field's values, read together, all or none, named in one reply within `READ_CHARACTERS`. */
  async function fieldValues(args: Record<string, unknown>, hooks: MapSessionHooks): Promise<string> {
    const asked = args["fields"];
    if (!Array.isArray(asked) || asked.length === 0 || asked.length > MAX_FIELDS_READ) {
      throw new Refusal(`"fields" must list 1 to ${MAX_FIELDS_READ} fields, each {layer, field}`);
    }
    const fields = [...new Map(asked.map((each) => {
      const entry = record(each);
      const layer = layerNamed(requiredString(entry, "layer"));
      const field = fieldNamed(layer, requiredString(entry, "field"));
      return [`${layer.id}\u0000${field.name}`, { layer, field }] as const;
    })).values()];
    const read = await Promise.all(fields.map(({ layer, field }) => distinctValues(layer, field)));
    const characters = Math.min(VALUES_CHARACTERS, Math.floor(READ_CHARACTERS / fields.length));
    return [
      ...fields.map(({ layer, field }, index) => valuesText(layer, field, read[index]!, characters, hooks)),
      "Use these exact values, quoted as shown, in a where clause.",
    ].join("\n\n");
  }

  /** One field's values as `getFieldValues` names them, in `characters`, told to the Host as read (`onValues`). */
  function valuesText(layer: LayerInfo, field: FieldInfo, rows: readonly Row[], characters: number, hooks: MapSessionHooks): string {
    hooks.onValues?.({
      layer: { id: layer.id, title: layer.title }, field: { name: field.name, label: field.label ?? field.alias ?? field.name },
      values: rows.map((row) => {
        const value = field.type === "date" ? formatDate(row[field.name]) : row[field.name];
        return { value: typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : null, count: Number(row["count"]) };
      }),
      more: rows.length === MAX_DISTINCT_VALUES,
    });
    const values = rows.map((row) => {
      const value = field.type === "date" ? formatDate(row[field.name]) : row[field.name];
      return `  ${JSON.stringify(value)} (${String(row["count"])})`;
    });
    const shown = fitting(values, characters);
    return [
      `${field.name} on layer "${layer.id}" has ${rows.length}${rows.length === MAX_DISTINCT_VALUES ? " or more" : ""} distinct value(s) across the whole layer, most common first`
      + (shown < values.length ? `; the values are long, so ${shown} are named here and ${values.length - shown} left out:` : ":"),
      ...values.slice(0, shown),
    ].join("\n");
  }

  return { valuesOf, unseenValues, refuseUnheld, fieldValues };
}

export type Values = ReturnType<typeof createValues>;
