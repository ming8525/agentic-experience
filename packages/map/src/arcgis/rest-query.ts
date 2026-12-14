/**
 * Development only: a plain REST query on one of the open map's layers, so an evaluation checks an answer against the
 * service itself rather than against the session's own queries (`apps/app/src/dev/map-state.ts`).
 *
 * It takes a layer of this map, by its id or title, never an address, and asks only that layer's `query`, within the
 * web map's own definition expression, as every query of the app is. The request is the SDK's, so the credential goes
 * as everywhere else (`portal-request.ts`): as a header, posted, and only to a server this Portal owns. A parameter
 * may not name a token or the format.
 */

import esriRequest from "@arcgis/core/request.js";
import type FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";

import { layerEndpoint, type OpenedMap } from "./arcgis-port.js";

export type RestParameters = Readonly<Record<string, string | number | boolean>>;

/** What the layer's `query` answers to `parameters`, as JSON; refused for anything but a layer of `opened`. */
export async function restQuery(opened: OpenedMap, layer: string, parameters: RestParameters): Promise<unknown> {
  const layers = (opened.view.map?.allLayers.toArray() ?? []).filter((each): each is FeatureLayer => each.type === "feature");
  const asked = layers.find((each) => each.id === layer) ?? layers.find((each) => each.title === layer);
  if (!asked) throw new Error(`"${layer}" is not one of this map's layers: ${layers.map((each) => JSON.stringify(each.title ?? each.id)).join(", ")}`);
  const named = Object.keys(parameters).filter((key) => /^(f|token)$/i.test(key));
  if (named.length > 0) throw new Error(`a REST query may not set ${named.join(", ")}`);
  // The web map's own expression, read as the map opened: the layer's definition expression now holds a filter too.
  const scope = opened.port.layers.find((each) => each.id === asked.id)?.scope?.trim();
  const where = typeof parameters["where"] === "string" && parameters["where"].trim() ? parameters["where"] : "1=1";
  const query = { ...parameters, ...(scope ? { where: `(${scope}) AND (${where})` } : {}), f: "json" };
  return (await esriRequest(`${layerEndpoint(asked)}/query`, { query, responseType: "json" })).data;
}
