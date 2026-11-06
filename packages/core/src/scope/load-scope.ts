/**
 * The validating loader for a scope.
 *
 * A scope is data, and a builder conversation will write one, which means the
 * app must treat it the way it treats any other model output — untrusted until
 * checked. So this is the only way a scope enters the program.
 *
 * **A scope chooses; it does not declare.** Its methods are references to
 * capabilities, and everything enforceable about a method — parameters,
 * effect, confirmation, the paths written, the seeded draft — comes from the
 * registry, where it sits beside the implementation. A scope may re-word a
 * capability for the model, because wording is a generation prior and the
 * prompt is the only thing that reads it. It cannot reshape one. The practical
 * consequence is that the class of mistake a generated scope can make shrinks
 * to: naming a capability that does not exist, naming a component or function
 * that does not exist, and claiming another app's catalog.
 *
 * The cost is that a scope no longer reads as self-describing: `{ "capability":
 * "getMenu" }` means nothing without the registry. That is correct — only the
 * registry knows what `getMenu` really does.
 */

import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_BASIC_COMPONENTS,
  A2UI_BASIC_FUNCTIONS,
} from "@agentic-ui-experience/ui-core";

import type { CapabilityRegistry } from "../capability/registry.js";
import {
  array,
  ContractError,
  fail,
  names,
  object,
  optionalText,
  text,
  unique,
} from "../capability/read-contract.js";
import type { BasicComponentName, MethodSpec } from "../capability/contract.js";
import type { AppScope } from "./contract.js";

export { ContractError };

function subsetOf(value: unknown, at: string, known: readonly string[]): readonly string[] {
  const read = names(value, at);
  const strangers = read.filter((name) => !known.includes(name));
  if (strangers.length > 0) fail(at, `names what the catalog does not have: ${strangers.join(", ")}`);
  return read;
}

/**
 * Resolves one `{ capability, description? }` reference.
 *
 * The refusal lists what is on offer. The reader of it is a builder — soon a
 * model — and "unknown capability" with no list is advice it cannot act on,
 * which is the same defect we reported upstream in ui-core's own messages.
 */
function resolveMethod(value: unknown, at: string, registry: CapabilityRegistry): MethodSpec {
  const raw = object(value, at);
  const name = text(raw["capability"], `${at}.capability`);
  const capability = registry.get(name);
  if (!capability) {
    fail(`${at}.capability`, `is "${name}", which nothing provides. Available: ${registry.names.join(", ")}`);
  }
  const description = optionalText(raw["description"], `${at}.description`);
  const { provider: _provider, requires: _requires, provides: _provides, ...method } = capability;
  // Wording may be the app's; shape may not. Everything but `description` is
  // taken from the capability, so there is nothing here for a scope to bend.
  return description === undefined ? method : { ...method, description };
}

/**
 * Turns untrusted data into an `AppScope`, or throws saying where it stopped.
 *
 * @param registry What this build can actually do. A scope is meaningless
 * without it, which is why it is a required argument rather than a default.
 */
export function parseAppScope(value: unknown, registry: CapabilityRegistry): AppScope {
  const raw = object(value, "scope");
  const catalogId = text(raw["catalogId"], "scope.catalogId");
  if (catalogId === A2UI_BASIC_CATALOG_ID) {
    fail("scope.catalogId", "is the basic catalog's own id; a scope needs its own, so a surface has to opt in");
  }

  const methods = array(raw["methods"], "scope.methods")
    .map((entry, index) => resolveMethod(entry, `scope.methods[${index}]`, registry));
  unique(methods.map((method) => method.name), "scope.methods");

  return {
    id: text(raw["id"], "scope.id"),
    version: text(raw["version"], "scope.version"),
    catalogId,
    componentNames: subsetOf(raw["componentNames"], "scope.componentNames", A2UI_BASIC_COMPONENTS) as readonly BasicComponentName[],
    functionNames: subsetOf(raw["functionNames"], "scope.functionNames", A2UI_BASIC_FUNCTIONS),
    methods,
    intent: text(raw["intent"], "scope.intent"),
  };
}

/**
 * The inverse of `parseAppScope`: a scope written back as the choices it is.
 *
 * This matters more than it looks. An `AppScope` in memory has its methods
 * *resolved* — every parameter, path and flag the capability declared, copied
 * in — and serialising that would store a scope that declares, which is the
 * one thing a scope may never do. Worse, it would not load: the reader expects
 * `{ capability }`, and the first thing it would say is that `capability` is
 * missing from something that looks nothing like a choice.
 *
 * So writing goes back to the seven fields. `description` is the only field a
 * scope owns, so it is the only one carried; everything else is looked up
 * again on load, from whatever the registry says today.
 */
export function serializeAppScope(scope: AppScope): Record<string, unknown> {
  return {
    id: scope.id,
    version: scope.version,
    catalogId: scope.catalogId,
    componentNames: [...scope.componentNames],
    functionNames: [...scope.functionNames],
    methods: scope.methods.map((method) => ({ capability: method.name, description: method.description })),
    intent: scope.intent,
  };
}
