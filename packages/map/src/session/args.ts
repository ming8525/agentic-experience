/**
 * Reading a model's arguments: each checked as it is read, and refused with what it should have been, as the reader
 * of a refusal is a model about to try again.
 */

import { whereProblem } from "./where.js";

/** A refusal the model can act on. Thrown inside a tool, returned as its text. */
export class Refusal extends Error {}

export function record(args: unknown): Record<string, unknown> {
  return args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
}

/** One of `choices`, or undefined when not given. */
export function optionalChoice<T extends string>(args: Record<string, unknown>, key: string, choices: readonly T[]): T | undefined {
  const value = optionalString(args, key)?.trim();
  if (value === undefined) return undefined;
  if (!(choices as readonly string[]).includes(value)) throw new Refusal(`"${key}" must be one of ${quoteList(choices)}; it was "${value}"`);
  return value as T;
}

export function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Refusal(`"${key}" must be a string`);
  return value;
}

export function requiredString(args: Record<string, unknown>, key: string): string {
  const value = optionalString(args, key);
  if (value === undefined) throw new Refusal(`"${key}" is required`);
  return value;
}

/** A where clause given as `key`, refused with what to do when it holds what a service will not take (`whereProblem`). */
export function optionalWhere(args: Record<string, unknown>, key = "where"): string | undefined {
  const where = optionalString(args, key);
  const problem = where === undefined ? undefined : whereProblem(where);
  if (problem) throw new Refusal(`"${key}" ${problem}. It was: ${where}`);
  return where;
}

export function optionalStrings(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) {
    throw new Refusal(`"${key}" must be an array of strings`);
  }
  return list.length > 0 ? list as string[] : undefined;
}

export function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new Refusal(`"${key}" must be true or false`);
  return value;
}

/** Object ids from a click arrive as whatever the data model held: numbers, or numeric strings. */
export function objectIdsOf(args: Record<string, unknown>): number[] {
  const raw = args["objectIds"] ?? (args["objectId"] !== undefined ? [args["objectId"]] : undefined);
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const ids = list.map((value) => (typeof value === "string" && value.trim() !== "" ? Number(value) : value));
  if (ids.length === 0 || ids.some((id) => typeof id !== "number" || !Number.isInteger(id))) {
    throw new Refusal('"objectIds" must be a non-empty array of integer object ids (or "objectId", one of them);'
      + ` it was given ${JSON.stringify(raw ?? null)}`);
  }
  return ids as number[];
}

export function quoteList(names: readonly string[]): string {
  return names.join(", ");
}
