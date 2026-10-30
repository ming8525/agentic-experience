/**
 * Everything this build can do, and how to serve a scope over it.
 *
 * The two example apps each know one provider, because each was written to be
 * one app. The builder is not an app: it designs *against* the registry, so it
 * needs the whole of it, and an app it produces may reach across providers in a
 * way no hand-written scope here does. That makes this the first place where
 * "which provider implements this" has to be answered from data rather than
 * from the file the call was written in — `ALL_CAPABILITIES` is where that
 * answer lives, and `createHostFor` is the lookup.
 *
 * The registry refuses a name collision across providers, so adding a third
 * provider that claims `findPlaces` fails here at load rather than making a
 * click ambiguous at runtime.
 */

import type { MethodSpec } from "./capability/contract.js";
import { createCompositeHost, type Host } from "./capability/host.js";
import { createCapabilityRegistry } from "./capability/registry.js";
import { createPlaceMapHost, type PlaceMapHost } from "./places/place-map.js";
import rawPlaceCapabilities from "./places/place-capabilities.json";
import { createFoodHost, type FoodHost } from "./service/food-service.js";
import rawFoodCapabilities from "./service/food-capabilities.json";
import type { AppScope } from "./scope/contract.js";

/** What a builder may choose from: every capability either provider declares. */
export const ALL_CAPABILITIES = createCapabilityRegistry([rawFoodCapabilities, rawPlaceCapabilities]);

/**
 * One app's Host, plus the handles a provider needs beyond `invoke`.
 *
 * The map is exposed because it is also a thing on screen: a panel draws from
 * its state and a pin click enters through `selectPlace`, neither of which is
 * a capability. It is present only when the scope actually chose a map
 * capability — an app with no map has no map panel.
 */
export interface ScopedApp {
  readonly host: Host;
  readonly food?: FoodHost;
  readonly map?: PlaceMapHost;
}

type ProviderName = "food-ordering-host" | "place-map";

/** Groups a scope's methods by the provider that declares each one. */
function byProvider(methods: readonly MethodSpec[]): Map<ProviderName, MethodSpec[]> {
  const grouped = new Map<ProviderName, MethodSpec[]>();
  for (const method of methods) {
    const capability = ALL_CAPABILITIES.get(method.name);
    if (!capability) {
      throw new Error(`${method.name} is in this scope, but nothing in this build provides it`);
    }
    const provider = capability.provider as ProviderName;
    const existing = grouped.get(provider);
    if (existing) existing.push(method);
    else grouped.set(provider, [method]);
  }
  return grouped;
}

/**
 * Builds the Host for an arbitrary set of chosen capabilities.
 *
 * Only the providers the scope actually uses are constructed, so a generated
 * app that never mentions the map has no map state to leak into it.
 */
export function createHostFor(methods: readonly MethodSpec[]): ScopedApp {
  const grouped = byProvider(methods);
  const foodMethods = grouped.get("food-ordering-host");
  const mapMethods = grouped.get("place-map");
  const food = foodMethods ? createFoodHost(foodMethods) : undefined;
  const map = mapMethods ? createPlaceMapHost(mapMethods) : undefined;
  const hosts = [food, map].filter((host): host is NonNullable<typeof host> => host !== undefined);

  return {
    // A single-provider app still goes through the router, so the generated
    // path is the same one whether a scope spans one provider or two.
    host: createCompositeHost(hosts),
    ...(food ? { food } : {}),
    ...(map ? { map } : {}),
  };
}

export function createHostForScope(scope: AppScope): ScopedApp {
  return createHostFor(scope.methods);
}
