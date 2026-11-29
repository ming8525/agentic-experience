/**
 * The workspace: the map, always there and always the largest thing, and the
 * panels answers were set out in around it (`ui/workspace.ts`).
 *
 * Where the panels sit is the workspace's layout (`WorkspaceState.layout`),
 * drawn here through dockview (`ui/arrangement.ts`); dockview's own state is
 * never the truth. What the user's hand does — drags, resizes, closes — is read
 * back into the layout, and so is what dockview could not keep as asked (a
 * panel's least size). Where the workspace is too small to set panels side by
 * side, the layout is drawn fitted (`fittedLayout`: neighbours share a tab
 * group), fitted again whenever it is resized; that is only how it is drawn
 * (`WorkspaceState.drawn`), never the layout, so it is drawn as it is again
 * once there is room. In the builder's Design view, what the author's hand
 * arranged is also the app's layout (`arranged`).
 * The map has no tab, so it cannot be closed or stacked behind a panel; panels
 * may only be split off its edges.
 *
 * Panels draw with the `always` renderer, so moving one never re-mounts it: a
 * map view or a chart keeps its state wherever it is dragged. A panel is a
 * size container its surface fits: rows wrap, and its one chart or table
 * takes the height left (`data-fill-height`, `a2ui/fill.ts`).
 */

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DockviewReact, themeLight, type DockviewApi, type IDockviewPanelProps } from "dockview-react";
import "dockview-react/dist/styles/dockview.css";

import type { LayoutNode } from "@agentic-workspace/definition/app-definition.js";
import { fittedLayout, normalLayout, sameLayout } from "@agentic-workspace/definition/layout.js";
import { dockviewLayout, layoutOf, MAP_PANEL, MIN_MAP } from "./ui/arrangement.js";
import type { Workspace } from "./ui/workspace.js";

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
    ? <div className="workspace-panel" data-panel={panel.key} data-fill-height>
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
function fitBelow(api: DockviewApi, key: string, fitted: () => void): void {
  // Twice: once for dockview to mount the panel, once for React to draw into it.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const panel = api.getPanel(key);
    const element = document.querySelector<HTMLElement>(`.workspace-panel[data-panel="${CSS.escape(key)}"]`);
    if (!panel || !element) return;
    const group = panel.group.element.getBoundingClientRect().height;
    const chrome = group - element.offsetHeight;
    // A panel is a size container, so it has no height of its own content: what it holds is measured, top to bottom.
    const [first, last] = [element.firstElementChild, element.lastElementChild];
    if (!first || !last) return;
    const style = getComputedStyle(element);
    const content = last.getBoundingClientRect().bottom - first.getBoundingClientRect().top + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const height = Math.max(MIN_BOTTOM_HEIGHT, Math.ceil(content + chrome));
    if (height < group) {
      panel.group.api.setSize({ height });
      fitted();
    }
  }));
}

/** No tab to drag or close; panels split off its edges but never stack on it. */
function holdMap(api: DockviewApi): void {
  const group = api.getPanel(MAP_PANEL)!.group;
  group.model.header.hidden = true;
  group.locked = true;
}

/**
 * What `sync` has done, between calls: the focus brought forward, whether it is setting the layout out now, and the
 * last fitted layout it set out with what dockview drew of it, so a fitted drawing held to least sizes is not set out
 * again and again.
 */
interface Synced { seq: number; arranging: boolean; fitted?: { readonly target: LayoutNode | undefined; readonly shown: LayoutNode | undefined } }

/** The arrangement dockview shows, every panel kept. */
const shownLayout = (api: DockviewApi) => layoutOf(api.toJSON(), () => true);

/** What the workspace's layout is drawn as in the room it has now, and whether that is other than the layout: folded. */
function target(api: DockviewApi, workspace: Workspace<unknown>) {
  const state = workspace.getState();
  const layout = normalLayout(state.layout, (key) => state.panels.some((panel) => panel.key === key));
  const fitted = fittedLayout(layout, { width: api.width, height: api.height });
  return { fitted, folded: !sameLayout(fitted, layout) };
}

/**
 * Makes dockview show what the workspace holds: gone panels closed, the layout set out when what is shown differs
 * from it, the focus brought forward.
 */
