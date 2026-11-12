/**
 * What an app's answers may be drawn with: what every map app has — the
 * layout part, the display primitives (`display.ts`), an icon button with
 * the map's icons and glyphs (`map-icons.ts`) — plus the catalogs its
 * definition names. The agent passes the schemas, the page its React
 * implementations of them by name; both compose the catalog from the same
 * names, so the model is told, checked against and drawn with the same one.
 *
 * A surface names one catalog, so an app's are merged, and the id says what
 * went into it.
 */

import { composeCatalog, type Catalog, type CatalogPart, type ComponentApi } from "@agentic-workspace/a2ui/catalog.js";
import { CHART } from "@agentic-workspace/a2ui/chart.js";
import { DISPLAY, DISPLAY_MACROS } from "@agentic-workspace/a2ui/display.js";
import { glyph } from "@agentic-workspace/a2ui/glyph.js";
import { iconButtonApi } from "@agentic-workspace/a2ui/icon-button.js";
import type { Macro } from "@agentic-workspace/a2ui/macro.js";
import { FORMAT, LAYOUT } from "@agentic-workspace/a2ui/parts.js";
import type { AppCatalogName } from "@agentic-workspace/definition/app-definition.js";

import { GLYPH_INSTRUCTIONS, GLYPHS, MAP_ICON_INSTRUCTIONS, MAP_ICONS } from "./map-icons.js";

export const MAP_APP_CATALOG_ID = "map-app";

const GLYPH = glyph(GLYPHS);

/** Components of every app's catalog that `send_ui` expands before anything sees them. */
export const ANSWER_MACROS: readonly Macro[] = [...DISPLAY_MACROS, GLYPH];

/** What each catalog an app may name adds. */
export const APP_CATALOG_PARTS: Record<AppCatalogName, CatalogPart> = {
  chart: CHART,
  format: FORMAT,
};

export function answerCatalog<T extends ComponentApi = ComponentApi>(
  catalogs: readonly AppCatalogName[] = [],
  /** Implementations to draw with, each replacing the schema of its name. */
  implementations: readonly ComponentApi[] = [],
): Catalog<T> {
  const names = [...new Set(catalogs)].sort();
  const drawn = (part: CatalogPart): CatalogPart => ({
    ...part,
    components: part.components?.map((entry) => (typeof entry === "string" ? entry : implementations.find(({ name }) => name === entry.name) ?? entry)),
  });
  return composeCatalog<T>([MAP_APP_CATALOG_ID, ...names].join("+"), [
    LAYOUT,
    DISPLAY,
    { components: [iconButtonApi(MAP_ICONS)], instructions: MAP_ICON_INSTRUCTIONS },
    // Icon is drawn but only Glyph writes it; the model is not told it (`createSendUi`).
    { components: ["Icon", GLYPH.api], instructions: GLYPH_INSTRUCTIONS },
    ...names.map((name) => APP_CATALOG_PARTS[name]),
  ].map(drawn));
}
