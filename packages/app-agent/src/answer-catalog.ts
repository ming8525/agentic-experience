/**
 * What an app's answers may be drawn with: what every map app has — the
 * layout part, the display primitives (`display.ts`), a table, a filter control, an icon button with
 * the map's icons and glyphs (`map-icons.ts`) — plus the catalogs its
 * definition names. The agent passes the schemas, the page its React
 * implementations of them by name; both compose the catalog from the same
 * names, so the model is told, checked against and drawn with the same one.
 *
 * A surface names one catalog, so an app's are merged, and the id says what
 * went into it. Each part brings what goes with its components — macros,
 * checks, examples — so nothing that composes them names a component.
 */

import { arcadeFunction, type ArcadeEngine } from "@agentic-workspace/a2ui/arcade.js";
import { composeCatalog, drawnWith, type CatalogPart, type ComponentApi, type ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { CHART } from "@agentic-workspace/a2ui/chart.js";
import { CHECK } from "@agentic-workspace/a2ui/check.js";
import { FIELD_ROWS, FIELD_TEXT, fieldRowsFunction, fieldTextFunction } from "@agentic-workspace/a2ui/field-text.js";
import { inputs } from "@agentic-workspace/a2ui/inputs.js";
import { SWATCH } from "@agentic-workspace/a2ui/swatch.js";
import { LINK } from "@agentic-workspace/a2ui/link.js";
import { PICTURE } from "@agentic-workspace/a2ui/picture.js";
import { ARCADE_USES, DISPLAY } from "@agentic-workspace/a2ui/display.js";
import { glyph } from "@agentic-workspace/a2ui/glyph.js";
import { countApi, noRowsApi } from "@agentic-workspace/a2ui/row-state.js";
import { section } from "@agentic-workspace/a2ui/section.js";
import { iconButtonApi } from "@agentic-workspace/a2ui/icon-button.js";
import { FORMAT, LAYOUT } from "@agentic-workspace/a2ui/parts.js";
import { FILTER } from "@agentic-workspace/a2ui/filter.js";
import { TABLE, tableApi } from "@agentic-workspace/a2ui/table.js";
import { createSendUi } from "@agentic-workspace/a2ui/express.js";
import { componentsOf, functionsCalled, type SurfaceComponent } from "@agentic-workspace/a2ui/tree.js";
import { APP_CATALOGS, type AppCatalogName } from "@agentic-workspace/definition/app-definition.js";
import { parseResultPath, resultPath } from "@agentic-workspace/map/data-model.js";

import { MAP_APP_SHAPES } from "./answer-shapes.js";
import { GLYPH_INSTRUCTIONS, GLYPHS, MAP_ICON_INSTRUCTIONS, MAP_ICONS, RUN_ICONS } from "./map-icons.js";

export const MAP_APP_CATALOG_ID = "map-app";

/** What each catalog an app may name adds. */
export const APP_CATALOG_PARTS: Record<AppCatalogName, CatalogPart> = {
  chart: CHART,
  format: FORMAT,
};

/** An app's catalog, with the Arcade engine its `arcade` values run on: none where nothing can run them, and they are refused. */
export interface AnswerCatalog<T extends ComponentApi = ComponentApi> extends ComposedCatalog<T> {
  readonly arcade?: ArcadeEngine;
}

/** A Section counts a result's rows, and only those: where its shown and total sit. */
const SECTION = section((path) => {
  const read = parseResultPath(path);
  return read?.part === "rows" && read.row === undefined ? { shown: resultPath(read.id, "shown"), total: resultPath(read.id, "total") } : undefined;
}, `$${resultPath("<id>", "rows")}`);

const ARCADE_INSTRUCTIONS = "arcade(\"<Arcade expression>\") sets a value for each row of a List template or a Table, from the row:"
  + ` $feature is the row, $feature.<column> its values. It stands only as ${ARCADE_USES}.`
  + " When(...) chooses among several. Strings in it take single quotes.";

export function answerCatalog<T extends ComponentApi = ComponentApi>(
  catalogs: readonly AppCatalogName[] = [],
  /** Implementations to draw with, each replacing the schema of its name. */
  implementations: readonly ComponentApi[] = [],
  /** What `arcade` values run on: the SDK's, in the page. */
  arcade?: ArcadeEngine,
): AnswerCatalog<T> {
  const names = [...new Set(catalogs)].sort();
  const composed = composeCatalog<T>([MAP_APP_CATALOG_ID, ...names].join("+"), [
    LAYOUT,
    DISPLAY,
    TABLE,
    FILTER,
    CHECK,
    SWATCH,
    LINK,
    PICTURE,
    inputs(RUN_ICONS),
    { components: [iconButtonApi(MAP_ICONS)], instructions: MAP_ICON_INSTRUCTIONS },
    // Icon is drawn but only Glyph writes it; the model is not told it (`createSendUi`).
    { components: ["Icon"], macros: [glyph(GLYPHS)], instructions: GLYPH_INSTRUCTIONS },
    // What the Host says of a result's rows where they are drawn: written by Section and `withNoRows`, never told.
    { components: [noRowsApi, countApi], macros: [SECTION], writes: [noRowsApi.name] },
    { functions: [arcadeFunction(arcade)], instructions: ARCADE_INSTRUCTIONS },
    // How a value is drawn, as the map shows its field: put in by `withFieldFormats`, never told.
    { functions: [fieldTextFunction, fieldRowsFunction], writes: [FIELD_TEXT, FIELD_ROWS] },
    { examples: MAP_APP_SHAPES },
    ...names.map((name) => APP_CATALOG_PARTS[name]),
  ].map(drawnWith(implementations)));
  return arcade ? { ...composed, arcade } : composed;
}

/** Each name a part brings, as a surface names it once its macros are expanded. */
function partNames(part: CatalogPart): Set<string> {
  const name = (entry: string | { readonly name: string }) => (typeof entry === "string" ? entry : entry.name);
  return new Set([
    ...(part.components ?? []).map(name), ...(part.functions ?? []).map(name),
    ...(part.macros ?? []).flatMap((macro) => [macro.api.name, ...(macro.writes ?? [])]),
  ]);
}

/**
 * The catalogs a surface's Express draws with: the ones whose components or
 * functions it names. Read compiled against every catalog, so a name in its
 * text is not taken for one; Express that does not compile draws with none.
 */
export function catalogsDrawn(ui: string): AppCatalogName[] {
  const names = namesDrawn(ui);
  return APP_CATALOGS.filter((catalog) => [...partNames(APP_CATALOG_PARTS[catalog])].some((name) => names.has(name)));
}

/** Whether a surface's Express draws a table, which is wide and reads best below the map; false when it does not compile. */
export function drawsTable(ui: string): boolean {
  return namesDrawn(ui).has(tableApi.name);
}

/**
 * A surface's Express compiled against every catalog, with what says which properties hold another component; no
 * components when it does not compile.
 */
export function componentsDrawn(ui: string): { readonly components: SurfaceComponent[]; readonly refs: ComposedCatalog<ComponentApi>["catalog"]["componentRefMap"] } {
  const every = answerCatalog(APP_CATALOGS);
  try {
    return { components: componentsOf(createSendUi(every.catalog, { macros: every.macros }).parse({ ui }, "catalogs")), refs: every.catalog.componentRefMap };
  } catch {
    return { components: [], refs: every.catalog.componentRefMap };
  }
}

/** The components and functions a surface's Express names, compiled against every catalog; none when it does not compile. */
function namesDrawn(ui: string): Set<string> {
  const { components } = componentsDrawn(ui);
  return new Set([...components.map((component) => component.component), ...functionsCalled(components)]);
}
