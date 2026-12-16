/**
 * `Section`, a macro: one part of an answer that shows several — a rule
 * above it, a heading, the count of what it lists beside it, a caption under
 * it, then its list or whatever else it holds. The rule sets it apart from
 * what is above it; where nothing is, the first part's, it is dropped
 * (`withoutLeadingRule`). Live answers stacked such parts with a Heading, a
 * caption stating the count in words and a List each, and each stated it
 * differently, some wrongly ("up to 10 of 6").
 *
 * The count is only ever bound: how many rows it shows of how many matched,
 * as numbers (`10 / 605`), from the result its `rows` are. What a result's rows,
 * shown and total are is the app's, so the app gives it (`counts`); rows bound
 * from anything else, which has no count, are refused.
 */

import { CommonSchemas, z } from "./catalog.js";
import type { Component, Macro } from "./macro.js";

/** Where a result's counts sit, beside its rows. */
export interface SectionCounts {
  readonly shown: string;
  readonly total: string;
}

export function section(
  /** The counts of the result whose rows sit at `path`; undefined when `path` is not a result's rows. */
  counts: (path: string) => SectionCounts | undefined,
  /** What `rows` takes, as a refusal says it: `$/results/<id>/rows`. */
  rowsTaken: string,
): Macro {
  return {
    api: {
      name: "Section",
      schema: z.object({
        title: CommonSchemas.DynamicString.describe("What the part shows, in a few words."),
        rows: CommonSchemas.DynamicValue.describe(`The rows it lists, ${rowsTaken}, features or groups; the Host shows beside the title how many it shows of how many matched. A result of one row needs no Section.`).optional(),
        item: CommonSchemas.Child.describe("Each row's component, such as a ListItem, as a List template takes it.").optional(),
        child: CommonSchemas.Child.describe("What it holds rather than a list of rows: a Table of those rows, a Row of Stats, a chart.").optional(),
        note: CommonSchemas.DynamicString.describe("A caption under the title, only where the rows need one, such as what a code in them means; never their count, which the app draws, nor the conditions they were counted under, which the title says.").optional(),
      }).strict().describe("One part of an answer that shows several: a heading with the count of its rows, then a list of them (rows and item) or a child."),
    },
    expand(props, id) {
      const part = (name: string) => `${id}_${name}`;
      const path = (props["rows"] as { "@path"?: unknown } | undefined)?.["@path"];
      const counted = typeof path === "string" ? counts(path) : undefined;
      if (props["rows"] !== undefined && !counted) {
        throw new Error(`Section "${id}" has rows that are not a result's: bind ${rowsTaken}, or show other rows with a child`);
      }
      if ((props["item"] === undefined) === (props["child"] === undefined)) {
        throw new Error(`Section "${id}" needs either item, to list its rows, or child, not ${props["item"] === undefined ? "neither" : "both"}`);
      }
      if (props["item"] !== undefined && !counted) throw new Error(`Section "${id}" has an item but no rows to list: give rows=${rowsTaken}`);
      const head: Component[] = [
        { id: part("title"), component: "Heading", text: props["title"], level: 2 },
        ...(counted
          ? [{
            id: part("count"),
            component: "Text",
            text: { "@call": "formatString", args: { value: `\${formatNumber(value:\${${counted.shown}}, decimals:0)} / \${formatNumber(value:\${${counted.total}}, decimals:0)}` } },
            variant: "caption",
          }]
          : []),
      ];
      const body = props["item"] !== undefined
        ? [{ id: part("list"), component: "List", children: { path, componentId: props["item"] } }]
        : [];
      return [
        {
          id,
          component: "Column",
          children: [part("rule"), part("head"), ...(props["note"] !== undefined ? [part("note")] : []), body[0]?.id ?? props["child"]],
        },
        { id: part("rule"), component: "Divider" },
        { id: part("head"), component: "Row", children: head.map((component) => component.id), justify: "spaceBetween", align: "center" },
        ...head,
        ...(props["note"] !== undefined ? [{ id: part("note"), component: "Text", text: props["note"], variant: "caption" }] : []),
        ...body,
      ];
    },
  };
}
