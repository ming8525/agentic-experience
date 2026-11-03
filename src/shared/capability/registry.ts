/**
 * The registry: everything this build can actually do.
 *
 * A builder designs *against* this. Its job is to carve a scope out of what
 * exists, so it needs the list as input — and the list has to come from the
 * modules that implement the work, not from a document someone keeps in step
 * by hand.
 *
 * Providers are plural and need not be remote. A client-side map that answers
 * queries and operates layers registers here beside an in-memory ordering
 * Host. One consequence worth stating: a capability can be *unavailable*
 * without being unknown. `requires` is declared, the registry reports it, and
 * the provider refuses at invoke time — a scope that names `zoomToPlace` is
 * legitimate even in a session where no view is mounted yet.
 */

import type { CapabilitySpec } from "./contract.js";
import { array, fail, object, readCapability, text, unique } from "./read-contract.js";

export interface CapabilityRegistry {
  readonly capabilities: readonly CapabilitySpec[];
  get(name: string): CapabilitySpec | undefined;
  /** Capability names, for a prompt or a builder's input. */
  readonly names: readonly string[];
}

/**
 * Reads one provider's declarations.
 *
 * ```jsonc
 * { "provider": "...", "capabilities": [ /* see readCapability *​/ ] }
 * ```
 */
export function readProvider(value: unknown, at = "provider declaration"): readonly CapabilitySpec[] {
  const raw = object(value, at);
  const provider = text(raw["provider"], `${at}.provider`);
  // Once the provider has named itself, it is the more useful location: a
  // refusal reads `food-ordering-host.capabilities[2].output`.
  const capabilities = array(raw["capabilities"], `${provider}.capabilities`)
    .map((entry, index) => readCapability(entry, `${provider}.capabilities[${index}]`, provider));
  unique(capabilities.map((capability) => capability.name), `${provider}.capabilities`);
  return capabilities;
}

/**
 * Builds the registry from provider declarations.
 *
 * A name collision across providers is refused rather than resolved. A method
 * name is also an action name, so two providers claiming `showPlaces` would
 * make a click ambiguous, and picking a winner here would decide at load time
 * what the user thinks they are clicking.
 */
export function createCapabilityRegistry(declarations: readonly unknown[]): CapabilityRegistry {
  const capabilities: CapabilitySpec[] = [];
  const byName = new Map<string, CapabilitySpec>();
  for (const declaration of declarations) {
    for (const capability of readProvider(declaration)) {
      const clash = byName.get(capability.name);
      if (clash) {
        fail(
          `capability "${capability.name}"`,
          `is declared by both ${clash.provider} and ${capability.provider}`,
        );
      }
      byName.set(capability.name, capability);
      capabilities.push(capability);
    }
  }
  if (capabilities.length === 0) fail("the capability registry", "is empty");
  return {
    capabilities,
    names: capabilities.map((capability) => capability.name),
    get: (name) => byName.get(name),
  };
}
