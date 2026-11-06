/**
 * A headless renderer for A2UI surfaces.
 *
 * `NodeResolver` turns a surface's flat component map into the same resolved
 * node tree the React renderer draws, and `ComponentNode.toJSON()` is
 * documented as being for exactly this. No DOM is involved, so template
 * expansion, relative-path binding, catalog function evaluation and action
 * dispatch all run under `node --test`.
 *
 * Every call resolves a fresh tree and disposes it, so an assertion reads the
 * surface's current state and cannot be satisfied by a tree that happened to
 * be built at a convenient moment. A node binds its dynamic props when it is
 * created (`tests/a2ui-renderer-contract.test.ts`), which makes a held tree a
 * record of message order rather than of surface state.
 */

import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { basicCatalog, createUIRuntime, type UIAction, type UIRuntime, type UIRuntimeCatalog } from "@agentic-ui-experience/ui-runtime";
import { getValue, isWritable, NodeResolver, type ComponentNode, type ResolvedBinding } from "@a2ui/web_core/v0_9";

export interface HeadlessSurface {
  readonly runtime: UIRuntime;
  readonly actions: UIAction[];
  readonly errors: { message: string }[];
  ingest(messages: readonly SpecA2UIMessage[]): void;
  /** The resolved tree for `surfaceId`, or undefined when no root exists. */
  tree(surfaceId: string): Record<string, unknown> | undefined;
  /** Every resolved node, depth first, including template-spawned copies. */
  nodes(surfaceId: string): Record<string, unknown>[];
  /** Clicks the Button node whose component id and data scope match. */
  click(surfaceId: string, componentId: string, dataPath?: string): Promise<void>;
  /** Writes through a component's own two-way binding, as a user edit would. */
  edit(surfaceId: string, componentId: string, prop: string, value: unknown, dataPath?: string): void;
  read(surfaceId: string, path: string): unknown;
  dispose(): void;
}

/** A resolved node flattened for assertions: `toJSON` plus its own identity. */
function describe(node: ComponentNode): Record<string, unknown> {
  return { ...node.toJSON(), componentId: node.componentId, dataPath: node.dataPath, type: node.type };
}

export function createHeadlessSurface(catalog: UIRuntimeCatalog = basicCatalog): HeadlessSurface {
  const actions: UIAction[] = [];
  const errors: { message: string }[] = [];
  const runtime = createUIRuntime({
    catalog,
    normalizeMode: "strict",
    onAction: (action) => actions.push(action),
    onError: (error) => errors.push(error),
  });

  /** Builds a tree, hands it to `use`, and tears down its subscriptions. */
  async function withTree<T>(
    surfaceId: string,
    use: (root: ComponentNode | undefined) => T | Promise<T>,
  ): Promise<T> {
    const surface = runtime.getState().surfaces.find((entry) => entry.id === surfaceId);
    if (!surface) return use(undefined);
    const resolver = new NodeResolver(surface, catalog);
    try {
      return await use(getValue(resolver.rootNode));
    } finally {
      resolver.dispose();
    }
  }

  function withTreeSync<T>(surfaceId: string, use: (root: ComponentNode | undefined) => T): T {
    const surface = runtime.getState().surfaces.find((entry) => entry.id === surfaceId);
    if (!surface) return use(undefined);
    const resolver = new NodeResolver(surface, catalog);
    try {
      return use(getValue(resolver.rootNode));
    } finally {
      resolver.dispose();
    }
  }

  function flatten(node: ComponentNode | undefined, into: ComponentNode[] = []): ComponentNode[] {
    if (!node) return into;
    into.push(node);
    for (const value of Object.values(getValue(node.props))) {
      for (const candidate of Array.isArray(value) ? value : [value]) {
        if (candidate && typeof candidate === "object" && "componentId" in candidate && "props" in candidate) {
          flatten(candidate as ComponentNode, into);
        }
      }
    }
    return into;
  }

  function locate(root: ComponentNode | undefined, componentId: string, dataPath?: string): ComponentNode {
    const match = flatten(root).find((node) =>
      node.componentId === componentId && (dataPath === undefined || node.dataPath === dataPath));
    if (!match) throw new Error(`no node ${componentId} at ${dataPath ?? "any scope"}`);
    return match;
  }

  return {
    runtime,
    actions,
    errors,
    ingest: (messages) => runtime.ingest(messages),
    tree: (surfaceId) => withTreeSync(surfaceId, (root) => root?.toJSON()),
    nodes: (surfaceId) => withTreeSync(surfaceId, (root) => flatten(root).map(describe)),
    click(surfaceId, componentId, dataPath) {
      return withTree(surfaceId, async (root) => {
        const action = (getValue(locate(root, componentId, dataPath).props) as Record<string, unknown>)["action"];
        if (typeof action !== "function") throw new Error(`${componentId} has no action`);
        await (action as () => void | Promise<void>)();
      });
    },
    edit(surfaceId, componentId, prop, value, dataPath) {
      withTreeSync(surfaceId, (root) => {
        const binding = (getValue(locate(root, componentId, dataPath).props) as Record<string, unknown>)[prop];
        if (!(binding instanceof Object) || !isWritable(binding as ResolvedBinding<unknown>)) {
          throw new Error(`${componentId}.${prop} is not writable`);
        }
        (binding as { set: (next: unknown) => void }).set(value);
      });
    },
    read(surfaceId, path) {
      return runtime.getState().surfaces.find((entry) => entry.id === surfaceId)?.dataModel.get(path);
    },
    dispose: () => runtime.dispose(),
  };
}
