/**
 * What an `arcade(...)` value is held to (`a2ui/src/arcade.ts`): it stands
 * only where a property takes one of a few values — a tone, whether a Check is
 * checked (`ARCADE_VALUES`) — and inside a template over a result's rows, or on
 * a component drawing them itself (a Table's column), each row its `$feature`. It is run on those rows here, so a value the property
 * does not take, a column the rows lack, or a run that fails is refused while
 * the model can fix it; a colour or CSS is not a tone, so a surface still
 * names none.
 */

import { arcadeCalls, type ArcadeEngine } from "@agentic-workspace/a2ui/arcade.js";
import type { ComposedCatalog, SurfaceCheck } from "@agentic-workspace/a2ui/catalog.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { ARCADE_PLACES, ARCADE_USES, ARCADE_VALUES } from "@agentic-workspace/a2ui/display.js";
import { componentsOf, itemArrays } from "@agentic-workspace/a2ui/tree.js";
import { parseResultPath } from "@agentic-workspace/map/data-model.js";
import { noSuchColumn, type ResultStore } from "@agentic-workspace/map/results.js";

const ADVICE = `arcade("<expression>") gives a value for each row of a List template or a Table, $feature the row, its columns by name: ${ARCADE_USES}.`
  + " Write its strings in single quotes.";

/** What arcade(...) may set, as a refusal names it: "a tone or whether a Check is checked". */
const SETS = ARCADE_PLACES.map(({ value }) => value.sets).join(" or ");

/** Compiles every expression a surface's `arcade` calls hold, so the check can run them (`SendUi.prepare`). */
export async function compileArcade(messages: readonly AgentToRendererMessage[], engine: ArcadeEngine | undefined): Promise<void> {
  if (!engine) return;
  await Promise.all(arcadeCalls(componentsOf(messages)).map(({ expression }) => engine.compile(expression)));
}

export function arcadeCheck(store: ResultStore, composed: ComposedCatalog, engine: ArcadeEngine | undefined): SurfaceCheck {
  return (messages) => {
    const components = componentsOf(messages);
    const calls = arcadeCalls(components);
    if (calls.length === 0) return undefined;
    if (!engine) return { reason: "arcade(...) cannot be run here", advice: "Leave the value out, or bind it." };
    const byId = new Map(components.map((component) => [component.id, component]));
    const arrays = itemArrays(components, composed.catalog.componentRefMap);
    // The rows a component draws itself, as its catalog part reads them: one array each, else none.
    const drawsOwn = new Map<string, string | undefined>();
    for (const { path, bindings } of composed.reads(components)) {
      for (const { componentId } of bindings) drawsOwn.set(componentId, drawsOwn.has(componentId) && drawsOwn.get(componentId) !== path ? undefined : path);
    }
    const problems: string[] = [];
    for (const { componentId, property, expression } of calls) {
      const at = `component "${componentId}"`;
      const component = byId.get(componentId)!;
      const takes = property === undefined ? undefined : ARCADE_VALUES[component.component]?.[property];
      if (property === undefined || !takes) {
        problems.push(`${at} has arcade(...) ${property === undefined ? "inside another value" : `as its ${property}`}, which takes no Arcade value: only ${SETS} does`);
        continue;
      }
      const compiled = engine.compiled(expression);
      if (!compiled) throw new Error(`the Arcade expression ${JSON.stringify(expression)} was checked before it was compiled: prepare the surface first`);
      if ("error" in compiled) {
        problems.push(`${at}'s Arcade expression ${JSON.stringify(expression)} does not compile: ${compiled.error}`);
        continue;
      }
      if (compiled.isAsync) {
        problems.push(`${at}'s Arcade expression reaches for data (a FeatureSet, a portal), which a row's value cannot wait for: read only $feature`);
        continue;
      }
      if (/\bConsole\s*\(/i.test(expression)) {
        problems.push(`${at}'s Arcade expression writes to the browser's console: leave Console out`);
        continue;
      }
      // A component drawing its own rows gives the value for each of them; anything else for each row of the template it is in.
      const path = drawsOwn.has(componentId) ? drawsOwn.get(componentId) : arrays.get(componentId);
      const named = path === undefined ? undefined : parseResultPath(path);
      const result = named?.part === "rows" && named.row === undefined ? store.get(named.id) : undefined;
      if (!result) {
        problems.push(`${at} has arcade(...) outside a template over a result's rows or a Table of them, where no row is $feature`);
        continue;
      }
      const columns = new Set(result.columns.map((column) => column.toLowerCase()));
      const missing = compiled.fieldsUsed.find((field) => !columns.has(field));
      if (missing !== undefined) {
        problems.push(`${at}'s Arcade expression reads $feature.${missing}, which the rows of ${path} do not have (${noSuchColumn(result, missing)})`);
        continue;
      }
      for (const [index, row] of result.rows.entries()) {
        let value: unknown;
        try {
          value = compiled.run(row);
        } catch (error) {
          problems.push(`${at}'s Arcade expression fails on row ${index} of ${path}: ${error instanceof Error ? error.message : String(error)}`);
          break;
        }
        if (!takes.accepts(value)) {
          problems.push(`${at}'s Arcade expression gives ${JSON.stringify(value) ?? "nothing"} for row ${index} of ${path},`
            + ` but its ${property} takes ${takes.takes}`);
          break;
        }
      }
    }
    return problems.length > 0 ? { reason: problems.join("; "), advice: ADVICE } : undefined;
  };
}
