/**
 * A chart: the official VegaChart's v1.0 API (`catalogs/vegachart/v1`), which
 * is not published yet, drawn by `VegaChart.tsx`. Same name and schema, so the
 * official package can replace it once it is.
 *
 * `spec` is a Vega-Lite spec and a DynamicValue, so a binding nested in it
 * resolves (`tests/a2ui-renderer-contract.test.ts`): its data can be rows in
 * the data model, bound rather than written out.
 *
 * `specReads` says what a spec reads — its data and the fields it names — with
 * no rule in it; which data a chart may read is the app's to decide.
 */

import type { CatalogPart } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";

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

/** Charts of rows. */
export const CHART: CatalogPart = {
  components: [vegaChartApi],
  instructions: [
    "VegaChart draws rows as a Vega-Lite spec, written as an object: VegaChart({mark: \"bar\", data: {values: $/rows}, encoding: {x: {field: \"<column>\", type: \"nominal\"}, y: {field: \"<column>\", type: \"quantitative\"}}}).",
    "Its data is rows in the data model, bound with $; never values written out. Its fields are those rows' columns.",
    "A bar compares groups; a line shows a trend over ordered periods. Give it a title; one series needs no legend.",
    "Its title is the chart's heading: do not repeat it as a Heading or Text above the chart.",
  ].join(" "),
};
