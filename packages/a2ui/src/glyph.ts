/**
 * `Glyph`, a macro: a small icon before a value, as a hint of what it is — a
 * date, a place, a state. The model names one of the app's icons; it expands
 * to the basic catalog's `Icon` with that icon's path, which the Host fills.
 *
 * The model never writes `Icon` itself (`writes`, `createSendUi`): a named
 * Material icon needs a font the page does not load, and a path a model
 * draws by hand is a guess at coordinates, written out on every use. Choosing
 * from a set keeps the icons one style and an answer's text short.
 */

import { z } from "./catalog.js";
import type { Macro } from "./macro.js";

/** Icons by name, each an SVG path on a 24 × 24 view box. */
export type GlyphSet = Readonly<Record<string, string>>;

export function glyph(icons: GlyphSet): Macro {
  const names = Object.keys(icons);
  if (names.length === 0) throw new Error("a glyph needs at least one icon");
  return {
    api: {
      name: "Glyph",
      schema: z.object({
        name: z.enum(names as [string, ...string[]]).describe("The icon, by what it stands for."),
      }).strict().describe("A small icon before a value, hinting what it is: Row([Glyph(\"date\"), Text(...)])."),
    },
    writes: ["Icon"],
    expand(props, id) {
      return [{ id, component: "Icon", name: { svgPath: icons[props["name"] as string]! } }];
    },
  };
}
