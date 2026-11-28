/**
 * The workspace: the map, always there and always the largest thing, and the
 * panels answers were set out in around it (`ui/workspace.ts`).
 *
 * Where a panel first goes is the Host's: beside the map, or below it for
 * something wide (`WorkspacePanel.edge`), joining the panels already on that
 * edge as a tab — except the panels an app opens with, which are set out as
 * its layout says (`ui/arrangement.ts`). After that the user arranges them —
 * drags, resizes, closes — and the Host keeps what they did; in the builder's
 * Design view, what the author's hand arranged is the app's layout (`arranged`).
 * The map has no tab, so it cannot be closed or stacked behind a panel; panels
 * may only be split off its edges.
 *
 * Panels draw with the `always` renderer, so moving one never re-mounts it: a
 * map view or a chart keeps its state wherever it is dragged.
 */

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DockviewReact, themeLight, type DockviewApi, type IDockviewPanelProps } from "dockview-react";
import "dockview-react/dist/styles/dockview.css";

import type { LayoutNode } from "@agentic-workspace/definition/app-definition.js";
import { dockviewLayout, layoutOf, MAP_PANEL, sameLayout } from "./ui/arrangement.js";
import type { Workspace, WorkspaceState } from "./ui/workspace.js";
/** The share of the workspace a first panel takes from the map: beside it, or below it. */
const FIRST_PANEL_SHARE = 0.4;
const FIRST_BOTTOM_SHARE = 0.35;
const MIN_BOTTOM_HEIGHT = 120;

interface Slots {
  readonly map: ReactNode;
  readonly workspace: Workspace<unknown>;
  readonly renderPanel: (view: unknown) => ReactNode;
}

const SlotsContext = createContext<Slots | null>(null);

function MapPanel() {
  return <div className="workspace-map" style={{ display: "contents" }}>{useContext(SlotsContext)!.map}</div>;
}

function AnswerPanel({ params }: IDockviewPanelProps<{ readonly key: string }>) {
  const { workspace, renderPanel } = useContext(SlotsContext)!;
  const state = useSyncExternalStore(workspace.subscribe, workspace.getState);
  const panel = state.panels.find((each) => each.key === params.key);
  return panel
    ? <div className="workspace-panel" data-panel={panel.key}>
      {panel.note ? <p className="workspace-note">{panel.note}</p> : null}
      {renderPanel(panel.view)}
    </div>
    : null;
}

const COMPONENTS = { map: MapPanel, answer: AnswerPanel };

/**
 * A panel just set out below the map, shrunk to what it holds when that is
 * less than its share: three rows need not take a third of the screen. Once,
 * when it is placed; after that its height is the user's.
 */
function fitBelow(api: DockviewApi, key: string): void {
  // Twice: once for dockview to mount the panel, once for React to draw into it.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const panel = api.getPanel(key);
    const element = document.querySelector<HTMLElement>(`.workspace-panel[data-panel="${CSS.escape(key)}"]`);
    if (!panel || !element) return;
    const group = panel.group.element.getBoundingClientRect().height;
    const chrome = group - element.offsetHeight;
    element.style.height = "auto";
    const content = element.offsetHeight;
    element.style.height = "";
    const height = Math.max(MIN_BOTTOM_HEIGHT, content + chrome);
    if (height < group) panel.group.api.setSize({ height });
  }));
}

/** No tab to drag or close; panels split off its edges but never stack on it. */
function holdMap(api: DockviewApi): void {
  const group = api.getPanel(MAP_PANEL)!.group;
  group.model.header.hidden = true;
  group.locked = true;
}

/** What `sync` has done, between calls: the focus brought forward, the arrangement set out, and whether it is setting one out now. */
interface Synced { seq: number; arranged: number; arranging: boolean }

/**
 * Makes the layout show what the workspace holds: panels opened together set
 * out as their layout says, other new panels placed, gone ones closed, the
 * focus brought forward.
 */
