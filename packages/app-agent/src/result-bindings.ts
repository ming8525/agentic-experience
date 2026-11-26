/**
 * An answer's data model is the Host's: the query results its surface binds,
 * each at `/results/<id>` (`results.ts`), put in by the Host. The model writes
 * none of it. These are the checks that keep a surface to that, and the one
 * place that fills it.
 *
 * What a binding may name is read from the results the session holds, so a
 * path that would render blank — a result that does not exist, a column its
 * rows lack — is refused while the model can still fix it. Found live as a
 * locate button refused on click, after the surface was accepted.
 */

import type { ComposedCatalog, SurfaceCheck, SurfaceProblem } from "@agentic-workspace/a2ui/catalog.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { absolutePaths, componentsOf, dataWrites, eventsOf, templateScopes } from "@agentic-workspace/a2ui/tree.js";
import { parseResultPath, resultDataModel, resultPath, resultsDataModel, type MapResult, type ResultStore } from "@agentic-workspace/map/results.js";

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
    if (name !== "zoomTo" && name !== "setLayerFilter") return [];
    const handle = context?.ref ?? context?.result;
    if (typeof handle !== "string") return [];
    const match = /^(r\d+)(?:\/([1-9]\d*))?$/.exec(handle.trim());
    const result = match && store.get(match[1]!);
    return result && (!match[2] || result.rowConditions?.[Number(match[2]) - 1]) ? [handle.trim()] : [];
  });
  return [...new Set([...bindings, ...actions])];
}

/** The surface with its results as its data model. */
export function withResults(surface: readonly AgentToRendererMessage[], results: readonly MapResult[]): AgentToRendererMessage[] {
  const dataModel = resultsDataModel(results);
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

/** The checks on a surface's bindings, against the results `store` holds. */
export function resultBindingChecks(store: ResultStore, composed: ComposedCatalog): SurfaceCheck[] {
  const heldResults: SurfaceCheck = (messages) => {
    const paths = absolutePaths(componentsOf(messages));
    const outside = paths.filter((path) => parseResultPath(path) === undefined);
    const held = store.list().map((result) => result.id);
    const stale = boundResults(messages).filter((id) => !held.includes(id));
    if (outside.length === 0 && stale.length === 0) return undefined;
    const reasons = [
      ...(outside.length > 0 ? [`it binds ${outside.join(", ")}, which the data model does not have: it holds only results, at ${resultPath("<id>")}`] : []),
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
      if (!result) continue;
      const reported = new Set<string>();
      for (const { componentId, name } of reads.bindings) {
        if (result.columns.includes(name) || reported.has(`${componentId}/${name}`)) continue;
        reported.add(`${componentId}/${name}`);
        problems.push(`component "${componentId}" reads "${name}" from each row of ${reads.path}, which its rows do not have`
          + ` (each row has: ${result.columns.join(", ")})`);
      }
    }
    for (const path of absolutePaths(components)) {
      const named = parseResultPath(path);
      const result = named && store.get(named.id);
      if (!named || !result || named.part === undefined) continue;
      const parts = Object.keys(resultDataModel(result));
      if (!parts.includes(named.part)) {
        problems.push(`${path} names "${named.part}", which a result does not have (it has: ${parts.join(", ")})`);
      } else if (named.part === "rows" && named.row !== undefined && !(/^\d+$/.test(named.row) && Number(named.row) < result.rows.length)) {
        problems.push(`${path} names row "${named.row}", but ${result.id} kept rows 0 to ${result.rows.length - 1}`);
      } else if (named.part === "rows" && named.column !== undefined && !result.columns.includes(named.column)) {
        problems.push(`${path} names "${named.column}", which ${result.id}'s rows do not have (each row has: ${result.columns.join(", ")})`);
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

  return [noDataWrites, heldResults, knownPaths];
}
