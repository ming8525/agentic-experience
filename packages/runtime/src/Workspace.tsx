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
 * may only be split off its edges. Every panel closes by the user's hand: by its tab's close in a tab group, by the
 * close in its header in a dock or a launcher. The workspace keeps what it showed, to be opened again
 * (`ui/workspace.ts`).
 *
 * Two containers arrange panels without tabs. A pane, a dock to the author, is a group whose panels
 * share its area, one always shown: dockview draws it with no tabs, and each of
 * its panels draws the pane's icon rail on its side away from the map, its own icon marked, so
 * a click on another shows that one, and a click on the one shown collapses the pane to its rail and back (`Folds`).
 * It opens folded where the layout says so; one at a side of the whole grid is at the app's edge, full height.
 * A controller, a launcher to the author, is a row of icons on a corner
 * of the map, drawn over the map by the map's own panel and never by dockview:
 * a click opens that panel over the map, one at a time, and its fold button or
 * its icon again folds it back. Which one is open is the user's
 * (`WorkspaceState.launcher`); placed or shown again by a turn, a panel in a controller opens.
 *
 * Panels draw with the `always` renderer, so moving one never re-mounts it: a
 * map view or a chart keeps its state wherever it is dragged. A panel is a
 * size container its surface fits: rows wrap, and its one chart or table
 * takes the height left (`data-fill-height`, `a2ui/fill.ts`).
 */

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type ReactNode } from "react";
import { DockviewDefaultTab, DockviewReact, themeLight, type DockviewApi, type IDockviewPanelHeaderProps, type IDockviewPanelProps, type SerializedDockview } from "dockview-react";
import "dockview-react/dist/styles/dockview.css";

import { distinctIcons, type LayoutNode, type LayoutTabs, type SurfaceIcon } from "@agentic-workspace/definition/app-definition.js";
import { controllersOf, fittedLayout, gridKeys, mapSideOf, normalLayout, offGridKeys, panesOf, tabGroupsOf, sameLayout, withOffGrid } from "@agentic-workspace/definition/layout.js";
import { CONTAINER_ICON_PATHS, SURFACE_ICON_PATHS } from "@agentic-workspace/app-agent/map-icons.js";
import { dockviewLayout, layoutOf, MAP_PANEL, MIN_MAP } from "./ui/arrangement.js";
import { dockId, type Workspace, type Panel } from "./ui/workspace.js";

const MIN_BOTTOM_HEIGHT = 120;

interface Slots {
  readonly map: ReactNode;
  readonly workspace: Workspace<unknown>;
  readonly renderPanel: (view: unknown) => ReactNode;
  readonly folds: Folds;
  /** The user's hand closes an open panel, wherever it sits. */
  readonly close: (key: string) => void;
}

/** A pane collapsed to its rail: the extent it had along its split, a row or a column, and its least and most there. */
interface Fold { readonly row: boolean; readonly extent: number; readonly least: number; readonly most: number }

/**
 * The panes in the grid collapsed to their rail, by `dockId`. Only how they are drawn: the layout keeps each at the
 * extent it had (`unfolded`), so a fold is never saved. A layout set out anew draws each as it opens, or as the user's
 * hand last left it (`Workspace.drawing`), until a turn says again how it opens.
 */
