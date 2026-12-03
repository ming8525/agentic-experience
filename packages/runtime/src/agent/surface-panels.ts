/**
 * Answers set out in the workspace (`ui/workspace.ts`) as live surfaces, with
 * no model.
 *
 * A panel gets a surface of its own, given the answer's messages; the chat's
 * surface is what it was answered with. A panel placed with `watch` asks
 * its results again whenever their layer's filter changes or the view comes to
 * rest, whoever moved it, one refresh at a time per panel, the latest pending.
 * A panel's tables mark the rows whose features are selected — by a row or a
 * button, or clicked on the map; a query's highlight shows an answer, and
 * selects nothing — and its filter controls the option the layer's filter is
 * set to (`MapSession.chosenRows`).
 *
 * A panel's view draws a surface of its own id, never the chat's, so nothing
 * done to a panel reaches an answer in the chat. An answer placed on a key as
 * only new data for the answer its panel shows (a change that kept the
 * Express) is put into that view in place; any other is drawn afresh. Either
 * way the panel then shows that answer, as it was answered.
 */

import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { filterApi } from "@agentic-workspace/a2ui/filter.js";
import { boundPath, tableApi } from "@agentic-workspace/a2ui/table.js";
import { componentsOf } from "@agentic-workspace/a2ui/tree.js";
import { vegaChartApi } from "@agentic-workspace/a2ui/chart.js";
import type { SurfaceIcon, SurfaceMode } from "@agentic-workspace/definition/app-definition.js";
import { NO_FILTER, resultDataModel, resultPath } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import type { PanelAt } from "@agentic-workspace/definition/layout.js";
import type { PanelSurface } from "@agentic-workspace/app-agent/map-prompt.js";
import { capturePanel } from "@agentic-workspace/app-agent/surface-kernel.js";
import type { Watch, Workspace, Panel } from "../ui/workspace.js";

/** The renderer's runtime, as far as a turn needs it. Structural, so a headless one satisfies it. */
export interface SurfaceRenderer {
  ingest(messages: readonly AgentToRendererMessage[]): void;
  dispose(): void;
}

/**
 * A surface the conversation drew, in the chat or set out as a panel: what it was given, so it can be drawn again in a
 * panel. With `ui` and `shows`, how it was made (`capturePanel`).
 */
export interface ConversationSurface {
  readonly messages: readonly AgentToRendererMessage[];
  readonly title: string;
  readonly shows: readonly string[];
  readonly key: string;
  /**
   * `live` when it was made to be set out, placed by the model or opened from a saved surface: a panel showing it is asked
   * again on what it watches. `slice` otherwise: shown in a panel, set out by the user, it stays as it was drawn.
   */
  readonly mode: SurfaceMode;
  readonly watch?: readonly Watch[];
  /** The Express it was accepted from: with `shows`, how it was made. */
  readonly ui?: string;
  /** The key of the app's saved surface it was opened from. */
  readonly saved?: string;
  /** The icon its saved surface was given, if any. */
  readonly icon?: SurfaceIcon;
}

export interface SurfacePanels<S extends SurfaceRenderer> {
  /** An answer as a panel would show it, drawn afresh; undefined without a workspace. */
  panelOf(surfaceId: string): Panel<S> | undefined;
  /**
   * Sets an answer out under its key; the panel, or undefined when there is nowhere to. `dataOf`: the answer it is only
   * new data for, whose Express it keeps; while the key's panel shows that one, the panel is updated in place. `at`:
   * where it goes, as the model asked.
   */
  place(surfaceId: string, dataOf?: string, at?: PanelAt): Panel<S> | undefined;
  /** The open panels a turn may change, each with the surface it shows now and the answer that is. */
  surfaces(): (PanelSurface & { readonly from: string })[];
  /** A panel just set out: its rows marked as the map has chosen, and brought up to the map if it changed meanwhile. */
  settle(panel: Panel<S>): void;
  /** Stops watching the map: its panels' conversation is over. */
  dispose(): void;
}

