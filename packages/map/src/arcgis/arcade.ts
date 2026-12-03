/**
 * Arcade, the SDK's: an expression compiled for one profile, a row as
 * `$feature`. What a surface may do with it is decided where it is checked
 * (`a2ui/src/arcade.ts`); this only compiles and runs.
 */

import { createArcadeExecutor } from "@arcgis/core/arcade.js";
import Graphic from "@arcgis/core/Graphic.js";

const PROFILE = { variables: [{ name: "$feature", type: "feature" as const }] };

/** An expression compiled: the fields it reads, whether it reaches for data, and a run on one row. Throws Arcade's message. */
export async function compileArcade(expression: string) {
  const executor = await createArcadeExecutor(expression, PROFILE);
  return {
    fieldsUsed: executor.fieldsUsed.map((field) => field.toLowerCase()),
    isAsync: executor.isAsync,
    run: (row: Readonly<Record<string, unknown>>): unknown => executor.execute({ $feature: new Graphic({ attributes: { ...row } }) }),
  };
}
