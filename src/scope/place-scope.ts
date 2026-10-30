/**
 * The place-finder app: a client-side provider and the scope that chooses from
 * it.
 *
 * Deliberately the same two files in the same shapes as the food app, over a
 * provider that is a stateful thing in the browser rather than an in-memory
 * backend. If the mechanism is right, a second example app exercises it rather
 * than extending it — so a difference between this file and `food-scope.ts`
 * would be a mechanism that is not yet general.
 *
 * It does choose differently where choosing is the point: no `formatCurrency`
 * or `divide`, because nothing here is money.
 */

import { createCapabilityRegistry } from "../capability/registry.js";
import rawPlaceCapabilities from "../places/place-capabilities.json";
import { assertScopeCanRender } from "./can-render.js";
import type { AppScope } from "./contract.js";
import { parseAppScope } from "./load-scope.js";
import rawPlaceScope from "./place-finder.scope.json";

export const PLACE_CAPABILITIES = createCapabilityRegistry([rawPlaceCapabilities]);

export const PLACE_SCOPE: AppScope = parseAppScope(rawPlaceScope, PLACE_CAPABILITIES);

assertScopeCanRender(PLACE_SCOPE);
