/**
 * A chart: the official VegaChart's v1.0 API (`catalogs/vegachart/v1`), which
 * is not published yet, drawn by `VegaChart.tsx`. Same name and schema, so the
 * official package can replace it once it is.
 *
 * `spec` is a Vega-Lite spec and a DynamicValue, so a binding nested in it
 * resolves (`tests/a2ui-renderer-contract.test.ts`): its data can be rows in
 * the data model, bound rather than written out.
 *
 * `specReads` says what a spec reads — its data and the fields it names. The
 * part holds a chart to data bound from the data model, and says which columns
 * of those rows it reads; whether they are there is for whoever fills the data
 * model to check.
 */

import type { CatalogPart, SurfaceCheck } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import { componentsOf, type ItemReads, type SurfaceComponent } from "./tree.js";

export const vegaChartApi = {
  name: "VegaChart" as const,
  schema: z.object({
    spec: CommonSchemas.DynamicValue.describe("The Vega-Lite spec to render as a JSON object."),
    height: CommonSchemas.DynamicNumber.describe("Optional height of the chart in pixels. Defaults to 290.").optional(),
  }).strict().describe("Displays a Vega-Lite chart."),
};

export interface SpecReads {
  /** Every `data` the spec or a view inside it declares, as written. */
  readonly data: readonly unknown[];
  /** Every field an encoding, sort or transform names. */
  readonly fields: readonly string[];
  /** Fields the spec makes itself: a transform's `as`, a fold's or aggregate's output. */
  readonly made: readonly string[];
  /** A spec may name other data than its own `data`; these keys do. */
  readonly elsewhere: readonly string[];
}

const ELSEWHERE = ["datasets", "url"];

export function specReads(spec: unknown): SpecReads {
  const data: unknown[] = [];
  const fields: string[] = [];
  const made: string[] = [];
  const elsewhere: string[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    // A binding is a value, not part of the spec.
    if ("@path" in record || "@call" in record) return;
    for (const [key, value] of Object.entries(record)) {
      if (key === "data") data.push(value);
      else if (key === "field" && typeof value === "string") fields.push(value);
      else if (key === "as") made.push(...[value].flat().filter((name): name is string => typeof name === "string"));
      else if (ELSEWHERE.includes(key)) elsewhere.push(key);
      if (key !== "data") visit(value);
    }
  };
  visit(spec);
  return { data, fields: [...new Set(fields)], made, elsewhere: [...new Set(elsewhere)] };
}

/** The path each of a spec's data binds, or undefined where one is not `{values: <binding>}`. */
function boundData(reads: SpecReads): (string | undefined)[] {
  return reads.data.map((data) => {
    const path = ((data as { values?: { "@path"?: unknown } } | null)?.values)?.["@path"];
    return typeof path === "string" ? path : undefined;
  });
}

/** Data written out is values typed by the model; data from anywhere else is not the app's. */
const boundRows: SurfaceCheck = (messages) => {
  const problems = componentsOf(messages).filter((component) => component.component === vegaChartApi.name).flatMap((chart) => {
    const reads = specReads(chart["spec"]);
    if (reads.elsewhere.length > 0) return [`chart "${chart.id}" names data by ${reads.elsewhere.join(", ")}`];
    return reads.data.length === 0 || boundData(reads).includes(undefined) ? [`chart "${chart.id}" has data that is not rows bound from the data model`] : [];
  });
  return problems.length > 0
    ? { reason: problems.join("; "), advice: "A chart's data is rows in the data model, bound — data: {values: $<path of the rows>} — and its fields are their columns, named exactly." }
    : undefined;
};

/**
 * The columns a chart reads from the rows it binds: every field it names that
 * it does not make. Only for one set of rows; with several, which field is
 * whose is the spec's layering, and nothing is claimed.
 */
function chartReads(component: SurfaceComponent): ItemReads[] {
  if (component.component !== vegaChartApi.name) return [];
  const reads = specReads(component["spec"]);
  const paths = [...new Set(boundData(reads))];
  if (paths.length !== 1 || paths[0] === undefined) return [];
  const names = reads.fields.filter((field) => !reads.made.includes(field));
  return [{ path: paths[0], bindings: names.map((name) => ({ componentId: component.id, name })) }];
}

/** Charts of rows. */
export const CHART: CatalogPart = {
  components: [vegaChartApi],
  checks: [boundRows],
  reads: chartReads,
  instructions: [
    "VegaChart draws rows as a Vega-Lite spec, written as an object: VegaChart({mark: \"bar\", data: {values: $/rows}, encoding: {x: {field: \"<column>\", type: \"nominal\"}, y: {field: \"<column>\", type: \"quantitative\"}}}).",
    "Its data is rows in the data model, bound with $; never values written out. Its fields are those rows' columns.",
    "A bar compares groups; a line shows a trend over ordered periods. Give it a title; one series needs no legend.",
    "Its title is the chart's heading: do not repeat it as a Heading or Text above the chart.",
  ].join(" "),
};
