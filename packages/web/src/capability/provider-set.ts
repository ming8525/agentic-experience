/**
 * Everything a build can do, and how to serve a scope over it.
 *
 * The builder designs *against* this set and the app runs scopes *over* it,
 * so both are handed the same one by whoever deploys them — neither imports a
 * provider. That is what keeps the runner the one file that does not know what
 * app it is running, and it is what lets the builder and the app agree on a
 * registry without agreeing on anything else: a builder handed a different set
 * than the app would save scopes the app then refuses to load.
 *
 * Which provider serves a method is answered from the declarations rather
 * than from a list of provider names kept here. A provider module brings its
 * declaration and a way to start; the set routes each chosen method to the
 * module whose declaration named it.
 *
 * The registry refuses a name collision across providers, so adding a provider
 * that claims `findPlaces` fails here at load rather than making a click
 * ambiguous at runtime.
 */

import type { MethodSpec } from "@agentic-workspace/core/capability/contract.js";
import { createCompositeHost, type Host } from "@agentic-workspace/core/capability/host.js";
import { createCapabilityRegistry, readProvider, type CapabilityRegistry } from "@agentic-workspace/core/capability/registry.js";
import type { ProviderPanel } from "./panel.js";

/** One provider: what it declares, and how to start it over a scope's choice. */
export interface ProviderModule {
  /** The provider's declaration, as shipped beside its implementation. Read by the registry. */
  readonly declaration: unknown;
  /**
   * Starts the provider over the methods a scope chose from it.
   *
   * A provider with something on screen returns a panel as well — there is no
   * app around it to wire one in by hand.
   */
  start(methods: readonly MethodSpec[]): { readonly host: Host; readonly panel?: ProviderPanel };
}

/**
 * One app: the gate, and whatever its providers also need to draw.
 *
 * Nothing here is typed per provider. A runner that knew `app.map` would be a
 * runner that knows what app it is running, so a provider that has something
 * on screen contributes a panel, and the runner draws the ones it was given.
 */
export interface ScopedApp {
  readonly host: Host;
  readonly panels: readonly ProviderPanel[];
}

export interface ProviderSet {
  /** What a builder may choose from: every capability any module declares. */
  readonly capabilities: CapabilityRegistry;
  /**
   * Builds the Host for a set of chosen capabilities.
   *
   * Only the providers the methods actually reach are started, so a generated
   * app that never mentions the map has no map state to leak into it.
   */
  open(methods: readonly MethodSpec[]): ScopedApp;
}

export function createProviderSet(modules: readonly ProviderModule[]): ProviderSet {
  const capabilities = createCapabilityRegistry(modules.map((module) => module.declaration));
  const moduleOf = new Map<string, ProviderModule>();
  for (const module of modules) {
    for (const capability of readProvider(module.declaration)) moduleOf.set(capability.name, module);
  }

  return {
    capabilities,
    open(methods) {
      const grouped = new Map<ProviderModule, MethodSpec[]>();
      for (const method of methods) {
        const module = moduleOf.get(method.name);
        if (!module) throw new Error(`${method.name} is in this scope, but nothing in this build provides it`);
        const existing = grouped.get(module);
        if (existing) existing.push(method);
        else grouped.set(module, [method]);
      }
      // Declaration order, not scope order, so one scope always yields the same
      // panel order however its methods were listed.
      const started = modules
        .filter((module) => grouped.has(module))
        .map((module) => module.start(grouped.get(module)!));
      return {
        // A single-provider app still goes through the router, so the generated
        // path is the same one whether a scope spans one provider or two.
        host: createCompositeHost(started.map((provider) => provider.host)),
        panels: started.flatMap((provider) => (provider.panel ? [provider.panel] : [])),
      };
    },
  };
}
