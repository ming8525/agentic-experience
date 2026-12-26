/**
 * Primitives for showing values, which the basic catalog lacks: a heading,
 * a labelled value, a figure, a badge, and labelled values listed as a pop-up lists them.
 *
 * v1.0's Text has two variants, body and caption — headings are left to
 * Markdown, which a page may not render (ours does not: nothing a model
 * writes becomes HTML). With Text alone an answer can only stack lines, so a
 * label and its value end up one string ("Case: HY288269") and a heading is
 * one more line of body text. These keep a label apart from its value
 * and give an answer a hierarchy, and they compose like any component —
 * in a Row, a Column, a List template.
 *
 * Schemas only, so headless code checks against exactly what the browser
 * draws (`DisplayComponents.tsx`). Every look is the page's, through `--a2ui-*`.
 */

import type { ArcadeValue } from "./arcade.js";
import type { CatalogPart, SurfaceCheck } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import { listItem, listItemApi } from "./list-item.js";
import { componentsOf } from "./tree.js";

/** What a value's tone may be: the theme draws each, so a surface never names a colour. */
export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;

/** A tone, as a property takes it: bound, or given for each row by an Arcade expression. */
const tone = (what: string) => CommonSchemas.DynamicString
  .describe(`${what}: one of ${TONES.join(", ")}; may be bound, or set per row with arcade(...). Anything else is neutral.`).optional();

export const headingApi = {
  name: "Heading" as const,
  schema: z.object({
    text: CommonSchemas.DynamicString.describe("The heading's text."),
    level: z.number().int().min(1).max(3).describe("1 titles a whole answer, 2 a part of it, 3 an item in a list. Defaults to 1.").optional(),
    tone: tone("The text's tone"),
  }).strict().describe("A heading: the title of an answer, a part of it, or an item."),
};

export const fieldApi = {
  name: "Field" as const,
  schema: z.object({
    label: CommonSchemas.DynamicString.describe("What the value is, in a few words."),
    value: CommonSchemas.DynamicString.describe("The value."),
    tone: tone("The value's tone"),
  }).strict().describe("A labelled value: the label small above it. Several in a Row line up as columns."),
};

export const statApi = {
  name: "Stat" as const,
  schema: z.object({
    value: CommonSchemas.DynamicString.describe("The figure, formatted for reading."),
    label: CommonSchemas.DynamicString.describe("What the figure counts or measures."),
    tone: tone("The figure's tone"),
  }).strict().describe("A figure shown large, with what it is under it. Several in a Row compare at a glance."),
};

export const badgeApi = {
  name: "Badge" as const,
  schema: z.object({
    text: CommonSchemas.DynamicString.describe("A short status or category."),
    tone: tone("The badge's tone"),
  }).strict().describe("A small label for a status or category, beside what it describes."),
};

export const DISPLAY_APIS = [headingApi, fieldApi, statApi, badgeApi];

export const detailsApi = {
  name: "Details" as const,
  schema: z.object({
    children: CommonSchemas.ChildList.describe("Its Fields, in order."),
  }).strict().describe("Labelled values one under another, each label beside its value, as a pop-up lists a feature's fields."),
};

/** Details lists Fields alone: anything else would not line up as a label beside its value. */
const fieldsInDetails: SurfaceCheck = (messages) => {
  const components = componentsOf(messages);
  const byId = new Map(components.map((component) => [component.id, component]));
  const wrong = components.filter((component) => component.component === detailsApi.name).flatMap((details) => {
    const children = details["children"];
    if (!Array.isArray(children)) return [`Details "${details.id}" lists its Fields by id, children=[...], not from a template`];
    const others = children.filter((id) => typeof id !== "string" || byId.get(id)?.component !== fieldApi.name);
    return others.length > 0 ? [`Details "${details.id}" holds ${others.map((id) => `"${String(id)}"`).join(", ")}, which ${others.length === 1 ? "is not a Field" : "are not Fields"}`] : [];
  });
  return wrong.length > 0 ? { reason: wrong.join("; "), advice: "Details holds only Fields, listed by id: Details([Field(\"<label>\", $<value>), ...])." } : undefined;
};

/** A tone, as `arcade(...)` gives one. */
export const TONE: ArcadeValue = {
  sets: "a tone",
  takes: `one of ${TONES.join(", ")}`,
  example: `IIf($feature.<column> > <number>, '${TONES.at(-1)}', '${TONES[0]}')`,
  accepts: (value) => (TONES as readonly unknown[]).includes(value),
};

/** The properties `arcade(...)` may set, by component, as a surface is once its macros are expanded, and what each takes. */
export const ARCADE_VALUES: Readonly<Record<string, Readonly<Record<string, ArcadeValue>>>> = {
  ...Object.fromEntries(DISPLAY_APIS.map((api) => [api.name, { tone: TONE }])),
};

/** Where `arcade(...)` stands, as the model writes it, for each value it gives: each component's property, and ListItem's tones. */
export const ARCADE_PLACES: readonly { readonly value: ArcadeValue; readonly places: readonly string[] }[] = [TONE].map((value) => ({
  value,
  places: [
    ...Object.entries(ARCADE_VALUES).flatMap(([component, properties]) => Object.entries(properties)
      .flatMap(([property, takes]) => (takes === value ? [`${component}'s ${property}`] : []))),
    ...(value === TONE ? Object.keys(listItemApi.schema.shape).filter((key) => key.endsWith("Tone")).map((key) => `ListItem's ${key}`) : []),
  ],
}));

/** What `arcade(...)` may set, each where it stands, with what it gives and an expression that does. */
export const ARCADE_USES = ARCADE_PLACES
  .map(({ value, places }) => `${value.sets} (${places.join(", ")}), giving ${value.takes}, as in ${value.example}`)
  .join("; or ");

/** These and the macros built on them, as a part any app's catalog may add (`composeCatalog`). */
export const DISPLAY: CatalogPart = {
  components: [...DISPLAY_APIS, detailsApi],
  macros: [listItem],
  checks: [fieldsInDetails],
  instructions: "Heading, Field, Stat and Badge show values: use them rather than writing a label and its value into one Text,"
    + " or a heading as plain Text. Details lists Fields one under another, each label beside its value, as a pop-up does:"
    + " for one feature's many values. ListItem is one item of a list, for a List template.",
};
