/**
 * The two sample providers, as one set.
 *
 * Neither the builder nor the app imports this: whoever deploys them does, and
 * hands both the same set (see `@agentic-workspace/web/capability/provider-set`).
 * An adopter replaces this file's list, not the programs.
 */

import { createProviderSet } from "@agentic-workspace/web/capability/provider-set.js";
import { createPlaceMapHost } from "./places/place-map.js";
import { createPlaceMapPanel } from "./places/place-panel.js";
import rawPlaceCapabilities from "./places/place-capabilities.json";
import { createFoodHost } from "./food/food-service.js";
import rawFoodCapabilities from "./food/food-capabilities.json";

export const SAMPLE_PROVIDERS = createProviderSet([
  { declaration: rawFoodCapabilities, start: (methods) => ({ host: createFoodHost(methods) }) },
  {
    declaration: rawPlaceCapabilities,
    start: (methods) => {
      const map = createPlaceMapHost(methods);
      return { host: map, panel: createPlaceMapPanel(map) };
    },
  },
]);
