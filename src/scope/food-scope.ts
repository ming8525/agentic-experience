/**
 * The food-ordering app: one registry entry and one scope, loaded from data.
 *
 * `food-ordering.scope.json` chooses the app — which of the provider's
 * capabilities it uses, which components its surfaces may draw with, and its
 * intent. The component subset narrows the catalog the renderer validates
 * with, and the resolved method list is the entire domain the agent can see.
 * It is hand-written today and is what a builder conversation will produce
 * instead, which is why it is JSON read through `parseAppScope` rather than
 * TypeScript: a scope the program cannot check is one no builder may be
 * trusted to write.
 *
 * Loading happens at module load, so a malformed scope fails on import rather
 * than at the first turn.
 */

import { createCapabilityRegistry } from "../capability/registry.js";
import rawFoodCapabilities from "../service/food-capabilities.json";
import { assertScopeCanRender } from "./can-render.js";
import type { AppScope } from "./contract.js";
import { parseAppScope } from "./load-scope.js";
import rawFoodScope from "./food-ordering.scope.json";

export { identityPathsOf } from "./identity.js";

/** What the food app's build can do. One provider; a second app has its own. */
export const FOOD_CAPABILITIES = createCapabilityRegistry([rawFoodCapabilities]);

export const FOOD_SCOPE: AppScope = parseAppScope(rawFoodScope, FOOD_CAPABILITIES);

// A hand-written scope is held to the same floor a generated one is: its
// component subset has to be able to draw the shapes its capabilities declare.
assertScopeCanRender(FOOD_SCOPE);
