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
 * (`app-agent/source.ts`). Where a panel sits on screen is the page's, but
 * for the app's layout, which the panels opened with it are set out by.
 */

import type { LayoutNode, RefreshOn } from "@agentic-workspace/definition/app-definition.js";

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
  /** How the panels last opened together are to be set out around the map (`open`); `seq` tells one opening from the next. */
  readonly arrangement?: { readonly layout: LayoutNode; readonly seq: number };
}

export interface Workspace<S> {
  getState(): WorkspaceState<S>;
  subscribe(listener: () => void): () => void;
  /** Shows `panel` under its key, replacing what the key showed. */
  place(panel: WorkspacePanel<S>): void;
  /** Shows `panels` at once, set out around the map as `layout` says: an app's widgets as it opens. */
  open(panels: readonly WorkspacePanel<S>[], layout: LayoutNode): void;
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

export function createWorkspace<S extends { dispose(): void }>(): Workspace<S> {
  let state: WorkspaceState<S> = { panels: [], closed: [] };
  let seq = 0;
  const listeners = new Set<() => void>();
  function update(next: WorkspaceState<S>): void {
    state = next;
    for (const listener of listeners) listener();
  }
  const focusOn = (key: string) => ({ key, seq: ++seq });

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    place(panel) {
      const before = state.panels.find((each) => each.key === panel.key);
      if (before && before.view !== panel.view) before.view.dispose();
      update({
        panels: before ? state.panels.map((each) => (each === before ? panel : each)) : [...state.panels, panel],
        closed: state.closed.filter((each) => each.key !== panel.key),
        focus: focusOn(panel.key),
      });
    },
    open(panels, layout) {
      const keys = new Set(panels.map((panel) => panel.key));
      for (const before of state.panels) if (keys.has(before.key)) before.view.dispose();
      update({
        panels: [...state.panels.filter((each) => !keys.has(each.key)), ...panels],
        closed: state.closed.filter((each) => !keys.has(each.key)),
        ...(state.focus ? { focus: state.focus } : {}),
        arrangement: { layout, seq: ++seq },
      });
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
        ...(state.arrangement ? { arrangement: state.arrangement } : {}),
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
        ...(state.arrangement ? { arrangement: state.arrangement } : {}),
      });
    },
    clear() {
      if (state.panels.length === 0 && state.closed.length === 0) return;
      for (const panel of state.panels) panel.view.dispose();
      update({ panels: [], closed: [] });
    },
  };
}

/** How many closed panels a turn is told of. */
const CLOSED_TOLD = 5;

/** The workspace as a turn is told it: what each panel is and shows, never where it is. */
export function describeWorkspace(state: WorkspaceState<unknown>): string {
  const line = (panel: ClosedPanel & Pick<WorkspacePanel<unknown>, "refreshes">) =>
    `- key "${panel.key}": ${JSON.stringify(panel.title)}${panel.shows.length ? `, showing ${panel.shows.join(", ")}` : ""}`
    + (panel.refreshes?.on.includes("filter") ? `, asked again when the filter of ${panel.refreshes.layers.map((layer) => `layer "${layer}"`).join(" or ")} changes` : "")
    + (panel.refreshes?.on.includes("view") ? ", asked again when the view moves" : "");
  return [
    state.panels.length
      ? ["Workspace panels beside the map, which the user sees while the chat goes on:", ...state.panels.map(line)].join("\n")
      : "The workspace beside the map has no panels.",
    ...(state.closed.length
      ? [["Closed by the user:", ...state.closed.slice(0, CLOSED_TOLD).map(line)].join("\n")]
      : []),
  ].join("\n");
}
