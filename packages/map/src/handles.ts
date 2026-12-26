/**
 * Handles: a result's id (`r1`), a statistics row's ref (`r1/3`), a surface's own data (`d1`); read back, named by a
 * query's arguments and a surface's source, and renamed.
 */

/** The id of the `n`th result, from 1, as a store keeps them. */
export function resultId(n: number): string {
  return `r${n}`;
}

/**
 * The id of a surface's `n`th data, from 1, in order: a surface names its own data d1, d2…, apart from the session's
 * results it stands for.
 */
export function dataId(n: number): string {
  return `d${n}`;
}

/** Which of a surface's data a handle names, by number: `d2`, or a row of it (`d2/3`). Undefined for anything else. */
export function parseDataId(handle: string): number | undefined {
  const match = /^d([1-9]\d*)(?:\/[^/]+)?$/.exec(handle.trim());
  return match ? Number(match[1]) : undefined;
}

/** A handle read back: a result's id, or a statistics row's ref (`r1/3`, rows from 1). Undefined for anything else. */
export function parseHandle(handle: string): { readonly id: string; readonly n: number; readonly row?: number } | undefined {
  const match = /^r([1-9]\d*)(?:\/([1-9]\d*))?$/.exec(handle.trim());
  if (!match) return undefined;
  return { id: `r${match[1]}`, n: Number(match[1]), ...(match[2] ? { row: Number(match[2]) } : {}) };
}

/** The result a handle names: itself, or the result a row's ref is of. */
export function resultOf(handle: string): string {
  return handle.trim().split("/")[0]!;
}

/** The handles a query's arguments name: its base, and the result or row its spatial source is. */
export function handlesOf(args: Readonly<Record<string, unknown>>): string[] {
  const spatial = args["spatial"] as { result?: unknown; ref?: unknown } | undefined;
  return [args["base"], spatial?.result, spatial?.ref].flatMap((handle) => typeof handle === "string" ? [handle.trim()] : []);
}

/** A query with the results its handles name called by the ids `to` gives them; a row keeps its number. */
export function renamedHandles(args: Readonly<Record<string, unknown>>, to: ReadonlyMap<string, string>): Record<string, unknown> {
  const rename = (handle: string) => {
    const [id, row] = handle.trim().split("/");
    return [to.get(id!) ?? id, ...(row ? [row] : [])].join("/");
  };
  const copy = structuredClone(args) as Record<string, unknown>;
  if (typeof copy["base"] === "string") copy["base"] = rename(copy["base"]);
  const spatial = copy["spatial"] as Record<string, unknown> | undefined;
  if (typeof spatial?.["result"] === "string") spatial["result"] = rename(spatial["result"]);
  if (typeof spatial?.["ref"] === "string") spatial["ref"] = rename(spatial["ref"]);
  return copy;
}

/** A result's id or a surface's data id, at its path or quoted. */
const RESULT_IN_PATH = /(\/results\/)([rd]\d+)(?![\w])/g;
const QUOTED_RESULT = /(["'])([rd]\d+)\1/g;

/** The results a surface's source binds at their paths, by the session's ids or its own data ids. */
export function resultsBoundIn(ui: string): string[] {
  return [...new Set([...ui.matchAll(RESULT_IN_PATH)].map((match) => match[2]!))];
}

/** A surface's source with the results it binds, and the ones its events name, called by the ids `to` gives them. */
export function renamedResultsIn(ui: string, to: ReadonlyMap<string, string>): string {
  return ui
    .replace(RESULT_IN_PATH, (whole, prefix: string, id: string) => (to.has(id) ? prefix + to.get(id) : whole))
    .replace(QUOTED_RESULT, (whole, quote: string, id: string) => (to.has(id) ? quote + to.get(id) + quote : whole));
}
