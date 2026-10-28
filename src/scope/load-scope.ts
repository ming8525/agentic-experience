/**
 * The validating loader for a scope.
 *
 * A scope is data. Today one is hand-written JSON; the point of the builder is
 * that a conversation produces it, which means the app must treat it the way
 * it treats any other model output — untrusted until checked. So this is the
 * only way a scope enters the program.
 *
 * Two kinds of check live here, and the difference matters:
 *
 *   - *Shape.* Field names, types and required-ness. A scope that fails these
 *     would crash the prompt builder or the Host at some later, less obvious
 *     point.
 *   - *Invariant.* A few rules from `AGENTS.md` that are true of every scope
 *     and that nothing downstream re-checks: a write must declare `confirm`,
 *     output lands in `/result`, a seed lands in `/draft`, and the catalog id
 *     is not the basic one. These are the rules a generated scope could
 *     plausibly get wrong in a way that quietly widens the boundary.
 *
 * Component and function names are checked against the packages' own lists
 * (`A2UI_BASIC_COMPONENTS`, `A2UI_BASIC_FUNCTIONS`) rather than a copy, so a
 * scope naming something that does not exist fails here. `createScopedCatalog`
 * would also refuse it, later and with a developer-facing message.
 */

import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_BASIC_COMPONENTS,
  A2UI_BASIC_FUNCTIONS,
} from "@agentic-ui-experience/ui-core";

import { DRAFT_REGION, RESULT_REGION } from "../a2ui/regions.js";
import type {
  AppScope,
  BasicComponentName,
  Effect,
  FieldSpec,
  MethodSpec,
  ParamSpec,
  ShapeSpec,
} from "./contract.js";

/** Thrown with the location of the offending value, never just "invalid". */
export class ScopeError extends Error {}

const PARAM_TYPES = ["string", "string[]", "object[]"] as const;
const FIELD_TYPES = ["string", "number", "boolean", "object[]"] as const;
const EFFECTS: readonly Effect[] = ["read", "write"];

/** A method name is also an action name, so it has to be a plain identifier. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** JSON Pointer, which is all the renderer's binding paths can be. */
const POINTER = /^(\/[A-Za-z0-9_-]+)+$/;

function fail(at: string, problem: string): never {
  throw new ScopeError(`scope ${at} ${problem}`);
}

function object(value: unknown, at: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(at, "is not an object");
  return value as Record<string, unknown>;
}

function array(value: unknown, at: string): readonly unknown[] {
  if (!Array.isArray(value)) fail(at, "is not an array");
  if (value.length === 0) fail(at, "is empty");
  return value;
}

function text(value: unknown, at: string): string {
  if (typeof value !== "string" || value.trim() === "") fail(at, "is not a non-empty string");
  return value;
}

function flag(value: unknown, at: string): boolean {
  if (typeof value !== "boolean") fail(at, "is not a boolean");
  return value;
}

function optionalText(value: unknown, at: string): string | undefined {
  return value === undefined ? undefined : text(value, at);
}

function oneOf<T extends string>(value: unknown, at: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    fail(at, `is not one of ${allowed.join(", ")}`);
  }
  return value as T;
}

function unique(names: readonly string[], at: string): void {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) fail(at, `names "${name}" twice`);
    seen.add(name);
  }
}

function subsetOf(value: unknown, at: string, known: readonly string[]): readonly string[] {
  const names = array(value, at).map((entry, index) => text(entry, `${at}[${index}]`));
  unique(names, at);
  const strangers = names.filter((name) => !known.includes(name));
  if (strangers.length > 0) fail(at, `names what the catalog does not have: ${strangers.join(", ")}`);
  return names;
}

function readFields(value: unknown, at: string): readonly FieldSpec[] {
  const fields = array(value, at).map((entry, index) => readField(entry, `${at}[${index}]`));
  unique(fields.map((field) => field.name), at);
  return fields;
}

function readField(value: unknown, at: string): FieldSpec {
  const raw = object(value, at);
  const name = text(raw["name"], `${at}.name`);
  const type = oneOf(raw["type"], `${at}.type`, FIELD_TYPES);
  if (!NAME.test(name)) fail(`${at}.name`, `is "${name}", which is not a plain field name`);

  // A nested array needs its own fields: a template binds relative paths
  // inside it, and there would be nothing to bind. Anything else must not
  // carry them, or the prompt would describe fields the Host never writes.
  if (type === "object[]") {
    return {
      name,
      type,
      fields: readFields(raw["fields"], `${at}.fields`),
      ...note(raw, at),
      ...identity(raw, at),
    };
  }
  if (raw["fields"] !== undefined) fail(`${at}.fields`, `is set, but ${name} is ${type}, not object[]`);
  return { name, type, ...note(raw, at), ...identity(raw, at) };
}

