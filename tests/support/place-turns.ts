/**
 * Hand-written reference turns for the place finder.
 *
 * Same role as the food turns: no model is involved, these are the target
 * output, and they define what a correct surface looks like for each
 * capability so the rendering path can be exercised before anything generates
 * it.
 *
 * What is new here is what the surfaces do *not* contain. None of them draws a
 * map. The map is beside the surface, is not an A2UI component, and renders
 * from the provider's own state; these turns bind only the projections the
 * provider wrote — which is the whole argument for a map being a capability.
 */

import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { A2UI_PROTOCOL_VERSION } from "@agentic-ui-experience/ui-core";
import type { ComponentDefinition } from "@agentic-workspace/core/a2ui/regions.js";
import { PLACE_SCOPE } from "./example-scopes.js";

export const PLACE_SURFACE_ID = "places";

function surface(components: ComponentDefinition[]): SpecA2UIMessage[] {
  return [{
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: { surfaceId: PLACE_SURFACE_ID, components },
  }];
}

/** `formatString` interpolates JSON Pointer paths, relative ones included. */
function text(template: string): Record<string, unknown> {
  return { call: "formatString", args: { value: template }, returnType: "string" };
}

export const createPlaceSurface: SpecA2UIMessage = {
  version: A2UI_PROTOCOL_VERSION,
  createSurface: { surfaceId: PLACE_SURFACE_ID, catalogId: PLACE_SCOPE.catalogId },
};

/**
 * The stop list, shared by the two turns that show it.
 *
 * It iterates `/draft/route/stops` rather than `/result/places`: the tick and
 * the name beside it have to be in one array for a template to render them
 * together, and A2UI cannot join two. The provider seeds that array.
 */
const stopList: ComponentDefinition[] = [
  { id: "stops", component: "List", children: { componentId: "stop-row", path: "/draft/route/stops" } },
  { id: "stop-row", component: "Row", justify: "spaceBetween", align: "center", children: ["stop-check", "stop-walk", "stop-centre"] },
  { id: "stop-check", component: "CheckBox", label: { path: "name" }, value: { path: "include" }, weight: 3 },
  { id: "stop-walk", component: "Text", variant: "caption", text: text("${walkMinutes} min walk") },
  {
    id: "stop-centre",
    component: "Button",
    child: "stop-centre-label",
    // A read that moves the camera: no confirmation, and the agent may call it
    // too. Compare the selection, which nothing in the registry can set.
    action: { event: { name: "focusPlace", context: { placeId: { path: "placeId" } } } },
  },
  { id: "stop-centre-label", component: "Text", text: "Centre" },
  { id: "route-name", component: "TextField", label: "Route name", value: { path: "/draft/route/title" } },
  {
    id: "route-save",
    component: "Button",
    child: "route-save-label",
    variant: "primary",
    action: {
      event: {
        name: "saveRoute",
        context: { stops: { path: "/draft/route/stops" }, title: { path: "/draft/route/title" } },
      },
    },
  },
  { id: "route-save-label", component: "Text", text: "Save this walk" },
];

/** After `findPlaces` — the pins are on the map, so the surface lists them. */
export const turnPlaces: SpecA2UIMessage[] = surface([
  { id: "root", component: "Column", children: ["places-title", "places-hint", "stops", "route-name", "route-save"] },
  { id: "places-title", component: "Text", variant: "h3", text: "On the map" },
  {
    id: "places-hint",
    component: "Text",
    variant: "caption",
    text: "Tick the ones you want in a walk, or click a pin on the map to read about it.",
  },
  ...stopList,
]);

/**
 * After `focusPlace` — the camera moved, which no surface can show.
 *
 * So the turn reports the declared summary and leaves the list in place. The
 * list is re-emitted because A2UI's model is full surface replacement per turn.
 */
export const turnFocused: SpecA2UIMessage[] = surface([
  { id: "root", component: "Column", children: ["focus-line", "focus-divider", "stops", "route-name", "route-save"] },
  { id: "focus-line", component: "Text", variant: "h3", text: text("Centred on ${/result/view/centerLabel}") },
  { id: "focus-divider", component: "Divider" },
  ...stopList,
]);

/**
 * After `describeSelection` — what the user picked on the map.
 *
 * Everything here comes from `/result/selection`, which exists only because a
 * capability projected the map's own selection into the data model.
 */
export const turnSelection: SpecA2UIMessage[] = surface([
  { id: "root", component: "Card", child: "selection-body" },
  {
    id: "selection-body",
    component: "Column",
    children: ["selection-name", "selection-caption", "selection-near-title", "selection-near"],
  },
  { id: "selection-name", component: "Text", variant: "h3", text: { path: "/result/selection/name" } },
  {
    id: "selection-caption",
    component: "Text",
    variant: "caption",
    text: text("${/result/selection/category} · ${/result/selection/walkMinutes} min walk from here"),
  },
  { id: "selection-near-title", component: "Text", variant: "h5", text: "Closest to it" },
  { id: "selection-near", component: "List", children: { componentId: "near-row", path: "/result/selection/neighbours" } },
  { id: "near-row", component: "Row", justify: "spaceBetween", align: "center", children: ["near-name", "near-walk", "near-centre"] },
  { id: "near-name", component: "Text", text: { path: "name" } },
  { id: "near-walk", component: "Text", variant: "caption", text: text("${walkMinutes} min away") },
  {
    id: "near-centre",
    component: "Button",
    child: "near-centre-label",
    action: { event: { name: "focusPlace", context: { placeId: { path: "placeId" } } } },
  },
  { id: "near-centre-label", component: "Text", text: "Centre" },
]);

/** After `saveRoute` — the route the provider actually wrote. */
export const turnRouteSaved: SpecA2UIMessage[] = surface([
  { id: "root", component: "Card", child: "route-body" },
  { id: "route-body", component: "Column", children: ["saved-title", "saved-stops", "saved-divider", "saved-total", "saved-id"] },
  { id: "saved-title", component: "Text", variant: "h3", text: { path: "/result/route/title" } },
  { id: "saved-stops", component: "List", children: { componentId: "saved-stop", path: "/result/route/stops" } },
  { id: "saved-stop", component: "Row", justify: "spaceBetween", children: ["saved-stop-name", "saved-stop-walk"] },
  { id: "saved-stop-name", component: "Text", text: { path: "name" } },
  { id: "saved-stop-walk", component: "Text", variant: "caption", text: text("${walkMinutes} min") },
  { id: "saved-divider", component: "Divider" },
  { id: "saved-total", component: "Row", justify: "spaceBetween", children: ["saved-total-label", "saved-total-value"] },
  { id: "saved-total-label", component: "Text", variant: "h5", text: "On foot" },
  { id: "saved-total-value", component: "Text", variant: "h5", text: text("${/result/route/totalMinutes} min") },
  { id: "saved-id", component: "Text", variant: "caption", text: text("Walk ${/result/route/id}") },
]);
