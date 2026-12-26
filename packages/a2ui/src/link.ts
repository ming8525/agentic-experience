/**
 * A link to a web page, opened in a new tab: words, and where they go. The basic catalog has none: a Button sends an
 * event, which a reader cannot see the address of, copy or open in a tab, so going somewhere is a Link and acting is a
 * Button. Only http and https go anywhere; a value that is no such address draws no link.
 *
 * A value that is a web address whole, as a pop-up shows a field holding one, is drawn as a link too where a value is
 * shown (`LinkedText`). Schema here, React half in `LinkView.tsx`.
 */

import type { CatalogPart, SurfaceCheck } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import { componentsOf } from "./tree.js";

export const linkApi = {
  name: "Link" as const,
  schema: z.object({
    text: CommonSchemas.DynamicString.describe("What the reader clicks, saying where it goes."),
    url: CommonSchemas.DynamicString.describe("The page's address, http or https: written, or bound to a column that holds one."),
  }).strict().describe("A link to a web page, which opens in a new tab."),
};

/** A value as the web address it is whole, http or https, or none: a value with words around an address is no address. */
export function webAddress(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(text)) return undefined;
  try {
    const url = new URL(text);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** A written url is a web address. */
const writtenAddresses: SurfaceCheck = (messages) => {
  const wrong = componentsOf(messages).filter((component) => component.component === linkApi.name
    && typeof component["url"] === "string" && !webAddress(component["url"]));
  return wrong.length > 0
    ? {
      reason: wrong.map((component) => `Link "${component.id}" goes to ${JSON.stringify(component["url"])}, which is no web address`).join("; "),
      advice: "A Link's url is a whole http or https address, written, or bound to a column that holds one.",
    }
    : undefined;
};

/** Links, as a part any app's catalog may add (`composeCatalog`). */
export const LINK: CatalogPart = {
  components: [linkApi],
  checks: [writtenAddresses],
  instructions: "Link(text, url) opens a web page in a new tab: to go somewhere, where a Button acts. A value that is a web address"
    + " whole is drawn as a link wherever it is shown, so it needs no Link of its own.",
};
