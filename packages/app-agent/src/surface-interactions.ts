/**
 * What an app's saved surfaces let its users do with the map, read by the Host from how each is made — its compiled
 * Express, its queries and what it keeps up with — never from what a model says of it.
 *
 * Four kinds, each signal belonging to one: find a particular feature (a box to type in, rows that zoom to or select
 * their feature), narrow what is counted (a value picked, an area drawn, a filter), inspect what they pick on the map (a query
 * on the selection, a surface keeping up with it) and orient, relating the panels to the map (keeping up with the view,
 * the map's layers, rows that zoom to what a group counted). The builder is advised of a kind the app lacks; the author
 * is shown them all.
 */

import { checkApi } from "@agentic-workspace/a2ui/check.js";
import { filterApi } from "@agentic-workspace/a2ui/filter.js";
import { attributeInputApi, drawApi } from "@agentic-workspace/a2ui/inputs.js";
import { absolutePaths, eventsOf, itemArrays } from "@agentic-workspace/a2ui/tree.js";
import type { SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import { layersPath } from "@agentic-workspace/map/data-model.js";

import { componentsDrawn } from "./answer-catalog.js";

export const INTERACTION_KINDS = ["find", "narrow", "inspect", "orient"] as const;
export type InteractionKind = (typeof INTERACTION_KINDS)[number];

/** What each kind lets the app's users do, and what in a surface would let them. */
export const INTERACTION_WORDS: Readonly<Record<InteractionKind, { readonly does: string; readonly by: string }>> = {
  find: { does: "find a particular feature", by: "a box to type part of a name in, or a list of features whose rows zoom to or select their feature" },
  narrow: { does: "narrow what is counted", by: "a value picked, an area drawn on the map, or a filter" },
  inspect: { does: "inspect what they pick on the map", by: "a surface asked on the selection, keeping up with it" },
  orient: { does: "relate the panels to the map", by: "a surface keeping up with the view, the map's layers and their legend, or rows that zoom to what they counted" },
};

/** What in a surface offers a kind, in the words the builder and the author are told. */
export const SIGNAL_WORDS = {
  typed: "a box to type in", picked: "a value picked", drawn: "an area drawn", filter: "a filter", layers: "the map's layers",
  zoomsOne: "rows that zoom to their feature", selectsOne: "rows that select their feature", popupOne: "rows that open their feature's pop-up",
  marksOne: "rows that mark their feature", showsCounted: "rows that show apart what they counted",
  zoomsCounted: "rows that zoom to what they counted", selectsCounted: "rows that select what they counted",
  onSelection: "asked on the selection", followsSelection: "keeps up with the selection", inView: "asked in the view", followsView: "keeps up with the view",
} as const;

/** The surfaces offering a kind, by title, each with what in it does. */
export type Coverage = Readonly<Record<InteractionKind, readonly { readonly title: string; readonly by: readonly string[] }[]>>;

/** What one surface lets its users do, each kind with what in it does, in the order found. */
export function interactionsOf(surface: SavedSurface): Map<InteractionKind, string[]> {
  const found = new Map<InteractionKind, string[]>();
  const offer = (kind: InteractionKind, signal: keyof typeof SIGNAL_WORDS) => {
    const by = SIGNAL_WORDS[signal];
    const each = found.get(kind) ?? [];
    if (!each.includes(by)) each.push(by);
    found.set(kind, each);
  };
  const { components, refs } = componentsDrawn(surface.ui);
  const arrays = itemArrays(components, refs);
  for (const component of components) {
    if (component.component === attributeInputApi.name) {
      // A text typed finds; a value picked narrows, as its queries follow the input.
      const followed = surface.data.map(({ query }) => (query["inputs"] as Record<string, Record<string, unknown>> | undefined)?.[String(component["name"])]).find(Boolean);
      offer(followed?.["operator"] === "contains" || followed?.["operator"] === "startsWith" ? "find" : "narrow", followed?.["operator"] === "contains" || followed?.["operator"] === "startsWith" ? "typed" : "picked");
    }
    if (component.component === drawApi.name) offer("narrow", "drawn");
    if (component.component === filterApi.name) offer("narrow", "filter");
    if (component.component === checkApi.name) {
      if (arrays.get(component.id) === layersPath("rows")) offer("orient", "layers");
      else offer("find", "selectsOne");
    }
  }
  for (const { name, context } of eventsOf(components)) {
    const one = context !== undefined && ("objectId" in context || "objectIds" in context);
    if (name === "zoomTo" || name === "panTo") offer(one ? "find" : "orient", one ? "zoomsOne" : "zoomsCounted");
    if (name === "showPopup") offer("find", "popupOne");
    if (name === "markFeatures") offer("find", "marksOne");
    if (name === "showOnMap") offer("orient", "showsCounted");
    if (name === "selectFeatures") offer(one ? "find" : "orient", one ? "selectsOne" : "selectsCounted");
    if (name === "setLayerFilter" || name === "clearLayerFilter") offer("narrow", "filter");
    if (name === "setLayerVisibility") offer("orient", "layers");
  }
  if (absolutePaths(components).some((path) => path === layersPath() || path.startsWith(`${layersPath()}/`))) offer("orient", "layers");
  for (const { query } of surface.data) {
    const spatial = (query["spatial"] ?? {}) as Record<string, unknown>;
    if (query["selection"] === true || typeof spatial["selection"] === "string") offer("inspect", "onSelection");
    if (spatial["view"] === true) offer("orient", "inView");
    if (spatial["drawn"] === true) offer("narrow", "drawn");
  }
  if (surface.watch?.includes("selection")) offer("inspect", "followsSelection");
  if (surface.watch?.includes("view")) offer("orient", "followsView");
  return found;
}

/** What an app's surfaces let its users do: for each kind, the surfaces offering it, in the app's order. */
export function coverageOf(surfaces: readonly SavedSurface[]): Coverage {
  const each = surfaces.map((surface) => ({ title: surface.title, found: interactionsOf(surface) }));
  return Object.fromEntries(INTERACTION_KINDS.map((kind) => [kind, each.flatMap(({ title, found }) => {
    const by = found.get(kind);
    return by ? [{ title, by }] : [];
  })])) as unknown as Coverage;
}

/** The kinds no surface offers. */
export const missingKinds = (coverage: Coverage) => INTERACTION_KINDS.filter((kind) => coverage[kind].length === 0);
