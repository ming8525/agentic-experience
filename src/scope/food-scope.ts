/**
 * The scope that defines this app.
 *
 * Everything here is what a builder conversation would eventually produce.
 * It is hand-written today, and still TypeScript rather than data, but it is
 * already the only thing the end-user side is allowed to generate against:
 * the component subset narrows the catalog the renderer validates with, and
 * the method list is the entire domain the agent can see.
 */

import { FOOD_SERVICE_METHODS, type FieldSpec, type MethodSpec, type ShapeSpec } from "../service/food-service.js";
import type { BasicComponentName } from "../a2ui/scoped-catalog.js";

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

export const FOOD_SCOPE: AppScope = {
  id: "food-ordering",
  version: "0.1.0",
  catalogId: "https://agentic-workspace.invalid/scopes/food-ordering/catalog.json",

  // Nine of the eighteen basic components. Chosen by what the three turns
  // need: no media, no Tabs or Modal, no Slider or DateTimeInput, and no
  // ChoicePicker because its `options` are static and a menu is not.
  componentNames: ["Text", "Row", "Column", "List", "Card", "Divider", "Button", "CheckBox", "TextField"],

  // `divide` is needed to render cents as currency and is implemented by the
  // runtime, though the published catalog JSON does not declare it.
  functionNames: ["formatString", "formatCurrency", "formatNumber", "pluralize", "required", "divide"],

  methods: FOOD_SERVICE_METHODS,

  intent: "Help the user place one food delivery order: pick a restaurant, pick the dishes, then confirm the order. Keep the surface compact — one screen says one thing.",
};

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