function note(raw: Record<string, unknown>, at: string): { note?: string } {
  const value = optionalText(raw["note"], `${at}.note`);
  return value === undefined ? {} : { note: value };
}

function identity(raw: Record<string, unknown>, at: string): { identity?: boolean } {
  if (raw["identity"] === undefined) return {};
  return { identity: flag(raw["identity"], `${at}.identity`) };
}

/**
 * Reads one declared Host write.
 *
 * `region` is the convention from `AGENTS.md` rule 5, enforced here because
 * nothing else does: `/result` is Host-written and read-only, `/draft` is
 * Host-seeded and user-edited. `assertHostAuthored` refuses a write outside
 * both at runtime, but it cannot tell a result path used as a draft from a
 * correct one.
 */
function readShape(value: unknown, at: string, region: string): ShapeSpec {
  const raw = object(value, at);
  const path = text(raw["path"], `${at}.path`);
  if (!POINTER.test(path)) fail(`${at}.path`, `is "${path}", which is not a JSON Pointer`);
  if (path !== region && !path.startsWith(`${region}/`)) {
    fail(`${at}.path`, `is "${path}", outside ${region}`);
  }
  return {
    path,
    kind: oneOf(raw["kind"], `${at}.kind`, ["object", "object[]"] as const),
    fields: readFields(raw["fields"], `${at}.fields`),
    ...note(raw, at),
  };
}

function readParams(value: unknown, at: string): readonly ParamSpec[] {
  const params = array(value, at).map((entry, index) => {
    const raw = object(entry, `${at}[${index}]`);
    const name = text(raw["name"], `${at}[${index}].name`);
    if (!NAME.test(name)) fail(`${at}[${index}].name`, `is "${name}", which is not a plain parameter name`);
    return {
      name,
      type: oneOf(raw["type"], `${at}[${index}].type`, PARAM_TYPES),
      required: flag(raw["required"], `${at}[${index}].required`),
    };
  });
  unique(params.map((param) => param.name), at);
  return params;
}

function readMethod(value: unknown, at: string): MethodSpec {
  const raw = object(value, at);
  const name = text(raw["name"], `${at}.name`);
  // The name is what a button's `action.event.name` carries and what the app
  // looks the method up by, so it has to survive that round trip unchanged.
  if (!NAME.test(name)) fail(`${at}.name`, `is "${name}", which is not usable as an action name`);
  const effect = oneOf(raw["effect"], `${at}.effect`, EFFECTS);
  const confirm = flag(raw["confirm"], `${at}.confirm`);
  // The Host gates on `confirm`, not on `effect`. A write declaring
  // `confirm: false` would therefore be callable by the agent on its own,
  // which is the one thing `AGENTS.md` says an agent may never do.
  if (effect === "write" && !confirm) fail(`${at}`, `is a write and declares confirm: false`);

  const seed = raw["seed"] === undefined ? undefined : readShape(raw["seed"], `${at}.seed`, DRAFT_REGION);
  return {
    name,
    description: text(raw["description"], `${at}.description`),
    effect,
    confirm,
    idempotent: flag(raw["idempotent"], `${at}.idempotent`),
    input: readParams(raw["input"], `${at}.input`),
    output: readShape(raw["output"], `${at}.output`, RESULT_REGION),
    ...(seed ? { seed } : {}),
  };
}

/**
 * Turns untrusted data into an `AppScope`, or throws saying where it stopped.
 *
 * Every field is read explicitly, so unknown keys are dropped rather than
 * carried: a scope may say more than this version of the app understands, and
 * silently passing that through would mean code downstream reading fields the
 * loader never checked.
 */
export function parseAppScope(value: unknown): AppScope {
  const raw = object(value, "root");
  const catalogId = text(raw["catalogId"], "catalogId");
  if (catalogId === A2UI_BASIC_CATALOG_ID) {
    fail("catalogId", "is the basic catalog's own id; a scope needs its own, so a surface has to opt in");
  }

  const methods = array(raw["methods"], "methods")
    .map((entry, index) => readMethod(entry, `methods[${index}]`));
  unique(methods.map((method) => method.name), "methods");

  return {
    id: text(raw["id"], "id"),
    version: text(raw["version"], "version"),
    catalogId,
    componentNames: subsetOf(raw["componentNames"], "componentNames", A2UI_BASIC_COMPONENTS) as readonly BasicComponentName[],
    functionNames: subsetOf(raw["functionNames"], "functionNames", A2UI_BASIC_FUNCTIONS),
    methods,
    intent: text(raw["intent"], "intent"),
  };
}
