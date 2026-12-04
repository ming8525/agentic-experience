/**
 * The builder's Design view: the draft's surfaces set out as the app opens them
 * — made again from their queries with no model, through the session's and
 * `send_ui`'s checks (`saved-surfaces.ts`) — for the author to arrange.
 * There is no conversation: a surface that does not open is left out and said
 * here, and its buttons answer nothing.
 *
 * A surface outside the layout is on demand: still the app's, opened when a turn
 * opens it by key. It is listed rather than set out, and made the same way, to
 * see that it still opens (`onDemand`); the author puts it back in the layout by
 * hand. A check that passed is remembered past this view (`checks`), so entering
 * Design again checks such a surface only when it, or the map, changed since; a
 * failure may have been passing (the network), so it is checked again.
 *
 * Shown again as the builder writes, what is open and unchanged stays as it
 * is; the rest is made, or taken away, and set out as the layout says. What
 * the author's own hand arranged is already shown (`arranged`).
 */

import type { SendUi } from "@agentic-workspace/a2ui/express.js";
import type { LayoutNode, SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys } from "@agentic-workspace/definition/layout.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import type { Workspace } from "../ui/workspace.js";
import { createSurfacePanels, type ConversationSurface, type SurfaceRenderer } from "./surface-panels.js";
import { makeSurfaces, type SurfaceFailure } from "./saved-surfaces.js";

export interface DesignSurfaces {
  readonly surfaces: readonly SavedSurface[];
  readonly layout?: LayoutNode;
}

/** A surface outside the layout, and whether it still opens as a turn would open it. */
export interface OnDemandSurface {
  readonly key: string;
  readonly title: string;
  /** Unknown while it is being made. */
  readonly opens?: boolean;
  readonly reason?: string;
}

/** The surfaces that opened when checked, by the surface as written: kept for one map, past any one Design view. */
export type OnDemandChecks = Map<string, Pick<OnDemandSurface, "opens" | "reason">>;

export interface DesignView {
  /** The draft's surfaces and layout, set out; settles once they are. */
  show(next: DesignSurfaces): Promise<void>;
  /** The layout the author's hand just set out, which the workspace already shows. */
  arranged(layout: LayoutNode | undefined): void;
  /** The surfaces of the layout that did not open, and why. */
  failed(): readonly SurfaceFailure[];
  /** The surfaces outside the layout, in the app's order. */
  onDemand(): readonly OnDemandSurface[];
  /** Whether surfaces are being made now. */
  busy(): boolean;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

export function createDesignView<S extends SurfaceRenderer>(options: {
  readonly session: MapSession;
  readonly workspace: Workspace<S>;
  readonly sendUi: SendUi;
  createSurface(): S;
  /** What earlier checks on this map found; the caller keeps one per map, so another map checks afresh. */
  readonly checks?: OnDemandChecks;
}): DesignView {
  const { session, workspace, sendUi, checks = new Map() } = options;
  const answers = new Map<string, ConversationSurface>();
  // Its buttons answer nothing, so no panel says what its Run would take.
  const panels = createSurfacePanels({ session, workspace, answers, pressable: false, createSurface: () => options.createSurface() });
  /** What is shown, or being set out: by value, as the draft is written anew each time. */
  let shown: { readonly surfaces: string; readonly layout: string; readonly made: readonly SavedSurface[] } = { surfaces: "[]", layout: "null", made: [] };
  let failed: readonly SurfaceFailure[] = [];
  let onDemand: readonly OnDemandSurface[] = [];
  let making = 0;
  let disposed = false;
  let opened = 0;
  let queue = Promise.resolve();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());

  async function setOut(next: DesignSurfaces, before: readonly SavedSurface[], relayout: boolean): Promise<void> {
    const keys = layoutKeys(next.layout);
    const savedOf = (list: readonly SavedSurface[], key: string) => list.find((surface) => surface.key === key);
    const unchanged = (key: string) => {
      const was = savedOf(before, key), now = savedOf(next.surfaces, key);
      return !!was && !!now && JSON.stringify(was) === JSON.stringify(now);
    };
    const kept = workspace.getState().panels.filter((panel) => keys.includes(panel.key) && unchanged(panel.key)).map((panel) => panel.key);
    // One that did not open, unchanged, would not open now either.
    const stillFailed = failed.filter(({ key }) => keys.includes(key) && unchanged(key));
    const making = keys.flatMap((key) => {
      const surface = savedOf(next.surfaces, key);
      return surface && !kept.includes(key) && !stillFailed.some((each) => each.key === key) ? [surface] : [];
    });
    const outcome = await makeSurfaces(making, { session, sendUi, answers, next: () => `design-${++opened}` });
    if (disposed) return;
    failed = [...stillFailed, ...outcome.failed];
    const remade = new Set(outcome.made.map((surfaceId) => answers.get(surfaceId)!.key));
    workspace.drop(workspace.getState().panels.filter((panel) => !kept.includes(panel.key) && !remade.has(panel.key)).map((panel) => panel.key));
    const set = outcome.made.flatMap((surfaceId) => panels.panelOf(surfaceId) ?? []);
    if (next.layout && (set.length > 0 || relayout)) workspace.open(set, next.layout);
    set.forEach(panels.settle);
    await check(next.surfaces.filter((surface) => !keys.includes(surface.key)), unchanged);
  }

  /**
   * The surfaces outside the layout, each made as a turn would open it, unless it was checked as it is now here, or passed on
   * this map before; never set out.
   */
  async function check(demand: readonly SavedSurface[], unchanged: (key: string) => boolean): Promise<void> {
    const known = new Map(onDemand.filter(({ key }) => unchanged(key)).map((each) => [each.key, each]));
    const found = (surface: SavedSurface) => checks.get(JSON.stringify(surface));
    onDemand = demand.map((surface) => known.get(surface.key) ?? { key: surface.key, title: surface.title, ...found(surface) });
    changed();
    for (const surface of demand.filter((each) => !known.has(each.key) && !found(each))) {
      const { failed: [failure] } = await makeSurfaces([surface], { session, sendUi, answers: new Map(), next: () => `design-${++opened}` });
      if (disposed) return;
      const result = { opens: !failure, ...(failure ? { reason: failure.reason } : {}) };
      if (!failure) checks.set(JSON.stringify(surface), result);
      onDemand = onDemand.map((each) => (each.key === surface.key ? { ...each, ...result } : each));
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
      const surfaces = JSON.stringify(next.surfaces), layout = JSON.stringify(next.layout ?? null);
      if (surfaces === shown.surfaces && layout === shown.layout) return queue;
      const before = shown.made;
      const relayout = layout !== shown.layout;
      shown = { surfaces, layout, made: next.surfaces };
      return inTurn(() => setOut(next, before, relayout));
    },
    arranged(layout) {
      const was = layoutKeys(JSON.parse(shown.layout) as LayoutNode | null ?? undefined);
      shown = { ...shown, layout: JSON.stringify(layout ?? null) };
      // A surface the author's hand closed is on demand now; a drag changes nothing of that.
      const keys = layoutKeys(layout), made = shown.made;
      if (was.length === keys.length && was.every((key) => keys.includes(key))) return;
      void inTurn(async () => {
        failed = failed.filter(({ key }) => keys.includes(key));
        await check(made.filter((surface) => !keys.includes(surface.key)), () => true);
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
