/**
 * `arcade`: a value an Arcade expression gives for the row it is drawn in, as
 * `$feature`. Arcade is ArcGIS's own expression language, the one pop-ups and
 * labels are written in; it is not JavaScript and reaches nothing but its
 * variables, and an expression that would reach for data is async, which the
 * check refuses.
 *
 * The engine is the SDK's, which this package does not touch: the page hands
 * one in (`ArcadeEngine`). Compiling is async, so an expression is compiled
 * before `send_ui` checks the surface (`SendUi.prepare`) and kept; the check
 * and the renderer only run what is compiled. A property says what it takes,
 * and the check runs each expression on the rows it will be drawn with, so a
 * value it may not take is refused while the model can still fix it.
 */

import { computed, getValue, peekValue, setValue, signal } from "@a2ui/web_core/reactivity";
import type { FunctionImplementation } from "@a2ui/web_core/v1_0";

import { z } from "./catalog.js";
import { templateCalls, type SurfaceComponent } from "./tree.js";

export const ARCADE = "arcade";

/** An expression compiled, or why it is not. */
export type CompiledArcade =
  | {
    /** The fields it reads from `$feature`, lower case. */
    readonly fieldsUsed: readonly string[];
    /** Whether it reaches for data, which only an async run can. */
    readonly isAsync: boolean;
    /** Its value for one row; throws Arcade's message when it fails. */
    run(row: Readonly<Record<string, unknown>>): unknown;
  }
  | { readonly error: string };

/** What a property set by `arcade(...)` takes: told to the model, and held to on each row. */
export interface ArcadeValue {
  /** What it sets, as the model is told: "a tone". */
  readonly sets: string;
  /** The values it takes, as a refusal names them. */
  readonly takes: string;
  /** An expression giving one, its column and number left to the model. */
  readonly example: string;
  accepts(value: unknown): boolean;
}

export interface ArcadeEngine {
  /** Compiles an expression, once: a later call gets the same. */
  compile(expression: string): Promise<CompiledArcade>;
  /** What `compile` settled to, if it has. */
  compiled(expression: string): CompiledArcade | undefined;
}

/** An engine that compiles each expression once with `compile`, an SDK's. */
export function arcadeEngine(compile: (expression: string) => Promise<CompiledArcade>): ArcadeEngine {
  const settled = new Map<string, CompiledArcade>();
  const pending = new Map<string, Promise<CompiledArcade>>();
  return {
    compile(expression) {
      const known = settled.get(expression);
      if (known) return Promise.resolve(known);
      const started = pending.get(expression) ?? compile(expression)
        .catch((error: unknown): CompiledArcade => ({ error: error instanceof Error ? error.message : String(error) }))
        .then((compiled) => {
          settled.set(expression, compiled);
          pending.delete(expression);
          return compiled;
        });
      pending.set(expression, started);
      return started;
    },
    compiled: (expression) => settled.get(expression),
  };
}

const arcadeApi = {
  name: ARCADE,
  returnType: "any" as const,
  description: "The value an Arcade expression gives for the row it is drawn in, as $feature.",
  schema: z.object({
    expression: z.string().describe("An Arcade expression on $feature, the row: its columns as $feature.<column>."),
  }).strict(),
};

/**
 * The function as drawn: its value for the row of the template it is in, again
 * whenever that row changes. Undefined until the expression is compiled, and
 * where it fails, so the property is drawn as if it were left out.
 */
export function arcadeFunction(engine: ArcadeEngine | undefined): FunctionImplementation {
  return {
    ...arcadeApi,
    execute(args, context) {
      const expression = String(args["expression"] ?? "");
      if (!engine) return undefined;
      const compiled = signal(engine.compiled(expression));
      if (!peekValue(compiled)) void engine.compile(expression).then((settled) => setValue(compiled, settled));
      const row = context.dataModel.getSignal<Record<string, unknown>>(context.path);
      return computed(() => {
        const ready = getValue(compiled);
        const values = getValue(row);
        if (!ready || "error" in ready || ready.isAsync || !values || typeof values !== "object") return undefined;
        try {
          return ready.run(values);
        } catch {
          return undefined;
        }
      });
    },
  };
}

/**
 * Each `arcade` call a surface makes: the component, the property it is the
 * value of (within a list or an object, its path, a list's items as `[]`, as
 * `columns[].tone`; none when it is an argument of another call, or written
 * inside a formatString template, where its expression is not read), and its
 * expression.
 */
export function arcadeCalls(components: readonly SurfaceComponent[]): { componentId: string; property?: string; expression: string }[] {
  const calls: { componentId: string; property?: string; expression: string }[] = [];
  const walk = (componentId: string, property: string | undefined, node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach((item) => walk(componentId, property === undefined ? undefined : `${property}[]`, item));
      return;
    }
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    const name = record["@call"] ?? record["call"];
    const template = name === "formatString" ? (record["args"] as { value?: unknown } | undefined)?.value : undefined;
    if (typeof template === "string" && templateCalls(template).includes(ARCADE)) calls.push({ componentId, expression: "" });
    if (name === ARCADE) {
      const expression = (record["args"] as { expression?: unknown } | undefined)?.expression;
      calls.push({ componentId, ...(property !== undefined ? { property } : {}), expression: typeof expression === "string" ? expression : "" });
      return;
    }
    for (const [key, value] of Object.entries(record)) {
      walk(componentId, name === undefined && property !== undefined ? `${property}.${key}` : undefined, value);
    }
  };
  for (const component of components) {
    for (const [property, value] of Object.entries(component)) {
      if (property !== "id" && property !== "component") walk(component.id, property, value);
    }
  }
  return calls;
}
