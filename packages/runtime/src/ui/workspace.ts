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
 * is stored with the app, whose surfaces are made again as they open
 * (`app-agent/surface-kernel.ts`). A saved workspace keeps how each open one is
 * made and the layout (`agent/saved-workspace.ts`); one of them that could not
 * be opened again is a closed slot saying why (`ClosedPanel.failed`).
 *
 * Where each panel sits is a layout (`LayoutNode`) held here, the one truth of
 * the arrangement: the page draws it and reads the user's hand back into it
 * (`Workspace.tsx`), and a turn is told it. A new panel goes where the model
 * asked (`PanelAt`), or else where the Host puts it; panels an app opens with,
 * where its layout says. A turn's model moves open ones (`arrange`).
 */

import type { LayoutNode, Surface, Watch, SurfaceIcon } from "@agentic-workspace/definition/app-definition.js";
import {
  checkPanelAt, checkPanelSize, controllersOf, sharedPaneAt, describeContainers, describeLayout, layoutKeys, usableAt, movedPanel, normalLayout, panesOf, resizedKeys,
  resizedPanel, sameLayout, withNewPanel, withPanel, type PanelAt, type PanelSize,
} from "@agentic-workspace/definition/layout.js";
import type { WorkspaceHand, WorkspacePanel } from "@agentic-workspace/definition/workspace-record.js";

/** What a panel may be asked again on: its layers' filters, the map's view. */
export { WATCH, type Watch } from "@agentic-workspace/definition/app-definition.js";

/**
 * A panel: a surface set out in the workspace under its key, drawn in a view of its own; a live one is asked again on what
 * it watches (`watchingOf`).
 */
export interface Panel<S> {
  readonly key: string;
  /** Said by the Host, on the panel's tab. */
  readonly title: string;
  /** The surface it draws, its answer's own: how it is made, what it watches and its mode. A slice the user set out stays as it was drawn. */
  readonly surface: Surface;
  readonly view: S;
  /** The answer it shows: its surface's id in the chat. */
  readonly from: string;
  /** The id of the surface its view draws, its own: never a chat answer's, so a click names the panel. */
  readonly surfaceId: string;
  /**
   * Where its view holds each result's data, in the order its surface binds them: the results it was first drawn with,
   * kept when a change that kept the Express put new data in place (`surface-panels.ts`).
   */
  readonly boundAt: readonly string[];
  /** The results it shows now, in the order its surface binds them. */
  readonly shows: readonly string[];
  /** Said by the Host on the panel: what was chosen, drawn or typed for it, and what Run would take. */
  readonly note?: string;
  /** What it shows as where it is drawn as an icon (a pane's rail, a controller): its saved surface's, or the Host's pick. */
  readonly icon?: SurfaceIcon;
  /** The key of the app's saved surface it draws, while it draws one: not once another surface took its key. */
  readonly saved?: string;
  /** Which edge of the map it first goes to, as the Host chose for what it shows (wide things below). Right when absent. */
  readonly edge?: "bottom";
  /**
   * Put where it is by the user's hand in this conversation, until a turn's model moves it: when, among the panels the
   * hand put, so a turn is told them in that order. It goes with the panel: closed, dropped or set out anew, it is gone.
   */
  readonly byHand?: number;
}

/**
 * A panel brought forward, placed or shown again. `shown` when it was open already and shown again, so the page marks
 * it: one in view would otherwise not seem to answer.
 */
export interface PanelFocus {
  readonly key: string;
  readonly shown?: true;
}

/** What a panel is asked again on, and the layers its results are on (`layerOf`): only a live one is, and only on what its surface watches. */
export function watchingOf(panel: Pick<Panel<unknown>, "surface" | "shows">, layerOf: (result: string) => string | undefined): { readonly on: readonly Watch[]; readonly layers: readonly string[] } | undefined {
  const { mode, watch } = panel.surface;
  return mode === "live" && watch ? { on: watch, layers: [...new Set(panel.shows.flatMap((id) => layerOf(id) ?? []))] } : undefined;
}

/**
 * A panel the user closed: what was there, and the answer it showed (`from`), whose surface is how it is made again when
 * it is opened again; never its data.
 */
