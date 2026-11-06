/**
 * Two scopes, kept as fixtures rather than as apps.
 *
 * They used to live in `src/scope/` and be the two example apps. They are not
 * apps any more: the build ships capabilities, and every scope over them comes
 * out of a builder conversation. What they are still good for is being a
 * *known* scope — hand-written, stable, and broad enough that a test can say
 * "this surface binds these paths" without first having to invent a scope.
 *
 * So the JSON stays, read through the same `parseAppScope` an app goes
 * through, and a test that needs a scope the model did not write takes one
 * from here.
 */

import { FOOD_CAPABILITIES } from "@agentic-workspace/providers/food/food-service.js";
import { PLACE_CAPABILITIES } from "@agentic-workspace/providers/places/place-map.js";
import { assertScopeCanRender } from "@agentic-workspace/core/scope/can-render.js";
import type { AppScope } from "@agentic-workspace/core/scope/contract.js";
import { parseAppScope } from "@agentic-workspace/core/scope/load-scope.js";
import rawFoodScope from "./food-ordering.scope.json";
import rawPlaceScope from "./place-finder.scope.json";

export { FOOD_CAPABILITIES, PLACE_CAPABILITIES };
export { identityPathsOf } from "@agentic-workspace/core/scope/identity.js";

export const FOOD_SCOPE: AppScope = parseAppScope(rawFoodScope, FOOD_CAPABILITIES);
export const PLACE_SCOPE: AppScope = parseAppScope(rawPlaceScope, PLACE_CAPABILITIES);

// A fixture is held to the same floor a generated scope is, or it would be a
// fixture no builder could have produced.
assertScopeCanRender(FOOD_SCOPE);
assertScopeCanRender(PLACE_SCOPE);
