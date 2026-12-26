/**
 * Where a Link goes and what a Picture shows, as the results hold them: an address bound from a column that holds one,
 * or a feature's own attachment, put in by the Host once a surface is accepted (`withPictures`). A model names neither
 * a feature nor its layer, and no address of an attachment reaches it or the data model.
 */

import type { SurfaceCheck } from "@agentic-workspace/a2ui/catalog.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { linkApi, webAddress } from "@agentic-workspace/a2ui/link.js";
import { pictureApi } from "@agentic-workspace/a2ui/picture.js";
import { componentsOf, itemArrays, type SurfaceComponent } from "@agentic-workspace/a2ui/tree.js";
import type { LayerInfo } from "@agentic-workspace/map/port.js";
import { parseResultPath, resultPath, type MapResult, type ResultStore } from "@agentic-workspace/map/results.js";

type ComponentRefMap = Parameters<typeof itemArrays>[1];

/** The feature result whose rows a template over `array` draws, one each; none where it is not one. */
function featureRowsOf(array: string | undefined, store: ResultStore): MapResult | undefined {
  const named = array ? parseResultPath(array) : undefined;
  const result = named?.part === "rows" && named.row === undefined ? store.get(named.id) : undefined;
  return result?.kind === "features" ? result : undefined;
}

/** The values a bound path reads in the rows held: a column of each row of its template, or one row's; none where it reads no row. */
function heldValues(path: string, array: string | undefined, store: ResultStore): readonly unknown[] | undefined {
  if (path.startsWith("/")) {
    const named = parseResultPath(path);
    const row = named?.part === "rows" && named.row !== undefined && named.column !== undefined ? store.get(named.id)?.rows[Number(named.row)] : undefined;
    return row ? [row[named!.column!]] : undefined;
  }
  const named = array ? parseResultPath(array) : undefined;
  const rows = named?.part === "rows" && named.row === undefined ? store.get(named.id)?.rows : undefined;
  return rows && rows.length > 0 && !path.includes("/") ? rows.map((row) => row[path]) : undefined;
}

const boundPath = (value: unknown): string | undefined => {
  const path = (value as { "@path"?: unknown } | null)?.["@path"];
  return typeof path === "string" ? path : undefined;
};

/** The checks on what a Link or a Picture is drawn from, against the results `store` holds and the map's `layers`. */
export function addressChecks(store: ResultStore, refs: ComponentRefMap, layers: readonly LayerInfo[]): SurfaceCheck[] {
  /** A bound address is a column that holds one, in the rows held: one that holds none would draw nothing. */
  const boundAddresses: SurfaceCheck = (messages) => {
    const components = componentsOf(messages);
    const arrays = itemArrays(components, refs);
    const wrong = components.flatMap((component) => {
      if (component.component !== linkApi.name && component.component !== pictureApi.name) return [];
      const path = boundPath(component["url"]);
      const values = path === undefined ? undefined : heldValues(path, arrays.get(component.id), store);
      return values && !values.some((value) => webAddress(value)) ? [`${component.component} "${component.id}" binds its url to ${path}, which holds no web address`] : [];
    });
    return wrong.length > 0
      ? { reason: wrong.join("; "), advice: "Bind url to a column whose values are whole http or https addresses, or leave the Link or Picture out." }
      : undefined;
  };

  /** A row's attachment is its feature's, so it stands in a template over a result of features whose layer holds attachments. */
  const attachments: SurfaceCheck = (messages) => {
    const components = componentsOf(messages);
    const arrays = itemArrays(components, refs);
    const holding = layers.filter((layer) => layer.attachments).map((layer) => `"${layer.title}"`);
    const wrong = components.flatMap((component) => {
      if (component.component !== pictureApi.name || component["attachment"] !== true) return [];
      const result = featureRowsOf(arrays.get(component.id), store);
      if (!result) return [`Picture "${component.id}" shows an attachment outside a List template over a result's feature rows`];
      const layer = layers.find((each) => each.id === result.layerId);
      return layer?.attachments ? [] : [`Picture "${component.id}" shows an attachment of "${layer?.title ?? result.layerId}", which holds none`];
    });
    return wrong.length > 0
      ? {
        reason: wrong.join("; "),
        advice: `Put Picture(attachment=true) in a List template over $${resultPath("<id>", "rows")} of a feature query on a layer that holds`
          + ` attachments (${holding.length > 0 ? holding.join(", ") : "none of the map's does"}), or leave it out.`,
      }
      : undefined;
  };

  return [boundAddresses, attachments];
}

/** Each Picture of a row's attachment given whose it is: its rows' layer, and the row's feature, bound. */
export function withPictures(messages: readonly AgentToRendererMessage[], store: ResultStore, refs: ComponentRefMap): AgentToRendererMessage[] {
  const arrays = itemArrays(componentsOf(messages), refs);
  const attached = (component: SurfaceComponent): SurfaceComponent => {
    if (component.component !== pictureApi.name || component["attachment"] !== true) return component;
    const result = featureRowsOf(arrays.get(component.id), store);
    return result ? { ...component, layer: result.layerId, feature: { "@path": "objectId" } } : component;
  };
  return messages.map((message) => {
    const record = message as unknown as Record<string, { components?: SurfaceComponent[] } | undefined>;
    const key = record["createSurface"]?.components ? "createSurface" : record["updateComponents"]?.components ? "updateComponents" : undefined;
    if (!key) return message;
    const body = record[key]!;
    return { ...message, [key]: { ...body, components: body.components!.map(attached) } } as unknown as AgentToRendererMessage;
  });
}
