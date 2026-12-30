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
import { componentsOf, eventNames, eventsOf } from "@agentic-workspace/a2ui/tree.js";
import { ASK_ACTION } from "@agentic-workspace/chat/transcript.js";
import type { LayerInfo } from "@agentic-workspace/map/port.js";
import { MAP_ACTIONS, type MapActionName } from "@agentic-workspace/map/session.js";

export { ASK_ACTION };

export type ClickableAction = MapActionName | typeof ASK_ACTION;

/** Every action name a generated button may carry. */
export const CLICKABLE_ACTIONS: readonly ClickableAction[] = [...MAP_ACTIONS, ASK_ACTION];

/** What a button's `Event(name, {context})` carries for each action, in Express. */
export const BUTTON_CONTEXTS: Readonly<Record<ClickableAction, string>> = {
  zoomTo: "{layer: \"<layer>\", objectId: $objectId} for a feature row, or {ref: $ref} for a statistics row, which stands for"
    + " the features the row counted; {result: \"<id>\"} stands for a whole result, in a panel one it shows; {layer: $layer} in a row of the map's layers moves to"
    + " what the map draws of it; {place: \"<id>\"} moves to a place findPlace found",
  panTo: "the same as zoomTo but a place: it centres what it names at the map's scale, where zoomTo would fit it",
  showPopup: "{layer: \"<layer>\", objectId: $objectId} for a feature row of a layer with a pop-up: it opens the map's pop-up of"
    + " that feature",
  selectFeatures: "{how: \"add\" or \"remove\" (or \"replace\"), layer: \"<layer>\", objectId: $objectId} for a feature row, or the same {ref} or"
    + " {result}: it changes the map's selection and moves no view. A row's Check() already does this, with no button",
  markFeatures: "{how: \"add\" or \"remove\", layer: \"<layer>\", objectId: $objectId} for a feature row, or {how, result: \"<id>\"} for a"
    + " result of features: it pins them on the map with their names until they are taken off",
  showOnMap: "{how: \"add\" or \"remove\", ref: $ref} for a statistics row, or {how, result: \"<id>\"} for a whole result: it shows those"
    + " features on the map apart from their layer, in a colour of their own, as found then, until they are taken off",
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

/** A pop-up button names one feature, by its row, of a layer whose pop-up the map's author set. */
export function popupActions(layers: readonly LayerInfo[]): SurfaceCheck {
  return (messages) => {
    const problems = eventsOf(componentsOf(messages)).flatMap(({ name, context }) => {
      if (name !== "showPopup") return [];
      const layer = typeof context?.["layer"] === "string" ? layers.find((each) => each.id === (context["layer"] as string).trim()) : undefined;
      if (!layer) return [`a "showPopup" button names ${context?.["layer"] === undefined ? "no layer" : `layer ${JSON.stringify(context["layer"])}`}, and it names one feature of a layer by its id`];
      if (!layer.popup) return [`a "showPopup" button names "${layer.id}", which has no pop-up`];
      if (context?.["objectId"] === undefined) return ['a "showPopup" button names no objectId: it opens one feature\'s pop-up, from its row'];
      return [];
    });
    if (problems.length === 0) return undefined;
    const having = layers.filter((layer) => layer.popup).map((layer) => `"${layer.id}"`);
    return {
      reason: [...new Set(problems)].join("; "),
      advice: having.length > 0
        ? `Only ${having.join(", ")} have a pop-up; give showPopup {layer: "<one of them>", objectId: $objectId} in a template over its feature rows, or use another action.`
        : "No layer of this map has a pop-up: remove the showPopup button, or use another action.",
    };
  };
}
