/**
 * Reading declarations out of untrusted data.
 *
 * Capability declarations and scopes are both data, so both come through here.
 * Every field is read explicitly and unknown keys are dropped: a declaration
 * may say more than this version of the app understands, and passing that
 * through would mean code downstream reading fields nothing ever checked.
 *
 * Every refusal names the value at fault — `capabilities[1].output.fields[0]`
 * — because the reader of that message will eventually be a model repairing
 * its own scope.
 */

import { DRAFT_REGION, RESULT_REGION } from "../a2ui/regions.js";
import type { CapabilitySpec, Effect, FieldSpec, ParamSpec, ShapeSpec } from "./contract.js";

/** Thrown with the location of the offending value, never just "invalid". */
export class ContractError extends Error {}

const PARAM_TYPES = ["string", "string[]", "object[]"] as const;
const FIELD_TYPES = ["string", "number", "boolean", "object[]"] as const;
const EFFECTS: readonly Effect[] = ["read", "write"];

/** A method name is also an action name, so it has to be a plain identifier. */
export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** JSON Pointer, which is all the renderer's binding paths can be. */
const POINTER = /^(\/[A-Za-z0-9_-]+)+$/;

export function fail(at: string, problem: string): never {
  throw new ContractError(`${at} ${problem}`);
}

export function object(value: unknown, at: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(at, "is not an object");
  return value as Record<string, unknown>;
}

export function array(value: unknown, at: string, allowEmpty = false): readonly unknown[] {
  if (!Array.isArray(value)) fail(at, "is not an array");
  if (value.length === 0 && !allowEmpty) fail(at, "is empty");
  return value;
}

export function text(value: unknown, at: string): string {
  if (typeof value !== "string" || value.trim() === "") fail(at, "is not a non-empty string");
  return value;
}

export function flag(value: unknown, at: string): boolean {
  if (typeof value !== "boolean") fail(at, "is not a boolean");
  return value;
}

export function optionalText(value: unknown, at: string): string | undefined {
  return value === undefined ? undefined : text(value, at);
}

export function oneOf<T extends string>(value: unknown, at: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    fail(at, `is not one of ${allowed.join(", ")}`);
  }
  return value as T;
}

export function unique(names: readonly string[], at: string): void {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) fail(at, `names "${name}" twice`);
    seen.add(name);
  }
}

export function names(value: unknown, at: string, allowEmpty = false): readonly string[] {
  const read = array(value, at, allowEmpty).map((entry, index) => text(entry, `${at}[${index}]`));
  unique(read, at);
  return read;
}

function note(raw: Record<string, unknown>, at: string): { note?: string } {
  const value = optionalText(raw["note"], `${at}.note`);
  return value === undefined ? {} : { note: value };
}

function identity(raw: Record<string, unknown>, at: string): { identity?: boolean } {
  if (raw["identity"] === undefined) return {};
  return { identity: flag(raw["identity"], `${at}.identity`) };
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
  // carry them, or the prompt would describe fields the provider never writes.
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

/**
 * Reads one declared write.
 *
 * `region` is the convention from `AGENTS.md` rule 5, enforced here because
 * nothing else does: `/result` is provider-written and read-only, `/draft` is
 * provider-seeded and user-edited. `assertHostAuthored` refuses a write
 * outside both at runtime, but it cannot tell a result path used as a draft
 * from a correct one.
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
  const params = array(value, at, true).map((entry, index) => {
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

/**
 * Reads one capability declaration.
 *
 * The two invariants a declaration could get wrong in a way that quietly
 * widens the boundary are checked here rather than left to the provider: a
 * write that does not require confirmation, and a write region used as a
 * draft or the reverse.
 */
export function readCapability(value: unknown, at: string, provider: string): CapabilitySpec {
  const raw = object(value, at);
  const name = text(raw["name"], `${at}.name`);
  // The name is what a button's `action.event.name` carries and what the app
  // looks the method up by, so it has to survive that round trip unchanged.
  if (!NAME.test(name)) fail(`${at}.name`, `is "${name}", which is not usable as an action name`);
  const effect = oneOf(raw["effect"], `${at}.effect`, EFFECTS);
  const confirm = flag(raw["confirm"], `${at}.confirm`);
  // A write declaring `confirm: false` would be callable by the agent on its
  // own, which is the one thing `AGENTS.md` says an agent may never do. The
  // Host gates on `confirm`, not on `effect`, so nothing downstream catches it.
  if (effect === "write" && !confirm) fail(at, "is a write and declares confirm: false");

  const seed = raw["seed"] === undefined ? undefined : readShape(raw["seed"], `${at}.seed`, DRAFT_REGION);
  return {
    name,
    provider,
    description: text(raw["description"], `${at}.description`),
    effect,
    confirm,
    idempotent: flag(raw["idempotent"], `${at}.idempotent`),
    input: readParams(raw["input"], `${at}.input`),
    output: readShape(raw["output"], `${at}.output`, RESULT_REGION),
    requires: raw["requires"] === undefined ? [] : names(raw["requires"], `${at}.requires`, true),
    provides: raw["provides"] === undefined ? [] : names(raw["provides"], `${at}.provides`, true),
    ...(seed ? { seed } : {}),
  };
}
