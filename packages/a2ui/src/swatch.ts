/**
 * A symbol of the map, as an image the app made: a legend's swatch. It only
 * binds one; a model never writes an image, so a written value is refused, and
 * what it may bind is the app's to say (`SurfaceCheck`s of the app). Drawn
 * only when the value is an inline image. Schema here, React half in `SwatchView.tsx`.
 */

import type { CatalogPart, SurfaceCheck } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import { componentsOf } from "./tree.js";

export const swatchApi = {
  name: "Swatch" as const,
  schema: z.object({
    symbol: CommonSchemas.DynamicString.describe("A symbol the app gives, bound: $symbol in a template over a layer's legend."),
  }).strict().describe("A symbol of the map, as the map draws it."),
};

/** Whether a value is an image a swatch draws: one held inline, never fetched. */
export function isSwatchImage(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("data:image/");
}

/** A swatch binds its symbol; it never holds one. */
const bound: SurfaceCheck = (messages) => {
  const written = componentsOf(messages).filter((component) => {
    if (component.component !== swatchApi.name) return false;
    const symbol = component["symbol"] as { "@path"?: unknown } | undefined;
    return typeof symbol?.["@path"] !== "string";
  });
  return written.length > 0
    ? {
      reason: `swatch ${written.map((component) => `"${component.id}"`).join(", ")} writes its symbol, which only the app gives`,
      advice: "Bind it: Swatch($symbol), in a template over a layer's legend.",
    }
    : undefined;
};

/** Swatches, as a part any app's catalog may add (`composeCatalog`). */
export const SWATCH: CatalogPart = {
  components: [swatchApi],
  checks: [bound],
  instructions: "Swatch($symbol) draws a symbol of the map, as its legend shows it, bound from an entry of a layer's legend.",
};
