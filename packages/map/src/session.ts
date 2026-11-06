/**
 * One conversation's hold on one map: the tools a model calls, the actions a
 * click runs, and the state a turn is told about.
 *
 * The tools are where a model's call becomes a query, and they carry the rules
 * nothing else would: names are checked against the layer's real fields, and
 * a refusal lists the ones that exist, because the reader of that refusal is a
 * model about to try again; a query runs inside whatever filter the layer
 * already has, and says so; dates leave as dates, not as epoch milliseconds;
 * a feature query shows its features on the map unless asked not to. That
 * last one is Experience Builder's choice and a good one — highlighting and
 * zooming to what was just found is what the user meant, and making it a
 * separate step only adds a call that can be forgotten.
 *
 * Three of the operations are also click actions: a button in a generated
 * surface may zoom to a feature or set or clear a filter, and runs here
 * directly, with no model in between. Anything else a button names is a
 * request for the model, and is the caller's business.
 */

import { ANY_ARGUMENTS, ContractTool } from "@agentic-workspace/core/model/tool-loop.js";
import type { FieldInfo, LayerInfo, MapPort, PortQuery, Row, StatisticSpec, StatisticType } from "./port.js";
import { MAX_RESULT_ROWS, SAMPLE_ROWS, createResultStore, resultPath, type MapResult, type ResultStore } from "./results.js";

/** The actions a generated button may run without asking the model. */
export const MAP_ACTIONS = ["zoomTo", "setLayerFilter", "clearLayerFilter"] as const;
export type MapActionName = (typeof MAP_ACTIONS)[number];

export function isMapAction(name: string): name is MapActionName {
  return (MAP_ACTIONS as readonly string[]).includes(name);
}

const STATISTIC_TYPES: readonly StatisticType[] = ["count", "sum", "avg", "min", "max", "stddev", "var"];

/** A refusal the model can act on. Thrown inside a tool, returned as its text. */
class Refusal extends Error {}

export interface ActionOutcome {
  readonly ok: boolean;
  /** One line for whoever reads the log, and for the model if it is told. */
  readonly text: string;
}

export interface MapSessionHooks {
  /** A query produced a result; the turn's surface needs it in its data model. */
  onResult?(result: MapResult): void;
  /** Any tool ran, in order. The text is what the model was told. */
  onCalled?(name: string, text: string): void;
}

export interface MapSession {
  readonly port: MapPort;
  readonly results: ResultStore;
  /** The model's tools. Built per turn, so a turn's hooks never outlive it. */
  tools(hooks?: MapSessionHooks): ContractTool[];
  /** Runs a click. */
  act(name: MapActionName, args: Record<string, unknown>): Promise<ActionOutcome>;
  /** The map as a turn should know it: the view, the filters, what is highlighted, the results so far. */
  describeState(): Promise<string>;
}

// --- reading a model's arguments ------------------------------------------

function record(args: unknown): Record<string, unknown> {
  return args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Refusal(`"${key}" must be a string`);
  return value;
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = optionalString(args, key);
  if (value === undefined) throw new Refusal(`"${key}" is required`);
  return value;
}

function optionalStrings(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) {
    throw new Refusal(`"${key}" must be an array of strings`);
  }
  return list.length > 0 ? list as string[] : undefined;
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new Refusal(`"${key}" must be true or false`);
  return value;
}

/** Object ids from a click arrive as whatever the data model held: numbers, or numeric strings. */
function objectIdsOf(args: Record<string, unknown>): number[] {
  const raw = args["objectIds"] ?? (args["objectId"] !== undefined ? [args["objectId"]] : undefined);
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const ids = list.map((value) => (typeof value === "string" && value.trim() !== "" ? Number(value) : value));
  if (ids.length === 0 || ids.some((id) => typeof id !== "number" || !Number.isInteger(id))) {
    throw new Refusal('"objectIds" must be a non-empty array of integer object ids (or "objectId", one of them)');
  }
  return ids as number[];
}

// --- formatting ------------------------------------------------------------

