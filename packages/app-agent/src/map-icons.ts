/**
 * The icons a map app's answers draw: on its buttons, what each does on the
 * map; on a panel's Run, what a press asks; as glyphs, what a value is. Paths are Calcite UI icons (24 px), the
 * set the map's own ArcGIS interface draws with, so an answer and the map
 * beside it look like one app.
 */

import {
  arrowDown24, arrowRight24, arrowUp24, calendar24, checkCircle24, chevronUp24, clock24, dashboard24, envelope24, exclamationMarkTriangle24,
  file24, filter24, flag24, gauge24, gpsOn24, graphBar24, graphTimeSeries24, home24, information24, layer24, lightbulb24, list24, listNumber24,
  map24, measure24, number24, organization24, pan24, phone24, pieChart24, pin24, polygon24, refresh24, search24, select24, speechBubble24, star24,
  table24, tag24, user24, users24, viewVisible24, x24, xCircle24,
} from "@esri/calcite-ui-icons";

import type { SurfaceIcon } from "@agentic-workspace/definition/app-definition.js";

import type { GlyphSet } from "@agentic-workspace/a2ui/glyph.js";
import type { IconSet } from "@agentic-workspace/a2ui/icon-button.js";
import type { ClickableAction } from "./actions.js";

export const MAP_ICONS = {
  locate: { meaning: "zoom to a feature", path: gpsOn24 },
  pan: { meaning: "centre a feature at the map's scale", path: pan24 },
  popup: { meaning: "open a feature's pop-up", path: information24 },
  mark: { meaning: "mark a feature on the map", path: pin24 },
  showApart: { meaning: "show features apart on the map", path: layer24 },
  select: { meaning: "select a feature or let it go", path: select24 },
  filter: { meaning: "set a filter", path: filter24 },
  clearFilter: { meaning: "clear a filter", path: x24 },
  showLayer: { meaning: "show or hide a layer", path: viewVisible24 },
  ask: { meaning: "a follow-up question", path: speechBubble24 },
} as const satisfies IconSet;

/** What a panel's Run may be drawn as, by what a press asks; the model picks one, or none and keeps its words. */
export const RUN_ICONS = {
  search: { meaning: "look for what was typed", path: search24 },
  filter: { meaning: "narrow to what was chosen", path: filter24 },
  area: { meaning: "ask within what was drawn", path: polygon24 },
  refresh: { meaning: "ask again as the map is now", path: refresh24 },
  go: { meaning: "show what was picked", path: arrowRight24 },
} as const satisfies IconSet;

/** The icon a button for each action shows. */
const ACTION_ICONS = {
  zoomTo: "locate",
  panTo: "pan",
  showPopup: "popup",
  markFeatures: "mark",
  showOnMap: "showApart",
  selectFeatures: "select",
  setLayerFilter: "filter",
  clearLayerFilter: "clearFilter",
  setLayerVisibility: "showLayer",
  ask: "ask",
} as const satisfies Record<ClickableAction, keyof typeof MAP_ICONS>;

export const MAP_ICON_INSTRUCTIONS = "IconButton(icon, label, action) is a compact icon button for a map action on a row or"
  + " beside a result; prefer it to Button for anything repeated per row. Its icon goes with its action: "
  + Object.entries(ACTION_ICONS).map(([action, icon]) => `"${icon}" for ${action}`).join(", ") + "."
  + ' Its label is the tooltip; in a row template bind it, e.g. formatString("Zoom to ${<name field>}").'
  + " Keep Button(Text(\"...\"), action=Event(...)) for a follow-up worth words: the second positional argument of Button is its variant, so name action.";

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

/** What each of a surface's icons (`SURFACE_ICONS`) draws, where it shows as one: a pane's rail, a controller. */
export const SURFACE_ICON_PATHS = {
  chart: graphBar24,
  trend: graphTimeSeries24,
  share: pieChart24,
  table: table24,
  list: listNumber24,
  stat: number24,
  gauge: gauge24,
  dashboard: dashboard24,
  map: map24,
  filter: filter24,
  place: pin24,
  date: calendar24,
  people: users24,
  category: tag24,
  info: information24,
  warning: exclamationMarkTriangle24,
  star: star24,
  search: search24,
} as const satisfies Record<SurfaceIcon, string>;

/** The buttons of a dock's or a launcher's panel: close it, fold it back to its icon. */
export const CONTAINER_ICON_PATHS = { close: x24, fold: chevronUp24 } as const;
