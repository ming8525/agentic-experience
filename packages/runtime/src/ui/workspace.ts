/**
 * What the workspace around the map shows, with no React in it: answers set
 * out as panels, each under a key.
 *
 * An answer in the chat never changes, so it can be read back; a panel is a
 * place, so the same key shows whatever was put there last. A panel holds its
 * own surface — its own processor and data model — never the chat's, so
 * closing or replacing one leaves the answer it came from as it was.
 *
 * Panels belong to one conversation and live as long as it does: nothing here
 * is stored with the app, whose widgets are made again as they open
 * (`app-agent/source.ts`).
 *
 * Where each panel sits is a layout (`LayoutNode`) held here, the one truth of
 * the arrangement: the page draws it and reads the user's hand back into it
 * (`Workspace.tsx`), and a turn is told it. A new panel goes where the model
 * asked (`PanelAt`), or else where the Host puts it; panels an app opens with,
 * where its layout says. A turn's model moves open ones (`arrange`).
 */

import type { LayoutNode, RefreshOn } from "@agentic-workspace/definition/app-definition.js";
import {
  checkPanelAt, describeLayout, extentOf, layoutKeys, MAX_SHARE, MIN_SHARE, movedPanel, normalLayout, placesOf, resizedPanel, sameLayout,
  withPanel, type PanelAt,
} from "@agentic-workspace/definition/layout.js";

/** What a panel may be asked again on: its layers' filters, the map's view. */
export { REFRESH_ON, type RefreshOn } from "@agentic-workspace/definition/app-definition.js";

export interface WorkspacePanel<S> {
  readonly key: string;
  /** Said by the Host, on the panel's tab. */
  readonly title: string;
  readonly view: S;
  /** The answer it shows: its surface's id in the chat. */
  readonly from: string;
  /** The id of the surface its view draws, its own: never a chat answer's, so a click names the panel. */
  readonly surface: string;
  /**
   * The answer its view was drawn from, whose Express it draws and at whose results' paths it holds data: `from`, or an
   * earlier answer on its key with the same Express when only the data changed since (`answer-panels.ts`).
   */
  readonly drawn: string;
  /** The results it shows now, in the order its surface binds them. */
  readonly shows: readonly string[];
  /** Asked again when these layers' filters change, or the view (`place.refreshOn`). */
  readonly refreshes?: { readonly on: readonly RefreshOn[]; readonly layers: readonly string[] };
  /** Said by the Host on the panel: the filter its results are under, as it stands. */
  readonly note?: string;
  /** Which edge of the map it first goes to, as the Host chose for what it shows (wide things below). Right when absent. */
  readonly edge?: "bottom";
}

/** A panel the user closed, as the model is told it: what was there, not the surface. */
export type ClosedPanel = Pick<WorkspacePanel<unknown>, "key" | "title" | "shows">;

export interface WorkspaceState<S> {
  readonly panels: readonly WorkspacePanel<S>[];
  /** Closed by the user since last placed, latest first. */
  readonly closed: readonly ClosedPanel[];
  /** The panel last placed, to bring forward; `seq` tells a second placing of the same key from the first. */
  readonly focus?: { readonly key: string; readonly seq: number };
  /** Where the open panels sit around the map, each once; none while only the map is out. */
  readonly layout?: LayoutNode;
  /** Panels the user's hand moved or resized since a turn was last told the workspace (`told`). */
  readonly moved: readonly string[];
}

/** A move a turn's model asks of an open panel: to go where `at` says, or to take `share` percent of its split. */
export type PanelMove = { readonly panel: string } & ({ readonly at: PanelAt } | { readonly share: number });

export interface Workspace<S> {
  getState(): WorkspaceState<S>;
  subscribe(listener: () => void): () => void;
  /** Shows `panel` under its key, replacing what the key showed: where `at` says, or a new one where the Host puts it. */
  place(panel: WorkspacePanel<S>, at?: PanelAt): void;
  /** Moves open panels, in order; throws what to fix, naming what is open, and moves none then. */
  arrange(moves: readonly unknown[]): LayoutNode | undefined;
  /** Shows `panels` at once, set out around the map as `layout` says: an app's widgets as it opens. */
  open(panels: readonly WorkspacePanel<S>[], layout: LayoutNode): void;
  /** The arrangement as the page shows it, after the user's hand moved, resized or closed something, or the page fitted it. */
  arranged(layout: LayoutNode | undefined, by: "hand" | "page"): void;
  /** A turn was told the workspace: what the user moved is told once. */
  told(): void;
  /** Brings an open panel forward, as placing it again would. */
  show(key: string): void;
  /** An open panel's results asked again: what it shows now and what the Host says of it. */
  refreshed(key: string, changes: Pick<WorkspacePanel<S>, "shows" | "note">): void;
  close(key: string): void;
  /** Takes panels away that the conversation no longer has, as the app's widgets changed: not closed by the user. */
  drop(keys: readonly string[]): void;
  /** Closes every panel, for a new conversation. */
  clear(): void;
}

