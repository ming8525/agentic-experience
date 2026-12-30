/**
 * Other readings of the string values a model's condition compares (`neighboursOf`), which the Host asks the user about
 * before it is answered.
 */

import { fieldLabel } from "../conditions.js";
import type { LayerInfo, SpatialCondition } from "../port.js";
import type { ReadingQuestion } from "../results.js";
import { quoteList } from "./args.js";
import type { SessionContext } from "./context.js";
import { MAX_CHECKED_FIELDS, type Values } from "./values.js";
import { conjuncts, STRING_LITERAL, stringComparisons } from "./where.js";

/** Other readings a question offers at most for each compared field, beside the values compared. */
const NEIGHBOURS = 5;

/** What a condition's comparisons have the user asked (`neighboursOf`), and the questions asked before that they rest on. */
interface Readings {
  readonly ask: readonly ReadingQuestion[];
  /** Each question's values found holding one compared, those its scope held none of too. */
  readonly found: ReadonlyMap<ReadingQuestion, ReadonlySet<string>>;
  readonly answered: readonly ReadingQuestion[];
}
export const NO_READINGS: Readings = { ask: [], found: new Map(), answered: [] };

/** `part` in a regular expression, as itself. */
const escaped = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a value of a field is another reading of one compared: it holds the compared value as a whole word, case aside
 * ("Y X" beside "X"), and is not the same value. Never the other way: a value the compared one holds ("X" beside "X+") is
 * another category, not another reading of the same words.
 */
function holdsWord(value: string, compared: string): boolean {
  const part = compared.trim();
  return part !== "" && value.toLowerCase() !== compared.toLowerCase()
    && new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped(part)}(?:$|[^\\p{L}\\p{N}])`, "iu").test(value);
}

/** Whether a part of a where clause is only `field = '…'` or `field IN ('…', …)`. */
function comparesOnly(part: string, field: string): boolean {
  return new RegExp(`^${escaped(field)}\\s*(?:=\\s*${STRING_LITERAL}|IN\\s*\\((?:\\s*${STRING_LITERAL}\\s*,?)+\\))$`, "i").test(part.trim());
}

/** What a model is told of a query or filter not answered, while the Host asks the user which reading they mean. */
export function questionText(asked: readonly ReadingQuestion[], what: "query" | "filter"): string {
  return `Not answered yet: ${asked.map(({ field, compared, readings }) => `${quoteList(compared.map((value) => JSON.stringify(value)))} in ${field.name}`
    + ` may also mean ${quoteList(readings.map((value) => JSON.stringify(value)))}`).join("; ")}. Before anything is counted the user is asked which`
    + ` they mean: the Host draws the question, and the user's reply is their next message. Nothing was ${what === "query" ? "counted, selected or moved" : "filtered"}, and this turn is over.`;
}

export function createNeighbours(s: SessionContext, values: Values) {
  const { port } = s;
  /**
   * The questions the user was asked in this conversation, each once (`neighboursOf`), with every value its comparison
   * found holding one compared, those its scope held none of too: what a later comparison would find again.
   */
  const questions = new Map<ReadingQuestion, ReadonlySet<string>>((s.options.asked ?? []).map((question) => [question, new Set([...question.compared, ...question.readings])]));
  const { valuesOf } = values;

  /**
   * Other readings of the string values a condition compares: for each field it compares (`=`, `IN`), the field's other
   * common values that hold one compared as a whole word ("MOTOR VEHICLE THEFT" beside "THEFT", `holdsWord`), counted by one
   * grouped query in the condition's own scope, `where` and `spatial` less the comparison. Those it counts none of there
   * ask no one, and nor does a field it is grouped by, whose rows show every reading. A value a question this conversation
   * asked found already is neither counted nor asked again: with no other reading, that question is what the comparison
   * rests on (`answered`), and the model follows the user's reply, whatever it chose. Where the comparison is no part of its own, under an OR, or the
   * count fails, it asks no one. The common values only choose which to count.
   */
  async function neighboursOf(layer: LayerInfo, compared: string | undefined, where: string, spatial: SpatialCondition | undefined, grouped: readonly string[] = []): Promise<Readings> {
    if (!compared) return NO_READINGS;
    const ask: ReadingQuestion[] = [];
    const found = new Map<ReadingQuestion, ReadonlySet<string>>();
    const answered: ReadingQuestion[] = [];
    for (const [name, values] of [...stringComparisons(compared)].slice(0, MAX_CHECKED_FIELDS)) {
      const field = layer.fields.find((each) => each.name.toLowerCase() === name.toLowerCase());
      if (!field || field.type !== "string" || grouped.some((each) => each.toLowerCase() === field.name.toLowerCase())) continue;
      let held: string[];
      try {
        held = (await valuesOf(layer, field)).map((row) => row[field.name]).filter((value): value is string => typeof value === "string");
      } catch {
        continue; // A question it cannot word is not asked.
      }
      const near = held.filter((value) => !values.includes(value) && values.some((each) => holdsWord(value, each))).slice(0, NEIGHBOURS);
      if (near.length === 0) continue;
      const earlier = [...questions].filter(([question]) => question.layer.id === layer.id && question.field.name === field.name);
      const offered = new Set(earlier.flatMap(([, values]) => [...values]));
      const rests = () => answered.push(...earlier.map(([question]) => question).filter((question) => !answered.includes(question)));
      const fresh = near.filter((value) => !offered.has(value));
      if (fresh.length === 0) {
        rests();
        continue;
      }
      const parts = conjuncts(where);
      const rest = parts.filter((part) => !comparesOnly(part, field.name));
      if (rest.length === parts.length || rest.some((part) => stringComparisons(part).has(name))) continue;
      let counts: Map<string, number>;
      try {
        const inList = `${field.name} IN (${fresh.map((value) => `'${value.replaceAll("'", "''")}'`).join(", ")})`;
        const rows = await port.query(layer.id, {
          where: [...rest, inList].map((part) => `(${part})`).join(" AND "),
          outFields: [field.name], groupByFieldsForStatistics: [field.name], outStatistics: [{ statisticType: "count", onStatisticField: layer.objectIdField, outStatisticFieldName: "count" }],
          ...(spatial ? { spatial } : {}),
        });
        counts = new Map(rows.map((row) => [String(row[field.name]), Number(row["count"])]));
      } catch {
        continue;
      }
      const readings = fresh.filter((value) => (counts.get(value) ?? 0) > 0).sort((a, b) => counts.get(b)! - counts.get(a)!);
      if (readings.length === 0) rests();
      else {
        const question = { layer: { id: layer.id, title: layer.title }, field: { name: field.name, label: fieldLabel(field) }, compared: [...new Set(values)], readings };
        ask.push(question);
        found.set(question, new Set([...values, ...near]));
      }
    }
    return { ask, found, answered };
  }

  /** The questions a query or filter not answered asks the user now (`Readings.found`), so none is asked again. */
  function asking(found: Readings["found"]): void {
    for (const [question, values] of found) questions.set(question, values);
  }

  return {
    neighboursOf, asking,
    /** Every question asked in this conversation, in order, with the values found. */
    questions: questions as ReadonlyMap<ReadingQuestion, ReadonlySet<string>>,
    /** Takes back a saved workspace's, so none is asked again. */
    recall(asked: ReadonlyMap<ReadingQuestion, ReadonlySet<string>>): void {
      for (const [question, values] of asked) questions.set(question, values);
    },
  };
}

export type Neighbours = ReturnType<typeof createNeighbours>;
