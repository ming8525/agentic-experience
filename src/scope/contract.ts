/**
 * The shape of a scope, as types only.
 *
 * These used to live beside the Host that implements them, which read as if a
 * method table were a property of one hand-written service. It is the other
 * way round: the scope is the artifact — soon a generated one — and the Host
 * stands behind it. So the types live here with the loader that validates the
 * data, and `src/service/food-service.ts` imports them.
 *
 * Nothing here is enforced by TypeScript at runtime. A scope arrives as JSON,
 * and `parseAppScope` in `./load-scope.ts` is what makes these types true.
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
 * A Host write, declared.
 *
 * Without this an agent has no way to know a field is called `priceCents`
 * rather than `price`, and binding paths become guesswork. The Host writes
 * through `path`, so the declaration cannot drift from the behaviour.
 */
export interface ShapeSpec {
  readonly path: string;
  readonly kind: "object" | "object[]";
  readonly fields: readonly FieldSpec[];
  readonly note?: string;
}

export interface MethodSpec {
  readonly name: string;
  readonly description: string;
  readonly effect: Effect;
  /** A write may only be invoked from a user action, never by the agent alone. */
  readonly confirm: boolean;
  /** A replayed write with the same nonce returns the first result unchanged. */
  readonly idempotent: boolean;
  readonly input: readonly ParamSpec[];
  /** What the Host writes, and where. The agent binds against this. */
  readonly output: ShapeSpec;
  /** The editable draft this result implies, if any. */
  readonly seed?: ShapeSpec;
}

export interface AppScope {
  readonly id: string;
  readonly version: string;
  /** Distinct from the basic catalog id, so a surface must opt into the subset. */
  readonly catalogId: string;
  readonly componentNames: readonly BasicComponentName[];
  readonly functionNames: readonly string[];
  readonly methods: readonly MethodSpec[];
  /**
   * A generation prior, never a guarantee. Nothing validates it, and no
   * boundary may rest on it being followed.
   */
  readonly intent: string;
}
