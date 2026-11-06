/**
 * What an app is: a web map, and what the app is for.
 *
 * Until the builder saves apps again, the binding arrives in the address:
 * `?webmap=<item id>&intent=<what it is for>&portal=<url>`. Kept apart from the
 * page so that editing the page hot-reloads it instead of reloading the
 * document — which would drop the sign-in, held only in memory.
 */

import type { WebMapBinding } from "@agentic-workspace/map/arcgis/arcgis-port.js";
import { DEFAULT_PORTAL } from "@agentic-workspace/web/model/connection-config.js";

export interface MapAppDefinition {
  readonly title?: string;
  readonly map: WebMapBinding;
  readonly intent: string;
}

const DEFAULT_INTENT = "Answer questions about this map's data, and show the answers on the map.";

export function definitionFromAddress(search: string): MapAppDefinition | null {
  const params = new URLSearchParams(search);
  const itemId = params.get("webmap");
  if (!itemId) return null;
  return {
    map: { portal: params.get("portal") ?? DEFAULT_PORTAL, itemId },
    intent: params.get("intent") ?? DEFAULT_INTENT,
    ...(params.get("title") ? { title: params.get("title")! } : {}),
  };
}