function sync(api: DockviewApi, state: WorkspaceState<unknown>, synced: Synced): void {
  // Gone from the workspace, not closed by the user's hand: not the author's arrangement either.
  synced.arranging = true;
  try {
    for (const panel of [...api.panels]) {
      if (panel.id !== MAP_PANEL && !state.panels.some((each) => each.key === panel.id)) panel.api.close();
    }
  } finally { synced.arranging = false; }
  if (state.arrangement && state.arrangement.seq !== synced.arranged) {
    synced.arranged = state.arrangement.seq;
    const open = new Map(state.panels.map((panel) => [panel.key, panel.title]));
    const laid = dockviewLayout(state.arrangement.layout, open, { width: api.width, height: api.height });
    if (laid) {
      // The map is moved, never mounted again; a panel the layout leaves out is placed below, as any other.
      synced.arranging = true;
      try { api.fromJSON(laid, { reuseExistingPanels: true }); } finally { synced.arranging = false; }
      holdMap(api);
    }
  }
  for (const panel of state.panels) {
    const shown = api.getPanel(panel.key);
    if (shown) {
      if (shown.title !== panel.title) shown.api.setTitle(panel.title);
      continue;
    }
    // Beside the panels already out on its edge, as a tab; the first one on an edge splits off the map there.
    const edgeOf = (id: string) => state.panels.find((each) => each.key === id)?.edge;
    const onEdge = api.panels.filter((each) => each.id !== MAP_PANEL && edgeOf(each.id) === panel.edge);
    const beside = api.activePanel && onEdge.includes(api.activePanel) ? api.activePanel : onEdge.at(-1);
    api.addPanel({
      id: panel.key, component: "answer", title: panel.title, params: { key: panel.key }, renderer: "always",
      ...(beside
        ? { position: { referenceGroup: beside.group } }
        : panel.edge === "bottom"
          ? { position: { referencePanel: MAP_PANEL, direction: "below" }, initialHeight: Math.round(api.height * FIRST_BOTTOM_SHARE) }
          : { position: { referencePanel: MAP_PANEL, direction: "right" }, initialWidth: Math.round(api.width * FIRST_PANEL_SHARE) }),
    });
    if (!beside && panel.edge === "bottom") fitBelow(api, panel.key);
  }
  if (state.focus && state.focus.seq !== synced.seq) {
    synced.seq = state.focus.seq;
    api.getPanel(state.focus.key)?.api.setActive();
  }
}

/** What the author's hand arranged in the Design view, read as the app's layout. */
export interface Arranged {
  /** The layout as the app has it now: what a change is told from. */
  readonly layout: LayoutNode | undefined;
  /** The app's widgets, by key: what a layout keeps of the panels open. */
  readonly isWidget: (key: string) => boolean;
  /** The layout as it is, each time the user's hand changed it. */
  readonly onChange: (layout: LayoutNode | undefined) => void;
}

export function WorkspaceView<S>({ workspace, map, renderPanel, arranged }: {
  readonly workspace: Workspace<S>;
  /** The map's own element, drawn in the map's place. */
  readonly map: ReactNode;
  readonly renderPanel: (view: S) => ReactNode;
  readonly arranged?: Arranged;
}) {
  const [api, setApi] = useState<DockviewApi | null>(null);
  const synced = useRef<Synced>({ seq: 0, arranged: 0, arranging: false });
  const current = useRef({ workspace, arranged });
  current.current = { workspace, arranged };
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!api) return;
    // Another stage's workspace counts afresh; what the last one set out goes, as it is not this one's.
    synced.current = { seq: 0, arranged: 0, arranging: false };
    sync(api, workspace.getState(), synced.current);
    return workspace.subscribe(() => sync(api, workspace.getState(), synced.current));
  }, [api, workspace]);

  // Read after the user's own hand — a drag, a resize, a close — never after the Host placed or arranged something.
  useEffect(() => {
    const root = element.current;
    if (!api || !root) return;
    let touched = false;
    const read = () => requestAnimationFrame(() => {
      const watching = current.current.arranged;
      if (!watching) return;
      const layout = layoutOf(api.toJSON(), watching.isWidget);
      if (!sameLayout(layout, watching.layout)) watching.onChange(layout);
    });
    // A hand inside a panel or the map uses what it shows; the arrangement is moved by tabs, edges and sashes.
    const touch = (event: PointerEvent) => {
      if (!(event.target instanceof Element && event.target.closest(".workspace-panel, .workspace-map"))) touched = true;
    };
    const settle = () => { if (touched) { touched = false; read(); } };
    root.addEventListener("pointerdown", touch, true);
    window.addEventListener("pointerup", settle, true);
    const moved = api.onDidMovePanel(read);
    const dropped = api.onDidDrop(read);
    const removed = api.onDidRemovePanel(() => { if (!synced.current.arranging) read(); });
    return () => {
      root.removeEventListener("pointerdown", touch, true);
      window.removeEventListener("pointerup", settle, true);
      moved.dispose(); dropped.dispose(); removed.dispose();
    };
  }, [api]);

  return (
    <SlotsContext.Provider value={{ map, workspace: workspace as Workspace<unknown>, renderPanel: renderPanel as (view: unknown) => ReactNode }}>
      <div ref={element} style={{ display: "contents" }}><DockviewReact
        className="workspace"
        theme={themeLight}
        components={COMPONENTS}
        disableFloatingGroups
        onReady={(event) => {
          event.api.addPanel({ id: MAP_PANEL, component: "map", title: "Map", renderer: "always" });
          holdMap(event.api);
          // A user's close goes back to the workspace, which holds what is open; setting out a layout closes nothing.
          event.api.onDidRemovePanel((panel) => {
            if (panel.id !== MAP_PANEL && !synced.current.arranging) current.current.workspace.close(panel.id);
          });
          setApi(event.api);
        }}
      /></div>
    </SlotsContext.Provider>
  );
}
