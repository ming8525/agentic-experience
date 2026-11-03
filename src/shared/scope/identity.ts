/**
 * Which submitted paths the user is not being asked to check.
 *
 * Derived from the scope rather than listed. The first model-generated surface
 * was rejected for submitting `/result/restaurants/*​/id` — correct output,
 * failed by a hand-maintained list that only covered the second turn.
 */

import type { AppScope, FieldSpec, ShapeSpec } from "./contract.js";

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
 */
export function identityPathsOf(scope: AppScope): readonly string[] {
  const paths: string[] = [];
  for (const method of scope.methods) {
    identityShapePaths(method.output, paths);
    if (method.seed) identityShapePaths(method.seed, paths);
  }
  return [...new Set(paths)];
}
