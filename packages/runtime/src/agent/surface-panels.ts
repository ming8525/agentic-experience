/**
 * Answers set out in the workspace (`ui/workspace.ts`) as live surfaces, with
 * no model.
 *
 * A panel gets a surface of its own, given the answer's messages; the chat's
 * surface is what it was answered with. A panel placed with `watch` asks
 * its results again whenever their layer's filter changes, the view comes to
 * rest or the selection changes, whoever moved it, one refresh at a time per
 * panel, the latest pending.
 * A panel's tables mark the rows whose features are selected — the map has one
 * selection, whether the user's click, a button or the model's tools made it —
 * and its filter controls the option the layer's filter is set to
 * (`MapSession.chosenRows`). One that binds the map's layers is given them as
 * the map has them whenever one is shown or hidden, whoever did it.
 *
 * A panel's view draws a surface of its own id, never the chat's, so nothing
 * done to a panel reaches an answer in the chat. An answer placed on a key as
 * only new data for the answer its panel shows (a change that kept the
 * Express) is put into that view in place; any other is drawn afresh. Either
 * way the panel then shows that answer, as it was answered.
 *
 * A panel with inputs (`surface-inputs.ts`) keeps what its user chose, and a
 * press of its Run asks again, with no model, each result it shows whose query
 * names an input, with the group chosen; its note says what that is. A panel
 * with a Draw has the shape its user draws drawn on the map, kept here under its
 * key until it is cleared, drawn again or the panel is given another view; Run
 * asks the results whose query names it within that shape. Run also asks again
 * the results that took the view or the selection, if either has changed since,
 * as they are at the press: a panel not watching them says when they have.
 */

