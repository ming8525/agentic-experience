/**
 * An answer's data model is the Host's: the query results its surface binds,
 * each at `/results/<id>`, and the map's layers at `/layers` when it binds
 * them (`data-model.ts`), put in by the Host. The model writes none of it. These are the checks that keep a surface to that, and the one
 * place that fills it.
 *
 * What a binding may name is read from the results the session holds, so a
 * path that would render blank — a result that does not exist, a column its
 * rows lack — is refused while the model can still fix it. Found live as a
 * locate button refused on click, after the surface was accepted.
 */

import type { ComposedCatalog, SurfaceCheck, SurfaceProblem } from "@agentic-workspace/a2ui/catalog.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { swatchApi } from "@agentic-workspace/a2ui/swatch.js";
import { absolutePaths, componentsOf, dataWrites, eventsOf, itemArrays, templateScopes } from "@agentic-workspace/a2ui/tree.js";
import type { LayerInfo } from "@agentic-workspace/map/port.js";
import {
  LAYER_COLUMNS, LEGEND_COLUMNS, isLegendPath, layersPath, NO_ROWS, parseLayersPath, parseResultPath, resultDataModel,
  resultPath, resultsDataModel, type ResultData,
} from "@agentic-workspace/map/data-model.js";
import { parseHandle } from "@agentic-workspace/map/handles.js";
import { noSuchColumn, type ResultStore } from "@agentic-workspace/map/results.js";

/** The ids of the results a surface binds or iterates. */
export function boundResults(messages: readonly AgentToRendererMessage[]): string[] {
  return [...new Set(absolutePaths(componentsOf(messages)).flatMap((path) => parseResultPath(path)?.id ?? []))];
}

/** What a reply can refer to: presented results, individual statistics rows, and literal map-button targets. */
export function surfaceTargets(messages: readonly AgentToRendererMessage[], store: ResultStore): string[] {
  const components = componentsOf(messages);
  const bindings = absolutePaths(components).flatMap(path => {
    const named = parseResultPath(path);
    if (!named) return [];
    const result = store.get(named.id);
    const ref = result?.kind === "statistics" && named.part === "rows" && named.row !== undefined
      ? result.rows[Number(named.row)]?.ref : undefined;
    return typeof ref === "string" ? ref : named.id;
  });
  const actions = eventsOf(components).flatMap(({ name, context }) => {
    if (name !== "zoomTo" && name !== "panTo" && name !== "showOnMap" && name !== "setLayerFilter") return [];
    const handle = context?.ref ?? context?.result;
    if (typeof handle !== "string") return [];
    const named = parseHandle(handle);
    const result = named && store.get(named.id);
    return result && (named.row === undefined || result.rowConditions?.[named.row - 1]) ? [handle.trim()] : [];
  });
  return [...new Set([...bindings, ...actions])];
}

/** Whether a surface binds the map's layers. */
export function bindsLayerRows(messages: readonly AgentToRendererMessage[]): boolean {
  return absolutePaths(componentsOf(messages)).some((path) => parseLayersPath(path) !== undefined);
}

/** The surface with its results as its data model, and the map's layers (`MapSession.layersData`) when it binds them. */
export function withResults(surface: readonly AgentToRendererMessage[], results: readonly ResultData[], layers?: Record<string, unknown>): AgentToRendererMessage[] {
  const dataModel = { ...resultsDataModel(results), ...(layers && bindsLayerRows(surface) ? { layers } : {}) };
  return surface.map((message) => ("createSurface" in message
    ? { ...message, createSurface: { ...message.createSurface, dataModel } }
    : message));
}

const ROWS = resultPath("<id>", "rows");

/** Values are bound from what the queries returned; the words about them are the model's. */
const noDataWrites: SurfaceCheck = (messages) => {
  const written = dataWrites(messages);
  return written.length > 0
    ? {
      reason: `the surface writes the data model at ${written.join(", ")}`,
      advice: "Remove every $/path = ... assignment. Query results are already in the data model at the paths the query reported; bind to them. Words about them — titles, labels, a reading — are literals.",
    }
    : undefined;
};

