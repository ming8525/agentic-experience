/**
 * Generic A2UI message checks, independent of any business domain.
 *
 * None of these is a safety boundary. Safety lives in the Host, which
 * revalidates every call and recomputes results from its own records; these
 * catch mistakes early and keep the hand-written turns honest about the
 * conventions the prompt will ask a model to follow.
 *
 *   - `assertNoAgentDataWrites` — a convention: when the Host already holds
 *     the data, let the Host write it. A2UI itself permits the agent to emit
 *     `updateDataModel` with literal values, and its own template example does
 *     exactly that; the reason to prefer otherwise here is token cost and
 *     keeping screen values anchored to Host records.
 *   - `assertWhatYouSeeIsWhatYouSubmit` — every non-identity path carried by a
 *     submit action is reachable from something rendered on the same surface.
 */

import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";

type UpdateComponents = Extract<SpecA2UIMessage, { updateComponents: unknown }>;
export type ComponentDefinition = UpdateComponents["updateComponents"]["components"][number];

/** The data-model region the Host writes and no component may bind for editing. */
export const RESULT_REGION = "/result";
/** The data-model region the Host seeds and the user edits through bound inputs. */
export const DRAFT_REGION = "/draft";

export class A2UIRuleError extends Error {}

/**
 * Checks that a turn carries structure only, leaving data to the Host.
 *
 * This is a convention, not a protocol rule — A2UI allows the agent to write
 * the data model, and for a surface whose values are static and known at
 * generation time, plain literals are the protocol's own recommendation. It
 * holds here because the Host already has the data: routing it through the
 * model costs tokens and latency and gains nothing.
 *
 * It also keeps `/draft` coherent. A template renders one array and A2UI has
 * no join, so a per-item `checked` flag must sit beside the item's own name
 * and price; having the Host seed that array means those values are never
 * re-typed by anyone.
 */
export function assertNoAgentDataWrites(messages: readonly SpecA2UIMessage[]): void {
  for (const [index, message] of messages.entries()) {
    if ("updateDataModel" in message) {
      throw new A2UIRuleError(
        `turn message ${index} writes the data model at ${message.updateDataModel.path ?? "/"}; `
        + "this app leaves data writes to the Host",
      );
    }
  }
}

/** The Host writes `/result` and `/draft`, and nothing else. */
export function assertHostAuthored(messages: readonly SpecA2UIMessage[]): void {
  for (const [index, message] of messages.entries()) {
    if (!("updateDataModel" in message)) {
      throw new A2UIRuleError(`Host message ${index} is not an updateDataModel`);
    }
    const path = message.updateDataModel.path ?? "/";
    if (!isWithin(path, RESULT_REGION) && !isWithin(path, DRAFT_REGION)) {
      throw new A2UIRuleError(
        `Host message ${index} writes ${path}, outside ${RESULT_REGION} and ${DRAFT_REGION}`,
      );
    }
  }
}

function isWithin(path: string, region: string): boolean {
  return path === region || path.startsWith(`${region}/`);
}

/**
 * Resolves a binding path against the scope it appears in. Paths inside a
 * `{componentId, path}` template are relative to the current array item; a
 * leading `/` escapes back to the surface root.
 */
function resolve(scope: string, path: string): string {
  return path.startsWith("/") ? path : `${scope}/${path}`;
}

interface Walk {
  /** Every path some component renders, with template scopes written as `/*`. */
  readonly displayed: Set<string>;
  /** Every path a submit action would send, keyed by `action name`. */
  readonly submitted: Map<string, Set<string>>;
}

/**
 * Pulls the paths out of a `formatString` template.
 *
 * `"${name} · ${formatCurrency(value:${cents}, currency:'CNY')}"` references
 * `name` and `cents`. This is an approximation: it scans `${...}` bodies with
 * balanced-brace matching and keeps tokens that look like pointers, skipping
 * function names and quoted literals. It is used only to widen the displayed
 * set for the WYSIWYS check, and a miss there produces a false rejection
 * rather than a false pass.
 */
