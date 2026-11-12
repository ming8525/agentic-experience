/**
 * Macros: a component a model may write that stands for several, expanded
 * into them before anything else sees the surface — the official Python
 * SDK's idea (`a2ui.transformers.macros`), which the TypeScript SDK does not
 * have yet.
 *
 * A macro is in the catalog the model is told and compiled against, so its
 * signature is in the prompt and its arguments are checked like any
 * component's. `send_ui` then expands it (`expandMacros`), and the checks, the
 * renderer and the transcript see only what it expanded to: primitives that
 * still compose — a macro's child arguments are the model's own components,
 * and what it expands to sits in a Row, a List template, anywhere.
 *
 * A macro is a pattern that held across live runs, written down once; the
 * primitives stay, for whatever a macro does not cover.
 */

import type { AgentToRendererMessage } from "@a2ui/agent";

import type { ComponentApi } from "./catalog.js";

/** A component as a message carries it: its id, its type, its properties. */
export type Component = { readonly id: string; readonly component: string } & Readonly<Record<string, unknown>>;

export interface Macro {
  /** Its name and schema, as a catalog component. */
  readonly api: ComponentApi;
  /**
   * What it stands for: the first component takes the macro's id, so whatever
   * refers to it — a parent, a template — refers to what it expanded to.
   * Others are named `<id>_<part>`.
   */
  expand(props: Readonly<Record<string, unknown>>, id: string): Component[];
  /**
   * Components of the catalog that only a macro writes: drawn, but not told to
   * the model or compiled from its text (`createSendUi`).
   */
  readonly writes?: readonly string[];
}

function expandComponents(components: readonly Component[], macros: ReadonlyMap<string, Macro>): Component[] {
  const ids = new Set(components.map((component) => component.id));
  return components.flatMap((component) => {
    const macro = macros.get(component.component);
    if (!macro) return [component];
    const { id, component: _name, ...props } = component;
    const expanded = macro.expand(props, id);
    for (const part of expanded.slice(1)) {
      if (ids.has(part.id)) {
        throw new Error(`${component.component} "${id}" expands to a component named "${part.id}", which the surface already uses; rename yours`);
      }
      ids.add(part.id);
    }
    return expanded;
  });
}

/** The messages with every macro expanded; the rest as they were. */
export function expandMacros(messages: readonly AgentToRendererMessage[], macros: readonly Macro[]): AgentToRendererMessage[] {
  if (macros.length === 0) return [...messages];
  const byName = new Map(macros.map((macro) => [macro.api.name, macro]));
  return messages.map((message) => {
    const carried = message as unknown as Partial<{ createSurface: { components?: Component[] }; updateComponents: { components?: Component[] } }>;
    for (const key of ["createSurface", "updateComponents"] as const) {
      const body = carried[key];
      if (body?.components) {
        return { ...message, [key]: { ...body, components: expandComponents(body.components, byName) } } as unknown as AgentToRendererMessage;
      }
    }
    return message;
  });
}
