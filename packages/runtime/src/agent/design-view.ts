/**
 * The builder's Design view: the draft's widgets set out as the app opens them
 * — made again from their queries with no model, through the session's and
 * `send_ui`'s checks (`conversation-widgets.ts`) — for the author to arrange.
 * There is no conversation: a widget that does not open is left out and said
 * here, and its buttons answer nothing.
 *
 * Shown again as the builder writes, what is open and unchanged stays as it
 * is; the rest is made, or taken away, and set out as the layout says. What
 * the author's own hand arranged is already shown (`arranged`).
 */

import type { SendUi } from "@agentic-workspace/a2ui/express.js";
import type { LayoutNode, Widget } from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys } from "@agentic-workspace/definition/layout.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import type { Workspace } from "../ui/workspace.js";
import { createAnswerPanels, type Answer, type TurnSurface } from "./answer-panels.js";
import { makeWidgets, type WidgetFailure } from "./conversation-widgets.js";

export interface DesignWidgets {
  readonly widgets: readonly Widget[];
  readonly layout?: LayoutNode;
}

export interface DesignView {
  /** The draft's widgets and layout, set out; settles once they are. */
  show(next: DesignWidgets): Promise<void>;
  /** The layout the author's hand just set out, which the workspace already shows. */
  arranged(layout: LayoutNode | undefined): void;
  /** The widgets of the layout that did not open, and why. */
  failed(): readonly WidgetFailure[];
  /** Whether widgets are being made now. */
  busy(): boolean;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

export function createDesignView<S extends TurnSurface>(options: {
  readonly session: MapSession;
  readonly workspace: Workspace<S>;
  readonly sendUi: SendUi;
  createSurface(): S;
}): DesignView {
  const { session, workspace, sendUi } = options;
  const answers = new Map<string, Answer>();
  const panels = createAnswerPanels({ session, workspace, answers, createSurface: () => options.createSurface() });
  /** What is shown, or being set out: by value, as the draft is written anew each time. */
  let shown: { readonly widgets: string; readonly layout: string; readonly made: readonly Widget[] } = { widgets: "[]", layout: "null", made: [] };
  let failed: readonly WidgetFailure[] = [];
  let making = 0;
  let disposed = false;
  let opened = 0;
  let queue = Promise.resolve();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());

  async function setOut(next: DesignWidgets, before: readonly Widget[], relayout: boolean): Promise<void> {
    const keys = layoutKeys(next.layout);
    const widgetOf = (list: readonly Widget[], key: string) => list.find((widget) => widget.key === key);
    const unchanged = (key: string) => {
      const was = widgetOf(before, key), now = widgetOf(next.widgets, key);
      return !!was && !!now && JSON.stringify(was) === JSON.stringify(now);
    };
    const kept = workspace.getState().panels.filter((panel) => keys.includes(panel.key) && unchanged(panel.key)).map((panel) => panel.key);
    // One that did not open, unchanged, would not open now either.
    const stillFailed = failed.filter(({ key }) => keys.includes(key) && unchanged(key));
    const making = keys.flatMap((key) => {
      const widget = widgetOf(next.widgets, key);
      return widget && !kept.includes(key) && !stillFailed.some((each) => each.key === key) ? [widget] : [];
    });
    const outcome = await makeWidgets(making, { session, sendUi, answers, next: () => `design-${++opened}` });
    if (disposed) return;
    failed = [...stillFailed, ...outcome.failed];
    const remade = new Set(outcome.made.map((surfaceId) => answers.get(surfaceId)!.key));
    workspace.drop(workspace.getState().panels.filter((panel) => !kept.includes(panel.key) && !remade.has(panel.key)).map((panel) => panel.key));
    const set = outcome.made.flatMap((surfaceId) => panels.panelOf(surfaceId) ?? []);
    if (next.layout && (set.length > 0 || relayout)) workspace.open(set, next.layout);
    set.forEach(panels.settle);
  }

  return {
    show(next) {
      const widgets = JSON.stringify(next.widgets), layout = JSON.stringify(next.layout ?? null);
      if (widgets === shown.widgets && layout === shown.layout) return queue;
      const before = shown.made;
      const relayout = layout !== shown.layout;
      shown = { widgets, layout, made: next.widgets };
      making += 1;
      changed();
      // In turn: each set out over the one before.
      queue = queue.then(() => setOut(next, before, relayout)).catch(() => undefined).finally(() => {
        making -= 1;
        if (!disposed) changed();
      });
      return queue;
    },
    arranged(layout) {
      shown = { ...shown, layout: JSON.stringify(layout ?? null) };
    },
    failed: () => failed,
    busy: () => making > 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      listeners.clear();
      panels.dispose();
    },
  };
}
