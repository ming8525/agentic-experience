/**
 * A query's terms checked against its layer's fields, and refused naming those it has: fields, calculated columns,
 * groups, orders, statistics, "the top N"; and its rows as a result holds them.
 */

import { fieldLabel } from "../conditions.js";
import type { FieldInfo, LayerInfo, PortQuery, Row, StatisticSpec, StatisticType } from "../port.js";
import { DATE_PARTS, STATISTIC_TYPES } from "../session-tools.js";
import { optionalStrings, quoteList, record, Refusal } from "./args.js";
import { formatDate } from "./replies.js";
import { decimalAverage, decimalDivision, isExpression, splitOrderTerm } from "./where.js";

export type Calculated = NonNullable<PortQuery["calculated"]>[number];

export function fieldNamed(layer: LayerInfo, name: string): FieldInfo {
  const field = layer.fields.find((entry) => entry.name === name)
    // Field names are case-insensitive in the services this reads, and a
    // model that wrote `primary_ty` meant `Primary_Ty`.
    ?? layer.fields.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
  if (!field) {
    throw new Refusal(`layer "${layer.id}" has no field "${name}". Its fields: ${quoteList(layer.fields.map((entry) => entry.name))}`);
  }
  return field;
}

/**
 * A field, by name in any case — a name a field has is a field, whatever its
 * characters (`st_area(shape)`) — or else an expression, which the service
 * evaluates and the session cannot check. Every layer evaluates them: a map
 * whose layers do not is stopped when it opens (`baseline.ts`).
 */
export function fieldOrExpression(layer: LayerInfo, term: string): string {
  const known = layer.fields.find((entry) => entry.name.toLowerCase() === term.toLowerCase());
  if (known || !isExpression(term)) return (known ?? fieldNamed(layer, term)).name;
  return decimalDivision(term.trim());
}

/**
 * A feature query's `outFields`: fields, and `<expression> AS <name>` for a
 * column the service calculates, where the layer says its service can.
 */
export function outFieldsOf(layer: LayerInfo, names: readonly string[]): { fields: string[]; calculated: Calculated[] } {
  const fields: string[] = [];
  const calculated: Calculated[] = [];
  for (const name of names) {
    const known = layer.fields.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
    if (known || !isExpression(name)) {
      fields.push((known ?? fieldNamed(layer, name)).name);
      continue;
    }
    if (!layer.outFieldExpressions) {
      throw new Refusal(`layer "${layer.id}" does not return calculated columns, so outFields takes fields: ${quoteList(layer.fields.map((entry) => entry.name))}.`
        + ` For a value per feature, make it a statistic over the expression, grouped by ${layer.objectIdField} and the fields to show.`);
    }
    const match = /^(.*\S)\s+AS\s+([A-Za-z_]\w*)$/is.exec(name.trim());
    if (!match) throw new Refusal(`outFields "${name}" is an expression; name its column: "<expression> AS <name>"`);
    const as = match[2]!;
    if (layer.fields.some((entry) => entry.name.toLowerCase() === as.toLowerCase()) || calculated.some((entry) => entry.as === as)) {
      throw new Refusal(`a calculated column is named "${as}", which another column has; name it otherwise`);
    }
    calculated.push({ expression: decimalDivision(match[1]!), as });
  }
  return { fields, calculated };
}

/**
 * A statistics query's groups: fields, and a part of a date field — its year,
 * month, day or hour — which the service calculates (`EXTRACT`, standardized
 * SQL) and the result names `<field>_<part>`. Grouping by a period is what a
 * model would otherwise do by hand, a statistic per period.
 */
export function groupsOf(layer: LayerInfo, value: unknown): { names: string[]; calculated: Calculated[]; words: string[] } | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) throw new Refusal('"groupByFieldsForStatistics" is a list of fields, or of { field, part } for a date field\'s period');
  const names: string[] = [];
  const calculated: Calculated[] = [];
  /** Each group in a person's words: its field's label, or a date field's period of it. */
  const words: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const field = fieldNamed(layer, entry);
      names.push(field.name);
      words.push(fieldLabel(field));
      continue;
    }
    const { field: name, part } = (entry ?? {}) as { field?: unknown; part?: unknown };
    if (typeof name !== "string") throw new Refusal('a groupByFieldsForStatistics entry is a field, or { field, part } for a date field\'s period');
    const field = fieldNamed(layer, name);
    if (field.type !== "date") throw new Refusal(`a group's part takes a date field; "${field.name}" is not one. Date fields: ${quoteList(layer.fields.filter((each) => each.type === "date").map((each) => each.name))}`);
    if (typeof part !== "string" || !(DATE_PARTS as readonly string[]).includes(part)) {
      throw new Refusal(`a group's part ${JSON.stringify(part)} is not one of ${quoteList(DATE_PARTS)}`);
    }
    const as = `${field.name}_${part}`;
    if (layer.fields.some((each) => each.name.toLowerCase() === as.toLowerCase()) || calculated.some((each) => each.as === as)) {
      throw new Refusal(`a group would be named "${as}", which another column has`);
    }
    calculated.push({ expression: `EXTRACT(${part.toUpperCase()} FROM ${field.name})`, as });
    names.push(as);
    words.push(`${part} of ${fieldLabel(field)}`);
  }
  return { names, calculated, words };
}

