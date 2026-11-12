/**
 * Primitives for showing values, which the basic catalog lacks: a heading,
 * a labelled value, a figure, a badge.
 *
 * v1.0's Text has two variants, body and caption — headings are left to
 * Markdown, which a page may not render (ours does not: nothing a model
 * writes becomes HTML). With Text alone an answer can only stack lines, so a
 * label and its value end up one string ("Case: HY288269") and a heading is
 * one more line of body text. These four keep a label apart from its value
 * and give an answer a hierarchy, and they compose like any component —
 * in a Row, a Column, a List template.
 *
 * Schemas only, so headless code checks against exactly what the browser
 * draws (`DisplayComponents.tsx`). Every look is the page's, through `--a2ui-*`.
 */

import type { CatalogPart } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import { listItem, listItemApi } from "./list-item.js";
import type { Macro } from "./macro.js";

export const BADGE_TONES = ["neutral", "info", "success", "warning", "danger"] as const;

export const headingApi = {
  name: "Heading" as const,
  schema: z.object({
    text: CommonSchemas.DynamicString.describe("The heading's text."),
    level: z.number().int().min(1).max(3).describe("1 titles a whole answer, 2 a part of it, 3 an item in a list. Defaults to 1.").optional(),
  }).strict().describe("A heading: the title of an answer, a part of it, or an item."),
};

export const fieldApi = {
  name: "Field" as const,
  schema: z.object({
    label: CommonSchemas.DynamicString.describe("What the value is, in a few words."),
    value: CommonSchemas.DynamicString.describe("The value."),
  }).strict().describe("A labelled value: the label small above it. Several in a Row line up as columns."),
};

export const statApi = {
  name: "Stat" as const,
  schema: z.object({
    value: CommonSchemas.DynamicString.describe("The figure, formatted for reading."),
    label: CommonSchemas.DynamicString.describe("What the figure counts or measures."),
  }).strict().describe("A figure shown large, with what it is under it. Several in a Row compare at a glance."),
};

export const badgeApi = {
  name: "Badge" as const,
  schema: z.object({
    text: CommonSchemas.DynamicString.describe("A short status or category."),
    tone: CommonSchemas.DynamicString.describe(`One of ${BADGE_TONES.join(", ")}; may be bound. Anything else is neutral.`).optional(),
  }).strict().describe("A small label for a status or category, beside what it describes."),
};

export const DISPLAY_APIS = [headingApi, fieldApi, statApi, badgeApi];

/** The four and the macros built on them, as a part any app's catalog may add (`composeCatalog`). */
export const DISPLAY: CatalogPart = {
  components: [...DISPLAY_APIS, listItemApi],
  instructions: "Heading, Field, Stat and Badge show values: use them rather than writing a label and its value into one Text,"
    + " or a heading as plain Text. ListItem is one item of a list, for a List template.",
};

/** The macros among them, which `send_ui` expands (`macro.ts`). */
export const DISPLAY_MACROS: readonly Macro[] = [listItem];
