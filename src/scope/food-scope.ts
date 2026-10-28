/**
 * The scope that defines this app, loaded from data.
 *
 * `food-ordering.scope.json` chooses the app: which of the Host's capabilities
 * it uses, which components its surfaces may draw with, and its intent. The
 * component subset narrows the catalog the renderer validates with, and the
 * resolved method list is the entire domain the agent can see. It is
 * hand-written today and is what a builder conversation will produce instead —
 * which is why it is JSON read through `parseAppScope` rather than TypeScript.
 * A scope the program cannot check is one no builder may be trusted to write.
 *
 * Loading happens at module load, so a malformed scope fails on import rather
 * than at the first turn.
 */

import { createCapabilityRegistry } from "../capability/registry.js";
import rawFoodCapabilities from "../service/food-capabilities.json";
import { type AppScope, type FieldSpec, type ShapeSpec } from "./contract.js";
import { parseAppScope } from "./load-scope.js";
import rawFoodScope from "./food-ordering.scope.json";

/**
 * What this build can do. One provider today; the point of the registry is
 * that a client-side provider — a map answering queries and operating layers —
 * registers here the same way.
 */
export const FOOD_CAPABILITIES = createCapabilityRegistry([rawFoodCapabilities]);

export const FOOD_SCOPE: AppScope = parseAppScope(rawFoodScope, FOOD_CAPABILITIES);

function identityFieldPaths(fields: readonly FieldSpec[], base: string, into: string[]): void {
  for (const field of fields) {
    const where = `${base}/${field.name}`;
    if (field.type === "object[]") {
      identityFieldPaths(field.fields ?? [], `${where}/*`, into);
      continue;
    }
    if (field.identity) into.push(where);
  }
}

function identityShapePaths(shape: ShapeSpec, into: string[]): void {
  identityFieldPaths(shape.fields, shape.kind === "object[]" ? `${shape.path}/*` : shape.path, into);
}

/**
 * Every path the scope declares as identity, with `*` standing for an array
 * index.
 *
 * Derived rather than listed. The first model-generated surface was rejected
 * for submitting `/result/restaurants/*​/id` — correct output, failed by a
 * hand-maintained list that only covered the second turn.
 */
export function identityPathsOf(scope: AppScope): readonly string[] {
  const paths: string[] = [];
  for (const method of scope.methods) {
    identityShapePaths(method.output, paths);
    if (method.seed) identityShapePaths(method.seed, paths);
  }
  return [...new Set(paths)];
}