/**
 * `FIELD [ASC|DESC]`. A statistics query's rows carry only its columns, so it
 * orders by one of them; a feature query orders by a field, a calculated
 * column or an expression.
 */
export function orderTerm(layer: LayerInfo, term: string, columns: readonly string[] | undefined, calculated: readonly Calculated[] = []): string {
  const { name: asked, direction } = splitOrderTerm(term);
  let name: string;
  if (columns) {
    const column = columns.find((entry) => entry.toLowerCase() === asked.toLowerCase());
    if (!column) {
      throw new Refusal(`a statistics result orders by one of its columns: ${quoteList(columns)}. To rank by a calculated value, make it a statistic,`
        + " or an arcade column for a value between statistics.");
    }
    name = column;
  } else {
    name = calculated.find((entry) => entry.as.toLowerCase() === asked.toLowerCase())?.as ?? fieldOrExpression(layer, asked);
  }
  return direction ? `${name} ${direction}` : name;
}

/** A group in its values, as a person reads it: `TX`, `2015 · ROBBERY`, a date as a date, none as "no value". */
export function groupLabel(layer: LayerInfo, group: Row, fields: readonly string[]): string {
  return fields.map((column) => {
    const value = group[column];
    if (value === null || value === undefined) return "no value";
    const date = typeof value === "number" && layer.fields.some((field) => field.name === column && field.type === "date");
    return String(date ? formatDate(value) : value);
  }).join(" · ");
}

/** A comparison that selects one group's features: `st = 'TX'`, `Year = 2015`, `Zone IS NULL`. */
export function groupClause(layer: LayerInfo, group: Row, fields: readonly string[], calculated: readonly Calculated[] = []): string {
  return fields.map((column) => {
    const value = group[column];
    const name = calculated.find((entry) => entry.as === column)?.expression ?? column;
    if (value === null || value === undefined) return `${name} IS NULL`;
    if (typeof value === "number" && layer.fields.some((field) => field.name === name && field.type === "date")) {
      return `${name} = TIMESTAMP '${new Date(value).toISOString().slice(0, 19).replace("T", " ")}'`;
    }
    if (typeof value === "number") return `${name} = ${value}`;
    if (typeof value === "string") return `${name} = '${value.replace(/'/g, "''")}'`;
    throw new Refusal(`a group of ${name} on layer "${layer.id}" has a value that cannot be written in a where clause`);
  }).join(" AND ");
}

/**
 * "The top N of each group", as the SDK's `topFilter`: one query where the service answers it (`LayerInfo.topFeatures`),
 * else the session asks each group. Its order is what ranks within a group, as written: the query checks its terms.
 */
export function topOf(layer: LayerInfo, value: unknown): { groupByFields: string[]; topCount: number; orderByFields: string[] } | undefined {
  if (value === undefined || value === null) return undefined;
  const spec = record(value);
  const groupBy = optionalStrings(spec, "groupByFields")?.map((name) => fieldNamed(layer, name));
  if (!groupBy) throw new Refusal('"topFilter" needs "groupByFields": the fields whose values make the groups');
  const date = groupBy.find((field) => field.type === "date");
  if (date) throw new Refusal(`"topFilter" cannot group by the date field ${date.name}; group by a field holding the year, or query each period`);
  const count = spec["topCount"] ?? 1;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1) throw new Refusal("topFilter.topCount must be a positive integer");
  const orderBy = optionalStrings(spec, "orderByFields");
  if (!orderBy || orderBy.length === 0) throw new Refusal('"topFilter" needs "orderByFields": what ranks the features within each group, e.g. ["<field> DESC"]');
  return { groupByFields: groupBy.map((field) => field.name), topCount: count, orderByFields: orderBy };
}

export function statisticsOf(layer: LayerInfo, value: unknown): StatisticSpec[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new Refusal('"outStatistics" must be a non-empty array of { statisticType, onStatisticField, outStatisticFieldName }');
  }
  return value.map((entry, index) => {
    const item = record(entry);
    const type = item["statisticType"];
    if (typeof type !== "string" || !STATISTIC_TYPES.includes(type as StatisticType)) {
      throw new Refusal(`outStatistics[${index}].statisticType must be one of ${quoteList(STATISTIC_TYPES)}`);
    }
    const on = item["onStatisticField"];
    const field = typeof on === "string" ? fieldOrExpression(layer, on) : layer.objectIdField;
    const name = item["outStatisticFieldName"];
    const named = typeof name === "string" && /^[A-Za-z_]\w*$/.test(name);
    if (!named && isExpression(field)) throw new Refusal(`outStatistics[${index}] is over an expression; name its column with "outStatisticFieldName"`);
    const as = named ? name : `${type}_${field}`;
    return { statisticType: type as StatisticType, onStatisticField: type === "avg" && isExpression(field) ? decimalAverage(field) : field, outStatisticFieldName: as };
  });
}

/** Formats date columns, and gives a feature row the id a click carries. */
export function present(layer: LayerInfo, rows: readonly Row[], dateColumns: ReadonlySet<string>, features: boolean): Row[] {
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    if (features) out["objectId"] = row[layer.objectIdField];
    for (const [key, value] of Object.entries(row)) {
      if (features && key === layer.objectIdField) continue;
      out[key] = dateColumns.has(key) ? formatDate(value) : value;
    }
    return out;
  });
}
