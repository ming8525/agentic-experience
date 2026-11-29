/**
 * The builder's Design view: the draft's widgets set out as the app opens them
 * — made again from their queries with no model, through the session's and
 * `send_ui`'s checks (`conversation-widgets.ts`) — for the author to arrange.
 * There is no conversation: a widget that does not open is left out and said
 * here, and its buttons answer nothing.
 *
 * A widget outside the layout is on demand: still the app's, opened when a turn
 * opens it by key. It is listed rather than set out, and made the same way, to
 * see that it still opens (`onDemand`); the author puts it back in the layout by
 * hand. A check that passed is remembered past this view (`checks`), so entering
 * Design again checks such a widget only when it, or the map, changed since; a
 * failure may have been passing (the network), so it is checked again.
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

/** A widget outside the layout, and whether it still opens as a turn would open it. */
export interface OnDemandWidget {
  readonly key: string;
  readonly title: string;
  /** Unknown while it is being made. */
  readonly opens?: boolean;
  readonly reason?: string;
}

/** The widgets that opened when checked, by the widget as written: kept for one map, past any one Design view. */
export type OnDemandChecks = Map<string, Pick<OnDemandWidget, "opens" | "reason">>;

export interface DesignView {
  /** The draft's widgets and layout, set out; settles once they are. */
  show(next: DesignWidgets): Promise<void>;
  /** The layout the author's hand just set out, which the workspace already shows. */
  arranged(layout: LayoutNode | undefined): void;
  /** The widgets of the layout that did not open, and why. */
  failed(): readonly WidgetFailure[];
  /** The widgets outside the layout, in the app's order. */
  onDemand(): readonly OnDemandWidget[];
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
  /** What earlier checks on this map found; the caller keeps one per map, so another map checks afresh. */
  readonly checks?: OnDemandChecks;
}): DesignView {
  const { session, workspace, sendUi, checks = new Map() } = options;
  const answers = new Map<string, Answer>();
  const panels = createAnswerPanels({ session, workspace, answers, createSurface: () => options.createSurface() });
  /** What is shown, or being set out: by value, as the draft is written anew each time. */
  let shown: { readonly widgets: string; readonly layout: string; readonly made: readonly Widget[] } = { widgets: "[]", layout: "null", made: [] };
  let failed: readonly WidgetFailure[] = [];
  let onDemand: readonly OnDemandWidget[] = [];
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
    await check(next.widgets.filter((widget) => !keys.includes(widget.key)), unchanged);
  }

  /**
   * The widgets outside the layout, each made as a turn would open it, unless it was checked as it is now here, or passed on
   * this map before; never set out.
   */
  async function check(demand: readonly Widget[], unchanged: (key: string) => boolean): Promise<void> {
    const known = new Map(onDemand.filter(({ key }) => unchanged(key)).map((each) => [each.key, each]));
    const found = (widget: Widget) => checks.get(JSON.stringify(widget));
    onDemand = demand.map((widget) => known.get(widget.key) ?? { key: widget.key, title: widget.title, ...found(widget) });
    changed();
    for (const widget of demand.filter((each) => !known.has(each.key) && !found(each))) {
      const { failed: [failure] } = await makeWidgets([widget], { session, sendUi, answers: new Map(), next: () => `design-${++opened}` });
      if (disposed) return;
      const result = { opens: !failure, ...(failure ? { reason: failure.reason } : {}) };
      if (!failure) checks.set(JSON.stringify(widget), result);
      onDemand = onDemand.map((each) => (each.key === widget.key ? { ...each, ...result } : each));
      changed();
    }
  }

  /** In turn: each run over what the one before set out. */
  function inTurn(run: () => Promise<void>): Promise<void> {
    making += 1;
    changed();
    queue = queue.then(run).catch(() => undefined).finally(() => {
      making -= 1;
      if (!disposed) changed();
    });
    return queue;
  }

  return {
    show(next) {
      const widgets = JSON.stringify(next.widgets), layout = JSON.stringify(next.layout ?? null);
      if (widgets === shown.widgets && layout === shown.layout) return queue;
      const before = shown.made;
      const relayout = layout !== shown.layout;
      shown = { widgets, layout, made: next.widgets };
      return inTurn(() => setOut(next, before, relayout));
    },
    arranged(layout) {
      const was = layoutKeys(JSON.parse(shown.layout) as LayoutNode | null ?? undefined);
      shown = { ...shown, layout: JSON.stringify(layout ?? null) };
      // A widget the author's hand closed is on demand now; a drag changes nothing of that.
      const keys = layoutKeys(layout), made = shown.made;
      if (was.length === keys.length && was.every((key) => keys.includes(key))) return;
      void inTurn(async () => {
        failed = failed.filter(({ key }) => keys.includes(key));
        await check(made.filter((widget) => !keys.includes(widget.key)), () => true);
      });
    },
    failed: () => failed,
    onDemand: () => onDemand,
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
