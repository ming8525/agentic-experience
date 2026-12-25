/**
 * What stands where a result's rows would be while it has none: the Host's line (`NO_ROWS`), what they wait on or that
 * nothing matched, never a model's. Put in once a surface is accepted, around each List, Table or chart that draws one
 * result's rows, so a panel asked again says what holds then; a model was asked to word what to do while nothing is
 * selected, and its words stayed once something was.
 */

import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { chartDataPaths } from "@agentic-workspace/a2ui/chart.js";
import { noRowsApi } from "@agentic-workspace/a2ui/row-state.js";
import { tableApi, tableRowsPath } from "@agentic-workspace/a2ui/table.js";
import type { SurfaceComponent } from "@agentic-workspace/a2ui/tree.js";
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

/** The surface with each part that draws a result's rows standing under a `NoRows`, which takes its id. */
export function withNoRows(messages: readonly AgentToRendererMessage[]): AgentToRendererMessage[] {
  return messages.map((message) => {
    const record = message as unknown as Record<string, { components?: SurfaceComponent[] } | undefined>;
    const key = record["createSurface"]?.components ? "createSurface" : record["updateComponents"]?.components ? "updateComponents" : undefined;
    if (!key) return message;
    const body = record[key]!;
    const ids = new Set(body.components!.map((component) => component.id));
    const components = body.components!.flatMap((component) => {
      const id = rowsDrawn(component);
      if (id === undefined) return [component];
      let own = `${component.id}_rows`;
      while (ids.has(own)) own = `${own}_`;
      ids.add(own);
      return [{ id: component.id, component: noRowsApi.name, child: own, line: { "@path": resultPath(id, NO_ROWS) } }, { ...component, id: own }];
    });
    return { ...message, [key]: { ...body, components } } as unknown as AgentToRendererMessage;
  });
}
