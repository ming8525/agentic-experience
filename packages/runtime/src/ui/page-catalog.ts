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
import { link } from "@agentic-workspace/a2ui/LinkView.js";
import type { PictureSource } from "@agentic-workspace/a2ui/picture.js";
import { pictureView } from "@agentic-workspace/a2ui/PictureView.js";
import { table } from "@agentic-workspace/a2ui/TableView.js";
import { vegaChart } from "@agentic-workspace/a2ui/VegaChart.js";
import type { AppCatalogName } from "@agentic-workspace/definition/app-definition.js";
import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { MAP_ICONS, RUN_ICONS } from "@agentic-workspace/app-agent/map-icons.js";
import { compileArcade } from "@agentic-workspace/map/arcgis/arcade.js";
import type { MapPort } from "@agentic-workspace/map/port.js";

/** One for the page: an expression is compiled once, whichever answer draws it. */
const ARCADE = arcadeEngine(compileArcade);

/**
 * A map's features' pictures as the page draws them: each fetched once through the map (`MapPort.attachedImage`) and
 * drawn through an object URL, so no image is given a service's address; kept while the map is open.
 */
export function mapPictures(port: Pick<MapPort, "attachedImage">): PictureSource {
  const fetched = new Map<string, Promise<string | undefined>>();
  return (layerId, objectId) => {
    const key = `${layerId}#${objectId}`;
    let picture = fetched.get(key);
    if (!picture) {
      picture = port.attachedImage(layerId, objectId).then((blob) => (blob ? URL.createObjectURL(blob) : undefined));
      picture.catch(() => fetched.delete(key));
      fetched.set(key, picture);
    }
    return picture;
  };
}

/** `pictures`: where a feature's pictures come from; none where no map is open, and they draw nothing. */
export function pageCatalog(catalogs: readonly AppCatalogName[] = [], pictures?: PictureSource) {
  const catalog = answerCatalog<ReactCatalogComponent>(catalogs, [...DISPLAY_COMPONENTS, table, filter, check, swatch, link, pictureView(pictures), choice, draw, textBox, run(RUN_ICONS), iconButton(MAP_ICONS), vegaChart, ...ROW_STATE_COMPONENTS], ARCADE);
  return { catalog, drawn: inLocale(catalog.catalog, navigator.language) };
}