export type ClosedPanel = Pick<Panel<unknown>, "key" | "title" | "shows" | "saved" | "from"> & {
  /** A saved workspace's, not opened: how it is made, in place of its answer's surface. */
  readonly panel?: WorkspacePanel;
  /** Not closed by the user: that panel could not be opened, and why not. */
  readonly failed?: string;
};

export interface WorkspaceState<S> {
  readonly panels: readonly Panel<S>[];
  /** Closed by the user since last placed, latest first: a panel replaced on its key is not kept. */
  readonly closed: readonly ClosedPanel[];
  /** Where the open panels sit around the map, each once; none while only the map is out. */
  readonly layout?: LayoutNode;
  /**
   * How `layout` is drawn, when the workspace has too little room for it and neighbouring panels share a tab group
   * there (`fittedLayout`); none when it is drawn as it is. Only what is drawn: `layout` is kept, and drawn as it is
   * once there is room.
   */
  readonly drawn?: LayoutNode;
  /** The panel a launcher has open over the map, by its user's hand or placed or shown there: no turn is told it. */
  readonly launcher?: string;
}

/** A move a turn's model asks of an open panel: to go where `at` says, or to take a width or height (`resizedPanel`). */
export type PanelMove = { readonly panel: string } & ({ readonly at: PanelAt } | PanelSize);

export interface Workspace<S> {
  getState(): WorkspaceState<S>;
  subscribe(listener: () => void): () => void;
  /**
   * Tells `listener` each panel brought forward, the same key twice as often as it is: after the state has the change
   * and before `subscribe`'s listeners hear of it, so the drawing that follows brings it forward. Not state: no turn is told it.
   */
  onFocus(listener: (focus: PanelFocus) => void): () => void;
  /** Shows `panel` under its key, replacing what the key showed: where `at` says, or a new one where the Host puts it. */
  place(panel: Panel<S>, at?: PanelAt): void;
  /** Moves open panels, in order; throws what to fix, naming what is open, and moves none then. */
  arrange(moves: readonly unknown[]): LayoutNode | undefined;
  /** Shows `panels` at once, set out around the map as `layout` says, and left as `hand` left them: an app's surfaces as it opens, a saved workspace's. */
  open(panels: readonly Panel<S>[], layout: LayoutNode, hand?: WorkspaceHand): void;
  /** How the user's hand left the open panels, to be saved. */
  hand(): WorkspaceHand;
  /**
   * What the page draws of the docks and tab groups that is the user's alone, kept here so a saved workspace has it:
   * `docks`, whether the hand last folded or expanded each dock, by `dockId`; `shown`, the panels their groups show now.
   */
  readonly drawing: { readonly docks: Map<string, boolean>; shown: readonly string[] };
  /** The user's hand changed `drawing`: folded or expanded a dock, or showed another tab. */
  drawnByHand(): void;
  /** Tells `listener` each thing the user's hand did that changes only how the panels are left: `drawing`, the launcher's panel open, one shown again. */
  onLeft(listener: () => void): () => void;
  /** Opens a launcher's panel over the map, or folds the one open. */
  openLauncher(key: string | undefined): void;
  /**
   * The arrangement as the page shows it, after the user's hand moved, resized or closed something, or the page fitted it.
   * By hand, what is put where it is by the hand is the panels `dragged`, and those whose own size the hand changed.
   */
  arranged(layout: LayoutNode | undefined, by: "hand" | "page", dragged?: readonly string[]): void;
  /** Tells `listener` the layout before and after the page, not a hand or a turn, changed it to what it can draw. */
  onFitted(listener: (was: LayoutNode | undefined, now: LayoutNode | undefined) => void): () => void;
  /** Keeps panels of a saved workspace not opened, closed when it was saved or failing to open, each in its key's slot until it is opened, replaced or removed. */
  keepClosed(panels: readonly ClosedPanel[]): void;
  /** Lets go of a closed panel's slot. */
  forget(key: string): void;
  /** How the layout is drawn: folded for lack of room, or `undefined` once it is drawn as it is. */
  drew(layout: LayoutNode | undefined): void;
  /** Brings an open panel forward, as placing it again would: in a dock, shown there and expanded. */
  show(key: string): void;
  /** An open panel's results asked again: what it shows now and what the Host says of it. */
  refreshed(key: string, changes: Pick<Panel<S>, "shows" | "note">): void;
  /** The user's hand closed an open panel: its slot keeps what it showed, to be opened again. */
  close(key: string): void;
  /** Takes panels away that the conversation no longer has, as the app's surfaces changed: not closed by the user. */
  drop(keys: readonly string[]): void;
  /** Closes every panel, for a new conversation. */
  clear(): void;
}