/** The share of its part a first panel takes beside the map, or below it. */
const FIRST_PANEL_SHARE = 40;
const FIRST_BOTTOM_SHARE = 35;
/** The least part of the workspace's height a panel beside the map is split down to, or of its width one below it; past it, a tab. */
const MIN_STACKED = 0.25;

/**
 * `layout` with a new panel on `key` where the Host puts it: the first on its edge of the map (right, or below for
 * something wide) splits off the map; the next splits the largest panel on that edge, beside ones stacked down the
 * side and below ones set side by side, while both halves keep `MIN_STACKED`; past that it is a tab beside the panel
 * last placed there.
 */
function placedNew(layout: LayoutNode | undefined, key: string, edge: WorkspacePanel<unknown>["edge"], open: readonly WorkspacePanel<unknown>[], focus: string | undefined): LayoutNode | undefined {
  const shown = layoutKeys(layout);
  const onEdge = open.filter((each) => each.key !== key && each.edge === edge && shown.includes(each.key)).map((each) => each.key);
  if (onEdge.length === 0) {
    return withPanel(layout, key, edge === "bottom" ? { side: "bottom", of: "map", share: FIRST_BOTTOM_SHARE } : { side: "right", of: "map", share: FIRST_PANEL_SHARE });
  }
  const along = (each: string) => { const extent = extentOf(layout, each)!; return edge === "bottom" ? extent.width : extent.height; };
  const largest = onEdge.reduce((best, each) => (along(each) > along(best) ? each : best));
  if (along(largest) / 2 >= MIN_STACKED) return withPanel(layout, key, { side: edge === "bottom" ? "right" : "bottom", of: largest, share: 50 });
  return withPanel(layout, key, { tabWith: focus && onEdge.includes(focus) ? focus : onEdge.at(-1)! });
}

/** `layout` with a panel on `key` where `at` says, moved there when it is open; else, when new, where the Host puts it. */
function placedAt(state: WorkspaceState<unknown>, key: string, edge: WorkspacePanel<unknown>["edge"], at: PanelAt | undefined): LayoutNode | undefined {
  const open = layoutKeys(state.layout).includes(key);
  // A part `at` names that closed meanwhile places it as any new panel.
  const named = at && ("tabWith" in at ? at.tabWith : at.of);
  const usable = at && (named === "map" || layoutKeys(state.layout).includes(named!)) && named !== key ? at : undefined;
  if (open) return usable ? movedPanel(state.layout, key, usable) : state.layout;
  const others = [...state.panels.filter((each) => each.key !== key), { key, edge } as WorkspacePanel<unknown>];
  return (usable && withPanel(state.layout, key, usable)) ?? placedNew(state.layout, key, edge, others, state.focus?.key);
}

