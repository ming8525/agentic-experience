/**
 * What an app can actually do, as types only.
 *
 * A capability is one thing some module in this build really implements. It is
 * not a service endpoint and not necessarily remote: a client-side map that
 * answers queries and operates layers is a capability provider in exactly the
 * same sense as an HTTP backend. What makes something a capability is who
 * implements it at runtime and who revalidates and recomputes — `AGENTS.md`
 * rule 1 is about that, not about which machine the code runs on.
 *
 * The enforceable half of a method declaration lives here, with the
 * implementation, rather than in the scope. A map declares its own interface;
 * a builder may choose whether an app uses it, and may re-word it for the
 * model, but may not reshape it. `src/scope/` is the choosing half.
 *
 * Nothing here is enforced by TypeScript at runtime. Declarations arrive as
 * data and `createCapabilityRegistry` is what makes these types true.
 */

import type { A2UI_BASIC_COMPONENTS } from "@agentic-ui-experience/ui-core";

export type BasicComponentName = (typeof A2UI_BASIC_COMPONENTS)[number];

/** `read` never needs a confirmation gate; `write` always does. */
export type Effect = "read" | "write";

export interface ParamSpec {
  readonly name: string;
  readonly type: "string" | "string[]" | "object[]";
  readonly required: boolean;
}

export interface FieldSpec {
  readonly name: string;
  readonly type: "string" | "number" | "boolean" | "object[]";
  /** Present when `type` is `object[]`. */
  readonly fields?: readonly FieldSpec[];
  readonly note?: string;
  /**
   * Carries identity rather than a value the user is being asked to check.
   *
   * A submit action may send one of these without displaying it: an id has
   * nothing meaningful to show. Declared on the field rather than kept as a
   * list of paths, because a hand-maintained list is one someone forgets to
   * extend — which is exactly how the first generated surface was wrongly
   * rejected for binding a restaurant id a template row never printed.
   */
  readonly identity?: boolean;
}

/**
 * A declared write into the data model.
 *
 * Without this an agent has no way to know a field is called `priceCents`
 * rather than `price`, and binding paths become guesswork. The provider writes
 * through `path`, so the declaration cannot drift from the behaviour.
 *
 * For a capability whose real product is a change to something stateful — a
 * map panning, a layer appearing — this is the *summary* of what happened, not
 * the thing itself. The generated surface can only bind to the data model, so
 * a capability with nothing to say there would leave the surface unable to
 * report its own effect.
 */
export interface ShapeSpec {
  readonly path: string;
  readonly kind: "object" | "object[]";
  readonly fields: readonly FieldSpec[];
  readonly note?: string;
}

/** One declared call, as the scope and the prompt see it. */
export interface MethodSpec {
  readonly name: string;
  readonly description: string;
  readonly effect: Effect;
  /** A write may only be invoked from a user action, never by the agent alone. */
  readonly confirm: boolean;
  /** A replayed write with the same nonce returns the first result unchanged. */
  readonly idempotent: boolean;
  readonly input: readonly ParamSpec[];
  /** What the provider writes, and where. The agent binds against this. */
  readonly output: ShapeSpec;
  /** The editable draft this result implies, if any. */
  readonly seed?: ShapeSpec;
}

/**
 * A capability: a method declaration plus who implements it and what has to be
 * true before it can run.
 *
 * `requires` exists because client-side capabilities are conditional in a way
 * a service directory is not. There is no `zoomToPlace` until a view is
 * mounted, and no `describeSelection` until something is selected. It is
 * declared here so a provider can refuse rather than guess, and so a builder
 * can be told which capabilities depend on state it cannot see.
 *
 * `provides` is the other half of that sentence, and exists only so the answer
 * is derivable rather than hard-coded: told that `focusPlace` requires
 * "places", a builder's next question is which capability establishes it, and
 * the alternative to declaring it is a table of provider-specific knowledge in
 * a prompt builder that should know nothing about maps. It is deliberately not
 * a gate — a precondition may legitimately be established from outside the
 * registry, as a selection is by a pin click — so the Host still asks the
 * provider at invoke, and this is read by the prompt alone.
 */
export interface CapabilitySpec extends MethodSpec {
  readonly provider: string;
  readonly requires: readonly string[];
  /** Requirements running this capability satisfies, for the rest of a session. */
  readonly provides: readonly string[];
}