/** A dock by the panels it holds, in order. */
export const dockId = (keys: readonly string[]): string => keys.join("\n");

/** `layout` with a new panel on `key` where the Host puts it (`withNewPanel`), beside the panels on its edge. */
function placedNew(layout: LayoutNode | undefined, key: string, edge: Panel<unknown>["edge"], open: readonly Panel<unknown>[], focus: string | undefined): LayoutNode | undefined {
  return withNewPanel(layout, key, edge, open.filter((each) => each.edge === edge).map((each) => each.key), focus);
}

/** `layout` with a panel on `key` where `at` says, moved there when it is open; else, when new, where the Host puts it. */
function placedAt(state: WorkspaceState<unknown>, key: string, edge: Panel<unknown>["edge"], at: PanelAt | undefined, focused: string | undefined): LayoutNode | undefined {
  const open = layoutKeys(state.layout).includes(key);
  // A part `at` names that closed meanwhile places it as any new panel.
  const usable = usableAt(state.layout, at, key);
  if (open) return usable ? movedPanel(state.layout, key, usable) : state.layout;
  const others = [...state.panels.filter((each) => each.key !== key), { key, edge } as Panel<unknown>];
  return (usable && withPanel(state.layout, key, usable)) ?? placedNew(state.layout, key, edge, others, focused);
}

