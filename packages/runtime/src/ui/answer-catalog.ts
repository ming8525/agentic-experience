/**
 * What every answer may be drawn with: a few basic components and functions,
 * and the icon button. The agent passes the schema, the page the React
 * implementation of it; both get the same catalog.
 */

import { profileCatalog, type Catalog, type ComponentApi } from "@agentic-workspace/a2ui/catalog.js";

import { ICON_BUTTON_DESCRIPTION, IconButtonApi } from "./icon-button.js";

export const ANSWER_PROFILE = {
  id: "map-app",
  components: ["Text", "Row", "Column", "List", "Card", "Divider", "Button"],
  functions: ["formatString", "formatNumber"],
  instructions: ICON_BUTTON_DESCRIPTION,
} as const;

export function answerCatalog<T extends ComponentApi = ComponentApi>(iconButton: T = IconButtonApi as unknown as T): Catalog<T> {
  return profileCatalog(ANSWER_PROFILE, [iconButton]);
}