/** A date as a person reads it: the day, and the time only when there is one. */
export function formatDate(value: unknown): unknown {
  if (typeof value !== "number" || !Number.isFinite(value)) return value;
  const iso = new Date(value).toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

function quoteList(names: readonly string[]): string {
  return names.join(", ");
}

function sampleText(rows: readonly Row[]): string {
  return rows.slice(0, SAMPLE_ROWS).map((row) => `  ${JSON.stringify(row)}`).join("\n");
}

// --- the session -----------------------------------------------------------

export function createMapSession(port: MapPort): MapSession {
  const results = createResultStore();
  /** What is highlighted now, so a turn can be told. */
  let highlighted: { readonly layerId: string; readonly count: number; readonly resultId?: string } | null = null;

  function layerNamed(id: string): LayerInfo {
    const layer = port.layers.find((entry) => entry.id === id);
    if (!layer) {
      throw new Refusal(`there is no layer "${id}". Layers: ${port.layers.map((entry) => `"${entry.id}" (${entry.title})`).join(", ")}`);
    }
    return layer;
  }

  function fieldNamed(layer: LayerInfo, name: string): FieldInfo {
    const field = layer.fields.find((entry) => entry.name === name)
      // Field names are case-insensitive in the services this reads, and a
      // model that wrote `primary_ty` meant `Primary_Ty`.
      ?? layer.fields.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
    if (!field) {
      throw new Refusal(`layer "${layer.id}" has no field "${name}". Its fields: ${quoteList(layer.fields.map((entry) => entry.name))}`);
    }
    return field;
  }

  /** `FIELD [ASC|DESC]`, with the field checked against the layer or against the statistic outputs. */
  function orderTerm(layer: LayerInfo, term: string, outputs: readonly string[]): string {
    const match = /^\s*([A-Za-z_][\w]*)\s*(ASC|DESC)?\s*$/i.exec(term);
    if (!match) throw new Refusal(`orderBy entry "${term}" must be a field name, optionally followed by ASC or DESC`);
    const name = outputs.find((output) => output.toLowerCase() === match[1]!.toLowerCase()) ?? fieldNamed(layer, match[1]!).name;
    return match[2] ? `${name} ${match[2].toUpperCase()}` : name;
  }

  function statisticsOf(layer: LayerInfo, value: unknown): StatisticSpec[] | undefined {
    if (value === undefined || value === null) return undefined;
    if (!Array.isArray(value) || value.length === 0) throw new Refusal('"statistics" must be a non-empty array of { type, field, as }');
    return value.map((entry, index) => {
      const item = record(entry);
      const type = item["type"];
      if (typeof type !== "string" || !STATISTIC_TYPES.includes(type as StatisticType)) {
        throw new Refusal(`statistics[${index}].type must be one of ${quoteList(STATISTIC_TYPES)}`);
      }
      const field = typeof item["field"] === "string" ? fieldNamed(layer, item["field"]).name : layer.objectIdField;
      const as = typeof item["as"] === "string" && /^[A-Za-z_]\w*$/.test(item["as"]) ? item["as"] : `${type}_${field}`;
      return { type: type as StatisticType, field, as };
    });
  }

  /** The layer's filter and the asked-for condition, together. */
  function within(layerId: string, where: string | undefined): string {
    const filter = port.filterOf(layerId);
    const asked = where?.trim() || "1=1";
    if (!filter) return asked;
    return asked === "1=1" ? filter : `(${filter}) AND (${asked})`;
  }

  /** Formats date columns, and gives a feature row the id a click carries. */
  function present(layer: LayerInfo, rows: readonly Row[], dateColumns: ReadonlySet<string>, features: boolean): Row[] {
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

  async function query(args: Record<string, unknown>, hooks: MapSessionHooks): Promise<string> {
    const layer = layerNamed(requiredString(args, "layer"));
    const description = requiredString(args, "description");
    const asked = optionalString(args, "where");
    const statistics = statisticsOf(layer, args["statistics"]);
    const groupBy = optionalStrings(args, "groupBy")?.map((name) => fieldNamed(layer, name).name);
    if (groupBy && !statistics) throw new Refusal('"groupBy" needs "statistics" — to count per group, use statistics: [{ type: "count", as: "count" }]');
    const outputs = statistics?.map((stat) => stat.as) ?? [];
    const orderBy = optionalStrings(args, "orderBy")?.map((term) => orderTerm(layer, term, outputs));
    const inView = optionalBoolean(args, "inView") ?? false;
    const showOnMap = optionalBoolean(args, "showOnMap") ?? true;
    const limitValue = args["limit"];
    if (limitValue !== undefined && (typeof limitValue !== "number" || !Number.isInteger(limitValue) || limitValue < 1)) {
      throw new Refusal('"limit" must be a positive integer');
    }
    const limit = Math.min(typeof limitValue === "number" ? limitValue : MAX_RESULT_ROWS, MAX_RESULT_ROWS);
    const where = within(layer.id, asked);
    const filtered = where !== (asked?.trim() || "1=1");

    const features = !statistics;
    const outFields = features
      ? (optionalStrings(args, "outFields")?.map((name) => fieldNamed(layer, name).name)
        ?? layer.fields.filter((field) => field.type !== "oid").map((field) => field.name))
      : [...(groupBy ?? [])];
    const dateFields = new Set(layer.fields.filter((field) => field.type === "date").map((field) => field.name));
    const dateColumns = new Set([
      ...outFields.filter((name) => dateFields.has(name)),
      ...(statistics ?? []).filter((stat) => dateFields.has(stat.field) && (stat.type === "min" || stat.type === "max")).map((stat) => stat.as),
    ]);

    // A statistic over the whole selection is one row, and a hosted service
    // refuses it outright ("Unable to perform query") when it also carries a
    // record count — which is what "how many are there in total" looked like.
    const oneRow = statistics !== undefined && groupBy === undefined;
    const portQuery: PortQuery = {
      where,
      outFields,
      ...(orderBy && !oneRow ? { orderBy } : {}),
      ...(groupBy ? { groupBy } : {}),
      ...(statistics ? { statistics } : {}),
      ...(inView ? { inView } : {}),
      ...(oneRow ? {} : { num: limit }),
    };
    let rows: readonly Row[];
    let total: number;
    try {
      rows = await port.query(layer.id, portQuery);
      total = features ? await port.count(layer.id, where, inView) : rows.length;
    } catch (error) {
      throw new Refusal(`the query failed: ${error instanceof Error ? error.message : String(error)}. Check the where clause and the field names against the schema, and call again.`);
    }

    const presented = present(layer, rows, dateColumns, features);
    const result = results.add({
      layerId: layer.id,
      description,
      kind: features ? "features" : "statistics",
      where,
      total,
      columns: features ? ["objectId", ...outFields] : [...(groupBy ?? []), ...outputs],
      rows: presented,
    });
    hooks.onResult?.(result);

    let mapNote = "";
    if (features && showOnMap) {
      const ids = presented.map((row) => row["objectId"]).filter((id): id is number => typeof id === "number");
      await port.highlight(layer.id, ids);
      highlighted = { layerId: layer.id, count: ids.length, resultId: result.id };
      if (total > 0) await port.goTo(layer.id, { where });
      mapNote = total > 0 ? "They are highlighted on the map and the view moved to them." : "";
    }

    const path = resultPath(result.id);
    return [
      `Result ${result.id} — ${description}: ${total} ${features ? "feature" : "group"}${total === 1 ? "" : "s"}`
      + (rows.length < total ? `, of which the first ${rows.length} are kept.` : "."),
      ...(filtered ? [`It ran inside the layer's active filter, so the condition was: ${where}`] : []),
      ...(mapNote ? [mapNote] : []),
      `Rows are at ${path}/rows, each with: ${quoteList(result.columns)}.`
      + ` ${path}/total is the count and ${path}/description the description.`,
      "Bind to these paths to show them; do not copy the values into components.",
      ...(presented.length > 0
        ? [`First ${Math.min(presented.length, SAMPLE_ROWS)} row(s):`, sampleText(presented)]
        : ["No rows."]),
    ].join("\n");
  }

  async function fieldValues(args: Record<string, unknown>): Promise<string> {
    const layer = layerNamed(requiredString(args, "layer"));
    const field = fieldNamed(layer, requiredString(args, "field"));
    const rows = await port.query(layer.id, {
      where: "1=1",
      outFields: [field.name],
      groupBy: [field.name],
      statistics: [{ type: "count", field: layer.objectIdField, as: "count" }],
      orderBy: ["count DESC"],
      num: 100,
    });
    const values = rows.map((row) => {
      const value = field.type === "date" ? formatDate(row[field.name]) : row[field.name];
      return `  ${JSON.stringify(value)} (${String(row["count"])})`;
    });
    return [
      `${field.name} on layer "${layer.id}" has ${rows.length}${rows.length === 100 ? " or more" : ""} distinct value(s) across the whole layer, most common first:`,
      ...values,
      "Use these exact values, quoted as shown, in a where clause.",
    ].join("\n");
  }

  async function setFilter(args: Record<string, unknown>): Promise<ActionOutcome> {
    const layer = layerNamed(requiredString(args, "layer"));
    const where = requiredString(args, "where");
    let matched: number;
    try {
      matched = await port.count(layer.id, where);
    } catch (error) {
      throw new Refusal(`the filter's where clause failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const all = await port.count(layer.id, "1=1");
    const previous = port.filterOf(layer.id);
    await port.setFilter(layer.id, where);
    if (matched > 0) await port.goTo(layer.id, { where });
    return {
      ok: true,
      text: `Filter on "${layer.title}" set to ${where}: ${matched} of ${all} features drawn.`
        + (previous ? ` It replaced the previous filter ${previous}.` : ""),
    };
  }

  async function clearFilter(args: Record<string, unknown>): Promise<ActionOutcome> {
    const layer = layerNamed(requiredString(args, "layer"));
    const previous = port.filterOf(layer.id);
    await port.setFilter(layer.id, null);
    return {
      ok: true,
      text: previous ? `Filter ${previous} cleared on "${layer.title}"; every feature is drawn.` : `"${layer.title}" had no filter.`,
    };
  }

  async function zoomTo(args: Record<string, unknown>): Promise<ActionOutcome> {
    const layer = layerNamed(requiredString(args, "layer"));
    const ids = objectIdsOf(args);
    await port.highlight(layer.id, ids);
    highlighted = { layerId: layer.id, count: ids.length };
    await port.goTo(layer.id, { objectIds: ids });
    return { ok: true, text: `Zoomed to and highlighted ${ids.length} feature(s) on "${layer.title}".` };
  }

  /** Runs an operation and turns a refusal into text, which is how a model and a log both receive it. */
  async function guarded(name: string, run: () => Promise<string>): Promise<{ ok: boolean; text: string }> {
    try {
      return { ok: true, text: await run() };
    } catch (error) {
      if (error instanceof Refusal) return { ok: false, text: `${name} was refused: ${error.message}` };
      return { ok: false, text: `${name} failed: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  const ACTIONS: Record<MapActionName, (args: Record<string, unknown>) => Promise<ActionOutcome>> = {
    zoomTo,
    setLayerFilter: setFilter,
    clearLayerFilter: clearFilter,
  };

  const LAYER = { type: "string", description: "The layer's id, as listed in the schema." } as const;

  return {
    port,
    results,
    tools(hooks = {}) {
      const tool = (
        name: string,
        description: string,
        schema: Record<string, unknown>,
        run: (args: Record<string, unknown>) => Promise<string>,
      ) => new ContractTool({
        name,
        description,
        schema: schema as unknown as typeof ANY_ARGUMENTS,
        func: async (args: unknown) => {
          const { text } = await guarded(name, () => run(record(args)));
          hooks.onCalled?.(name, text);
          return text;
        },
      });
      const action = (name: MapActionName) => async (args: Record<string, unknown>) => (await ACTIONS[name](args)).text;

      return [
        tool(
          "queryFeatures",
          "Query a layer. Without statistics it returns features (rows of attributes), highlights them on the map and"
          + " moves the view to them. With statistics it returns aggregate rows, one per group when groupBy is given."
          + " The result is kept under an id, and its rows are put in this turn's surface data model for you to bind.",
          {
            type: "object",
            properties: {
              layer: LAYER,
              description: { type: "string", description: 'What the result is, as a short noun phrase in the user\'s language, keeping every condition: "robberies in 2015", "crimes per year".' },
              where: { type: "string", description: "SQL-92 where clause over the layer's fields. Omit for every feature. String values are case-sensitive: check them with getFieldValues first." },
              outFields: { type: "array", items: { type: "string" }, description: "Feature queries only: the fields each row carries. Defaults to every field." },
              statistics: {
                type: "array",
                description: "Aggregate instead of listing features.",
                items: {
                  type: "object",
                  properties: {
                    type: { type: "string", enum: [...STATISTIC_TYPES] },
                    field: { type: "string", description: "The field to aggregate. For count, omit it." },
                    as: { type: "string", description: "The output column name, e.g. count or avg_age." },
                  },
                  required: ["type", "as"],
                },
              },
              groupBy: { type: "array", items: { type: "string" }, description: "With statistics: one row per distinct combination of these fields." },
              orderBy: { type: "array", items: { type: "string" }, description: 'e.g. ["Date DESC"], or a statistic\'s output name: ["count DESC"].' },
              limit: { type: "integer", description: `At most this many rows (and never more than ${MAX_RESULT_ROWS}). For "top 5", orderBy plus limit 5.` },
              inView: { type: "boolean", description: "Only what is inside the current map view." },
              showOnMap: { type: "boolean", description: "Feature queries highlight and zoom to their features unless this is false, e.g. when the user asked not to move the map." },
            },
            required: ["layer", "description"],
          },
          (args) => query(args, hooks),
        ),
        tool(
          "getFieldValues",
          "The distinct values of one field across the whole layer, with how many features have each. Use it before"
          + " writing a where clause on a string field whose exact values you have not seen.",
          { type: "object", properties: { layer: LAYER, field: { type: "string" } }, required: ["layer", "field"] },
          fieldValues,
        ),
        tool(
          "setLayerFilter",
          "Make the map draw only the features matching a where clause, and move the view to them. Replaces any"
          + " filter the layer had. Later queries on the layer run inside it.",
          { type: "object", properties: { layer: LAYER, where: { type: "string" } }, required: ["layer", "where"] },
          action("setLayerFilter"),
        ),
        tool(
          "clearLayerFilter",
          "Draw every feature of the layer again.",
          { type: "object", properties: { layer: LAYER }, required: ["layer"] },
          action("clearLayerFilter"),
        ),
        tool(
          "zoomTo",
          "Highlight some features and move the view to them.",
          {
            type: "object",
            properties: { layer: LAYER, objectIds: { type: "array", items: { type: "integer" } } },
            required: ["layer", "objectIds"],
          },
          action("zoomTo"),
        ),
      ];
    },
    async act(name, args) {
      const outcome = await guarded(name, async () => (await ACTIONS[name](args)).text);
      return outcome;
    },
    async describeState() {
      const view = port.viewState();
      const lines = [
        `Map view: extent [${view.extent.map((value) => value.toFixed(3)).join(", ")}] (WGS84 xmin, ymin, xmax, ymax), scale 1:${Math.round(view.scale)}.`,
      ];
      for (const layer of port.layers) {
        const filter = port.filterOf(layer.id);
        if (!filter) {
          lines.push(`Layer "${layer.id}": no filter, every feature drawn.`);
          continue;
        }
        const [matched, all] = await Promise.all([port.count(layer.id, filter), port.count(layer.id, "1=1")]);
        lines.push(`Layer "${layer.id}": filtered to ${filter} — ${matched} of ${all} features drawn.`);
      }
      if (highlighted) {
        lines.push(`Highlighted: ${highlighted.count} feature(s) of layer "${highlighted.layerId}"${highlighted.resultId ? ` (result ${highlighted.resultId})` : ""}.`);
      }
      const earlier = results.list();
      if (earlier.length > 0) {
        lines.push("Results earlier in this conversation (their rows are not in this turn's data model — query again to show them):");
        for (const result of earlier.slice(-8)) {
          lines.push(`  ${result.id} — ${result.description}: ${result.total} ${result.kind === "features" ? "features" : "groups"}, where ${result.where}`);
        }
      }
      return lines.join("\n");
    },
  };
}
