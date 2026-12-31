/**
 * A headless renderer for one answer's surface.
 *
 * `NodeResolver` turns a surface's flat component map into the same resolved
 * node tree the React renderer draws, and `ComponentNode.toJSON()` is
 * documented as being for exactly this. No DOM is involved, so template
 * expansion, relative-path binding, catalog function evaluation and action
 * dispatch all run under `node --test`, through the same `AnswerSurface` the
 * page uses.
 *
 * Every call resolves a fresh tree and disposes it, so an assertion reads the
 * surface's current state and cannot be satisfied by a tree that happened to
 * be built at a convenient moment.
 */

import { ComponentContext, getValue, NodeResolver, type Catalog, type ComponentApi, type ComponentNode } from "@a2ui/web_core/v1_0";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { createAnswerSurface, type ActionPayload, type AnswerSurface } from "@agentic-workspace/a2ui/surface.js";
import { clickCheck, isChecked } from "@agentic-workspace/a2ui/check.js";
import { clickAll } from "@agentic-workspace/a2ui/filter.js";
import { pressInput } from "@agentic-workspace/a2ui/inputs.js";
import { clickRow } from "@agentic-workspace/a2ui/table.js";

export interface HeadlessSurface {
  readonly answer: AnswerSurface;
  readonly actions: ActionPayload[];
  readonly errors: string[];
  ingest(messages: readonly AgentToRendererMessage[]): void;
  read(path: string): unknown;
  onWritten(path: string, listener: () => void): () => void;
  /** The resolved tree, or undefined when there is no surface or root. */
  tree(): Record<string, unknown> | undefined;
  /** Every resolved node, depth first, including template-spawned copies. */
  nodes(): Record<string, unknown>[];
  /** Clicks the node whose component id and data scope match. */
  click(componentId: string, dataPath?: string): Promise<void>;
  /** Clicks one row of a table, or of what `property` binds with its `action` (a filter's options), as the page does. */
  clickRow(componentId: string, index: number, property?: string, action?: string): Promise<void>;
  /** Clicks a filter's option for every group. */
  clickAll(componentId: string): Promise<void>;
  /** Clicks the row checkbox whose component id and data scope match, as the page does: checked, it unselects. */
  clickCheck(componentId: string, dataPath: string): Promise<void>;
  /**
   * Picks a value an input offers, as its dropdown does ("" for none, a list for several), or types an input's text, or
   * into what else a component keeps, `property`, such as a Draw's distance.
   */
  choose(componentId: string, value: unknown, property?: string): Promise<void>;
  /** Presses a Run, as the page does, or sends what else a component sends, `property`, such as an input's suggest. */
  pressRun(componentId: string, property?: "run" | "suggest"): Promise<void>;
  /** Presses a Draw's tool, or its Clear for "". */
  pressDraw(componentId: string, tool: string): Promise<void>;
  dispose(): void;
}

/** A resolved node flattened for assertions: `toJSON` plus its own identity. */
function describe(node: ComponentNode): Record<string, unknown> {
  return { ...node.toJSON(), componentId: node.componentId, dataPath: node.dataPath, type: node.type };
}

function flatten(node: ComponentNode | undefined, into: ComponentNode[] = []): ComponentNode[] {
  if (!node) return into;
  into.push(node);
  for (const value of Object.values(getValue(node.props) as Record<string, unknown>)) {
    for (const candidate of Array.isArray(value) ? value : [value]) {
      if (candidate && typeof candidate === "object" && "componentId" in candidate && "props" in candidate) {
        flatten(candidate as ComponentNode, into);
      }
    }
  }
  return into;
}

export function createHeadlessSurface(catalog: Catalog<ComponentApi>): HeadlessSurface {
  const actions: ActionPayload[] = [];
  const errors: string[] = [];
  const answer = createAnswerSurface(catalog, {
    onAction: (action) => actions.push(action),
    onError: (message) => errors.push(message),
  });

  /** Builds a tree, hands it to `use`, and tears down its subscriptions. */
  async function withTree<T>(use: (root: ComponentNode | undefined) => T | Promise<T>): Promise<T> {
    const surface = answer.surface;
    if (!surface) return use(undefined);
    const resolver = new NodeResolver(surface, catalog);
    try {
      return await use(getValue(resolver.rootNode));
    } finally {
      resolver.dispose();
    }
  }

  function withTreeSync<T>(use: (root: ComponentNode | undefined) => T): T {
    const surface = answer.surface;
    if (!surface) return use(undefined);
    const resolver = new NodeResolver(surface, catalog);
    try {
      return use(getValue(resolver.rootNode));
    } finally {
      resolver.dispose();
    }
  }

  return {
    answer,
    actions,
    errors,
    ingest: (messages) => answer.ingest(messages),
    read: (path) => answer.read(path),
    onWritten: answer.onWritten,
    tree: () => withTreeSync((root) => root?.toJSON()),
    nodes: () => withTreeSync((root) => flatten(root).map(describe)),
    click(componentId, dataPath) {
      return withTree(async (root) => {
        const match = flatten(root).find((node) =>
          node.componentId === componentId && (dataPath === undefined || node.dataPath === dataPath));
        if (!match) throw new Error(`no node ${componentId} at ${dataPath ?? "any scope"}`);
        const action = (getValue(match.props) as Record<string, unknown>)["action"];
        if (typeof action !== "function") throw new Error(`${componentId} has no action`);
        await (action as () => void | Promise<void>)();
      });
    },
    clickRow(componentId, index, property, action) {
      const surface = answer.surface;
      if (!surface) throw new Error("no surface");
      return clickRow(new ComponentContext(surface, componentId), index, property, action);
    },
    clickAll(componentId) {
      const surface = answer.surface;
      if (!surface) throw new Error("no surface");
      return clickAll(new ComponentContext(surface, componentId));
    },
    clickCheck(componentId, dataPath) {
      return withTree(async (root) => {
        const match = flatten(root).find((node) => node.componentId === componentId && node.dataPath === dataPath);
        if (!match || !answer.surface) throw new Error(`no node ${componentId} at ${dataPath}`);
        const context = new ComponentContext(answer.surface, componentId, dataPath);
        await clickCheck(context, isChecked(context, describe(match)["selected"]));
      });
    },
    choose(componentId, value, property = "value") {
      return withTree((root) => {
        const match = flatten(root).find((node) => node.componentId === componentId);
        const kept = match && (getValue(match.props) as Record<string, unknown>)[property] as { set?: (value: unknown) => void } | undefined;
        if (typeof kept?.set !== "function") throw new Error(`${componentId} keeps no choice`);
        kept.set(value);
      });
    },
    pressRun(componentId, property = "run") {
      const surface = answer.surface;
      if (!surface) throw new Error("no surface");
      return pressInput(new ComponentContext(surface, componentId), property);
    },
    pressDraw(componentId, tool) {
      const surface = answer.surface;
      if (!surface) throw new Error("no surface");
      return pressInput(new ComponentContext(surface, componentId), "draw", { tool });
    },
    dispose: () => answer.dispose(),
  };
}
