/** Reads what a record holds strictly: anything missing, malformed or unknown is refused, saying what and where. */

import { AppDefinitionError, isRecord } from "./app-definition.js";

export function refuse(message: string): never {
  throw new AppDefinitionError(message);
}

/** An object holding only `keys`, those ending in "?" left out or not. */
export function only(value: unknown, at: string, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) refuse(`${at} is not an object.`);
  const known = keys.map((key) => key.replace(/\?$/, ""));
  const unknown = Object.keys(value).find((key) => !known.includes(key));
  if (unknown) refuse(`${at} has "${unknown}", which is not read.`);
  const missing = keys.find((key) => !key.endsWith("?") && value[key] === undefined);
  if (missing) refuse(`${at}.${missing} is missing.`);
  return value;
}

export function list<T>(value: unknown, at: string, read: (entry: unknown, at: string) => T): T[] {
  if (!Array.isArray(value)) refuse(`${at} is not a list.`);
  return value.map((entry, index) => read(entry, `${at}[${index}]`));
}

export function text(value: unknown, at: string): string {
  return typeof value === "string" && value.trim() ? value : refuse(`${at} is not text.`);
}

/** Text that may be empty. */
export function string(value: unknown, at: string): string {
  return typeof value === "string" ? value : refuse(`${at} is not text.`);
}

export function number(value: unknown, at: string): number {
  return typeof value === "number" && Number.isFinite(value) ? value : refuse(`${at} is not a number.`);
}

export function flag(value: unknown, at: string): boolean {
  return typeof value === "boolean" ? value : refuse(`${at} is not true or false.`);
}

export function oneOf<T extends string>(value: unknown, of: readonly T[], at: string): T {
  return (of as readonly unknown[]).includes(value) ? value as T : refuse(`${at} is not one of ${of.join(", ")}.`);
}

export const optional = <T>(name: string, value: unknown, at: string, read: (value: unknown, at: string) => T): Record<string, T> =>
  (value === undefined ? {} : { [name]: read(value, `${at}.${name}`) });

export function once(keys: readonly string[], what: string): void {
  const repeated = keys.find((key, index) => keys.indexOf(key) !== index);
  if (repeated !== undefined) refuse(`${what} has "${repeated}" more than once.`);
}
