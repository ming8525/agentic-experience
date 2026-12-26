/**
 * A layer's legend, read from its renderer when the map opens: an entry per
 * class of symbols, with the label the map's author gave it and the symbol
 * drawn by the SDK as an image. Visual variables (colour and size ramps) and
 * renderers with no classes (heatmap, dot density) give no entries.
 */

import type FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import type SubtypeSublayer from "@arcgis/core/layers/support/SubtypeSublayer.js";
import * as symbolUtils from "@arcgis/core/symbols/support/symbolUtils.js";

import type { LegendEntry } from "../port.js";

type Symbol = Parameters<typeof symbolUtils.renderPreviewHTML>[0];

/** What the renderer names: each class's label and symbol, the default last. */
function classes(layer: FeatureLayer | SubtypeSublayer): { label: string; symbol: Symbol | null | undefined }[] {
  const renderer = layer.renderer;
  if (!renderer) return [];
  const fallback = "defaultSymbol" in renderer && renderer.defaultSymbol
    ? [{ label: renderer.defaultLabel ?? "Others", symbol: renderer.defaultSymbol as Symbol }]
    : [];
  switch (renderer.type) {
    case "simple":
      // One symbol is labelled by the layer's title above it, as a legend shows it, unless the map's author wrote a label.
      return [{ label: renderer.label ?? "", symbol: renderer.symbol as Symbol }];
    case "unique-value": {
      const groups = renderer.uniqueValueGroups?.flatMap((group) => group.classes ?? []) ?? [];
      const infos = groups.length > 0
        ? groups.map((each) => ({ label: each.label ?? "", symbol: each.symbol as Symbol }))
        : (renderer.uniqueValueInfos ?? []).map((info) => ({ label: info.label ?? String(info.value ?? ""), symbol: info.symbol as Symbol }));
      return [...infos, ...fallback];
    }
    case "class-breaks":
      return [
        ...(renderer.classBreakInfos ?? []).map((info) => ({ label: info.label ?? `${info.minValue} – ${info.maxValue}`, symbol: info.symbol as Symbol })),
        ...fallback,
      ];
    default:
      return [];
  }
}

/** The preview the SDK draws, as an image: its SVG, its canvas, or an image already inline; "" for anything else. */
function asImage(preview: HTMLElement | null | undefined): string {
  if (!preview) return "";
  const svg = preview instanceof SVGElement ? preview : preview.querySelector("svg");
  if (svg) return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  const canvas = preview instanceof HTMLCanvasElement ? preview : preview.querySelector("canvas");
  if (canvas) return canvas.toDataURL("image/png");
  const image = preview instanceof HTMLImageElement ? preview : preview.querySelector("img");
  // An image the service holds is not fetched again: it may need the sign-in, which only a service request carries.
  return image?.src.startsWith("data:image/") ? image.src : "";
}

/** The layer's legend; none when its renderer cannot be read, as the map opens either way. */
export async function legendOf(layer: FeatureLayer | SubtypeSublayer): Promise<LegendEntry[]> {
  try {
    return await Promise.all(classes(layer).map(async ({ label, symbol }) => ({
      label,
      symbol: symbol ? asImage(await symbolUtils.renderPreviewHTML(symbol).catch(() => null)) : "",
    })));
  } catch {
    return [];
  }
}
