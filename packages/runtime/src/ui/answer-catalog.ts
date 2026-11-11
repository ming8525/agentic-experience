/**
 * What an app's answers may be drawn with: what every map app has — the
 * layout part and an icon button with the map's icons — plus the catalogs its
 * definition names. The agent passes the icon button's schema, the page its
 * React implementation; both compose the catalog from the same names, so the
 * model is told, checked against and drawn with the same one.
 *
 * A surface names one catalog, so an app's are merged, and the id says what
 * went into it.
 */

import { composeCatalog, type Catalog, type CatalogPart, type ComponentApi } from "@agentic-workspace/a2ui/catalog.js";
import { iconButtonApi } from "@agentic-workspace/a2ui/icon-button.js";
import { FORMAT, LAYOUT } from "@agentic-workspace/a2ui/parts.js";
import type { AppCatalogName } from "@agentic-workspace/definition/app-definition.js";

import { MAP_ICON_INSTRUCTIONS, MAP_ICONS } from "./map-icons.js";

export const MAP_APP_CATALOG_ID = "map-app";

/** What each catalog an app may name adds. */
export const APP_CATALOG_PARTS: Record<AppCatalogName, CatalogPart> = {
  format: FORMAT,
};

export function answerCatalog<T extends ComponentApi = ComponentApi>(
  catalogs: readonly AppCatalogName[] = [],
  iconButton: ComponentApi = iconButtonApi(MAP_ICONS),
): Catalog<T> {
  const names = [...new Set(catalogs)].sort();
  return composeCatalog<T>([MAP_APP_CATALOG_ID, ...names].join("+"), [
    LAYOUT,
    { components: [iconButton], instructions: MAP_ICON_INSTRUCTIONS },
    ...names.map((name) => APP_CATALOG_PARTS[name]),
  ]);
}
