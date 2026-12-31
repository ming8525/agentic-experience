/**
 * What did not work, as the page says it while the chat is folded: to the app's user, who was told of no tool or handle.
 * The chat keeps the whole of it.
 */

import type { MapActionName } from "@agentic-workspace/map/session.js";

const NOT_DONE: Readonly<Record<MapActionName, string>> = {
  zoomTo: "The map did not move",
  panTo: "The map did not move",
  showPopup: "The pop-up did not open",
  selectFeatures: "The selection did not change",
  markFeatures: "The marks did not change",
  showOnMap: "What is shown on the map did not change",
  setLayerFilter: "The filter did not change",
  clearLayerFilter: "The filter was not cleared",
  setLayerVisibility: "The layers shown did not change",
};

/** Why, without the tools' names and the SDK's codes it failed under, and with no layer named by its id. */
const why = (reason: string): string => {
  const plain = reason.replace(/\b[a-z]+[A-Z]\w* (?:was refused|failed): |\[[\w:-]+\]:? /g, "").replace(/there is no layer "[^"]*"\. Layers: .*$/s, "its layer is no longer in this map").trim();
  return plain.charAt(0).toUpperCase() + plain.slice(1);
};

export const actionFailed = (name: MapActionName, reason: string): string => `${NOT_DONE[name]}. ${why(reason)}`;
export const panelFailed = (title: string, reason: string): string => `“${title}” did not open. ${why(reason)}`;
export const questionFailed = (reason: string): string => `Your question was not answered. ${why(reason)}`;
