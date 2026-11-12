/**
 * The icons a map app's answers draw: on its buttons, what each does on the
 * map; as glyphs, what a value is. Paths are Calcite UI icons (24 px), the
 * set the map's own ArcGIS interface draws with, so an answer and the map
 * beside it look like one app.
 */

import {
  arrowDown24, arrowUp24, calendar24, checkCircle24, clock24, envelope24, exclamationMarkTriangle24, file24, filter24,
  flag24, gpsOn24, graphBar24, graphTimeSeries24, home24, information24, layer24, lightbulb24, list24, map24,
  measure24, organization24, phone24, pieChart24, pin24, polygon24, search24, speechBubble24, star24, table24, tag24,
  user24, users24, x24, xCircle24,
} from "@esri/calcite-ui-icons";

import type { GlyphSet } from "@agentic-workspace/a2ui/glyph.js";
import type { IconSet } from "@agentic-workspace/a2ui/icon-button.js";

export const MAP_ICONS = {
  locate: { meaning: "zoom to a feature", path: gpsOn24 },
  filter: { meaning: "set a filter", path: filter24 },
  clearFilter: { meaning: "clear a filter", path: x24 },
  ask: { meaning: "a follow-up question", path: speechBubble24 },
} as const satisfies IconSet;

export const MAP_ICON_INSTRUCTIONS = "IconButton is a compact icon button for a map action on a row or beside a result: locate a feature,"
  + " set or clear a filter, or ask a follow-up. Prefer it to Button for anything repeated per row.";

/** What a Glyph may show, named for what it stands for; mostly not about maps at all. */
export const GLYPHS: GlyphSet = {
  date: calendar24,
  time: clock24,
  person: user24,
  people: users24,
  organization: organization24,
  home: home24,
  place: pin24,
  area: polygon24,
  distance: measure24,
  mail: envelope24,
  phone: phone24,
  info: information24,
  warning: exclamationMarkTriangle24,
  success: checkCircle24,
  failure: xCircle24,
  flag: flag24,
  star: star24,
  category: tag24,
  record: file24,
  search: search24,
  insight: lightbulb24,
  up: arrowUp24,
  down: arrowDown24,
  barChart: graphBar24,
  trend: graphTimeSeries24,
  share: pieChart24,
  table: table24,
  list: list24,
  layer: layer24,
  map: map24,
  filter: filter24,
};

export const GLYPH_INSTRUCTIONS = "Glyph is a small icon before a value — a date, a place, a state — as a hint, the way a form marks its"
  + " fields: a few in an answer, not one on every row, and never instead of words.";
