/**
 * The workspace: the map, always there and always the largest thing, and the
 * panels answers were set out in around it (`ui/workspace.ts`).
 *
 * Where a panel first goes is the Host's: beside the map, or below it for
 * something wide (`WorkspacePanel.edge`), joining the panels already on that
 * edge as a tab. After that the user arranges them — drags, resizes,
 * closes — and the Host keeps what they did. The map has no tab, so it cannot
 * be closed or stacked behind a panel; panels may only be split off its edges.
 *
 * Panels draw with the `always` renderer, so moving one never re-mounts it: a
 * map view or a chart keeps its state wherever it is dragged.
 */

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DockviewReact, themeLight, type DockviewApi, type IDockviewPanelProps } from "dockview-react";
import "dockview-react/dist/styles/dockview.css";

import type { Workspace, WorkspaceState } from "./ui/workspace.js";

const MAP_PANEL = "map";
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
  return <>{useContext(SlotsContext)!.map}</>;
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

/** Makes the layout show what the workspace holds: new panels placed, gone ones closed, the focus brought forward. */
function sync(api: DockviewApi, state: WorkspaceState<unknown>, focused: { seq: number }): void {
  for (const panel of [...api.panels]) {
    if (panel.id !== MAP_PANEL && !state.panels.some((each) => each.key === panel.id)) panel.api.close();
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
  if (state.focus && state.focus.seq !== focused.seq) {
    focused.seq = state.focus.seq;
    api.getPanel(state.focus.key)?.api.setActive();
  }
}

export function WorkspaceView<S>({ workspace, map, renderPanel }: {
  readonly workspace: Workspace<S>;
  /** The map's own element, drawn in the map's place. */
  readonly map: ReactNode;
  readonly renderPanel: (view: S) => ReactNode;
}) {
  const [api, setApi] = useState<DockviewApi | null>(null);
  const focused = useRef({ seq: 0 });
  const current = useRef(workspace);
  current.current = workspace;
  useEffect(() => {
    if (!api) return;
    sync(api, workspace.getState(), focused.current);
    return workspace.subscribe(() => sync(api, workspace.getState(), focused.current));
  }, [api, workspace]);

  return (
    <SlotsContext.Provider value={{ map, workspace: workspace as Workspace<unknown>, renderPanel: renderPanel as (view: unknown) => ReactNode }}>
      <DockviewReact
        className="workspace"
        theme={themeLight}
        components={COMPONENTS}
        disableFloatingGroups
        onReady={(event) => {
          const mapPanel = event.api.addPanel({ id: MAP_PANEL, component: "map", title: "Map", renderer: "always" });
          // No tab to drag or close; panels split off its edges but never stack on it.
          mapPanel.group.model.header.hidden = true;
          mapPanel.group.locked = true;
          // A user's close goes back to the workspace, which holds what is open.
          event.api.onDidRemovePanel((panel) => { if (panel.id !== MAP_PANEL) current.current.close(panel.id); });
          setApi(event.api);
        }}
      />
    </SlotsContext.Provider>
  );
}
