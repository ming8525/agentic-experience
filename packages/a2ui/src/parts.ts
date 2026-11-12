/**
 * Parts any app may compose a catalog from (`composeCatalog`). Nothing here
 * knows what an app is about; what an app adds of its own is its part.
 */

import type { CatalogPart } from "./catalog.js";

/** Laying out text, rows and lists, and putting values into words. */
export const LAYOUT: CatalogPart = {
  components: ["Text", "Row", "Column", "List", "Card", "Divider", "Button"],
  functions: ["formatString", "formatNumber"],
};

/** Dates, money and plurals. */
export const FORMAT: CatalogPart = {
  functions: ["formatDate", "formatCurrency", "pluralize"],
  instructions: "formatDate takes a date as written (\"2015-06-06\") or a timestamp, and a pattern in double quotes, such as \"MMM d\" or \"EEEE\".",
};
