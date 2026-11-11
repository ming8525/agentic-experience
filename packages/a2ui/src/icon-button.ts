/**
 * A button that is an icon, with its label as a prop.
 *
 * The basic catalog's Button takes a child component as its label, so a
 * button per row is a column of words, and its Icon draws from the Material
 * Symbols font, which a page need not load — an unloaded font shows the
 * icon's name as text. This one draws the icons it is given inline and takes
 * its label as a prop, which is also the tooltip and accessible name. A label
 * as a prop also removes a mistake models make with Button: `label` or `text`
 * where Button wants a child.
 *
 * Which icons there are, and what each means, is the app's: the model may name
 * only those, and the compiler refuses any other. The schema is here, apart
 * from the React implementation, so headless code — the agent, the tests —
 * validates against exactly what the browser draws.
 */

import { CommonSchemas, z } from "./catalog.js";

export interface Icon {
  /** An SVG path on a 24 × 24 view box. */
  readonly path: string;
  /** What a button with it does, for the model. */
  readonly meaning: string;
}

export type IconSet = Readonly<Record<string, Icon>>;

export function iconButtonApi(icons: IconSet) {
  const names = Object.keys(icons);
  if (names.length === 0) throw new Error("an icon button needs at least one icon");
  return {
    name: "IconButton" as const,
    schema: z.object({
      icon: z.enum(names as [string, ...string[]]).describe(names.map((name) => `${name}: ${icons[name]!.meaning}`).join(". ") + "."),
      label: CommonSchemas.DynamicString.describe("What the button does, shown as its tooltip and read by screen readers, naming what it acts on."),
      action: CommonSchemas.Action,
    }).strict(),
  };
}
