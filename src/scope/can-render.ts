/**
 * Could a surface for this scope actually be drawn?
 *
 * `parseAppScope` answers a different question — is this scope well formed —
 * and a scope can pass it and still be undrawable. Nothing stops a scope from
 * choosing `Text` alone over a capability whose output is an array: every name
 * exists, every capability is provided, and the first turn then has no
 * component that can repeat a row. That failure surfaces as a model failing to
 * generate, three attempts spent, which reads as a prompt problem and is not
 * one.
 *
 * The rules below are mechanical, derived from the declared shapes rather than
 * from taste, and each refusal names the capability, the field, and the
 * component to add. They are a floor, not an opinion: a scope that passes may
 * still be a bad app.
 *
 * One rule over-reaches, and knowingly. A draft may carry a string the user is
 * only shown — `/draft/order/restaurantName` is a display copy, not something
 * to type — and nothing in a declaration distinguishes that from a field meant
 * to be edited, since both are non-identity strings in the editable region. The
 * check errs toward the app being *able* to edit it, which costs one component
 * name in the scope and avoids demanding that a provider add an `editable` flag
 * nothing else would read. The honest alternative is no rule at all, which
 * would let a scope seed a draft it cannot edit.
 *
 * There are no function rules. A money note or a numeric field does not
 * mechanically require `formatCurrency` or `formatNumber` — a surface can
 * render a number as a bare path — so a rule inferred from note wording would
 * be a guess dressed up as a check.
 *
 * Deliberately not part of `parseAppScope`: that is the loader for any scope,
 * including the conformance suite's synthesised two-component scopes, which
 * legitimately could not be drawn and are never drawn. This is called by the
 * two app scopes at load, and by the builder's submission handler.
 */

import { fail } from "../capability/read-contract.js";
import type { AppScope, BasicComponentName, FieldSpec, MethodSpec, ShapeSpec } from "./contract.js";

/** Containers that accept a `{ componentId, path }` template on `children`. */
const REPEATERS: readonly BasicComponentName[] = ["List", "Row", "Column"];

interface Leaf {
  /** Dotted-ish path from the shape root, for the refusal message. */
  readonly where: string;
  readonly type: FieldSpec["type"];
  readonly identity: boolean;
}

function leaves(fields: readonly FieldSpec[], base: string, into: Leaf[]): void {
  for (const field of fields) {
    const where = `${base}/${field.name}`;
    if (field.type === "object[]") {
      into.push({ where, type: "object[]", identity: false });
      leaves(field.fields ?? [], `${where}/*`, into);
      continue;
    }
    into.push({ where, type: field.type, identity: field.identity === true });
  }
}

function flatten(shape: ShapeSpec): readonly Leaf[] {
  const into: Leaf[] = [];
  if (shape.kind === "object[]") into.push({ where: shape.path, type: "object[]", identity: false });
  leaves(shape.fields, shape.kind === "object[]" ? `${shape.path}/*` : shape.path, into);
  return into;
}

function has(scope: AppScope, component: BasicComponentName): boolean {
  return scope.componentNames.includes(component);
}

/**
 * Throws a `ContractError` naming what to add, or returns.
 *
 * Reported one problem at a time, in capability order, rather than collected:
 * the reader is a builder repairing its own submission, and a list of four
 * component names to add is one it can satisfy by adding all of them —
 * including for shapes that the first fix would have covered anyway.
 */
export function assertScopeCanRender(scope: AppScope): void {
  const at = `scope "${scope.id}"`;

  // Nothing can be labelled without it, and every declared shape has at least
  // one field to show. A surface of bare inputs is not a surface.
  if (!has(scope, "Text")) {
    fail(at, "chooses no Text component, so nothing it draws could be labelled. Add Text to componentNames.");
  }

  for (const method of scope.methods) {
    const shapes: readonly { label: string; shape: ShapeSpec; editable: boolean }[] = [
      { label: "writes", shape: method.output, editable: false },
      ...(method.seed ? [{ label: "seeds an editable draft at", shape: method.seed, editable: true }] : []),
    ];

    for (const { label, shape, editable } of shapes) {
      for (const leaf of flatten(shape)) {
        if (leaf.type === "object[]" && !REPEATERS.some((name) => has(scope, name))) {
          fail(
            at,
            `chooses ${method.name}, which ${label} the array ${leaf.where}, but none of `
            + `${REPEATERS.join(", ")} is in componentNames, so nothing could repeat a row. Add one of them.`,
          );
        }
        if (!editable) continue;

        // A seed is the only shape the user edits, so the input components are
        // required by what it declares rather than by how an app feels.
        if (leaf.type === "boolean" && !has(scope, "CheckBox")) {
          fail(
            at,
            `chooses ${method.name}, whose editable draft has the boolean ${leaf.where}, but CheckBox is not `
            + "in componentNames and is the only component that can toggle one. Add CheckBox.",
          );
        }
        if (leaf.type === "string" && !leaf.identity && !has(scope, "TextField")) {
          fail(
            at,
            `chooses ${method.name}, whose editable draft has the free-text field ${leaf.where}, but TextField `
            + "is not in componentNames and is the only component that can edit one. Add TextField.",
          );
        }
      }
    }

    // A write may only run from a user action, and a Button is the only basic
    // component that raises one — so a scope with a write and no Button
    // declares something nothing in it can ever trigger.
    if (method.effect === "write" && !has(scope, "Button")) {
      fail(
        at,
        `chooses the write ${method.name}, which may only run from a user action, but Button is not in `
        + "componentNames and is the only component that can raise one. Add Button.",
      );
    }
  }
}

/** The components `assertScopeCanRender` could demand, for a prompt. */
export function renderingComponentHints(): readonly string[] {
  return [
    "Text — always required.",
    `A repeater (${REPEATERS.join(", ")}) — required if any chosen capability writes or seeds an array.`,
    "CheckBox — required if an editable draft has a boolean field.",
    "TextField — required if an editable draft has a free-text (non-identity string) field.",
    "Button — required if any chosen capability is a write.",
  ];
}

export function methodNeedsRepeater(method: MethodSpec): boolean {
  const shapes = [method.output, ...(method.seed ? [method.seed] : [])];
  return shapes.some((shape) => flatten(shape).some((leaf) => leaf.type === "object[]"));
}
