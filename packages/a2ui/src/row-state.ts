/**
 * What the Host says of a result's rows, drawn where they are: `NoRows` stands
 * in for what draws them while there are none, with the Host's line — what
 * they wait on, or that nothing matched — and `Count`, beside a Section's
 * title, says how many it shows of how many matched only where it shows fewer.
 * Both read the data model, so a panel asked again says what holds then.
 *
 * Neither is the model's: the Host writes them (`writes`) and no model is told
 * them. A model wrote a line for what to do while nothing is selected, and it
 * stayed once something was; and "1 / 1" under every whole list.
 *
 * Schemas here, React halves in `RowStateView.tsx`.
 */

import { CommonSchemas, z } from "./catalog.js";

export const noRowsApi = {
  name: "NoRows" as const,
  schema: z.object({
    child: CommonSchemas.Child.describe("What draws the rows."),
    line: CommonSchemas.DynamicString.describe("What is said in their place, empty while there are rows."),
  }).strict().describe("Set by the app."),
};

export const countApi = {
  name: "Count" as const,
  schema: z.object({
    shown: CommonSchemas.DynamicNumber,
    total: CommonSchemas.DynamicNumber,
  }).strict().describe("Set by the app."),
};

/** Whether `Count` says anything: only where fewer are shown than matched. */
export function countShown(shown: unknown, total: unknown): boolean {
  return typeof shown === "number" && typeof total === "number" && shown < total;
}
