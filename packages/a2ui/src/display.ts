/**
 * Primitives for showing values, which the basic catalog lacks: a heading,
 * a labelled value, a figure and its change, a badge, a part against its whole,
 * and labelled values listed as a pop-up lists them.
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
import { fieldText, formatNamed } from "./field-text.js";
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

/** Whether a Stat's rise is good or bad for its reader. */
export const RISING = ["good", "bad"] as const;

export const statApi = {
  name: "Stat" as const,
  schema: z.object({
    value: CommonSchemas.DynamicString.describe("The figure, formatted for reading."),
    label: CommonSchemas.DynamicString.describe("What the figure counts or measures."),
    tone: tone("The figure's tone"),
    before: CommonSchemas.DynamicNumber.describe("The number the figure changed from, bound from a result, as value is: of an earlier"
      + " year, a baseline. Its change is shown, worked out by the app.").optional(),
    since: CommonSchemas.DynamicString.describe('With before, the words after the change saying what before is, whole: "since 2000".').optional(),
    rising: z.enum(RISING).describe("With before, whether a rise is good or bad for the reader, which colours the change; left out where"
      + " it is neither.").optional(),
    amount: z.boolean().describe("With before, true to show by how much it changed, drawn as the value is, before its share; for a"
      + " question of how much.").optional(),
    now: CommonSchemas.DynamicNumber.describe("Set by the app; leave it out.").optional(),
    format: z.string().describe("Set by the app; leave it out.").optional(),
  }).strict().describe("A figure shown large, with what it is under it, and its change from before. Several in a Row compare at a glance."),
};

/** How a Stat's figure changed: up, down or not, and by what share of where it was; none where it was 0, or either is no number. */
export function statChange(now: unknown, before: unknown): { readonly direction: "up" | "down" | "same"; readonly share?: number } | undefined {
  if (typeof now !== "number" || typeof before !== "number" || !Number.isFinite(now) || !Number.isFinite(before)) return undefined;
  const direction = now > before ? "up" : now < before ? "down" : "same";
  return before === 0 ? { direction } : { direction, share: (now - before) / Math.abs(before) };
}

/**
 * A Stat's change in words, after its arrow: by how much, where `amount` asks, drawn as its value's field is (`format`), or
 * else grouped from five digits; then its share, signed, in brackets after an amount; then `since`. Empty where there is no change.
 */
export function changeText(now: unknown, before: unknown, options: { readonly amount?: unknown; readonly format?: unknown; readonly since?: unknown }, locale?: string): string {
  const change = statChange(now, before);
  if (!change) return "";
  const share = change.share === undefined
    ? ""
    : new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" }).format(change.share);
  const format = formatNamed(options.format);
  const by = Math.abs((now as number) - (before as number));
  const sign = change.direction === "up" ? "+" : change.direction === "down" ? "-" : "";
  const amount = options.amount !== true ? "" : sign + (format && !format.codes
    ? fieldText(by, format, locale)
    : new Intl.NumberFormat(locale, { maximumFractionDigits: 3, useGrouping: "min2" } as unknown as Intl.NumberFormatOptions).format(by));
  const since = options.since == null ? "" : String(options.since);
  return [amount && share ? `${amount} (${share})` : amount || share, since].filter(Boolean).join(" ");
}

/** A change's tone: good or bad as `rising` says a rise is; neutral where it says nothing, or nothing changed. */
export function changeTone(direction: "up" | "down" | "same", rising: unknown): typeof TONES[number] {
  if (!(RISING as readonly unknown[]).includes(rising) || direction === "same") return "neutral";
  return (direction === "up") === (rising === "good") ? "success" : "danger";
}

export const badgeApi = {
  name: "Badge" as const,
  schema: z.object({
    text: CommonSchemas.DynamicString.describe("A short status or category."),
    tone: tone("The badge's tone"),
  }).strict().describe("A small label for a status or category, beside what it describes."),
};

export const meterApi = {
  name: "Meter" as const,
  schema: z.object({
    label: CommonSchemas.DynamicString.describe("What is measured, in a few words."),
    value: CommonSchemas.DynamicNumber.describe("The part, bound from a result: a number as it is, never formatted."),
    max: CommonSchemas.DynamicNumber.describe("The whole the part is of, bound from a result: a total, a capacity."),
    tone: tone("The bar's tone"),
  }).strict().describe("A part against its whole, as a bar with its share as a percent, worked out by the app. A part over its whole fills it."),
};

/** How much of its whole a Meter's part is, at least 0, over 1 for a part over its whole; none where either is no number, or the whole is not above 0. */
export function meterShare(value: unknown, max: unknown): number | undefined {
  if (typeof value !== "number" || typeof max !== "number" || !Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return undefined;
  return Math.max(value, 0) / max;
}

export const DISPLAY_APIS = [headingApi, fieldApi, statApi, badgeApi, meterApi];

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

const bound = (value: unknown): boolean => typeof value === "object" && value !== null && typeof (value as Record<string, unknown>)["@path"] === "string";

/**
 * The numbers a change or a share is worked out from are a result's, bound, never written: a number typed in is one the
 * queries did not ask, and would stay as typed when the rest is asked again. A Stat's change is from its value bound alone,
 * which the app keeps as `now`, with its field's `format`.
 */
const boundFigures: SurfaceCheck = (messages) => {
  const wrong = componentsOf(messages).flatMap((component) => {
    if (component.component === statApi.name) {
      const set = ["now", "format"].filter((name) => component[name] !== undefined);
      if (set.length > 0) return [`Stat "${component.id}" sets ${set.join(" and ")}, which the app sets`];
      if (component["before"] === undefined) return [];
      return [
        ...bound(component["value"]) ? [] : [`Stat "${component.id}" has before, but its value is not bound alone to a result's number`],
        ...bound(component["before"]) ? [] : [`Stat "${component.id}"'s before is written, not bound from a result`],
      ];
    }
    if (component.component === meterApi.name) {
      const written = ["value", "max"].filter((name) => !bound(component[name]));
      return written.length > 0 ? [`Meter "${component.id}"'s ${written.join(" and ")} ${written.length === 1 ? "is" : "are"} written, not bound from a result`] : [];
    }
    return [];
  });
  return wrong.length > 0
    ? {
      reason: wrong.join("; "),
      advice: "Bind each number from a result, as it is: Stat($<figure>, \"<label>\", before=$<earlier>), Meter(\"<label>\", $<part>, $<whole>). Leave now and format out.",
    }
    : undefined;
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
  checks: [fieldsInDetails, boundFigures],
  instructions: "Heading, Field, Stat and Badge show values: use them rather than writing a label and its value into one Text,"
    + " or a heading as plain Text. Details lists Fields one under another, each label beside its value, as a pop-up does:"
    + " for one feature's many values. A Stat with before shows its figure's change from it as a share, worked out by the app,"
    + " and with amount by how much too; since says what before is, and rising whether a rise is good or bad. Meter shows a part against its whole, its share worked out by"
    + " the app: a share of a total, used of a capacity. Rows compared by size are a Table with bars. ListItem is one item of a"
    + " list, for a List template.",
};