export function createSurfacePanels<S extends SurfaceRenderer>(options: {
  readonly session: MapSession;
  readonly workspace: Workspace<S> | undefined;
  readonly answers: ReadonlyMap<string, ConversationSurface>;
  createSurface(): S;
}): SurfacePanels<S> {
  const { session, workspace, answers } = options;

  /** What the Host says on a panel asked again on filters: the filter its results are under, per layer; nothing while there is none. */
  function filterNote(shows: readonly string[]): string {
    const results = shows.flatMap((id) => session.results.get(id) ?? []).filter((result) => result.layerFilter !== undefined && result.layerFilter !== NO_FILTER);
    return [...new Map(results.map((result) => [result.layerId, result])).values()].map((result) => {
      const title = session.port.layers.find((layer) => layer.id === result.layerId)?.title ?? result.layerId;
      return `Map filter on "${title}": ${result.layerFilter}`;
    }).join(" · ");
  }

  /**
   * The tables and filter controls of an answer that show a result's rows, by the
   * index of the result among those it binds: each marks the rows the map has
   * chosen (`MapSession.chosenRows`).
   */
  function selectable(messages: readonly AgentToRendererMessage[], shows: readonly string[]) {
    return componentsOf(messages).flatMap((component) => {
      const property = component.component === tableApi.name ? "rows" : component.component === filterApi.name ? "options" : undefined;
      const path = property && boundPath(component, property);
      const index = path ? shows.findIndex((id) => path === resultPath(id, "rows")) : -1;
      return index >= 0 ? [{ component, index }] : [];
    });
  }

  /** Marks in a panel's tables and filter controls the rows the map has chosen now. */
  function markSelection(key: string): void {
    const panel = workspace?.getState().panels.find((each) => each.key === key);
    const answer = panel && answers.get(panel.drawn);
    if (!panel || !answer) return;
    const indices = [...new Set(selectable(answer.messages, answer.shows).map((table) => table.index))];
    panel.view.ingest(indices.flatMap((index) => {
      const layerId = session.results.get(panel.shows[index]!)?.layerId;
      const at = (part: string, value: unknown) => ({ version: "1.0" as const, updateDataModel: { surfaceId: panel.surfaceId, path: resultPath(answer.shows[index]!, part), value } });
      return [at("selected", session.chosenRows(panel.shows[index]!)), at("unfiltered", layerId !== undefined && session.port.filterOf(layerId) === null)];
    }));
  }

  /** Per panel, the refresh running, and whether another was asked for meanwhile: one at a time, the latest wins. */
  const running = new Set<string>();
  const queued = new Set<string>();

  function refresh(key: string): void {
    if (running.has(key)) { queued.add(key); return; }
    running.add(key);
    void refreshPanel(key).finally(() => {
      running.delete(key);
      if (queued.delete(key)) refresh(key);
    });
  }

  /**
   * Asks again the results a panel shows that ran under another filter or view
   * than the map's now, each as a new result, and puts each where the surface
   * binds the one it replaces: the surface is the answer's, its data the map's.
   */
  async function refreshPanel(key: string): Promise<void> {
    const panel = workspace?.getState().panels.find((each) => each.key === key);
    const answer = panel && answers.get(panel.drawn);
    if (!workspace || !panel?.watching || !answer) return;
    const stale = panel.shows.flatMap((id, index) => {
      const result = session.results.get(id);
      return result && (result.layerFilter !== undefined || result.view) && !session.isCurrent(id) ? [index] : [];
    });
    if (stale.length === 0) return;
    const shows = [...panel.shows];
    const failed: string[] = [];
    for (const index of stale) {
      try {
        shows[index] = (await session.requery(shows[index]!)).id;
      } catch (error) {
        failed.push(`${shows[index]}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // Replaced meanwhile, or given another answer in place: what was asked is no longer what it shows.
    const after = workspace.getState().panels.find((each) => each.key === key);
    if (after?.view !== panel.view || after.from !== panel.from) return;
    putResults(panel, stale.filter((index) => shows[index] !== panel.shows[index]).map((index) => [index, shows[index]!]));
    workspace.refreshed(key, { shows, note: [filterNote(shows), ...(failed.length > 0 ? [`Not updated: ${failed.join("; ")}`] : [])].filter(Boolean).join(" · ") });
    markSelection(key);
  }

  /** Puts results into a panel's view where the answer it was drawn from binds the one at each index. */
  function putResults(panel: Panel<S>, results: readonly (readonly [index: number, id: string])[]): void {
    const drawn = answers.get(panel.drawn)!;
    panel.view.ingest(results.map(([index, id]) => ({
      version: "1.0",
      updateDataModel: { surfaceId: panel.surfaceId, path: resultPath(drawn.shows[index]!), value: resultDataModel(session.results.get(id)!) },
    })));
  }

  /** What a panel showing an answer is told of the map: what it watches, on which layers, and the filter they are under. */
  function watching(answer: ConversationSurface): Pick<Panel<S>, "watching" | "note"> {
    const layers = [...new Set(answer.shows.flatMap((id) => session.results.get(id)?.layerId ?? []))];
    return answer.mode === "live" && answer.watch ? { watching: { on: answer.watch, layers }, note: filterNote(answer.shows) } : {};
  }

  let drawnCount = 0;

  function panelOf(surfaceId: string): Panel<S> | undefined {
    const answer = answers.get(surfaceId);
    if (!workspace || !answer) return undefined;
    const view = options.createSurface();
    const surface = `panel-${++drawnCount}`;
    // Its own copy, on a surface of its own: a renderer keeps the data model it is given, and a panel's may be asked again.
    const messages = structuredClone(answer.messages).map((message) => onSurface(message, surface));
    // Its tables and filter controls show what the map has chosen, where the Host puts it.
    for (const { component, index } of selectable(messages, answer.shows)) {
      component["selected"] = { "@path": resultPath(answer.shows[index]!, "selected") };
      if (component.component === filterApi.name) component["unfiltered"] = { "@path": resultPath(answer.shows[index]!, "unfiltered") };
    }
    view.ingest(messages);
    const edge = edgeOf(answer.messages);
    return {
      key: answer.key, title: answer.title, mode: answer.mode, view, from: surfaceId, surfaceId: surface, drawn: surfaceId, shows: answer.shows,
      icon: answer.icon ?? iconOf(answer.messages), ...(edge ? { edge } : {}), ...watching(answer),
    };
  }

  /**
   * The key's panel given an answer that is only new data for the one it shows: the same view, the new results put
   * where the drawn answer binds the old ones. Undefined when the panel no longer shows that one, or the two do not
   * bind as many results.
   */
  function inPlace(surfaceId: string, dataOf: string): Panel<S> | undefined {
    const answer = answers.get(surfaceId);
    const panel = answer && workspace?.getState().panels.find((each) => each.key === answer.key);
    if (!answer || !panel || panel.from !== dataOf || answers.get(panel.drawn)?.shows.length !== answer.shows.length) return undefined;
    const { watching: _watching, note: _note, ...kept } = panel;
    const next: Panel<S> = { ...kept, from: surfaceId, title: answer.title, mode: answer.mode, shows: answer.shows, ...watching(answer) };
    putResults(next, answer.shows.map((id, index) => [index, id]));
    return next;
  }

  function settle(panel: Panel<S>): void {
    markSelection(panel.key);
    if (panel.watching) refresh(panel.key);
  }

  // A layer's filter changed, or the view, whoever changed it: the panels asked again on it are.
  const unfollow = [session.port.onFilterChange((layerId) => {
    for (const panel of workspace?.getState().panels ?? []) {
      markSelection(panel.key);
      if (panel.watching?.on.includes("layerFilter") && panel.watching.layers.includes(layerId)) refresh(panel.key);
    }
  }), session.port.onViewChange(() => {
    for (const panel of workspace?.getState().panels ?? []) {
      if (panel.watching?.on.includes("view")) refresh(panel.key);
    }
  }), session.onHighlightChange(() => {
    for (const panel of workspace?.getState().panels ?? []) markSelection(panel.key);
  })];

  return {
    panelOf,
    place(surfaceId, dataOf, at) {
      const panel = (dataOf !== undefined ? inPlace(surfaceId, dataOf) : undefined) ?? panelOf(surfaceId);
      if (!workspace || !panel) return undefined;
      workspace.place(panel, at);
      settle(panel);
      return panel;
    },
    surfaces: () => (workspace?.getState().panels ?? []).flatMap((panel) => {
      const answer = answers.get(panel.from);
      if (!answer?.ui) return [];
      const captured = capturePanel({ ui: answer.ui, shows: answer.shows }, panel.shows, session, answer.watch);
      return "problems" in captured ? [] : [{ key: panel.key, title: panel.title, from: panel.from, ...captured }];
    }),
    settle,
    dispose: () => unfollow.forEach((stop) => stop()),
  };
}

/** Which edge of the map a panel drawing `messages` first goes to: a table is wide, and reads best under the map. */
function edgeOf(messages: readonly AgentToRendererMessage[]): Panel<unknown>["edge"] {
  return componentsOf(messages).some((component) => component.component === tableApi.name) ? "bottom" : undefined;
}

/** The icon a panel drawing `messages` shows as, given none: what it draws, a chart, a table or a list, else a stat. */
function iconOf(messages: readonly AgentToRendererMessage[]): SurfaceIcon {
  const drawn = new Set(componentsOf(messages).map((component) => component.component));
  return drawn.has(vegaChartApi.name) ? "chart" : drawn.has(tableApi.name) ? "table" : drawn.has("List") ? "list" : "stat";
}

/** A message to the renderer, about the surface `surfaceId` instead. */
function onSurface(message: AgentToRendererMessage, surfaceId: string): AgentToRendererMessage {
  return Object.fromEntries(Object.entries(message).map(([kind, body]) =>
    [kind, body && typeof body === "object" && "surfaceId" in body ? { ...body, surfaceId } : body])) as unknown as AgentToRendererMessage;
}