export function createWorkspace<S extends { dispose(): void }>(): Workspace<S> {
  let state: WorkspaceState<S> = { panels: [], closed: [], moved: [] };
  let seq = 0;
  const listeners = new Set<() => void>();
  function update(next: WorkspaceState<S>): void {
    state = next;
    for (const listener of listeners) listener();
  }
  const focusOn = (key: string) => ({ key, seq: ++seq });
  /** The layout keeping only what is still open, and what the user moved of it. */
  const without = (keys: readonly string[]) => {
    const layout = normalLayout(state.layout, (key) => !keys.includes(key));
    return { ...(layout ? { layout } : {}), moved: state.moved.filter((key) => !keys.includes(key)) };
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    place(panel, at) {
      const before = state.panels.find((each) => each.key === panel.key);
      if (before && before.view !== panel.view) before.view.dispose();
      const panels = before ? state.panels.map((each) => (each === before ? panel : each)) : [...state.panels, panel];
      const layout = placedAt(state, panel.key, panel.edge, at);
      update({
        panels,
        closed: state.closed.filter((each) => each.key !== panel.key),
        focus: focusOn(panel.key),
        ...(layout ? { layout } : {}),
        moved: state.moved,
      });
    },
    open(panels, layout) {
      const keys = new Set(panels.map((panel) => panel.key));
      for (const before of state.panels) if (keys.has(before.key)) before.view.dispose();
      const open = [...state.panels.filter((each) => !keys.has(each.key)), ...panels];
      // What the layout leaves out is placed as any new panel would be.
      let next = normalLayout(layout, (key) => open.some((panel) => panel.key === key));
      for (const panel of open) if (!layoutKeys(next).includes(panel.key)) next = placedNew(next, panel.key, panel.edge, open, undefined);
      update({
        panels: open,
        closed: state.closed.filter((each) => !keys.has(each.key)),
        ...(state.focus ? { focus: state.focus } : {}),
        ...(next ? { layout: next } : {}),
        moved: state.moved.filter((key) => !keys.has(key)),
      });
    },
    arrange(moves) {
      let next = state.layout;
      moves.forEach((move, index) => {
        const where = `moves[${index}]`;
        const open = layoutKeys(next);
        const { panel, at, share, ...rest } = (move && typeof move === "object" ? move : {}) as Record<string, unknown>;
        if (typeof panel !== "string" || !open.includes(panel)) {
          throw new Error(`${where}.panel ${JSON.stringify(panel)} is not open: ${open.map((key) => `"${key}"`).join(", ") || "no panel is"}.`);
        }
        if (Object.keys(rest).length > 0 || (at === undefined) === (share === undefined)) throw new Error(`${where}: give {panel, at} to move it or {panel, share} to resize it.`);
        if (share !== undefined) {
          if (!(Number.isInteger(share) && (share as number) >= MIN_SHARE && (share as number) <= MAX_SHARE)) throw new Error(`${where}.share must be a whole percent from ${MIN_SHARE} to ${MAX_SHARE}.`);
          next = resizedPanel(next, panel, share as number);
        } else next = movedPanel(next, panel, checkPanelAt(at, open, panel, `${where}.at`));
      });
      if (!sameLayout(next, state.layout)) update({ ...state, ...(next ? { layout: next } : {}) });
      return state.layout;
    },
    arranged(layout, by) {
      const next = normalLayout(layout, (key) => state.panels.some((panel) => panel.key === key));
      if (sameLayout(next, state.layout)) return;
      const was = placesOf(state.layout), now = placesOf(next);
      const moved = by === "hand" ? [...now].filter(([key, place]) => was.get(key) !== place).map(([key]) => key) : [];
      const { layout: _, ...rest } = state;
      update({ ...rest, ...(next ? { layout: next } : {}), moved: [...new Set([...state.moved, ...moved])] });
    },
    told() {
      if (state.moved.length > 0) update({ ...state, moved: [] });
    },
    show(key) {
      if (state.panels.some((each) => each.key === key)) update({ ...state, focus: focusOn(key) });
    },
    refreshed(key, changes) {
      if (!state.panels.some((each) => each.key === key)) return;
      update({ ...state, panels: state.panels.map((each) => (each.key === key ? { ...each, ...changes } : each)) });
    },
    close(key) {
      const panel = state.panels.find((each) => each.key === key);
      if (!panel) return;
      panel.view.dispose();
      const { title, shows } = panel;
      update({
        panels: state.panels.filter((each) => each !== panel),
        closed: [{ key, title, shows }, ...state.closed.filter((each) => each.key !== key)],
        ...(state.focus?.key === key ? {} : state.focus ? { focus: state.focus } : {}),
        ...without([key]),
      });
    },
    drop(keys) {
      const gone = state.panels.filter((each) => keys.includes(each.key));
      if (gone.length === 0) return;
      for (const panel of gone) panel.view.dispose();
      update({
        panels: state.panels.filter((each) => !gone.includes(each)),
        closed: state.closed,
        ...(state.focus && !keys.includes(state.focus.key) ? { focus: state.focus } : {}),
        ...without(keys),
      });
    },
    clear() {
      if (state.panels.length === 0 && state.closed.length === 0) return;
      for (const panel of state.panels) panel.view.dispose();
      update({ panels: [], closed: [], moved: [] });
    },
  };
}

/** How many closed panels a turn is told of. */
const CLOSED_TOLD = 5;

/** The workspace as a turn is told it: what each panel is and shows, where it sits, and what the user moved. */
export function describeWorkspace(state: WorkspaceState<unknown>): string {
  const line = (panel: ClosedPanel & Pick<WorkspacePanel<unknown>, "refreshes">) =>
    `- key "${panel.key}": ${JSON.stringify(panel.title)}${panel.shows.length ? `, showing ${panel.shows.join(", ")}` : ""}`
    + (panel.refreshes?.on.includes("filter") ? `, asked again when the filter of ${panel.refreshes.layers.map((layer) => `layer "${layer}"`).join(" or ")} changes` : "")
    + (panel.refreshes?.on.includes("view") ? ", asked again when the view moves" : "");
  return [
    state.panels.length
      ? ["Workspace panels beside the map, which the user sees while the chat goes on:", ...state.panels.map(line)].join("\n")
      : "The workspace beside the map has no panels.",
    ...(state.panels.length
      ? [`Arranged around the map: ${describeLayout(state.layout)}. A row sets its parts side by side, left to right; a column,`
        + " top to bottom; a percent is a part's share of its split; tabs(...) is one group showing one of its panels at a time."]
      : []),
    ...(state.moved.length
      ? [`Moved or resized by the user since your last turn: ${state.moved.map((key) => `"${key}"`).join(", ")}.`]
      : []),
    ...(state.closed.length
      ? [["Closed by the user:", ...state.closed.slice(0, CLOSED_TOLD).map(line)].join("\n")]
      : []),
  ].join("\n");
}
