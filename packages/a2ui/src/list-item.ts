/**
 * `ListItem`, the first macro: one item of a list — a title, a line under
 * it, a badge beside it, a figure at its end, and whatever the model puts
 * before it (a Glyph) or after it (a map button, most often). It is what live
 * answers kept building by hand from Row, Column and Text, and kept building
 * differently.
 *
 * It expands to primitives — Row, Column, Heading, Badge, Text — so it sits in
 * a List template like any component, its bindings resolve against the row,
 * and its `leading` and `trailing` are any components the model writes.
 */

import { CommonSchemas, z } from "./catalog.js";
import type { Component, Macro } from "./macro.js";

export const listItemApi = {
  name: "ListItem" as const,
  schema: z.object({
    leading: CommonSchemas.Child.describe("A component before the item, such as a Glyph.").optional(),
    title: CommonSchemas.DynamicString.describe("What the item is."),
    titleTone: CommonSchemas.DynamicString.describe("The title's tone, as Heading takes it; may be bound, or set per row with arcade(...).").optional(),
    subtitle: CommonSchemas.DynamicString.describe("A line under the title: when, where, an id — several joined with \" · \" in a formatString.").optional(),
    badge: CommonSchemas.DynamicString.describe("A short status or category beside the title.").optional(),
    badgeTone: CommonSchemas.DynamicString.describe("The badge's tone, as Badge takes it; may be bound, or set per row with arcade(...).").optional(),
    value: CommonSchemas.DynamicString.describe("A figure at the item's end, such as a count or a share, formatted for reading.").optional(),
    valueTone: CommonSchemas.DynamicString.describe("The figure's tone, as Heading takes it; may be bound, or set per row with arcade(...).").optional(),
    trailing: CommonSchemas.Child.describe("A component at the item's end, such as an IconButton.").optional(),
  }).strict().describe("One item of a list: a title, a line under it, an optional badge, an optional figure and an optional component at its end."),
};

export const listItem: Macro = {
  api: listItemApi,
  expand(props, id) {
    const part = (name: string) => `${id}_${name}`;
    const top: Component[] = [
      { id: part("title"), component: "Heading", text: props["title"], level: 3, ...(props["titleTone"] !== undefined ? { tone: props["titleTone"] } : {}) },
      ...(props["badge"] !== undefined
        ? [{ id: part("badge"), component: "Badge", text: props["badge"], ...(props["badgeTone"] !== undefined ? { tone: props["badgeTone"] } : {}) }]
        : []),
    ];
    const main: Component[] = [
      { id: part("top"), component: "Row", children: top.map((component) => component.id), align: "center" },
      ...(props["subtitle"] !== undefined ? [{ id: part("subtitle"), component: "Text", text: props["subtitle"], variant: "caption" }] : []),
    ];
    return [
      {
        id,
        component: "Row",
        children: [...(props["leading"] !== undefined ? [props["leading"]] : []), part("main"), ...(props["value"] !== undefined ? [part("value")] : []), ...(props["trailing"] !== undefined ? [props["trailing"]] : [])],
        align: "center",
      },
      { id: part("main"), component: "Column", children: main.map((component) => component.id), weight: 1 },
      ...(props["value"] !== undefined
        ? [{ id: part("value"), component: "Heading", text: props["value"], level: 2, ...(props["valueTone"] !== undefined ? { tone: props["valueTone"] } : {}) }]
        : []),
      ...main,
      ...top,
    ];
  },
};
