/**
 * The registry, written for the thing that designs against it.
 *
 * This is the builder's *input*, not reference material: a builder that has
 * not read the capability list cannot carve a scope out of it, so this goes in
 * the system prompt and is always sent. (The reference material — how to shape
 * a scope, which component suits which shape — is what later becomes a skill.)
 *
 * It is not `describeServiceContract` from the surface prompt, and the
 * difference is the reader. That one addresses something drawing one turn after
 * the Host has already run a method, so it leads with binding paths and action
 * names. This one addresses something choosing *whether an app has* a
 * capability at all, so it leads with what each one is for, what it costs the
 * user (a write needs a click), and what has to be true before it works.
 *
 * `requires` is the part worth the length. A builder choosing `focusPlace`
 * without `findPlaces` ships an app whose button can only ever be refused, and
 * nothing downstream can catch it: the scope is well formed, the surface is
 * drawable, and the failure appears in the user's session. So each requirement
 * is answered here with the capability that establishes it, or is named as
 * something established outside the registry.
 */

import {
  A2UI_BASIC_COMPONENT_PURPOSES,
  describeBasicFunctions,
} from "@agentic-ui-experience/ui-core";

import type { CapabilitySpec, FieldSpec, ShapeSpec } from "@agentic-workspace/core/capability/contract.js";
import type { CapabilityRegistry } from "@agentic-workspace/core/capability/registry.js";

/** `name: type` for every field, with arrays marked as such. */
function fieldSummary(fields: readonly FieldSpec[]): string {
  return fields
    .map((field) => (field.type === "object[]"
      ? `${field.name}[]{ ${fieldSummary(field.fields ?? [])} }`
      : `${field.name}: ${field.type}`))
    .join(", ");
}

function shapeLine(label: string, shape: ShapeSpec): string {
  const kind = shape.kind === "object[]" ? "a list of objects" : "an object";
  return `  ${label} ${shape.path} — ${kind}: ${fieldSummary(shape.fields)}`;
}

/**
 * Where a requirement comes from, if anywhere in the registry.
 *
 * A requirement nothing provides is not a defect. A selection is made by
 * clicking a pin, which is the user acting outside every capability — so this
 * says so rather than inventing a capability to blame.
 */
function requirementLine(requirement: string, registry: CapabilityRegistry): string {
  const sources = registry.capabilities
    .filter((capability) => capability.provides.includes(requirement))
    .map((capability) => capability.name);
  return sources.length > 0
    ? `  needs "${requirement}" first — established by ${sources.join(" or ")}, so include that capability too`
    : `  needs "${requirement}" first — nothing in this list establishes it; it comes from the user acting`
      + " outside the generated surface, so this capability is refused until they do";
}

function describeCapability(capability: CapabilitySpec, registry: CapabilityRegistry): string {
  const params = capability.input
    .map((param) => `${param.name}${param.required ? "" : "?"}: ${param.type}`)
    .join(", ");
  return [
    `${capability.name}(${params})  [${capability.provider}]`,
    `  ${capability.description}`,
    capability.effect === "write"
      ? "  a write: only a user's click can run it, so an app that chooses it needs a Button and a confirmation step"
      : "  a read: safe to run as part of answering the user",
    ...capability.requires.map((requirement) => requirementLine(requirement, registry)),
    shapeLine("writes", capability.output),
    ...(capability.seed ? [shapeLine("and seeds an editable draft at", capability.seed)] : []),
  ].join("\n");
}

/** Every capability this build provides, as the builder's catalogue. */
export function describeCapabilitiesForBuilder(registry: CapabilityRegistry): string {
  return [
    "These are every capability this build provides. An app may use any subset of them; it cannot use anything"
    + " else,\nand it cannot change what one does. Names are exact.",
    ...registry.capabilities.map((capability) => describeCapability(capability, registry)),
  ].join("\n\n");
}

/**
 * The components and functions a scope may choose from.
 *
 * Both lists come from `ui-core` rather than being retyped here, so a catalog
 * change cannot leave the builder recommending a component the renderer has
 * dropped. Only the names in these lists pass the submission's schema.
 */
export function describeDrawingKit(): string {
  const components = Object.entries(A2UI_BASIC_COMPONENT_PURPOSES)
    .map(([name, purpose]) => `${name} — ${purpose}`);
  return [
    "Components an app may be given (choose the fewest that can draw its capabilities' shapes):",
    ...components,
    "",
    "Functions an app may be given (they transform bound values at render time):",
    describeBasicFunctions(),
  ].join("\n");
}
