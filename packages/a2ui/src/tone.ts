/**
 * A value's tone: one of a few the theme draws, so a surface never names a colour. Written, bound, or given for each
 * row by an Arcade expression; the display primitives (`display.ts`) and a table's columns (`table.ts`) take one.
 */

import type { ArcadeValue } from "./arcade.js";
import { CommonSchemas } from "./catalog.js";

export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;

/** A tone, as a property takes it: bound, or given for each row by an Arcade expression. */
export const toneSchema = (what: string) => CommonSchemas.DynamicString
  .describe(`${what}: one of ${TONES.join(", ")}; may be bound, or set per row with arcade(...). Anything else is neutral.`).optional();

/** A tone, as `arcade(...)` gives one. */
export const TONE: ArcadeValue = {
  sets: "a tone",
  takes: `one of ${TONES.join(", ")}`,
  example: `IIf($feature.<column> > <number>, '${TONES.at(-1)}', '${TONES[0]}')`,
  accepts: (value) => (TONES as readonly unknown[]).includes(value),
};

/** One of the theme's tones; anything else, or none, is neutral. */
export const toneOf = (value: unknown): typeof TONES[number] => ((TONES as readonly string[]).includes(String(value)) ? String(value) as typeof TONES[number] : "neutral");
