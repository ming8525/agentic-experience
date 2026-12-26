/**
 * What stands where a result's rows would be while it has none: the Host's line (`NO_ROWS`), what they wait on or that
 * nothing matched, never a model's. Put in once a surface is accepted, around each List, Table or chart that draws one
 * result's rows, and around each part that shows a row of one by its place (a Details of the feature selected, a Stat of
 * its value), so a panel asked again says what holds then; a model was asked to word what to do while nothing is
 * selected, and its words stayed once something was, and a Details of a selection holding nothing drew its labels blank.
 */

import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { chartDataPaths } from "@agentic-workspace/a2ui/chart.js";
import { noRowsApi } from "@agentic-workspace/a2ui/row-state.js";
import { tableApi, tableRowsPath } from "@agentic-workspace/a2ui/table.js";
import { absolutePaths, childIds, itemArrays, type SurfaceComponent } from "@agentic-workspace/a2ui/tree.js";
import { NO_ROWS, parseResultPath, resultPath } from "@agentic-workspace/map/results.js";

/** The result whose rows, whole, a component draws: a List's template, a Table's rows, every data of a chart. */
function rowsDrawn(component: SurfaceComponent): string | undefined {
  const children = component["children"] as { path?: unknown } | undefined;
  const paths = component.component === "List" ? (typeof children?.path === "string" ? [children.path] : [])
    : component.component === tableApi.name ? [tableRowsPath(component)].filter((path) => path !== undefined)
    : chartDataPaths(component) ?? [];
  const ids = paths.map((path) => {
    const named = parseResultPath(path);
    return named?.part === "rows" && named.row === undefined ? named.id : undefined;
  });
  return ids.length > 0 && ids.every((id) => id === ids[0]) ? ids[0] : undefined;
}

/**
 * The parts that show a row of a result by its place, each with the result: the highest that binds one result alone,
 * a row of it so, and holds no heading, which says what the part is whatever its rows; none in a template, which reads
 * its own row.
 */
function rowsPlaced(components: readonly SurfaceComponent[], refs: ComponentRefMap): Map<string, string> {
  const byId = new Map(components.map((component) => [component.id, component]));
  const templated = itemArrays(components, refs);
  const parents = new Map<string, string>();
  for (const component of components) for (const child of childIds(component, refs)) if (!parents.has(child)) parents.set(child, component.id);
  // What each part binds, with all it holds: the result, or none where it binds several or anything else.
  const reads = new Map<string, { readonly result?: string; readonly row: boolean; readonly alone: boolean }>();
  const readOf = (id: string, seen = new Set<string>()): { readonly result?: string; readonly row: boolean; readonly alone: boolean } => {
    const known = reads.get(id);
    if (known) return known;
    const component = byId.get(id);
    if (!component || seen.has(id)) return { row: false, alone: false };
    seen.add(id);
    const own = absolutePaths([component]).map(parseResultPath);
    const held = childIds(component, refs).map((child) => readOf(child, seen));
    const results = new Set([...own.map((path) => path?.id), ...held.map((each) => each.result)].filter((each) => each !== undefined));
    const read = {
      ...(results.size === 1 ? { result: [...results][0]! } : {}),
      row: own.some((path) => path?.part === "rows" && path.row !== undefined) || held.some((each) => each.row),
      alone: results.size <= 1 && own.every((path) => path?.part === "rows" && path.row !== undefined) && held.every((each) => each.alone)
        && component.component !== "Heading" && rowsDrawn(component) === undefined && !templated.has(id),
    };
    reads.set(id, read);
    return read;
  };
  const placed = (id: string) => {
    const read = readOf(id);
    return read.row && read.alone && read.result !== undefined;
  };
  return new Map(components.flatMap((component) => {
    const parent = parents.get(component.id);
    return placed(component.id) && !(parent !== undefined && placed(parent)) ? [[component.id, readOf(component.id).result!] as const] : [];
  }));
}

type ComponentRefMap = Parameters<typeof childIds>[1];

/** The surface with each part that draws a result's rows, or shows a row of one by its place, standing under a `NoRows`, which takes its id. */
export function withNoRows(messages: readonly AgentToRendererMessage[], refs: ComponentRefMap): AgentToRendererMessage[] {
  return messages.map((message) => {
    const record = message as unknown as Record<string, { components?: SurfaceComponent[] } | undefined>;
    const key = record["createSurface"]?.components ? "createSurface" : record["updateComponents"]?.components ? "updateComponents" : undefined;
    if (!key) return message;
    const body = record[key]!;
    const ids = new Set(body.components!.map((component) => component.id));
    const placed = rowsPlaced(body.components!, refs);
    const components = body.components!.flatMap((component) => {
      const id = rowsDrawn(component) ?? placed.get(component.id);
      if (id === undefined) return [component];
      let own = `${component.id}_rows`;
      while (ids.has(own)) own = `${own}_`;
      ids.add(own);
      return [{ id: component.id, component: noRowsApi.name, child: own, line: { "@path": resultPath(id, NO_ROWS) } }, { ...component, id: own }];
    });
    return { ...message, [key]: { ...body, components } } as unknown as AgentToRendererMessage;
  });
}
