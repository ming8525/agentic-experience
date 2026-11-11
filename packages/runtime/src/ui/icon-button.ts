/**
 * A button that is an icon, for the map actions an answer puts on every row.
 *
 * The basic catalog's Button takes a child component as its label, so a
 * locate button per row is a column of words, and its Icon draws from the
 * Material Symbols font, which the page does not load — an unloaded font
 * shows the icon's name as text. This one draws a fixed set of icons inline
 * and takes its label as a prop, which is also the tooltip and accessible
 * name. A label as a prop also removes a mistake the model made with Button
 * three times in a run: `label` or `text` where Button wants a child.
 *
 * The schema is here, apart from the React implementation, so headless code —
 * the agent, the tests — validates against exactly what the browser draws.
 */

import { CommonSchemas, z } from "@agentic-workspace/a2ui/catalog.js";

export const MAP_ICONS = ["locate", "filter", "clearFilter", "ask"] as const;
export type MapIcon = (typeof MAP_ICONS)[number];

export const IconButtonApi = {
  name: "IconButton",
  schema: z.object({
    icon: z.enum(MAP_ICONS).describe("locate: zoom to a feature. filter / clearFilter: set or clear a filter. ask: a follow-up question."),
    label: CommonSchemas.DynamicString.describe("What the button does, shown as its tooltip and read by screen readers, naming the feature it acts on."),
    action: CommonSchemas.Action,
  }).strict(),
};

export const ICON_BUTTON_DESCRIPTION = "IconButton is a compact icon button for a map action on a row or beside a result: locate a feature,"
  + " set or clear a filter, or ask a follow-up. Prefer it to Button for anything repeated per row.";
