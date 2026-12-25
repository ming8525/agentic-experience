/**
 * An app's catalog as the page draws it: the React implementations by name,
 * dates and plurals in the page's language (the basic functions alone
 * write en-US), and `arcade` values run on the SDK's Arcade. The app's chat
 * and the dev gallery draw with this, so the gallery shows answers as the app does.
 */

import { arcadeEngine } from "@agentic-workspace/a2ui/arcade.js";
import { inLocale } from "@agentic-workspace/a2ui/catalog.js";
import { check } from "@agentic-workspace/a2ui/CheckView.js";
import { DISPLAY_COMPONENTS } from "@agentic-workspace/a2ui/DisplayComponents.js";
import { iconButton } from "@agentic-workspace/a2ui/IconButton.js";
import { filter } from "@agentic-workspace/a2ui/FilterView.js";
import { choice, draw, run, textBox } from "@agentic-workspace/a2ui/InputViews.js";
import type { ReactCatalogComponent } from "@agentic-workspace/a2ui/react.js";
import { ROW_STATE_COMPONENTS } from "@agentic-workspace/a2ui/RowStateView.js";
import { swatch } from "@agentic-workspace/a2ui/SwatchView.js";
import { table } from "@agentic-workspace/a2ui/TableView.js";
import { vegaChart } from "@agentic-workspace/a2ui/VegaChart.js";
import type { AppCatalogName } from "@agentic-workspace/definition/app-definition.js";
import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { MAP_ICONS, RUN_ICONS } from "@agentic-workspace/app-agent/map-icons.js";
import { compileArcade } from "@agentic-workspace/map/arcgis/arcade.js";

/** One for the page: an expression is compiled once, whichever answer draws it. */
const ARCADE = arcadeEngine(compileArcade);

export function pageCatalog(catalogs: readonly AppCatalogName[] = []) {
  const catalog = answerCatalog<ReactCatalogComponent>(catalogs, [...DISPLAY_COMPONENTS, table, filter, check, swatch, choice, draw, textBox, run(RUN_ICONS), iconButton(MAP_ICONS), vegaChart, ...ROW_STATE_COMPONENTS], ARCADE);
  return { catalog, drawn: inLocale(catalog.catalog, navigator.language) };
}