interface Folds {
  readonly get: () => ReadonlyMap<string, Fold>;
  readonly set: (id: string, fold: Fold | undefined) => void;
  /** The folds go, as a layout is set out anew; what the hand did stays. */
  readonly clear: () => void;
  /** Everything goes, for another stage's workspace. */
  readonly reset: () => void;
  /** Panes to collapse once they are drawn, each by the panel it shows, which takes it (`taken`). */
  readonly wanted: () => ReadonlySet<string>;
  readonly want: (ids: readonly string[]) => void;
  readonly taken: (id: string) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

function createFolds(): Folds {
  let folds: ReadonlyMap<string, Fold> = new Map();
  let wanted: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  // A new map each time, so a panel drawing from it draws again.
  const update = (next: ReadonlyMap<string, Fold>) => { folds = next; for (const listener of listeners) listener(); };
  return {
    get: () => folds,
    set(id, fold) {
      const next = new Map(folds);
      if (fold) next.set(id, fold); else next.delete(id);
      update(next);
    },
    clear() { if (folds.size) update(new Map()); },
    reset() { wanted = new Set(); update(new Map()); },
    wanted: () => wanted,
    want(ids) { wanted = new Set(ids); update(new Map(folds)); },
    taken(id) { if (wanted.has(id)) wanted = new Set([...wanted].filter((each) => each !== id)); },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

type GridNode = SerializedDockview["grid"]["root"];

/** Whether the group holding `key` sits in a row, beside its neighbours, rather than in a column. */
function inRow(serialized: SerializedDockview, key: string): boolean | undefined {
  // `row`: whether this node's parts lie side by side. A leaf answers its parent's.
  const find = (node: GridNode, row: boolean, parent: boolean): boolean | undefined => node.type === "branch"
    ? (node.data as GridNode[]).map((child) => find(child, !row, row)).find((found) => found !== undefined)
    : (node.data as { views: readonly string[] }).views.includes(key) ? parent : undefined;
  const row = serialized.grid.orientation === ("HORIZONTAL" as unknown as typeof serialized.grid.orientation);
  return find(serialized.grid.root, row, !row);
}

/** `serialized` with each collapsed pane at the extent it had: a fold is the user's, never the layout's. */
function unfolded(serialized: SerializedDockview, folds: ReadonlyMap<string, Fold>): SerializedDockview {
  if (folds.size === 0) return serialized;
  const foldOf = (node: GridNode) => node.type === "leaf" ? folds.get(dockId((node.data as { views: readonly string[] }).views)) : undefined;
  // A collapsed pane takes back the extent it had, from its neighbours, which took its room.
  const open = (node: GridNode): GridNode => {
    if (node.type === "leaf") return node;
    const parts = node.data as GridNode[];
    const total = parts.reduce((sum, part) => sum + (part.size ?? 0), 0);
    const back = parts.reduce((sum, part) => sum + (foldOf(part)?.extent ?? 0), 0);
    const now = parts.reduce((sum, part) => sum + (foldOf(part) ? part.size ?? 0 : 0), 0);
    const rest = total - now;
    const scale = rest > 0 ? Math.max(0, total - back) / rest : 1;
    return { ...node, data: parts.map((part) => {
      const fold = foldOf(part);
      return fold ? { ...part, size: fold.extent } : open({ ...part, size: (part.size ?? 0) * scale } as GridNode);
    }) } as GridNode;
  };
  return { ...serialized, grid: { ...serialized.grid, root: open(serialized.grid.root) } };
}

const SlotsContext = createContext<Slots | null>(null);

function MapPanel() {
  return <div className="workspace-map">{useContext(SlotsContext)!.map}<Controllers /></div>;
}

/** A panel's icon, from the Host's set: among those drawn with it, one none of the others has (`distinctIcons`). */
function PanelIcon({ icon }: { readonly icon: SurfaceIcon }) {
  return <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d={SURFACE_ICON_PATHS[icon]} /></svg>;
}

function Glyph16({ path }: { readonly path: string }) {
  return <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d={path} /></svg>;
}

/** An icon button named by `label`, which shows on hover or focus as a tip of the Host's own. */
function IconButton({ label, children, ...rest }: { readonly label: string; readonly children: ReactNode } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">) {
  return <button type="button" className="workspace-icon" aria-label={label} {...rest}>
    {children}<span className="workspace-tip" role="tooltip">{label}</span>
  </button>;
}

/**
 * What a panel draws: the Host's note on it, its surface, and what its queries keep by handle. A panel with room of its own lets its one chart or table
 * fill it; one over the map (`fill` false) is as tall as what it holds.
 */
function PanelBody({ panel, fill = true }: { readonly panel: Panel<unknown>; readonly fill?: boolean }) {
  const { renderPanel } = useContext(SlotsContext)!;
  return <div className="workspace-panel" data-panel={panel.key} {...(fill ? { "data-fill-height": "" } : {})}>
    {panel.note ? <p className="workspace-note">{panel.note}</p> : null}
    {renderPanel(panel.view)}
  </div>;
}

/** The pane holding `key` as dockview draws it now, if one does. */
function paneOf(layout: LayoutNode | undefined, key: string): LayoutTabs | undefined {
  if (!layout || "map" in layout) return undefined;
  if ("tabs" in layout) return layout.pane && layout.tabs.includes(key) ? layout : undefined;
  return layout.parts.map((part) => paneOf(part, key)).find(Boolean);
}

function AnswerPanel({ params, containerApi }: IDockviewPanelProps<{ readonly key: string }>) {
  const { workspace, folds, close } = useContext(SlotsContext)!;
  const state = useSyncExternalStore(workspace.subscribe, workspace.getState);
  const folded = useSyncExternalStore(folds.subscribe, folds.get);
  const rail = useRef<HTMLElement>(null);
  const collapsing = useRef<(collapsed: boolean) => void>(undefined);
  const panel = state.panels.find((each) => each.key === params.key);
  const pane = panel && paneOf(state.drawn ?? state.layout, panel.key);
  const id = pane && dockId(pane.tabs);
  // Set out to open folded: collapsed once drawn, by the panel it shows.
  useEffect(() => {
    if (!id || !folds.wanted().has(id) || containerApi.getPanel(params.key)?.group.activePanel?.id !== params.key) return;
    folds.taken(id);
    requestAnimationFrame(() => collapsing.current?.(true));
  }, [id, folded, folds, containerApi, params.key]);
  // Brought forward, it is shown: its dock expands.
  useEffect(() => workspace.onFocus(({ key }) => {
    if (key !== params.key || !id || !folds.get().has(id)) return;
    workspace.drawing.docks.set(id, false);
    requestAnimationFrame(() => collapsing.current?.(false));
  }), [workspace, folds, id, params.key]);
  if (!panel) return null;
  if (!pane || !id) return <PanelBody panel={panel} />;
  // Drawn only while it is the one shown, so the rail marks it; a click shows another. Its header closes the one shown.
  const members = pane.tabs.flatMap((key) => state.panels.find((each) => each.key === key) ?? []);
  const icons = distinctIcons(members.map((member) => member.icon));
  const fold = folded.get(id);
  // Collapsed to its rail along its split: narrowed beside its neighbours, or lowered above or below them.
  const collapse = (collapsed: boolean) => {
    const group = containerApi.getPanel(panel.key)?.group;
    const nav = rail.current;
    const fold = folds.get().get(id);
    if (!group || !nav) return;
    if (collapsed) {
      if (fold) return;
      const row = inRow(containerApi.toJSON(), panel.key) ?? true;
      const last = nav.lastElementChild?.getBoundingClientRect().bottom ?? 0;
      const size = Math.ceil(row ? nav.offsetWidth : last - nav.getBoundingClientRect().top + parseFloat(getComputedStyle(nav).paddingBottom));
      folds.set(id, row
        ? { row, extent: group.api.width, least: group.minimumWidth, most: group.maximumWidth }
        : { row, extent: group.api.height, least: group.minimumHeight, most: group.maximumHeight });
      group.api.setConstraints(row ? { minimumWidth: size, maximumWidth: size } : { minimumHeight: size, maximumHeight: size });
      group.api.setSize(row ? { width: size } : { height: size });
    } else if (fold) {
      folds.set(id, undefined);
      group.api.setConstraints(fold.row ? { minimumWidth: fold.least, maximumWidth: fold.most } : { minimumHeight: fold.least, maximumHeight: fold.most });
      group.api.setSize(fold.row ? { width: fold.extent } : { height: fold.extent });
    }
  };
  collapsing.current = collapse;
  // The user's hand: kept beside the layout, never in it.
  const byHand = (collapsed: boolean) => { workspace.drawing.docks.set(id, collapsed); collapse(collapsed); workspace.drawnByHand(); };
  // Its rail on its outer side, away from the map: right of the map, on its right.
  const end = mapSideOf(state.drawn ?? state.layout, panel.key) === "right";
  return <div className="workspace-pane" data-collapsed={fold ? true : undefined} data-rail={end ? "end" : undefined}>
    <nav ref={rail} className="workspace-pane-rail" aria-label="Dock panels">
      {members.map((member, index) => <IconButton
        key={member.key} label={member.key === panel.key ? `${fold ? "Expand" : "Collapse"} ${member.title}` : member.title}
        aria-current={member.key === panel.key ? "true" : undefined} aria-expanded={member.key === panel.key ? !fold : undefined}
        onClick={() => {
          if (member.key === panel.key) return byHand(!fold);
          if (fold) byHand(false);
          containerApi.getPanel(member.key)?.api.setActive();
        }}
      ><PanelIcon icon={icons[index]!} /></IconButton>)}
    </nav>
    {/* Hidden, not unmounted, so what it shows keeps its state. */}
    <section className="workspace-pane-body" aria-label={panel.title} style={fold ? { display: "none" } : undefined}>
      <header className="workspace-pane-head">
        <span>{panel.title}</span>
        <span className="workspace-pane-actions">
          <IconButton label="Collapse the dock" onClick={() => byHand(true)}><Glyph16 path={CONTAINER_ICON_PATHS.fold} /></IconButton>
          <IconButton label={`Close ${panel.title}`} onClick={() => close(panel.key)}><Glyph16 path={CONTAINER_ICON_PATHS.close} /></IconButton>
        </span>
      </header>
      <PanelBody panel={panel} />
    </section>
  </div>;
}

/** The controllers on the map: each a row of icons on its corner, one panel open over the map at a time. */
function Controllers() {
  const { workspace, close } = useContext(SlotsContext)!;
  const state = useSyncExternalStore(workspace.subscribe, workspace.getState);
  const { launcher: open } = state;
  const setOpen = workspace.openLauncher;
  const controllers = controllersOf(state.layout);
  // Placed or shown again by a turn, it opens; what was focused before this map was drawn does not.
  useEffect(() => workspace.onFocus(({ key }) => {
    if (controllersOf(workspace.getState().layout).some((controller) => controller.keys.includes(key))) workspace.openLauncher(key);
  }), [workspace]);
  if (controllers.length === 0) return null;
  return <div className="map-controllers">
    {controllers.map(({ corner, keys }) => {
      const panels = keys.flatMap((key) => state.panels.find((each) => each.key === key) ?? []);
      const shown = panels.find((panel) => panel.key === open);
      const icons = distinctIcons(panels.map((panel) => panel.icon));
      return <div key={corner} className="map-controller" data-corner={corner}>
        <div className="map-controller-icons" role="toolbar" aria-label={`Launcher, ${corner.replace("-", " ")}`}>
          {panels.map((panel, index) => <IconButton
            key={panel.key} label={panel.title} aria-expanded={panel.key === open}
            onClick={() => setOpen(panel.key === open ? undefined : panel.key)}
          ><PanelIcon icon={icons[index]!} /></IconButton>)}
        </div>
        {shown
          ? <section className="map-controller-panel" aria-label={shown.title}>
            <header className="workspace-pane-head">
              <span>{shown.title}</span>
              <span className="workspace-pane-actions">
                <IconButton label={`Fold ${shown.title}`} onClick={() => setOpen(undefined)}><Glyph16 path={CONTAINER_ICON_PATHS.fold} /></IconButton>
                <IconButton label={`Close ${shown.title}`} onClick={() => { setOpen(undefined); close(shown.key); }}><Glyph16 path={CONTAINER_ICON_PATHS.close} /></IconButton>
              </span>
            </header>
            <PanelBody panel={shown} fill={false} />
          </section>
          : null}
      </div>;
    })}
  </div>;
}

const COMPONENTS = { map: MapPanel, answer: AnswerPanel };

/** A tab of a plain tab group, to show, drag and close a panel by; a dock has none, and the map's group no header. */
function Tab(props: IDockviewPanelHeaderProps) {
  return <DockviewDefaultTab {...props} />;
}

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

/**
 * No tab to drag or close; panels split off its edges but never stack on it. The room a split gains or loses is the
 * map's first, as a dock folding to its rail gives the map its room, wherever the dock is: dockview takes a view's
 * priority only as it is made, so it is set on the group here.
 */
function holdMap(api: DockviewApi): void {
  const group = api.getPanel(MAP_PANEL)!.group;
  group.model.header.hidden = true;
  group.locked = true;
  (group as unknown as { _priority?: string })._priority = "high";
}

/**
 * What `sync` has done, between calls: the panel to bring forward next, whether it is setting the layout out now, and the
 * last fitted layout it set out with what dockview drew of it, so a fitted drawing held to least sizes is not set out
 * again and again.
 */
interface Synced {
  focus?: string; arranging: boolean; readonly folds: Folds; fitted?: { readonly target: LayoutNode | undefined; readonly shown: LayoutNode | undefined };
  /** How each dock opened when last set out, by `dockId`: a turn that changes it overrides the user's hand. */
  openings?: ReadonlyMap<string, boolean>;
}

/** The arrangement dockview shows, every panel kept, with the controllers the workspace has and its docks' openings. */
const shownLayout = (api: DockviewApi, workspace: Workspace<unknown>, folds: Folds) =>
  withOffGrid(layoutOf(unfolded(api.toJSON(), folds.get()), () => true), workspace.getState().layout);

/**
 * Tells the workspace which panel each group of several shows, once all its panels are drawn: one of the layout drawn in
 * another's tab group for lack of room keeps the panel it showed, for when it is drawn as it is.
 */
function tellShown(api: DockviewApi, workspace: Workspace<unknown>): void {
  const { panels, layout } = workspace.getState();
  if (gridKeys(layout).some((key) => panels.some((panel) => panel.key === key) && !api.getPanel(key))) return;
  const shown = api.groups.flatMap(({ panels: held, activePanel }) => (held.length > 1 && activePanel ? [activePanel.id] : []));
  const kept = tabGroupsOf(layout).flatMap((keys) => (keys.some((key) => shown.includes(key)) ? [] : keys.find((key) => workspace.drawing.shown.includes(key)) ?? []));
  workspace.drawing.shown = [...shown, ...kept];
}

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
  // A controller's panels are drawn over the map, never by dockview.
  const held = offGridKeys(state.layout);
  const fresh = state.panels.filter((panel) => !held.includes(panel.key) && !api.getPanel(panel.key));
  let laidOut = false;
  // The layout as the room it has now draws it: fitted, unfolding again as the workspace grows.
  const { fitted, folded } = target(api, workspace);
  // Gone from the workspace, or set out anew: not the user's hand.
  synced.arranging = true;
  try {
    for (const panel of [...api.panels]) {
      if (panel.id !== MAP_PANEL && (held.includes(panel.id) || !state.panels.some((each) => each.key === panel.id))) panel.api.close();
    }
    const shown = shownLayout(api, workspace, synced.folds);
    const kept = synced.fitted && sameLayout(synced.fitted.target, fitted) && sameLayout(synced.fitted.shown, shown);
    if (fresh.length > 0 || (!sameLayout(shown, fitted) && !kept)) {
      const open = new Map(state.panels.filter((panel) => !held.includes(panel.key)).map((panel) => [panel.key, panel.title]));
      const laid = dockviewLayout(state.layout, open, { width: api.width, height: api.height });
      if (laid) {
        // Each group keeps the tab it shows; the map is moved, never mounted again.
        // The first set out, as in a saved workspace, shows those it was left with.
        const first = api.panels.every((panel) => panel.id === MAP_PANEL);
        const active = [...new Set([...api.groups.flatMap((group) => group.activePanel?.id ?? []), ...(first ? workspace.drawing.shown : [])])];
        const keep = (node: typeof laid.grid.root): void => {
          if (node.type === "branch") (node.data as (typeof laid.grid.root)[]).forEach(keep);
          else {
            const group = node.data as { views: string[]; activeView?: string };
            group.activeView = active.find((view) => group.views.includes(view)) ?? group.activeView;
          }
        };
        keep(laid.grid.root);
        api.fromJSON(laid, { reuseExistingPanels: true });
        holdMap(api);
        // Set out anew, each pane is drawn as it opens, or as the user's hand left it until a turn says again how it opens.
        synced.folds.clear();
        const openings = new Map(panesOf(fitted).map((pane) => [dockId(pane.tabs), pane.pane?.collapsed === true]));
        for (const [id, collapsed] of openings) if (synced.openings?.has(id) && synced.openings.get(id) !== collapsed) workspace.drawing.docks.delete(id);
        synced.openings = openings;
        synced.folds.want([...openings].filter(([id, collapsed]) => workspace.drawing.docks.get(id) ?? collapsed).map(([id]) => id));
        laidOut = true;
      }
    }
  } finally { synced.arranging = false; }
  for (const panel of state.panels) {
    const shown = api.getPanel(panel.key);
    if (shown && shown.title !== panel.title) shown.api.setTitle(panel.title);
  }
  if (synced.focus !== undefined) {
    api.getPanel(synced.focus)?.api.setActive();
    synced.focus = undefined;
  }
  tellShown(api, workspace);
  // What dockview could not keep as asked is what the user sees: the layout says so too, once it has settled. A fold
  // is only how it is drawn: the layout is kept, and the drawing told beside it.
  const report = () => {
    const drawn = shownLayout(api, workspace, synced.folds);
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
  /** The app's surfaces, by key: what a layout keeps of the panels open. */
  readonly isSurface: (key: string) => boolean;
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
  const [folds] = useState(createFolds);
  const synced = useRef<Synced>({ arranging: false, folds });
  const current = useRef({ workspace, arranged });
  current.current = { workspace, arranged };
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!api) return;
    // Another stage's workspace counts afresh; what the last one set out goes, as it is not this one's.
    folds.reset();
    synced.current = { arranging: false, folds };
    const room = workspace as Workspace<unknown>;
    sync(api, room, synced.current);
    // Told before the state's listeners, so the sync that follows brings it forward once the layout is set out.
    const unfocus = room.onFocus(({ key }) => { synced.current.focus = key; });
    const unsubscribe = room.subscribe(() => sync(api, room, synced.current));
    // Resized, it may no longer hold what it shows side by side; once a frame, after dockview has laid itself out.
    const box = element.current?.firstElementChild;
    let frame = 0;
    const resized = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => sync(api, room, synced.current));
    });
    if (box) resized.observe(box);
    const active = api.onDidActivePanelChange(() => { if (!synced.current.arranging) { tellShown(api, room); room.drawnByHand(); } });
    return () => { unfocus(); unsubscribe(); active.dispose(); resized.disconnect(); cancelAnimationFrame(frame); };
  }, [api, workspace, folds]);

  // A panel shown again is marked a moment, so asking for one already in view still answers.
  useEffect(() => {
    let frame = 0;
    const unfocus = workspace.onFocus((focus) => {
      if (!focus.shown) return;
      cancelAnimationFrame(frame);
      // Twice: once for dockview or the pane to bring it forward, once for React to draw it there.
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
        const shown = document.querySelector<HTMLElement>(`.workspace-panel[data-panel="${CSS.escape(focus.key)}"]`);
        if (!shown) return;
        shown.scrollIntoView({ block: "nearest" });
        shown.classList.remove("workspace-panel-shown");
        void shown.offsetWidth;
        shown.classList.add("workspace-panel-shown");
        shown.addEventListener("animationend", () => shown.classList.remove("workspace-panel-shown"), { once: true });
      }); });
    });
    return () => { unfocus(); cancelAnimationFrame(frame); };
  }, [workspace]);

  // Read after the user's own hand — a drag, a resize, a close — never after the Host placed or arranged something.
  useEffect(() => {
    const root = element.current;
    if (!api || !root) return;
    let touched = false;
    const read = (dragged: readonly string[] = []) => requestAnimationFrame(() => {
      const { workspace: room, arranged: watching } = current.current;
      // Only the fitted drawing again, as after a click on a tab of a folded group: the hand changed nothing.
      const { fitted, folded } = target(api, room);
      if (folded && dragged.length === 0 && sameLayout(shownLayout(api, room, folds), fitted)) return;
      room.arranged(shownLayout(api, room, folds), "hand", dragged);
      if (!watching) return;
      const layout = withOffGrid(layoutOf(unfolded(api.toJSON(), folds.get()), watching.isSurface), watching.layout);
      const size = { width: api.width, height: api.height };
      if (!sameLayout(layout, watching.layout) && !sameLayout(layout, fittedLayout(normalLayout(watching.layout, watching.isSurface), size))) watching.onChange(layout);
    });
    // A sash alone resizes by a press; a move, a drop and a close are told below. A dock folded gives its room to the map,
    // so what is beside the map then has another share of it: no resize of its user's.
    const touch = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(".dv-sash")) touched = true;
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
  }, [api, folds]);

  // A panel dockview draws is closed through it, which tells the workspace and reads the layout back; a launcher's, here.
  const close = (key: string) => {
    const drawn = api?.getPanel(key);
    if (drawn) { drawn.api.close(); return; }
    const { workspace: room, arranged: watching } = current.current;
    room.close(key);
    watching?.onChange(normalLayout(watching.layout, (each) => each !== key));
  };

  return (
    <SlotsContext.Provider value={{ map, workspace: workspace as Workspace<unknown>, renderPanel: renderPanel as (view: unknown) => ReactNode, folds, close }}>
      <div className="workspace-frame"><div ref={element} style={{ display: "contents" }}><DockviewReact
        className="workspace"
        theme={themeLight}
        components={COMPONENTS}
        defaultTabComponent={Tab}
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
      /></div></div>
    </SlotsContext.Provider>
  );
}