import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { checkApi } from "@agentic-workspace/a2ui/check.js";
import { filterApi } from "@agentic-workspace/a2ui/filter.js";
import { boundPath, tableApi } from "@agentic-workspace/a2ui/table.js";
import { componentsOf, withoutLeadingRule, withoutTitle } from "@agentic-workspace/a2ui/tree.js";
import { vegaChartApi } from "@agentic-workspace/a2ui/chart.js";
import type { Surface, SurfaceIcon } from "@agentic-workspace/definition/app-definition.js";
import type { DrawnShape, DrawTool, ViewExtent } from "@agentic-workspace/map/port.js";
import { DISTANCE, DRAWN, inputPath, layersPath, NO_FILTER, resultDataModel, resultPath, shapeWords, SUGGESTED, TYPED } from "@agentic-workspace/map/results.js";
import type { MapSession, UserInputs } from "@agentic-workspace/map/session.js";
import type { PanelAt } from "@agentic-workspace/definition/layout.js";
import { bindsLayerRows, boundResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { keptByHandle, type HeldSurface } from "@agentic-workspace/app-agent/surface-kernel.js";
import { DRAW_TOOLS, runApi } from "@agentic-workspace/a2ui/inputs.js";
import { withInputs } from "@agentic-workspace/app-agent/surface-inputs.js";
import { watchingOf, type Workspace, type Panel } from "../ui/workspace.js";

/** The renderer's runtime, as far as a turn needs it. Structural, so a headless one satisfies it. */
export interface SurfaceRenderer {
  ingest(messages: readonly AgentToRendererMessage[]): void;
  dispose(): void;
}

/**
 * A surface the conversation drew, in the chat or set out as a panel: the live surface it draws, held with the session's
 * result each of its data stands for as it was drawn, and the messages it was drawn with, so it can be drawn again in a
 * panel. Its surface is `live` when it was made to be set out, placed by the model or opened from a saved surface: a panel
 * showing it is asked again on what it watches. It is a `slice` otherwise, an answer only the chat shows.
 */
export interface ConversationSurface extends HeldSurface {
  readonly messages: readonly AgentToRendererMessage[];
  readonly title: string;
  readonly key: string;
  /** The key of the app's saved surface it was opened from. */
  readonly saved?: string;
  /** The icon its saved surface was given, if any. */
  readonly icon?: SurfaceIcon;
  /** Placed in the workspace as it was answered: the chat keeps only its words, replaced or closed. */
  readonly placed?: true;
}

/** The results an answer binds, in the order its surface binds them. */
export function showsOf(answer: Pick<ConversationSurface, "messages">): string[] {
  return boundResults(answer.messages);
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
  /** A panel just set out: its rows marked as the map has chosen, and brought up to the map if it changed meanwhile. */
  settle(panel: Panel<S>): void;
  /**
   * A press of Run on the panel drawing `surfaceId`: what it sent, the row chosen for each input by where the panel keeps
   * it, "" for none. False when no panel draws it.
   */
  run(surfaceId: string, sent: Readonly<Record<string, unknown>>): boolean;
  /**
   * A press of a Draw's tool on the panel drawing `surfaceId`: the user draws a shape with it on the map, kept for the
   * panel's Run in place of the one it held; "" clears it. False when no panel draws it, or the tool is no tool.
   */
  draw(surfaceId: string, tool: unknown): boolean;
  /**
   * Typing paused in a TextBox on the panel drawing `surfaceId`: the field's values for what is typed are put where it shows
   * them, the latest typing's alone. False when no panel draws it.
   */
  suggest(surfaceId: string, typed: unknown): boolean;
  /** Stops watching the map: its panels' conversation is over. */
  dispose(): void;
}

export function createSurfacePanels<S extends SurfaceRenderer>(options: {
  readonly session: MapSession;
  readonly workspace: Workspace<S> | undefined;
  readonly answers: ReadonlyMap<string, ConversationSurface>;
  /** False where its panels' buttons answer nothing, as in the builder's Design: no note says what a press of Run would take. */
  readonly pressable?: boolean;
  createSurface(): S;
}): SurfacePanels<S> {
  const { session, workspace, answers, pressable = true } = options;
  const layerOf = (result: string) => session.results.get(result)?.layerId;

  /**
   * What the Host says on a panel asked again on filters: the filter its results are under, per layer, in words where the
   * model described it or a result or row set it, else its where clause; nothing while there is none.
   */
  function filterNote(shows: readonly string[]): string {
    const results = shows.flatMap((id) => session.results.get(id) ?? []).filter((result) => result.layerFilter !== undefined && result.layerFilter !== NO_FILTER);
    return [...new Map(results.map((result) => [result.layerId, result])).values()].map((result) => {
      const title = session.port.layers.find((layer) => layer.id === result.layerId)?.title ?? result.layerId;
      return `Map filter on "${title}": ${result.layerFilterWords ?? result.layerFilter}`;
    }).join(" · ");
  }

  /** What the Host says on a panel with inputs: the group its results were asked within, in its values; nothing until one is chosen. */
  function chosenNote(shows: readonly string[]): string {
    const inputs = shows.flatMap((id) => session.results.get(id)?.chosen ?? []);
    const groups = [...new Set(inputs.flatMap((input) => input.label ?? input.group ?? []))];
    return groups.length > 0 ? `Chosen: ${groups.join("; ")}` : "";
  }

  /** What the Host says on a panel with a Draw: the shape its results were asked within; nothing until one is drawn. */
  function drawnNote(shows: readonly string[]): string {
    const inputs = shows.flatMap((id) => session.results.get(id)?.drawn ?? []);
    const shapes = [...new Set(inputs.flatMap((input) => input.text ?? []))];
    return shapes.length > 0 ? `Drawn: ${shapes.join("; ")}` : "";
  }

  /** What the Host says on a panel with a TextBox: the text its results were asked with; nothing until one is typed. */
  function typedNote(shows: readonly string[]): string {
    const inputs = shows.flatMap((id) => session.results.get(id)?.typed ?? []);
    const texts = [...new Set(inputs.flatMap((input) => input.text ?? []))];
    return texts.length > 0 ? `Typed: ${texts.map((text) => `“${text}”`).join("; ")}` : "";
  }

  /** What the Host says on a panel with Run whose results took the view or the selection: that it has changed since, which Run takes. */
  function sinceNote(shows: readonly string[]): string {
    const results = shows.flatMap((id) => session.results.get(id) ?? []);
    const selected = (layerId: string) => session.selection().find((entry) => entry.layerId === layerId)?.objectIds ?? [];
    const moved = results.some((result) => result.view && movedFrom(result.view, session.port.viewExtent()));
    const changed = results.some((result) => result.selection && !sameIds(result.selection.objectIds, selected(result.selection.layerId)));
    return [moved ? "The view has moved since: Run asks within it" : "", changed ? "The selection has changed since: Run asks on it" : ""]
      .filter(Boolean).join(" · ");
  }

  /**
   * What the Host says on a panel whose queries keep an earlier result's condition by handle, as a base or a spatial source:
   * whose, and, for a row, which group it is now. Asked again, or opened again, the panel shows within it as it stands.
   */
  function keptNote(shows: readonly string[]): string {
    return keptByHandle(shows, session).map((kept) => `Kept from ${kept}`).join(" · ");
  }

  /**
   * What the Host says on a panel showing `shows`: the filter they are under, when it watches the map, what was chosen,
   * drawn and typed, the conditions kept by handle, and, when it has Run, what has changed since that it would take.
   */
  function noteOf(watching: boolean, runs: boolean, shows: readonly string[], more: readonly string[] = []): string {
    return [
      watching ? filterNote(shows) : "", chosenNote(shows), drawnNote(shows), typedNote(shows), keptNote(shows),
      runs && pressable && !watching ? sinceNote(shows) : "", ...more,
    ].filter(Boolean).join(" · ");
  }

  /**
   * The tables, filter controls and row checkboxes of an answer that show a result's rows, by the index of the result
   * among those it binds: each marks the rows the map has chosen (`MapSession.chosenRows`). A checkbox is given its
   * result's selection when its surface is accepted (`row-check.ts`).
   */
  function selectable(messages: readonly AgentToRendererMessage[], shows: readonly string[]) {
    return componentsOf(messages).flatMap((component) => {
      const [property, part] = component.component === tableApi.name ? ["rows", "rows"]
        : component.component === filterApi.name ? ["options", "rows"]
        : component.component === checkApi.name ? ["selected", "selected"] : [];
      const path = property && boundPath(component, property);
      const index = path ? shows.findIndex((id) => path === resultPath(id, part!)) : -1;
      return index >= 0 ? [{ component, index }] : [];
    });
  }

  /** Marks in a panel's tables, filter controls and row checkboxes the rows the map has chosen now. */
  function markSelection(key: string): void {
    const panel = workspace?.getState().panels.find((each) => each.key === key);
    const answer = panel && answers.get(panel.from);
    if (!panel || !answer) return;
    const indices = [...new Set(selectable(answer.messages, showsOf(answer)).map((table) => table.index))];
    panel.view.ingest(indices.flatMap((index) => {
      const layerId = session.results.get(panel.shows[index]!)?.layerId;
      const at = (part: string, value: unknown) => ({ version: "1.0" as const, updateDataModel: { surfaceId: panel.surfaceId, path: resultPath(panel.boundAt[index]!, part), value } });
      return [at("selected", session.chosenRows(panel.shows[index]!)), at("unfiltered", layerId !== undefined && session.port.filterOf(layerId) === null)];
    }));
  }

  /** Gives a panel that binds the map's layers them as the map has them now. */
  function markLayers(key: string): void {
    const panel = workspace?.getState().panels.find((each) => each.key === key);
    const answer = panel && answers.get(panel.from);
    if (!panel || !answer || !bindsLayerRows(answer.messages)) return;
    panel.view.ingest([{ version: "1.0", updateDataModel: { surfaceId: panel.surfaceId, path: layersPath(), value: session.layersData(true) } }]);
  }

  /** Per panel, the refresh running, and whether another was asked for meanwhile: one at a time, the latest wins. */
  const running = new Set<string>();
  const queued = new Set<string>();
  /**
   * Per panel, what its Run last sent, by the breakdown each input chooses of, the shape drawn when it has a Draw and the
   * text typed when it has a TextBox (null for none), until a refresh asks with it.
   */
  const pressed = new Map<string, UserInputs & { readonly chosen: ReadonlyMap<string, string | null> }>();
  /** Per panel, the shape its user drew, drawn on the map under its key. */
  const drawnShapes = new Map<string, DrawnShape>();

  function refresh(key: string): void {
    if (running.has(key)) { queued.add(key); return; }
    running.add(key);
    void refreshPanel(key).finally(() => {
      running.delete(key);
      if (queued.delete(key)) refresh(key);
    });
  }

  /**
   * Asks again the results a panel shows that ran under another filter, view or
   * selection than the map's now, and, after a press of its Run, those whose query names
   * an input, with the group chosen; each as a new result, put where the surface
   * binds the one it replaces: the surface is the answer's, its data the map's.
   */
  async function refreshPanel(key: string): Promise<void> {
    const panel = workspace?.getState().panels.find((each) => each.key === key);
    const choice = pressed.get(key);
    pressed.delete(key);
    const watching = panel !== undefined && watchingOf(panel, layerOf) !== undefined;
    if (!workspace || !panel || (!watching && !choice) || !answers.has(panel.from)) return;
    const chosen = (id: string) => {
      const result = session.results.get(id);
      return choice !== undefined && ((result?.chosen ?? []).some((input) => choice.chosen.has(input.of))
        || (result?.drawn !== undefined && choice.drawn !== undefined) || (result?.typed !== undefined && choice.typed !== undefined));
    };
    // Watching, or at a press of Run, a result that took the view or the selection is asked again if either has changed.
    const stale = panel.shows.flatMap((id, index) => {
      const result = session.results.get(id);
      const taken = result && (result.view || result.selection || (watching && result.layerFilter !== undefined));
      return result && (chosen(id) || ((watching || choice) && taken && !session.isCurrent(id))) ? [index] : [];
    });
    if (stale.length === 0) return;
    const shows = [...panel.shows];
    const failed: string[] = [];
    for (const index of stale) {
      try {
        const id = shows[index]!;
        shows[index] = (await (chosen(id) ? session.choose(id, choice!) : session.requery(id))).id;
      } catch (error) {
        failed.push(`${shows[index]}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // Replaced meanwhile, or given another answer in place: what was asked is no longer what it shows.
    const after = workspace.getState().panels.find((each) => each.key === key);
    if (after?.view !== panel.view || after.from !== panel.from) return;
    putResults(panel, stale.filter((index) => shows[index] !== panel.shows[index]).map((index) => [index, shows[index]!]));
    workspace.refreshed(key, { shows, note: noteOf(watching, runsIn(panel.from), shows, failed.length > 0 ? [`Not updated: ${failed.join("; ")}`] : []) });
    markSelection(key);
  }

  /** Puts results into a panel's view where it holds the data of the one at each index. */
  function putResults(panel: Panel<S>, results: readonly (readonly [index: number, id: string])[]): void {
    panel.view.ingest(results.map(([index, id]) => ({
      version: "1.0",
      updateDataModel: { surfaceId: panel.surfaceId, path: resultPath(panel.boundAt[index]!), value: resultDataModel(session.results.get(id)!) },
    })));
  }

  /** Puts into a panel's view the words for what its user drew, at `/inputs/drawn`, which its Draw shows. */
  function putDrawn(panel: Panel<S>, words: string): void {
    panel.view.ingest([{ version: "1.0", updateDataModel: { surfaceId: panel.surfaceId, path: inputPath(DRAWN), value: words } }]);
  }

  /** Lets go of what a panel's user drew: the map no longer draws it, and no Run asks within it. */
  function forgetDrawn(key: string): void {
    if (!drawnShapes.delete(key)) return;
    session.port.undraw(key);
  }

  /** Per panel, how many times its user's typing asked for values to suggest: only the latest is shown. */
  const suggesting = new Map<string, number>();

  /** Puts into a panel's view the values of its typed query's field for `text`; none for a failure, as they are only advice. */
  async function suggestFor(panel: Panel<S>, text: string): Promise<void> {
    const asked = (suggesting.get(panel.key) ?? 0) + 1;
    suggesting.set(panel.key, asked);
    const id = panel.shows.find((each) => session.results.get(each)?.typed !== undefined);
    let values: readonly string[] = [];
    try {
      if (id !== undefined) values = await session.suggest(id, text);
    } catch {
      values = [];
    }
    const now = workspace?.getState().panels.find((each) => each.key === panel.key);
    if (suggesting.get(panel.key) !== asked || now?.view !== panel.view) return;
    now.view.ingest([{ version: "1.0", updateDataModel: { surfaceId: now.surfaceId, path: inputPath(SUGGESTED), value: values } }]);
  }

  /** What the user draws on the map for the panel showing `surfaceId` now, with `tool`. */
  async function drawFor(panel: Panel<S>, tool: DrawTool): Promise<void> {
    const before = drawnShapes.get(panel.key);
    const shape = await session.port.draw(panel.key, tool, () => putDrawn(panel, `Drawing a ${tool} on the map…`));
    const now = workspace?.getState().panels.find((each) => each.key === panel.key);
    // Given another view meanwhile: what it holds is not this drawing's.
    if (now?.view !== panel.view) { if (shape) session.port.undraw(panel.key); return; }
    if (shape) drawnShapes.set(panel.key, shape);
    const held = shape ?? before;
    putDrawn(panel, held ? capitalized(shapeWords(held)) : "");
  }

  /** What the Host says on a panel showing `shows` of `surface`: the filter they are under, when it watches the map, and what was chosen. */
  function noted(surface: Surface, runs: boolean, shows: readonly string[]): Pick<Panel<S>, "note"> {
    const note = noteOf(watchingOf({ surface, shows }, layerOf) !== undefined, runs, shows);
    return note ? { note } : {};
  }

  /** Whether the answer `from` has a Run, which asks again what took the view or the selection as they are at the press. */
  function runsIn(from: string): boolean {
    return componentsOf(answers.get(from)?.messages ?? []).some((component) => component.component === runApi.name);
  }

  /**
   * On a panel with Run that does not watch the view, asks again the results that took it when it has changed only by the
   * map's room, as when panels are set out beside it, which no user did; says again otherwise what has changed.
   */
  function roomChanged(key: string): void {
    const panel = workspace?.getState().panels.find((each) => each.key === key);
    if (!panel?.surface || !runsIn(panel.from)) return;
    const now = session.port.viewExtent();
    const resized = panel.shows.some((id) => {
      const view = session.results.get(id)?.view;
      return view !== undefined && JSON.stringify(view) !== JSON.stringify(now) && !movedFrom(view, now);
    });
    if (!resized) { renote(key); return; }
    if (!pressed.has(key)) pressed.set(key, { chosen: new Map() });
    refresh(key);
  }

  /** Says again on a panel not asked again what it says, as the view or the selection changed: whether Run would take them. */
  function renote(key: string): void {
    const panel = workspace?.getState().panels.find((each) => each.key === key);
    if (!pressable || !panel?.surface || !runsIn(panel.from)) return;
    const { note } = noted(panel.surface, true, panel.shows);
    if ((note ?? "") !== (panel.note ?? "")) workspace!.refreshed(key, { shows: panel.shows, note });
  }

  let drawnCount = 0;

  function panelOf(surfaceId: string): Panel<S> | undefined {
    const answer = answers.get(surfaceId);
    if (!workspace || !answer) return undefined;
    const view = options.createSurface();
    const own = `panel-${++drawnCount}`;
    const shows = showsOf(answer);
    // Its own copy, on a surface of its own: a renderer keeps the data model it is given, and a panel's may be asked again.
    // What its user chooses it keeps, and its Run sends. Its header shows its title, so a heading only repeating it goes,
    // and so does a rule it leaves first.
    const messages = withoutLeadingRule(withoutTitle(withInputs(answer.messages, session.results), answer.title)).map((message) => onSurface(message, own));
    // Its tables and filter controls show what the map has chosen, where the Host puts it.
    for (const { component, index } of selectable(messages, shows)) {
      component["selected"] = { "@path": resultPath(shows[index]!, "selected") };
      if (component.component === filterApi.name) component["unfiltered"] = { "@path": resultPath(shows[index]!, "unfiltered") };
    }
    view.ingest(messages);
    const edge = edgeOf(answer.messages);
    return {
      key: answer.key, title: answer.title, surface: answer.surface, view, from: surfaceId, surfaceId: own, boundAt: shows, shows,
      icon: answer.icon ?? iconOf(answer.messages), ...(edge ? { edge } : {}), ...(answer.saved ? { saved: answer.saved } : {}), ...noted(answer.surface, runsIn(surfaceId), shows),
    };
  }

  /**
   * The key's panel given an answer that is only new data for the one it shows: the same view, the new results put
   * where it holds the old ones' data. Undefined when the panel no longer shows that one, or the two do not bind as many
   * results.
   */
  function inPlace(surfaceId: string, dataOf: string): Panel<S> | undefined {
    const answer = answers.get(surfaceId);
    const panel = answer && workspace?.getState().panels.find((each) => each.key === answer.key);
    const shows = answer && showsOf(answer);
    if (!answer || !shows || !panel || panel.from !== dataOf || panel.boundAt.length !== shows.length) return undefined;
    const { note: _note, saved: _saved, ...kept } = panel;
    const next: Panel<S> = {
      ...kept, from: surfaceId, title: answer.title, surface: answer.surface, shows, ...(answer.saved ? { saved: answer.saved } : {}),
      ...noted(answer.surface, runsIn(surfaceId), shows),
    };
    putResults(next, shows.map((id, index) => [index, id]));
    return next;
  }

  function settle(panel: Panel<S>): void {
    markSelection(panel.key);
    markLayers(panel.key);
    if (watchingOf(panel, layerOf)) refresh(panel.key);
  }

  // A layer's filter changed, or the view, whoever changed it: the panels asked again on it are.
  const unfollow = [session.port.onFilterChange((layerId) => {
    for (const panel of workspace?.getState().panels ?? []) {
      markSelection(panel.key);
      const watching = watchingOf(panel, layerOf);
      if (watching?.on.includes("layerFilter") && watching.layers.includes(layerId)) refresh(panel.key);
    }
  }), session.port.onViewChange(() => {
    for (const panel of workspace?.getState().panels ?? []) {
      if (watchingOf(panel, layerOf)?.on.includes("view")) refresh(panel.key);
      else roomChanged(panel.key);
    }
  }), session.port.onVisibilityChange(() => {
    for (const panel of workspace?.getState().panels ?? []) markLayers(panel.key);
  }), session.onSelectionChange(() => {
    for (const panel of workspace?.getState().panels ?? []) {
      markSelection(panel.key);
      if (watchingOf(panel, layerOf)?.on.includes("selection")) refresh(panel.key);
      else renote(panel.key);
    }
  })];

  return {
    panelOf,
    place(surfaceId, dataOf, at) {
      const kept = dataOf !== undefined ? inPlace(surfaceId, dataOf) : undefined;
      const panel = kept ?? panelOf(surfaceId);
      if (!workspace || !panel) return undefined;
      // A view drawn afresh begins with nothing drawn.
      if (!kept) forgetDrawn(panel.key);
      workspace.place(panel, at);
      settle(panel);
      return panel;
    },
    settle,
    run(surfaceId, sent) {
      const panel = workspace?.getState().panels.find((each) => each.surfaceId === surfaceId);
      const answer = panel && answers.get(panel.from);
      if (!panel || !answer) return false;
      // Kept where the panel's view binds each breakdown; asked as the answer's queries name it. The shape is the Host's;
      // the text is the user's own.
      const named = showsOf(answer);
      const chosen = new Map(Object.entries(sent).flatMap(([at, ref]) => {
        const index = panel.boundAt.indexOf(at);
        return index >= 0 ? [[named[index]!, typeof ref === "string" && ref !== "" ? ref : null] as const] : [];
      }));
      const typed = sent[TYPED];
      // A distance not a positive number is none: the queries' own.
      const far = Number(sent[DISTANCE]);
      pressed.set(panel.key, {
        chosen,
        ...(DRAWN in sent ? { drawn: drawnShapes.get(panel.key) ?? null } : {}),
        ...(DISTANCE in sent ? { distance: typeof sent[DISTANCE] === "string" && Number.isFinite(far) && far > 0 ? far : null } : {}),
        ...(TYPED in sent ? { typed: typeof typed === "string" && typed.trim() !== "" ? typed : null } : {}),
      });
      refresh(panel.key);
      return true;
    },
    draw(surfaceId, tool) {
      const panel = workspace?.getState().panels.find((each) => each.surfaceId === surfaceId);
      if (!panel || typeof tool !== "string" || (tool !== "" && !(DRAW_TOOLS as readonly string[]).includes(tool))) return false;
      if (tool === "") {
        forgetDrawn(panel.key);
        putDrawn(panel, "");
      } else {
        void drawFor(panel, tool as DrawTool);
      }
      return true;
    },
    suggest(surfaceId, typed) {
      const panel = workspace?.getState().panels.find((each) => each.surfaceId === surfaceId);
      if (!panel) return false;
      void suggestFor(panel, typeof typed === "string" ? typed : "");
      return true;
    },
    dispose: () => {
      unfollow.forEach((stop) => stop());
      for (const key of [...drawnShapes.keys()]) forgetDrawn(key);
    },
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

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A message to the renderer, about the surface `surfaceId` instead. */
function onSurface(message: AgentToRendererMessage, surfaceId: string): AgentToRendererMessage {
  return Object.fromEntries(Object.entries(message).map(([kind, body]) =>
    [kind, body && typeof body === "object" && "surfaceId" in body ? { ...body, surfaceId } : body])) as unknown as AgentToRendererMessage;
}

/**
 * Whether the view has moved from `then`: panned, which moves its center, or zoomed, which keeps its center and its shape
 * but not its size; rather than only given more or less room, which keeps its center and changes its width, its height or
 * both, by different factors: a dock set beside the map and a panel taken from under it at once change both.
 */
export function movedFrom(then: ViewExtent, now: ViewExtent): boolean {
  const near = (a: number, b: number, span: number) => Math.abs(a - b) <= span * 1e-6;
  const [width, height] = [then.xmax - then.xmin, then.ymax - then.ymin];
  const [nowWidth, nowHeight] = [now.xmax - now.xmin, now.ymax - now.ymin];
  const centered = near(then.xmin + then.xmax, now.xmin + now.xmax, width) && near(then.ymin + then.ymax, now.ymin + now.ymax, height);
  const sized = !near(width, nowWidth, width) || !near(height, nowHeight, height);
  return !centered || (sized && near(nowWidth / width, nowHeight / height, 1e3));
}

/** Whether two lists hold the same ids, in any order. */
function sameIds(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && [...a].sort((x, y) => x - y).every((id, at) => id === [...b].sort((x, y) => x - y)[at]);
}