/** The checks on a surface's bindings, against the results `store` holds and the map's `layers`. */
export function resultBindingChecks(store: ResultStore, composed: ComposedCatalog, layers: readonly LayerInfo[]): SurfaceCheck[] {
  const heldResults: SurfaceCheck = (messages) => {
    const paths = absolutePaths(componentsOf(messages));
    const outside = paths.filter((path) => parseResultPath(path) === undefined && parseLayersPath(path) === undefined);
    const held = store.list().map((result) => result.id);
    const stale = boundResults(messages).filter((id) => !held.includes(id));
    if (outside.length === 0 && stale.length === 0) return undefined;
    const reasons = [
      ...(outside.length > 0 ? [`it binds ${outside.join(", ")}, which the data model does not have: it holds only results, at ${resultPath("<id>")}, and the map's layers, at ${layersPath("rows")}`] : []),
      ...(stale.length > 0 ? [`it binds ${stale.map((id) => resultPath(id)).join(", ")}, which this conversation has no result for`] : []),
    ];
    return {
      reason: reasons.join("; "),
      advice: held.length > 0
        ? `The results so far are ${held.map((id) => `$${resultPath(id)}`).join(", ")}. Bind to those, or call queryFeatures for what you need.`
        : "No query has run yet, so there is nothing to bind. Call queryFeatures for the data first, or draw without bindings.",
    };
  };

  /**
   * Inside a template over a result's rows, or a component that reads them
   * whole, a name is a column; an absolute path names a part of the result,
   * and into its rows, a row it kept and one of that row's columns.
   */
  const knownPaths: SurfaceCheck = (messages): SurfaceProblem | undefined => {
    const problems: string[] = [];
    const components = componentsOf(messages);
    for (const reads of [...templateScopes(components, composed.catalog.componentRefMap), ...composed.reads(components)]) {
      const named = parseResultPath(reads.path);
      const result = named?.part === "rows" && named.row === undefined ? store.get(named.id) : undefined;
      if (!result) {
        const legend = isLegendPath(reads.path);
        if (reads.path !== layersPath("rows") && !legend) continue;
        const [columns, what] = legend ? [LEGEND_COLUMNS, "entry of a layer's legend"] : [LAYER_COLUMNS, "of the map's layers"];
        const reported = new Set<string>();
        for (const { componentId, name } of reads.bindings) {
          if ((columns as readonly string[]).includes(name) || reported.has(`${componentId}/${name}`)) continue;
          reported.add(`${componentId}/${name}`);
          problems.push(`component "${componentId}" reads "${name}" from each ${what}, which ${legend ? "has" : "have"}: ${columns.join(", ")}`);
        }
        continue;
      }
      const reported = new Set<string>();
      for (const { componentId, name } of reads.bindings) {
        if (result.columns.includes(name) || reported.has(`${componentId}/${name}`)) continue;
        reported.add(`${componentId}/${name}`);
        problems.push(`component "${componentId}" reads "${name}" from each row of ${reads.path}, which its rows do not have`
          + ` (${noSuchColumn(result, name)})`);
      }
    }
    for (const path of absolutePaths(components)) {
      const layer = parseLayersPath(path);
      if (layer && layer.part !== "rows") {
        problems.push(`${path} names ${layer.part ? `"${layer.part}"` : "the layers whole"}; the map's layers are bound at ${layersPath("rows")}`);
      } else if (layer?.row !== undefined && !(/^\d+$/.test(layer.row) && Number(layer.row) < layers.length)) {
        problems.push(`${path} names row "${layer.row}", but the map has layers 0 to ${layers.length - 1}`);
      } else if (layer?.column !== undefined && !(LAYER_COLUMNS as readonly string[]).includes(layer.column)) {
        problems.push(`${path} names "${layer.column}", which the map's layers do not have (they have: ${LAYER_COLUMNS.join(", ")})`);
      } else if (layer?.entryColumn !== undefined && !(layer.column === "legend" && (LEGEND_COLUMNS as readonly string[]).includes(layer.entryColumn))) {
        problems.push(`${path} names "${layer.entryColumn}", which ${layer.column === "legend" ? `a legend's entries do not have (they have: ${LEGEND_COLUMNS.join(", ")})` : `"${layer.column}" does not hold`}`);
      }
      const named = parseResultPath(path);
      const result = named && store.get(named.id);
      if (!named || !result || named.part === undefined) continue;
      // What stands in place of no rows is the Host's to draw (`withNoRows`).
      const parts = Object.keys(resultDataModel(result)).filter((part) => part !== NO_ROWS);
      if (!parts.includes(named.part)) {
        problems.push(`${path} names "${named.part}", which a result does not have (it has: ${parts.join(", ")})`);
      } else if (named.part === "rows" && named.row !== undefined && !(/^\d+$/.test(named.row) && Number(named.row) < result.rows.length)
        // The first row of a result waiting on the selection: until it comes, the Host says what to select in place of what shows it.
        && !(named.row === "0" && result.waitingOn !== undefined)) {
        problems.push(`${path} names row "${named.row}", but ${result.id} kept rows 0 to ${result.rows.length - 1}${result.waitingOn !== undefined
          ? `: it was asked on the selection, and nothing was selected. Its rows come once the user selects: bind them through a template, $${resultPath(result.id, "rows")} in a List, or the first alone at $${resultPath(result.id, "rows")}/0`
          : ""}`);
      } else if (named.part === "rows" && named.column !== undefined && !result.columns.includes(named.column)) {
        problems.push(`${path} names "${named.column}", which ${result.id}'s rows do not have (${noSuchColumn(result, named.column)})`);
      }
    }
    return problems.length > 0
      ? {
        reason: problems.join("; "),
        advice: "Inside a row template a path is relative to the row and must be one of its columns exactly, case included —"
          + ` the feature id is "objectId", whatever the layer calls its id field. One row's value is $${ROWS}/<n>/<column>;`
          + " a chart's fields are its rows' columns.",
      }
      : undefined;
  };

  /** A swatch draws a symbol the map made: an entry's of a layer's legend, by a template over it or by its path. */
  const legendSwatches: SurfaceCheck = (messages) => {
    const components = componentsOf(messages);
    const arrays = itemArrays(components, composed.catalog.componentRefMap);
    const stray = components.filter((component) => {
      if (component.component !== swatchApi.name) return false;
      const path = (component["symbol"] as { "@path"?: unknown } | undefined)?.["@path"];
      if (typeof path !== "string") return false;
      const named = path.startsWith("/") ? parseLayersPath(path) : undefined;
      return path.startsWith("/")
        ? !(named?.column === "legend" && named.entryColumn === "symbol")
        : !(path === "symbol" && isLegendPath(arrays.get(component.id) ?? ""));
    });
    return stray.length > 0
      ? {
        reason: `swatch ${stray.map((component) => `"${component.id}"`).join(", ")} binds something other than a symbol of a layer's legend`,
        advice: `Put Swatch($symbol) in a template over a layer's legend: List(_template($legend, entry)) inside one over $${layersPath("rows")},`
          + ` or over $${layersPath("rows", "<n>", "legend")}.`,
      }
      : undefined;
  };

  return [noDataWrites, heldResults, knownPaths, legendSwatches];
}
