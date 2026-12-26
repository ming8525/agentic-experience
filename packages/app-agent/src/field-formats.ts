/**
 * A result's values drawn as the map shows their fields (`field-text.ts`): put in once a surface is accepted, never by a
 * model, which binds the value alone. A model told to word a code itself sometimes showed the code, and a number it did
 * not format showed every digit the service sent.
 *
 * Where a property shows one column's value, bound alone or as a formatString's `${...}`, it becomes `fieldText`; a
 * Table, Choice or Filter over a result's rows is given `formats`, by column; a chart's rows have their codes by what
 * they mean. A value the model formats itself (formatNumber, formatDate) is its own and left as written. A Stat's change
 * is worked out from its figure as it is, so a Stat with `before` keeps its value's binding as `now`, and its format, by which
 * the change's amount is drawn.
 */

import { vegaChartApi } from "@agentic-workspace/a2ui/chart.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { FIELD_ROWS, FIELD_TEXT, formatKey } from "@agentic-workspace/a2ui/field-text.js";
import { boundPath } from "@agentic-workspace/a2ui/table.js";
import { componentsOf, itemArrays, type SurfaceComponent } from "@agentic-workspace/a2ui/tree.js";
import { parseResultPath, type ResultStore } from "@agentic-workspace/map/results.js";

type ComponentRefMap = Parameters<typeof itemArrays>[1];

/** The properties that show a value, by component: what a person reads, not a label the model words. */
const SHOWN: Readonly<Record<string, readonly string[]>> = {
  Text: ["text"], Heading: ["text"], Field: ["value"], Stat: ["value"], Badge: ["text"], Link: ["text"], Picture: ["description"],
};

/** The components that draw a result's rows and show columns of them, with the property they bind the rows at. */
const ROWS: Readonly<Record<string, string>> = { Table: "rows", Choice: "options", Filter: "options" };

export function withFieldFormats(messages: readonly AgentToRendererMessage[], store: ResultStore, refs: ComponentRefMap): AgentToRendererMessage[] {
  const arrays = itemArrays(componentsOf(messages), refs);

  /** The key of the format of the column a path binds, read inside `array` when relative; none where it has none. */
  const keyAt = (path: string, array: string | undefined): string | undefined => {
    const absolute = path.startsWith("/") ? parseResultPath(path) : undefined;
    const within = !path.startsWith("/") && array && !array.includes("*") ? parseResultPath(array) : undefined;
    const at = absolute?.part === "rows" && absolute.row !== undefined && absolute.column !== undefined && path.split("/").length === 6
      ? { id: absolute.id, column: absolute.column }
      : within?.part === "rows" && within.row === undefined && !path.includes("/") ? { id: within.id, column: path } : undefined;
    const format = at && store.get(at.id)?.formats?.[at.column];
    return format ? formatKey(format) : undefined;
  };

  /** The formats of the rows a path binds whole, by column: all of them, or only the coded. */
  const formatsOf = (path: string | undefined, coded = false): Record<string, string> | undefined => {
    const named = path ? parseResultPath(path) : undefined;
    if (named?.part !== "rows" || named.row !== undefined) return undefined;
    const entries = Object.entries(store.get(named.id)?.formats ?? {}).filter(([, format]) => !coded || format.codes);
    return entries.length > 0 ? Object.fromEntries(entries.map(([column, format]) => [column, formatKey(format)])) : undefined;
  };

  const shown = (value: unknown, array: string | undefined): unknown => {
    const record = value as Record<string, unknown> | null;
    if (!record || typeof record !== "object") return value;
    if (typeof record["@path"] === "string") {
      const key = keyAt(record["@path"], array);
      return key ? { "@call": FIELD_TEXT, args: { value, format: key } } : value;
    }
    const template = record["@call"] === "formatString" ? (record["args"] as { value?: unknown } | undefined)?.value : undefined;
    if (typeof template !== "string") return value;
    const written = interpolated(template, (path) => {
      const key = keyAt(path, array);
      return key ? `\${${FIELD_TEXT}(value:\${${path}}, format:'${key}')}` : undefined;
    });
    return written === template ? value : { ...record, args: { ...(record["args"] as object), value: written } };
  };

  const chartData = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(chartData);
    if (!node || typeof node !== "object") return node;
    const record = node as Record<string, unknown>;
    if (typeof record["@path"] === "string") {
      const formats = formatsOf(record["@path"], true);
      return formats ? { "@call": FIELD_ROWS, args: { rows: record, formats } } : record;
    }
    if ("@call" in record) return record;
    return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, chartData(value)]));
  };

  const formatted = (component: SurfaceComponent): SurfaceComponent => {
    if (component.component === vegaChartApi.name) return { ...component, spec: chartData(component["spec"]) };
    const rows = ROWS[component.component];
    if (rows) {
      const formats = formatsOf(boundPath(component, rows));
      return formats ? { ...component, formats } : component;
    }
    const properties = SHOWN[component.component];
    if (!properties) return component;
    const array = arrays.get(component.id);
    const value = component["value"] as { "@path"?: unknown } | undefined;
    const format = typeof value?.["@path"] === "string" ? keyAt(value["@path"], array) : undefined;
    const now = component.component === "Stat" && component["before"] !== undefined ? { now: value, ...format ? { format } : {} } : {};
    return { ...component, ...now, ...Object.fromEntries(properties.filter((name) => component[name] !== undefined).map((name) => [name, shown(component[name], array)])) };
  };

  return messages.map((message) => {
    const record = message as unknown as Record<string, { components?: SurfaceComponent[] } | undefined>;
    const key = record["createSurface"]?.components ? "createSurface" : record["updateComponents"]?.components ? "updateComponents" : undefined;
    if (!key) return message;
    const body = record[key]!;
    return { ...message, [key]: { ...body, components: body.components!.map(formatted) } } as unknown as AgentToRendererMessage;
  });
}

/**
 * A formatString template with each `${path}` standing alone, not inside a call's arguments, replaced as `replace` says;
 * one it gives nothing for is left as written.
 */
export function interpolated(template: string, replace: (path: string) => string | undefined): string {
  let out = "", depth = 0;
  for (let index = 0; index < template.length;) {
    if (template.startsWith("${", index)) {
      const alone = depth === 0 ? /^\$\{(\/?[A-Za-z_][^{}()\s:,']*)\}/.exec(template.slice(index)) : null;
      const replaced = alone ? replace(alone[1]!) : undefined;
      if (alone && replaced !== undefined) {
        out += replaced;
        index += alone[0].length;
        continue;
      }
      depth += 1;
      out += "${";
      index += 2;
      continue;
    }
    const char = template[index]!;
    if (char === "}" && depth > 0) depth -= 1;
    out += char;
    index += 1;
  }
  return out;
}
