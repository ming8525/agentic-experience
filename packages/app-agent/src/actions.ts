/**
 * What a button in an answer may do: a map action, which runs on the map at
 * once without the model, or `ask`, whose text comes back as the user's next
 * message.
 *
 * One record per action says what a button carries for it, so the prompt, the
 * check on a surface and the icons (`map-icons.ts`) all follow the map's
 * actions (`MAP_ACTIONS`): an action the map adds and this does not describe
 * does not compile.
 */

import type { SurfaceCheck } from "@agentic-workspace/a2ui/catalog.js";
import { componentsOf, eventNames } from "@agentic-workspace/a2ui/tree.js";
import { ASK_ACTION } from "@agentic-workspace/chat/transcript.js";
import { MAP_ACTIONS, type MapActionName } from "@agentic-workspace/map/session.js";

export { ASK_ACTION };

export type ClickableAction = MapActionName | typeof ASK_ACTION;

/** Every action name a generated button may carry. */
export const CLICKABLE_ACTIONS: readonly ClickableAction[] = [...MAP_ACTIONS, ASK_ACTION];

/** What a button's `Event(name, {context})` carries for each action, in Express. */
export const BUTTON_CONTEXTS: Readonly<Record<ClickableAction, string>> = {
  zoomTo: "{layer: \"<layer>\", objectId: $objectId} for a feature row, or {ref: $ref} for a statistics row, which stands for"
    + " the features the row counted; {result: \"<id>\"} stands for a whole result; {layer: $layer} in a row of the map's layers moves to"
    + " what the map draws of it; {place: \"<id>\"} moves to a place findPlace found",
  selectFeatures: "{how: \"add\" or \"remove\" (or \"replace\"), layer: \"<layer>\", objectId: $objectId} for a feature row, or the same {ref} or"
    + " {result}: it changes the map's selection and moves no view. A row's Check() already does this, with no button",
  setLayerFilter: "the same {ref} or {result}, or {layer, where}",
  clearLayerFilter: "{layer}",
  setLayerVisibility: "{layers: [\"<layer>\"], visible: true} to show layers, false to hide them",
  ask: "{text: \"...\"} and sends that text to you as the user's next message — use it for follow-ups worth one click",
};

/** A button names an action something answers. */
export const knownActions: SurfaceCheck = (messages) => {
  const unknown = [...new Set(eventNames(componentsOf(messages)).filter((name) => !(CLICKABLE_ACTIONS as readonly string[]).includes(name)))];
  return unknown.length > 0
    ? {
      reason: `a button's event is ${unknown.map((name) => `"${name}"`).join(", ")}, which nothing answers`,
      advice: `Use one of ${CLICKABLE_ACTIONS.join(", ")}. For anything else the user might want next, use Event("${ASK_ACTION}", {text: "<the request, as the user would say it>"}).`,
    }
    : undefined;
};
