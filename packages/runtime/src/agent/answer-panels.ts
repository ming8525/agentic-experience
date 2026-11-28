/**
 * Answers set out in the workspace (`ui/workspace.ts`), with no model.
 *
 * A panel gets a surface of its own, given the answer's messages; the chat's
 * surface is what it was answered with. A panel placed with `refreshOn` asks
 * its results again whenever their layer's filter changes or the view comes to
 * rest, whoever moved it, one refresh at a time per panel, the latest pending.
 * A panel's tables mark the rows whose features are selected — by a row or a
 * button, or clicked on the map; a query's highlight shows an answer, and
 * selects nothing — and its filter controls the option the layer's filter is
 * set to (`MapSession.chosenRows`).
 */

import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { filterApi } from "@agentic-workspace/a2ui/filter.js";
import { boundPath, tableApi } from "@agentic-workspace/a2ui/table.js";
import { componentsOf } from "@agentic-workspace/a2ui/tree.js";
import { NO_FILTER, resultDataModel, resultPath } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import type { RefreshOn, Workspace, WorkspacePanel } from "../ui/workspace.js";

/** The renderer's runtime, as far as a turn needs it. Structural, so a headless one satisfies it. */
export interface TurnSurface {
  ingest(messages: readonly AgentToRendererMessage[]): void;
  dispose(): void;
}

/** What an answer's surface was given, so it can be drawn again in a panel. */
export interface Answer {
  readonly messages: readonly AgentToRendererMessage[];
  readonly title: string;
  readonly shows: readonly string[];
  readonly key: string;
  readonly refreshOn?: readonly RefreshOn[];
  /** The Express it was accepted from: with `shows`, how it was made. */
  readonly ui?: string;
  /** The app's widget it was opened from. */
  readonly widget?: string;
}

export interface AnswerPanels<S extends TurnSurface> {
  /** An answer as a panel would show it, drawn afresh; undefined without a workspace. */
  panelOf(surfaceId: string): WorkspacePanel<S> | undefined;
  /** Sets an answer out under its key; the panel, or undefined when there is nowhere to. */
  place(surfaceId: string): WorkspacePanel<S> | undefined;
  /** A panel just set out: its rows marked as the map has chosen, and brought up to the map if it changed meanwhile. */
  settle(panel: WorkspacePanel<S>): void;
  /** Stops following the map: its panels' conversation is over. */
  dispose(): void;
}

export function createAnswerPanels<S extends TurnSurface>(options: {
  readonly session: MapSession;
  readonly workspace: Workspace<S> | undefined;
  readonly answers: ReadonlyMap<string, Answer>;
  createSurface(): S;
}): AnswerPanels<S> {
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
    const answer = panel && answers.get(panel.from);
    if (!panel || !answer) return;
    const indices = [...new Set(selectable(answer.messages, answer.shows).map((table) => table.index))];
    panel.view.ingest(indices.flatMap((index) => {
      const layerId = session.results.get(panel.shows[index]!)?.layerId;
      const at = (part: string, value: unknown) => ({ version: "1.0" as const, updateDataModel: { surfaceId: panel.from, path: resultPath(answer.shows[index]!, part), value } });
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
    const answer = panel && answers.get(panel.from);
    if (!workspace || !panel?.refreshes || !answer) return;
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
    if (workspace.getState().panels.find((each) => each.key === key)?.view !== panel.view) return;
    panel.view.ingest(stale.filter((index) => shows[index] !== panel.shows[index]).map((index) => ({
      version: "1.0",
      updateDataModel: { surfaceId: panel.from, path: resultPath(answer.shows[index]!), value: resultDataModel(session.results.get(shows[index]!)!) },
    })));
    workspace.refreshed(key, { shows, note: [filterNote(shows), ...(failed.length > 0 ? [`Not updated: ${failed.join("; ")}`] : [])].filter(Boolean).join(" · ") });
    markSelection(key);
  }

  function panelOf(surfaceId: string): WorkspacePanel<S> | undefined {
    const answer = answers.get(surfaceId);
    if (!workspace || !answer) return undefined;
    const view = options.createSurface();
    // Its own copy: a renderer keeps the data model it is given, and a panel's may be asked again.
    const messages = structuredClone(answer.messages);
    // Its tables and filter controls show what the map has chosen, where the Host puts it.
    for (const { component, index } of selectable(messages, answer.shows)) {
      component["selected"] = { "@path": resultPath(answer.shows[index]!, "selected") };
      if (component.component === filterApi.name) component["unfiltered"] = { "@path": resultPath(answer.shows[index]!, "unfiltered") };
    }
    view.ingest(messages);
    const layers = [...new Set(answer.shows.flatMap((id) => session.results.get(id)?.layerId ?? []))];
    const refreshes = answer.refreshOn ? { on: answer.refreshOn, layers } : undefined;
    // A table is wide: it reads best under the map.
    const below = componentsOf(answer.messages).some((component) => component.component === tableApi.name);
    return {
      key: answer.key, title: answer.title, view, from: surfaceId, shows: answer.shows, ...(below ? { edge: "bottom" as const } : {}),
      ...(refreshes ? { refreshes, note: filterNote(answer.shows) } : {}),
    };
  }

  function settle(panel: WorkspacePanel<S>): void {
    markSelection(panel.key);
    if (panel.refreshes) refresh(panel.key);
  }

  // A layer's filter changed, or the view, whoever changed it: the panels asked again on it are.
  const unfollow = [session.port.onFilterChange((layerId) => {
    for (const panel of workspace?.getState().panels ?? []) {
      markSelection(panel.key);
      if (panel.refreshes?.on.includes("filter") && panel.refreshes.layers.includes(layerId)) refresh(panel.key);
    }
  }), session.port.onViewChange(() => {
    for (const panel of workspace?.getState().panels ?? []) {
      if (panel.refreshes?.on.includes("view")) refresh(panel.key);
    }
  }), session.onHighlightChange(() => {
    for (const panel of workspace?.getState().panels ?? []) markSelection(panel.key);
  })];

  return {
    panelOf,
    place(surfaceId) {
      const panel = panelOf(surfaceId);
      if (!workspace || !panel) return undefined;
      workspace.place(panel);
      settle(panel);
      return panel;
    },
    settle,
    dispose: () => unfollow.forEach((stop) => stop()),
  };
}
