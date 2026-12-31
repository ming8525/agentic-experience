/**
 * A surface's data model, which the Host owns: each result at `/results/<id>`, each input at `/inputs/<name>`, the map's
 * layers at `/layers`; their paths, written and read back, and what each holds.
 */

import type { LayerInfo, MapPort } from "./port.js";
import { NO_FILTER, type MapResult } from "./results.js";

const RESULTS = "/results/";

/** Where a result sits in a surface's data model, or a part of it: `resultPath("r1", "rows")`. */
export function resultPath(id: string, ...parts: readonly (string | number)[]): string {
  return [`${RESULTS}${id}`, ...parts].join("/");
}

/** A data-model path read back: which result, and the part, row and column it names. Undefined outside the results. */
export function parseResultPath(path: string): { readonly id: string; readonly part?: string; readonly row?: string; readonly column?: string } | undefined {
  if (!path.startsWith(RESULTS)) return undefined;
  const [id, part, row, column] = path.slice(RESULTS.length).split("/");
  if (!id) return undefined;
  return { id, ...(part ? { part } : {}), ...(row ? { row } : {}), ...(column ? { column } : {}) };
}

/**
 * A surface's inputs, beside the results and the layers, each under its name: `/inputs/<name>/value`, what the user's
 * hand set (a value, several, or a text typed), `/inputs/<name>/drawn`, the Host's words for the shape drawn, and
 * `/inputs/<name>/distance`, how far from it a user asks. The Host binds an AttributeInput or a Draw there; only the user's
 * hand writes them, and no query reads them until Run takes them. Beside them the Host's own, which only it writes and
 * nothing sends: `/inputs/<name>/options`, the values to pick, and `/inputs/<name>/suggested`, those for a text typed.
 */
const INPUTS = "/inputs";

/** The parts of an input in a surface's data model. */
export type InputPart = "value" | "drawn" | "distance" | "options" | "suggested";

/** Where a part of input `name` sits in a surface's data model. */
export function inputPath(name: string, part: InputPart): string {
  return `${INPUTS}/${name}/${part}`;
}

/** What of a result a surface is given, which one kept with a saved workspace holds too. */
export type ResultData = Pick<MapResult, "id" | "description" | "total" | "rows" | "waitingOn" | "layerFilter">;

/** The data model a surface is given: every result it binds, each at its path. */
export function resultsDataModel(results: readonly ResultData[]): Record<string, unknown> {
  return { results: Object.fromEntries(results.map((result) => [result.id, resultDataModel(result)])) };
}

/**
 * Where a result says, in the Host's words, what stands in place of its rows when it has none: what it waits on, or that
 * nothing matched; empty when it has rows. What draws its rows draws it instead (`withNoRows`); no model is told it.
 */
export const NO_ROWS = "none";

/** What a result with no rows shows in their place; empty when it has rows. */
export function noRowsLine(result: Pick<MapResult, "rows" | "waitingOn">): string {
  if (result.rows.length > 0) return "";
  return result.waitingOn !== undefined ? `Select features of “${result.waitingOn}”.` : "No results.";
}

/**
 * What a surface binds: the rows, and enough to label them honestly — with the
 * filter they are under, when they ran inside one; empty when the layer had
 * none, so no words of the Host's land in an answer's language. Beside them,
 * what the Host draws in their place when there are none (`NO_ROWS`).
 */
export function resultDataModel(result: ResultData): Record<string, unknown> {
  return {
    description: result.description,
    total: result.total,
    shown: result.rows.length,
    rows: result.rows,
    [NO_ROWS]: noRowsLine(result),
    ...(result.layerFilter !== undefined ? { filter: result.layerFilter === NO_FILTER ? "" : result.layerFilter } : {}),
  };
}

/**
 * The map's layers, beside the results: each surface that binds them is given
 * them as the map has them, and a panel keeps them so, whoever shows or hides
 * one. Not a query, so nothing about them is ever asked again or saved.
 */
const LAYERS = "/layers";

/** What each row of the map's layers has: its id, its title, the group holding it ("" when none), whether it is drawn, its legend. */
export const LAYER_COLUMNS = ["layer", "title", "group", "shown", "legend"] as const;

/** What each entry of a layer's legend has: its label, and its symbol as an image (`LegendEntry`). */
export const LEGEND_COLUMNS = ["label", "symbol"] as const;

/** Where the map's layers sit in a surface's data model, or a part of them: `layersPath("rows")`. */
export function layersPath(...parts: readonly (string | number)[]): string {
  return [LAYERS, ...parts].join("/");
}

/**
 * A data-model path read back, when it names the map's layers: the part, row and column it names, and into a row's
 * legend, the entry and its column. A row is `*` where the path is any row's, as inside a template over them.
 */
export function parseLayersPath(path: string): {
  readonly part?: string; readonly row?: string; readonly column?: string; readonly entry?: string; readonly entryColumn?: string;
} | undefined {
  if (path !== LAYERS && !path.startsWith(`${LAYERS}/`)) return undefined;
  const [part, row, column, entry, entryColumn] = path.slice(LAYERS.length + 1).split("/");
  return {
    ...(part ? { part } : {}), ...(row ? { row } : {}), ...(column ? { column } : {}),
    ...(entry ? { entry } : {}), ...(entryColumn ? { entryColumn } : {}),
  };
}

/** Whether a path, as a template iterates it, is a layer's legend: `/layers/rows/<n>/legend`, or `*` for each row's. */
export function isLegendPath(path: string): boolean {
  const named = parseLayersPath(path);
  return named?.part === "rows" && named.row !== undefined && named.column === "legend" && named.entry === undefined;
}

/** Whether a surface's source binds the map's layers. */
export function bindsLayers(ui: string): boolean {
  return /\$\/layers(?![\w])/.test(ui);
}

/**
 * The map's layers as a surface binds them: a row each. `followed`, where a panel keeps them as the map has them, also
 * which rows are shown (`selected`, by position, as a Check reads it); a surface drawn once, as in the chat, is not told,
 * so its checks draw no box.
 */
export function layersDataModel(
  layers: readonly LayerInfo[], map: Pick<MapPort, "isVisible" | "legend">, followed = false,
): Record<string, unknown> {
  const rows = layers.map((layer) => ({
    layer: layer.id, title: layer.title, group: layer.group ?? "", shown: map.isVisible(layer.id), legend: map.legend(layer.id),
  }));
  return { rows, ...(followed ? { selected: rows.flatMap((row, at) => (row.shown ? [at] : [])) } : {}) };
}