function collectTemplatePaths(template: string, scope: string, into: Set<string>): void {
  for (let index = 0; index < template.length; index += 1) {
    if (template[index] !== "$" || template[index + 1] !== "{") continue;
    if (index > 0 && template[index - 1] === "\\") continue;
    let depth = 1;
    let end = index + 2;
    while (end < template.length && depth > 0) {
      if (template[end] === "{") depth += 1;
      else if (template[end] === "}") depth -= 1;
      end += 1;
    }
    const body = template.slice(index + 2, end - 1);
    for (const match of body.matchAll(/(?<![\w'/])(\/[\w\-/~]*|[A-Za-z_][\w-]*)/g)) {
      const token = match[1]!;
      const after = body.slice(match.index + token.length);
      // `formatCurrency(` is a call, `value:` is an argument name.
      if (/^\s*[(:]/.test(after)) continue;
      into.add(resolve(scope, token));
    }
    index = end - 1;
  }
}

function collectBindings(value: unknown, scope: string, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectBindings(entry, scope, into);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  if (typeof record["path"] === "string" && Object.keys(record).length === 1) {
    into.add(resolve(scope, record["path"]));
    return;
  }
  if (record["call"] === "formatString") {
    const template = (record["args"] as { value?: unknown } | undefined)?.value;
    if (typeof template === "string") collectTemplatePaths(template, scope, into);
  }
  for (const entry of Object.values(record)) collectBindings(entry, scope, into);
}

/** Props that name another component rather than carrying renderable values. */
const CHILD_REF_PROPS = ["child", "trigger", "content"] as const;

function walk(components: ReadonlyMap<string, ComponentDefinition>, rootId: string): Walk {
  const displayed = new Set<string>();
  const submitted = new Map<string, Set<string>>();
  const visited = new Set<string>();

  const visit = (id: string, scope: string): void => {
    const key = `${id}@${scope}`;
    if (visited.has(key)) return;
    visited.add(key);
    const component = components.get(id);
    if (!component) return;

    for (const [prop, value] of Object.entries(component)) {
      if (prop === "id" || prop === "component") continue;
      if (prop === "action") {
        const context = (value as { event?: { name?: string; context?: unknown } })?.event;
        if (!context?.name) continue;
        const paths = submitted.get(context.name) ?? new Set<string>();
        collectBindings(context.context, scope, paths);
        submitted.set(context.name, paths);
        continue;
      }
      if (prop === "children") {
        if (Array.isArray(value)) {
          for (const childId of value) if (typeof childId === "string") visit(childId, scope);
        } else if (value && typeof value === "object") {
          const template = value as { componentId?: unknown; path?: unknown };
          if (typeof template.componentId === "string" && typeof template.path === "string") {
            visit(template.componentId, `${resolve(scope, template.path)}/*`);
          }
        }
        continue;
      }
      if ((CHILD_REF_PROPS as readonly string[]).includes(prop) && typeof value === "string") {
        visit(value, scope);
        continue;
      }
      if (prop === "tabs" && Array.isArray(value)) {
        for (const tab of value) {
          const child = (tab as { child?: unknown })?.child;
          if (typeof child === "string") visit(child, scope);
          collectBindings((tab as { title?: unknown })?.title, scope, displayed);
        }
        continue;
      }
      collectBindings(value, scope, displayed);
    }
  };

  visit(rootId, "");
  return { displayed, submitted };
}

/**
 * True when `displayed` renders `submitted` or some part of it.
 *
 * Container coverage is deliberately shallow: submitting `/draft/order/lines`
 * is accepted when the template renders `/draft/order/lines/<*>/name`, even
 * though nothing proves every field of every line is on screen. A static check
 * cannot prove that. What actually closes the gap is the Host recomputing the
 * priced order from its own records and ignoring the submitted copy — see
 * `createOrder` in `src/service/food-service.ts`.
 */
function covers(displayed: string, submitted: string): boolean {
  if (displayed === submitted) return true;
  const sub = submitted.split("/");
  const dis = displayed.split("/");
  if (dis.length < sub.length) return false;
  return sub.every((segment, index) => segment === dis[index] || dis[index] === "*" || segment === "*");
}

export interface WysiwysOptions {
  /**
   * Paths that carry identity rather than a value the user is being asked to
   * check — a restaurant id has nothing meaningful to display. Everything else
   * in a submit action must be on screen. `*` stands for an array index, so
   * `/result/restaurants/*​/id` covers every row of a template.
   */
  readonly identityPaths?: readonly string[];
  readonly rootId?: string;
}

export function assertWhatYouSeeIsWhatYouSubmit(
  components: readonly ComponentDefinition[],
  options: WysiwysOptions = {},
): void {
  const byId = new Map(components.map((component) => [component.id, component]));
  const { displayed, submitted } = walk(byId, options.rootId ?? "root");
  const identity = options.identityPaths ?? [];
  const isIdentity = (path: string) => identity.some((declared) => {
    const a = declared.split("/");
    const b = path.split("/");
    return a.length === b.length && a.every((segment, index) => segment === b[index] || segment === "*" || b[index] === "*");
  });

  for (const [action, paths] of submitted) {
    for (const path of paths) {
      if (isIdentity(path)) continue;
      if ([...displayed].some((shown) => covers(shown, path))) continue;
      throw new A2UIRuleError(
        `action "${action}" submits ${path}, which no component on this surface displays`,
      );
    }
  }
}

/**
 * Checks that every component id a component names is a component that exists.
 *
 * A2UI components refer to each other by id — a `Button` carries
 * `child: "<id>"`, a `Column` carries `children: ["<id>", ...]` or a
 * `{ componentId, path }` template — and **nothing upstream checks that the id
 * resolves.** A dangling reference passes catalog validation, passes the
 * normalizer, and renders as a component with nothing inside it: a button with
 * no visible label, silently. This is the same class as the invented function
 * name recorded in `AGENTS.md` under the renderer's known limits.
 *
 * It is not a hypothetical. A live turn had the model emit
 * `Button { label: "查看菜单" }`, which the normalizer correctly refused — and
 * then described the accepted property as `"child" (required): string`, having
 * dropped the schema's own sentence saying it is *the ID of the child
 * component*. The obvious repair from that message is `child: "查看菜单"`, which
 * everything then accepts and nobody ever sees. A refusal that steers the model
 * into an unvalidated mistake is worse than the refusal it replaced, so the
 * mistake has to stop being unvalidated.
 *
 * `referenceProperties` comes from the tool schema rather than a list written
 * here (see `createScopedCatalog`), so a catalog that adds another id-valued
 * property is covered without this file knowing its name.
 */
export function assertReferencedComponentsExist(
  components: readonly ComponentDefinition[],
  referenceProperties: readonly string[],
): void {
  const ids = new Set(components.map((component) => component.id));
  for (const component of components) {
    const record = component as unknown as Record<string, unknown>;
    for (const property of referenceProperties) {
      for (const referenced of referencedIds(record[property])) {
        if (ids.has(referenced)) continue;
        throw new A2UIRuleError(
          `component "${component.id}" (${String(record["component"])}) names "${referenced}" in its `
          + `${property}, and no component on this surface has that id`,
        );
      }
    }
  }
}

/**
 * The ids one reference-valued property names.
 *
 * Three shapes, all of them from the schema: a bare id, a static array of
 * them, and a `{ componentId, path }` template. Anything else is left to the
 * normalizer, which has already run — this function's job is to find ids, not
 * to re-decide whether the property is well formed.
 */
function referencedIds(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (value && typeof value === "object") {
    const templated = (value as { componentId?: unknown }).componentId;
    if (typeof templated === "string") return [templated];
  }
  return [];
}

/** Exposed for tests and for inspecting a generated surface. */
export function describeSurfaceBindings(
  components: readonly ComponentDefinition[],
  rootId = "root",
): { displayed: string[]; submitted: Record<string, string[]> } {
  const { displayed, submitted } = walk(new Map(components.map((c) => [c.id, c])), rootId);
  return {
    displayed: [...displayed].sort(),
    submitted: Object.fromEntries([...submitted].map(([name, paths]) => [name, [...paths].sort()])),
  };
}
