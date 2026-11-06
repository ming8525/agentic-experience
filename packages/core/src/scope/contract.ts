/**
 * What a scope is, as types only.
 *
 * The method declarations a scope speaks in live with the implementations, in
 * `src/capability/contract.ts`, and are re-exported here because the scope and
 * the prompt read them far more often than a provider declares them. What is
 * genuinely the scope's own is below: which capabilities this app uses, which
 * components and functions its surfaces may draw with, and its intent.
 */

export type {
  BasicComponentName,
  Effect,
  FieldSpec,
  MethodSpec,
  ParamSpec,
  ShapeSpec,
} from "../capability/contract.js";

import type { BasicComponentName, MethodSpec } from "../capability/contract.js";

export interface AppScope {
  readonly id: string;
  readonly version: string;
  /** Distinct from the basic catalog id, so a surface must opt into the subset. */
  readonly catalogId: string;
  readonly componentNames: readonly BasicComponentName[];
  readonly functionNames: readonly string[];
  /** Capability references, resolved against the registry at load. */
  readonly methods: readonly MethodSpec[];
  /**
   * A generation prior, never a guarantee. Nothing validates it, and no
   * boundary may rest on it being followed.
   */
  readonly intent: string;
}