export function createWorkspace<S extends { dispose(): void }>(): Workspace<S> {
  let state: WorkspaceState<S> = { panels: [], closed: [] };
  /** The panel last brought forward, while it is open: a new panel goes beside it. */
  let focused: string | undefined;
  /** How many times the hand has put a panel where it is: the latest's `byHand`. */
  let hands = 0;
  /** The launcher's panel open, while it is a panel. */
  let launcher: string | undefined;
  const drawing: Workspace<S>["drawing"] = { docks: new Map(), shown: [] };
  const listeners = new Set<() => void>();
  const focusListeners = new Set<(focus: PanelFocus) => void>();
  const leftListeners = new Set<() => void>();
  const left = () => { for (const listener of leftListeners) listener(); };
  const fittedListeners = new Set<(was: LayoutNode | undefined, now: LayoutNode | undefined) => void>();
  function update(next: WorkspaceState<S>, focus?: PanelFocus): void {
    if (!next.panels.some(({ key }) => key === launcher)) launcher = undefined;
    const { launcher: _, ...rest } = next;
    state = launcher === undefined ? rest : { ...rest, launcher };
    if (focus) {
      focused = focus.key;
      for (const listener of focusListeners) listener(focus);
    }
    for (const listener of listeners) listener();
  }
  /** The layout keeping only what is still open. */
  const without = (keys: readonly string[]) => {
    const layout = normalLayout(state.layout, (key) => !keys.includes(key));
    return layout ? { layout } : {};
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onFocus(listener) {
      focusListeners.add(listener);
      return () => focusListeners.delete(listener);
    },
    place(given, at) {
      const before = state.panels.find((each) => each.key === given.key);
      if (before && before.view !== given.view) before.view.dispose();
      // Put somewhere by the model, it is no longer where the user's hand put it; placed again where it is, it still is.
      const { byHand: _, ...own } = given;
      const panel: Panel<S> = before?.byHand !== undefined && !at ? { ...own, byHand: before.byHand } : own;
      const panels = before ? state.panels.map((each) => (each === before ? panel : each)) : [...state.panels, panel];
      const layout = placedAt(state, panel.key, panel.edge, at, focused);
      update({
        panels,
        closed: state.closed.filter((each) => each.key !== panel.key),
        ...(layout ? { layout } : {}),
      }, { key: panel.key });
    },
    drawing,
    drawnByHand: left,
    onLeft(listener) {
      leftListeners.add(listener);
      return () => { leftListeners.delete(listener); };
    },
    hand() {
      const docks = panesOf(state.layout).flatMap(({ tabs }) => {
        const folded = drawing.docks.get(dockId(tabs));
        return folded === undefined ? [] : [{ panels: tabs, folded }];
      });
      const launched = controllersOf(state.layout).some(({ keys }) => keys.includes(state.launcher ?? ""));
      return {
        put: putByHand(state).map(({ key }) => key), ...(focused !== undefined ? { focused } : {}), docks,
        shown: drawing.shown.filter((key) => state.panels.some((each) => each.key === key)), ...(launched ? { launcher: state.launcher! } : {}),
      };
    },
    openLauncher(key) {
      if (key === state.launcher) return;
      launcher = key;
      update(state);
      left();
    },
    open(given, layout, hand) {
      const panels = given.map((panel) => {
        const put = hand?.put.indexOf(panel.key) ?? -1;
        return put < 0 ? panel : { ...panel, byHand: put + 1 };
      });
      if (hand) {
        hands = hand.put.length;
        focused = hand.focused;
        launcher = hand.launcher;
        for (const { panels: keys, folded } of hand.docks) drawing.docks.set(dockId(keys), folded);
        drawing.shown = hand.shown;
      }
      const keys = new Set(panels.map((panel) => panel.key));
      for (const before of state.panels) if (keys.has(before.key)) before.view.dispose();
      const open = [...state.panels.filter((each) => !keys.has(each.key)), ...panels];
      // What the layout leaves out is placed as any new panel would be.
      let next = normalLayout(layout, (key) => open.some((panel) => panel.key === key));
      for (const panel of open) if (!layoutKeys(next).includes(panel.key)) next = placedNew(next, panel.key, panel.edge, open, undefined);
      update({
        panels: open,
        closed: state.closed.filter((each) => !keys.has(each.key)),
        ...(next ? { layout: next } : {}),
      });
    },
    arrange(moves) {
      let next = state.layout;
      const panes = new Map<string, string>();
      moves.forEach((move, index) => {
        const where = `moves[${index}]`;
        const open = layoutKeys(next);
        const { panel, at, width, height, ...rest } = (move && typeof move === "object" ? move : {}) as Record<string, unknown>;
        if (typeof panel !== "string" || !open.includes(panel)) {
          throw new Error(`${where}.panel ${JSON.stringify(panel)} is not open: ${open.map((key) => `"${key}"`).join(", ") || "no panel is"}.`);
        }
        if (Object.keys(rest).length > 0 || [at, width, height].filter((each) => each !== undefined).length !== 1) {
          throw new Error(`${where}: give {panel, at} to move it, or {panel, width} or {panel, height} to resize it.`);
        }
        next = at === undefined ? resizedPanel(next, panel, checkPanelSize(width, height, where)) : movedPanel(next, panel, sharedPaneAt(panes, checkPanelAt(at, next, panel, `${where}.at`), panel, next));
      });
      // What the model moved is no longer where the user's hand put it.
      const asked = moves.map((move) => (move as { panel: string }).panel);
      const panels = state.panels.map((each) => (each.byHand !== undefined && asked.includes(each.key) ? unmarked(each) : each));
      if (!sameLayout(next, state.layout) || panels.some((each, index) => each !== state.panels[index])) {
        const { layout: _, ...rest } = state;
        update({ ...rest, ...(next ? { layout: next } : {}), panels });
      }
      return state.layout;
    },
    arranged(layout, by, dragged = []) {
      const next = normalLayout(layout, (key) => state.panels.some((panel) => panel.key === key));
      // A neighbour a drag reshaped, or the panels of a split the hand resized as a whole, were not put anywhere by it.
      const hand = by === "hand" ? [...dragged.filter((key) => layoutKeys(next).includes(key)), ...resizedKeys(state.layout, next)] : [];
      // Marked in the order the hand put them; one put already keeps its place.
      const marks = new Map<string, number>();
      for (const key of hand) {
        if (!marks.has(key) && state.panels.some((each) => each.key === key && each.byHand === undefined)) marks.set(key, ++hands);
      }
      // The drag may be told after the layout it made was read.
      if (sameLayout(next, state.layout) && marks.size === 0) return;
      const panels = marks.size ? state.panels.map((each) => (marks.has(each.key) ? { ...each, byHand: marks.get(each.key)! } : each)) : state.panels;
      const { layout: was, ...rest } = state;
      if (by === "page") for (const listener of fittedListeners) listener(was, next);
      update({ ...rest, ...(next ? { layout: next } : {}), panels });
    },
    onFitted(listener) {
      fittedListeners.add(listener);
      return () => fittedListeners.delete(listener);
    },
    keepClosed(given) {
      const kept = given.filter(({ key }) => !state.panels.some((each) => each.key === key));
      if (kept.length > 0) update({ ...state, closed: [...kept, ...state.closed.filter((each) => !kept.some(({ key }) => key === each.key))] });
    },
    forget(key) {
      if (state.closed.some((each) => each.key === key)) update({ ...state, closed: state.closed.filter((each) => each.key !== key) });
    },
    drew(layout) {
      const drawn = layout && !sameLayout(layout, state.layout) ? normalLayout(layout) : undefined;
      if (sameLayout(drawn, state.drawn)) return;
      const { drawn: _, ...rest } = state;
      update({ ...rest, ...(drawn ? { drawn } : {}) });
    },
    show(key) {
      if (!state.panels.some((each) => each.key === key)) return;
      update(state, { key, shown: true });
      left();
    },
    refreshed(key, changes) {
      if (!state.panels.some((each) => each.key === key)) return;
      update({ ...state, panels: state.panels.map((each) => {
        return each.key === key ? { ...each, ...changes } : each;
      }) });
    },
    close(key) {
      const panel = state.panels.find((each) => each.key === key);
      if (!panel) return;
      panel.view.dispose();
      if (focused === key) focused = undefined;
      const { title, shows, saved, from } = panel;
      update({
        panels: state.panels.filter((each) => each !== panel),
        closed: [{ key, title, shows, from, ...(saved ? { saved } : {}) }, ...state.closed.filter((each) => each.key !== key)],
        ...without([key]),
      });
    },
    drop(keys) {
      const gone = state.panels.filter((each) => keys.includes(each.key));
      if (gone.length === 0) return;
      for (const panel of gone) panel.view.dispose();
      if (focused !== undefined && keys.includes(focused)) focused = undefined;
      update({
        panels: state.panels.filter((each) => !gone.includes(each)),
        closed: state.closed,
        ...without(keys),
      });
    },
    clear() {
      if (state.panels.length === 0 && state.closed.length === 0) return;
      for (const panel of state.panels) panel.view.dispose();
      focused = undefined;
      drawing.docks.clear();
      drawing.shown = [];
      update({ panels: [], closed: [] });
    },
  };
}