function sync(api: DockviewApi, workspace: Workspace<unknown>, synced: Synced): void {
  const state = workspace.getState();
  const fresh = state.panels.filter((panel) => !api.getPanel(panel.key));
  let laidOut = false;
  // The layout as the room it has now draws it: fitted, unfolding again as the workspace grows.
  const { fitted, folded } = target(api, workspace);
  // Gone from the workspace, or set out anew: not the user's hand.
  synced.arranging = true;
  try {
    for (const panel of [...api.panels]) {
      if (panel.id !== MAP_PANEL && !state.panels.some((each) => each.key === panel.id)) panel.api.close();
    }
    const shown = shownLayout(api);
    const kept = synced.fitted && sameLayout(synced.fitted.target, fitted) && sameLayout(synced.fitted.shown, shown);
    if (fresh.length > 0 || (!sameLayout(shown, fitted) && !kept)) {
      const open = new Map(state.panels.map((panel) => [panel.key, panel.title]));
      const laid = dockviewLayout(state.layout, open, { width: api.width, height: api.height });
      if (laid) {
        // Each group keeps the tab it shows; the map is moved, never mounted again.
        const active = new Set(api.groups.flatMap((group) => group.activePanel?.id ?? []));
        const keep = (node: typeof laid.grid.root): void => {
          if (node.type === "branch") (node.data as (typeof laid.grid.root)[]).forEach(keep);
          else {
            const group = node.data as { views: string[]; activeView?: string };
            group.activeView = group.views.find((view) => active.has(view)) ?? group.activeView;
          }
        };
        keep(laid.grid.root);
        api.fromJSON(laid, { reuseExistingPanels: true });
        holdMap(api);
        laidOut = true;
      }
    }
  } finally { synced.arranging = false; }
  for (const panel of state.panels) {
    const shown = api.getPanel(panel.key);
    if (shown && shown.title !== panel.title) shown.api.setTitle(panel.title);
  }
  if (state.focus && state.focus.seq !== synced.seq) {
    synced.seq = state.focus.seq;
    api.getPanel(state.focus.key)?.api.setActive();
  }
  // What dockview could not keep as asked is what the user sees: the layout says so too, once it has settled. A fold
  // is only how it is drawn: the layout is kept, and the drawing told beside it.
  const report = () => {
    const drawn = shownLayout(api);
    synced.fitted = { target: fitted, shown: drawn };
    if (folded) workspace.drew(drawn);
    else {
      workspace.drew(undefined);
      workspace.arranged(drawn, "page");
    }
  };
  if (laidOut) requestAnimationFrame(report);
  else if (!folded && state.drawn) requestAnimationFrame(() => workspace.drew(undefined));
  for (const panel of fresh) {
    if (panel.edge === "bottom" && api.getPanel(panel.key)?.group.panels.length === 1) fitBelow(api, panel.key, report);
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
  const synced = useRef<Synced>({ seq: 0, arranging: false });
  const current = useRef({ workspace, arranged });
  current.current = { workspace, arranged };
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!api) return;
    // Another stage's workspace counts afresh; what the last one set out goes, as it is not this one's.
    synced.current = { seq: 0, arranging: false };
    const room = workspace as Workspace<unknown>;
    sync(api, room, synced.current);
    const unsubscribe = room.subscribe(() => sync(api, room, synced.current));
    // Resized, it may no longer hold what it shows side by side; once a frame, after dockview has laid itself out.
    const box = element.current?.firstElementChild;
    let frame = 0;
    const resized = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => sync(api, room, synced.current));
    });
    if (box) resized.observe(box);
    return () => { unsubscribe(); resized.disconnect(); cancelAnimationFrame(frame); };
  }, [api, workspace]);

  // Read after the user's own hand — a drag, a resize, a close — never after the Host placed or arranged something.
  useEffect(() => {
    const root = element.current;
    if (!api || !root) return;
    let touched = false;
    const read = (dragged: readonly string[] = []) => requestAnimationFrame(() => {
      const { workspace: room, arranged: watching } = current.current;
      // Only the fitted drawing again, as after a click on a tab of a folded group: the hand changed nothing.
      const { fitted, folded } = target(api, room);
      if (folded && dragged.length === 0 && sameLayout(shownLayout(api), fitted)) return;
      room.arranged(shownLayout(api), "hand", dragged);
      if (!watching) return;
      const layout = layoutOf(api.toJSON(), watching.isWidget);
      const size = { width: api.width, height: api.height };
      if (!sameLayout(layout, watching.layout) && !sameLayout(layout, fittedLayout(normalLayout(watching.layout, watching.isWidget), size))) watching.onChange(layout);
    });
    // A hand inside a panel or the map uses what it shows; the arrangement is moved by tabs, edges and sashes.
    const touch = (event: PointerEvent) => {
      if (!(event.target instanceof Element && event.target.closest(".workspace-panel, .workspace-map"))) touched = true;
    };
    const settle = () => { if (touched) { touched = false; read(); } };
    // A drag names the panel it moved: only that one is put where it is by the hand.
    root.addEventListener("pointerdown", touch, true);
    window.addEventListener("pointerup", settle, true);
    const moved = api.onDidMovePanel(({ panel }) => { if (!synced.current.arranging) read([panel.id]); });
    const dropped = api.onDidDrop(() => read());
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
          event.api.addPanel({ id: MAP_PANEL, component: "map", title: "Map", renderer: "always", ...MIN_MAP });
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
