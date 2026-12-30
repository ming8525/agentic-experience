/**
 * Reading a v1.0 surface: its components, what they bind, what they write and
 * which events they send.
 *
 * Generic walks with no rule in them. Which bindings or events a surface may
 * carry is the app's to decide, and changes with what live runs show, so the
 * rules live beside the agent that applies them; this only says what is there.
 *
 * Which properties hold another component's id comes from the catalog
 * (`componentRefMap`), not from a list kept here.
 */

import type { AgentToRendererMessage } from "@a2ui/agent";
import { ExpressionParser, type ComponentRefMap } from "@a2ui/web_core/v1_0";

export type SurfaceComponent = Record<string, unknown> & { readonly id: string; readonly component: string };

/** Every component a batch of messages defines, in order. */
export function componentsOf(messages: readonly AgentToRendererMessage[]): SurfaceComponent[] {
  return messages.flatMap((message) => {
    const record = message as unknown as Record<string, { components?: unknown } | undefined>;
    const list = record["createSurface"]?.components ?? record["updateComponents"]?.components;
    return Array.isArray(list) ? (list as SurfaceComponent[]) : [];
  });
}

/** The data-model paths a batch writes: a `createSurface.dataModel` writes the root. */
export function dataWrites(messages: readonly AgentToRendererMessage[]): string[] {
  return messages.flatMap((message) => {
    const record = message as unknown as Record<string, Record<string, unknown> | undefined>;
    if (record["createSurface"]?.["dataModel"] !== undefined) return ["/"];
    const update = record["updateDataModel"];
    return update ? [typeof update["path"] === "string" ? update["path"] : "/"] : [];
  });
}