/** The panels the user's hand put where they are, in the order it did. */
function putByHand<S>(state: WorkspaceState<S>): Panel<S>[] {
  return state.panels.filter((panel) => panel.byHand !== undefined).sort((a, b) => a.byHand! - b.byHand!);
}

/** A panel no longer where the user's hand put it. */
function unmarked<S>({ byHand: _, ...panel }: Panel<S>): Panel<S> {
  return panel;
}

/** Where the workspace's panels sit as a turn is told it, and which the user's hand put there; nothing while none is open. */
export function describeArrangement(state: WorkspaceState<unknown>): string {
  if (state.panels.length === 0) return "";
  const byHand = putByHand(state);
  return [
    `Arranged around the map: ${describeLayout(state.layout)}. A row sets its parts side by side, left to right; a column,`
      + " top to bottom; a percent is a part's share of its split; tabs(...) is one group showing one of its panels at a time."
      + (describeContainers(state.layout) ? ` ${describeContainers(state.layout)}` : ""),
    ...(state.drawn
      ? [`Drawn now, as the screen has too little room for it: ${describeLayout(state.drawn)}. The arrangement above is kept, and drawn as it is once there is room.`]
      : []),
    ...(byHand.length
      ? [`Put where they are by the user's hand: ${byHand.map((panel) => `"${panel.key}"`).join(", ")}.`]
      : []),
  ].join("\n");
}