function visit(node: unknown, onRecord: (record: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) {
    node.forEach((item) => visit(item, onRecord));
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  onRecord(record);
  Object.values(record).forEach((value) => visit(value, onRecord));
}

/** Events as written in the surface, before any bound context is resolved on click. */
export function eventsOf(components: readonly SurfaceComponent[]) {
  const events: { name: string; context?: Record<string, unknown> }[] = [];
  visit(components, (record) => {
    const event = (record["action"] as { event?: { name?: unknown; context?: Record<string, unknown> } } | undefined)?.event;
    if (typeof event?.name === "string") events.push({ name: event.name, context: event.context });
  });
  return events;
}

/** Every event a surface may send, whichever property holds it: a button's, and those the Host gives a control. */
export function everyEvent(components: readonly SurfaceComponent[]): string[] {
  const names = new Set<string>();
  visit(components, (record) => {
    const event = record["event"] as { name?: unknown } | undefined;
    if (typeof event?.name === "string") names.add(event.name);
  });
  return [...names];
}

export function eventNames(components: readonly SurfaceComponent[]): string[] {
  return eventsOf(components).map(event => event.name);
}

/** `${...}` paths inside a formatString template, absolute or relative; calls and `@` system functions excluded. */
function templatePaths(value: string): string[] {
  return [...value.matchAll(/\$\{(\/?[A-Za-z_][^{}()\s:]*)\}/g)].map((match) => match[1]!);
}

/** The paths a value binds: `{ "@path": p }`, and `${p}` inside a formatString. */
function boundPaths(value: unknown): string[] {
  const paths: string[] = [];
  visit(value, (record) => {
    if (typeof record["@path"] === "string") paths.push(record["@path"]);
    if (record["@call"] === "formatString") {
      const template = (record["args"] as { value?: unknown } | undefined)?.value;
      if (typeof template === "string") paths.push(...templatePaths(template));
    }
  });
  return paths;
}

/**
 * The functions a formatString template calls inside its `${...}`, read by the
 * renderer's own parser, so what is found is what would be drawn: none where
 * it cannot parse it either, as it then shows the template as written.
 */
export function templateCalls(template: string): string[] {
  if (!template.includes("${")) return [];
  const names = new Set<string>();
  try {
    visit(new ExpressionParser().parse(template), (record) => {
      if (typeof record["call"] === "string") names.add(record["call"]);
    });
  } catch {
    return [];
  }
  return [...names];
}

/** The functions a surface calls: as values (`{ "@call": name }`), and inside a formatString template (`templateCalls`). */
export function functionsCalled(components: readonly SurfaceComponent[]): string[] {
  const names = new Set<string>();
  visit(components, (record) => {
    if (typeof record["@call"] !== "string") return;
    names.add(record["@call"]);
    const template = record["@call"] === "formatString" ? (record["args"] as { value?: unknown } | undefined)?.value : undefined;
    if (typeof template === "string") templateCalls(template).forEach((name) => names.add(name));
  });
  return [...names];
}

/** Every absolute path a component binds or a template iterates. */
export function absolutePaths(components: readonly SurfaceComponent[]): string[] {
  const paths = boundPaths(components);
  visit(components, (record) => {
    if (typeof record["componentId"] === "string" && typeof record["path"] === "string") paths.push(record["path"]);
  });
  return [...new Set(paths.filter((path) => path.startsWith("/")))];
}

/** What a surface reads from each item of an array: by a template over it, or by a component that binds it whole. */
export interface ItemReads {
  /** The array. */
  readonly path: string;
  /** Each name read from an item, with the component that reads it. */
  readonly bindings: readonly { readonly componentId: string; readonly name: string }[];
}

/** The components a component holds by id, not a template it repeats. */
export function childIds(component: SurfaceComponent, refs: ComponentRefMap): string[] {
  const own = refs[component.component];
  if (!own) return [];
  const ids: string[] = [];
  for (const property of own.singleRefs) {
    if (typeof component[property] === "string") ids.push(component[property] as string);
  }
  for (const property of own.listRefs) {
    const value = component[property];
    if (Array.isArray(value)) ids.push(...value.filter((id): id is string => typeof id === "string"));
  }
  return ids;
}

/**
 * The templates of a surface: the array each iterates, and the components it
 * draws for each item. A nested template's are its own, not its owner's, and
 * the array it iterates, relative to its owner's item, is given whole, with
 * `*` for the item: `legend`, inside a template over `/layers/rows`, is that
 * path, then `*`, then `legend`.
 */
function templates(components: readonly SurfaceComponent[], refs: ComponentRefMap): { path: string; ids: string[] }[] {
  const byId = new Map(components.map((component) => [component.id, component]));
  const found: { owner: string; path: string; ids: string[] }[] = [];
  for (const owner of components) {
    for (const property of refs[owner.component]?.listRefs ?? []) {
      const template = owner[property] as { componentId?: unknown; path?: unknown } | undefined;
      if (!template || Array.isArray(template) || typeof template.componentId !== "string" || typeof template.path !== "string") continue;
      const ids: string[] = [];
      const walk = (id: string) => {
        const component = byId.get(id);
        if (!component || ids.includes(id)) return;
        ids.push(id);
        childIds(component, refs).forEach(walk);
      };
      walk(template.componentId);
      found.push({ owner: owner.id, path: template.path, ids });
    }
  }
  const whole = (template: { owner: string; path: string }, seen: number): string => {
    if (template.path.startsWith("/") || seen > found.length) return template.path;
    const outer = found.find((other) => other.ids.includes(template.owner));
    return outer ? `${whole(outer, seen + 1)}/*/${template.path}` : template.path;
  };
  return found.map((template) => ({ path: whole(template, 0), ids: template.ids }));
}

/**
 * The templates of a surface, each with the relative names bound inside it.
 *
 * Inside a template a relative path reads the current item, so these are the
 * names an item must have. A nested template starts its own scope and is
 * reported on its own.
 */
export function templateScopes(components: readonly SurfaceComponent[], refs: ComponentRefMap): ItemReads[] {
  const byId = new Map(components.map((component) => [component.id, component]));
  return templates(components, refs).map(({ path, ids }) => ({
    path,
    bindings: ids.flatMap((id) => Object.entries(byId.get(id)!).flatMap(([key, value]) => (key === "id" || key === "component"
      ? []
      : boundPaths(value).filter((bound) => !bound.startsWith("/")).map((bound) => ({ componentId: id, name: bound.split("/")[0]! }))))),
  }));
}

/** The array whose items a component is drawn for, by its id: the innermost template it is in. */
export function itemArrays(components: readonly SurfaceComponent[], refs: ComponentRefMap): Map<string, string> {
  return new Map(templates(components, refs).flatMap(({ path, ids }) => ids.map((id) => [id, path] as const)));
}

/**
 * Literal strings that hold `${...}`: only a formatString interpolates, so
 * anywhere else the renderer draws it as written.
 */
export function literalTemplates(components: readonly SurfaceComponent[]): { readonly componentId: string; readonly text: string }[] {
  const found: { componentId: string; text: string }[] = [];
  const walk = (componentId: string, node: unknown): void => {
    if (typeof node === "string") {
      if (node.includes("${")) found.push({ componentId, text: node });
    } else if (Array.isArray(node)) {
      node.forEach((item) => walk(componentId, item));
    } else if (node && typeof node === "object" && (node as Record<string, unknown>)["@call"] !== "formatString") {
      Object.values(node).forEach((value) => walk(componentId, value));
    }
  };
  for (const component of components) walk(component.id, component);
  return found;
}

/** How many times a component's id is referred to: any property but `id` that holds it, in any component. */
function referencesTo(id: string, components: readonly SurfaceComponent[]): number {
  const count = (node: unknown, key?: string): number => {
    if (typeof node === "string") return key !== "id" && node === id ? 1 : 0;
    if (Array.isArray(node)) return node.reduce((sum: number, item) => sum + count(item), 0);
    if (!node || typeof node !== "object") return 0;
    return Object.entries(node).reduce((sum, [name, value]) => sum + count(value, name), 0);
  };
  return components.reduce((sum, component) => sum + count(component), 0);
}

/**
 * The component drawn first, down the root's first children (a Column's first, a Card's child), and the Column it may be
 * dropped from: one that keeps another child and alone refers to it, so nothing points at a component that is gone. Never
 * the root.
 */
function drawnFirst(components: readonly SurfaceComponent[]): { readonly first: SurfaceComponent; readonly from?: string } | undefined {
  const byId = new Map(components.map((component) => [component.id, component]));
  let parent = byId.get("root");
  for (let depth = 0; parent && depth < 4; depth++) {
    const children = parent["children"];
    const first = parent.component === "Card" ? parent["child"] : Array.isArray(children) ? children[0] : undefined;
    const child = typeof first === "string" ? byId.get(first) : undefined;
    if (!child) return undefined;
    if (child.component !== "Column" && child.component !== "Card") {
      const droppable = parent.component === "Column" && Array.isArray(children) && children.length > 1 && referencesTo(child.id, components) === 1;
      return { first: child, ...(droppable ? { from: parent.id } : {}) };
    }
    parent = child;
  }
  return undefined;
}

/** The messages with each message's components, where it has them, as `change` gives them; the others as they were. */
export function withComponents(
  messages: readonly AgentToRendererMessage[],
  change: (components: readonly SurfaceComponent[]) => SurfaceComponent[],
): AgentToRendererMessage[] {
  return messages.map((message) => {
    const record = message as unknown as Record<string, { components?: SurfaceComponent[] } | undefined>;
    const key = record["createSurface"]?.components ? "createSurface" : record["updateComponents"]?.components ? "updateComponents" : undefined;
    if (!key) return message;
    const body = record[key]!;
    return { ...message, [key]: { ...body, components: change(body.components!) } } as unknown as AgentToRendererMessage;
  });
}

/** The messages without component `id`, and `from` without it as a child. */
function withoutChild(messages: readonly AgentToRendererMessage[], id: string, from: string): AgentToRendererMessage[] {
  return withComponents(messages, (components) => components.flatMap((component) => {
    if (component.id === id) return [];
    if (component.id !== from) return [component];
    return [{ ...component, children: (component["children"] as string[]).filter((child) => child !== id) }];
  }));
}

/**
 * The messages without a Heading that only repeats `title`, as a panel's header already shows it: the component drawn
 * first (`drawnFirst`), with literal text equal to the title, case and spacing aside. Otherwise the messages as they were.
 */
export function withoutTitle(messages: readonly AgentToRendererMessage[], title: string): AgentToRendererMessage[] {
  const plain = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
  const drawn = drawnFirst(componentsOf(messages));
  const text = drawn?.first["text"];
  return drawn?.from && drawn.first.component === "Heading" && typeof text === "string" && plain(text) === plain(title)
    ? withoutChild(messages, drawn.first.id, drawn.from)
    : [...messages];
}

/**
 * The messages without a Divider drawn first (`drawnFirst`), a rule with nothing above it to set apart: a Section's own,
 * where it is the first part. Otherwise the messages as they were.
 */
export function withoutLeadingRule(messages: readonly AgentToRendererMessage[]): AgentToRendererMessage[] {
  const drawn = drawnFirst(componentsOf(messages));
  return drawn?.from && drawn.first.component === "Divider" ? withoutChild(messages, drawn.first.id, drawn.from) : [...messages];
}
