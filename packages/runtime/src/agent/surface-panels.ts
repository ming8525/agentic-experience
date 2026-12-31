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
 * A panel with inputs (`surface-inputs.ts`) keeps what its user set, offers the
 * values to pick and suggests those for a text, read with no model, and asks
 * again, with no model, each result it shows whose query follows an input, with
 * what is set: as each is set, or at a press of its Run where it has one; its note
 * says what that is. A panel with a Draw has the shape its user draws drawn on the
 * map, kept here under its key and the input's name until it is cleared, drawn
 * again or the panel is given another view; the results whose query follows it are
 * asked within that shape, once it is drawn or at Run. Run also asks again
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
import { inputPath, layersPath, resultDataModel, resultPath } from "@agentic-workspace/map/data-model.js";
import { picksValues, shapeWords, type ResultInput } from "@agentic-workspace/map/result-inputs.js";
import { setOf, type InputSet, type MapSession, type UserInputs } from "@agentic-workspace/map/session.js";
import type { PanelAt } from "@agentic-workspace/definition/layout.js";
import { bindsLayerRows, boundResults } from "@agentic-workspace/app-agent/result-bindings.js";
import type { HeldSurface } from "@agentic-workspace/app-agent/surface-kernel.js";
import { DRAW_TOOLS, RUN } from "@agentic-workspace/a2ui/inputs.js";
import { asksWith, withInputs } from "@agentic-workspace/app-agent/surface-inputs.js";
import { watchingOf, type Workspace, type Panel } from "../ui/workspace.js";

/** The renderer's runtime, as far as a turn needs it. Structural, so a headless one satisfies it. */
export interface SurfaceRenderer {
  ingest(messages: readonly AgentToRendererMessage[]): void;
  /** What its data model holds at `path`, where it can tell. */
  read?(path: string): unknown;
  /** Told each time that is written, at `path` or under it, where it can tell. */
  onWritten?(path: string, listener: () => void): () => void;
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
  /** The chat's answer it is made again from, by its surface's id, whose words a click in its panel replies to. */
  readonly said?: string;
}

/** The result each of a panel's data shows now, by the data's id: asked again since it was answered or not. */
export function shownBy(panel: Pick<Panel<unknown>, "shows">, answer: ConversationSurface): Map<string, string> {
  const at = showsOf(answer);
  return new Map([...answer.held].map(([id, result]) => [id, panel.shows[at.indexOf(result)] ?? result]));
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
   * A press of Run on the panel drawing `surfaceId`: what it sent, what is set for each input by its name, "" or none for
   * nothing, and for a Draw how far from its shape. False when no panel draws it.
   */
  run(surfaceId: string, sent: Readonly<Record<string, unknown>>): boolean;
  /**
   * A press of input `name`'s Draw tool on the panel drawing `surfaceId`: the user draws a shape with it on the map, kept
   * for the panel's Run in place of the one it held; "" clears it. False when no panel draws it, or the tool is no tool.
   */
  draw(surfaceId: string, name: unknown, tool: unknown): boolean;
  /**
   * Typing paused in input `name`'s box on the panel drawing `surfaceId`: the field's values for what is typed are put
   * where it shows them, the latest typing's alone. False when no panel draws it.
   */
  suggest(surfaceId: string, name: unknown, typed: unknown): boolean;
  /** What each of a panel's inputs was last asked with, by name, null for nothing: what asking its queries again so takes. */
  inputsSet(panel: Panel<S>): Record<string, InputSet | null>;
  /** Whether the panel's user set or drew something it was not asked with yet: held for its Run, or being typed. */
  hasUnsent(panel: Panel<S>): boolean;
  /** Draws again on the map the shapes a panel's results were asked within, on a panel opened again with them, for its Draw. */
  drawAgain(panel: Panel<S>): void;
  /** Whether a panel is being asked again now; `onAsking` tells each time one starts or ends. */
  asking(): boolean;
  onAsking(listener: () => void): () => void;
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

  /** What the Host says on a panel with inputs: what its results were asked with, in its words; nothing until something is set. */
  function inputsNote(shows: readonly string[]): string {
    const set = shows.flatMap((id) => session.results.get(id)?.inputs ?? []).flatMap((input) => (input.text === undefined ? []
      : [input.form === "drawn" ? `Drawn: ${input.text}` : input.text]));
    return [...new Set(set)].join("; ");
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
   * What the Host says on a panel showing `shows`: what was set and drawn, and, when it has Run, what has changed since
   * that it would take. Nothing of what its queries counted is drawn on a panel: its title and labels say it, and the
   * chat's answer that placed one says it as that answer counted it.
   */
  function noteOf(watching: boolean, runs: boolean, shows: readonly string[], more: readonly string[] = []): string {
    return [inputsNote(shows), runs && pressable && !watching ? sinceNote(shows) : "", ...more].filter(Boolean).join(" · ");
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
  const askingListeners = new Set<() => void>();
  const tellAsking = () => { for (const listener of askingListeners) listener(); };
  /** Per panel, what its Run or its inputs last sent for each input by name (null for nothing set), until a refresh asks with it. */
  const pressed = new Map<string, UserInputs>();
  /** Per panel and input, the distance from its shape its user last asked with (null: the queries' own), for a shape drawn after. */
  const distances = new Map<string, number | null>();
  /** Per panel and input, the shape its user drew, drawn on the map under that key (`drawKey`). */
  const drawnShapes = new Map<string, DrawnShape>();
  /** Where the shape drawn for a panel's input is kept and drawn: its key and the input's name. */
  const drawKey = (key: string, name: string) => `${key}#${name}`;

  function refresh(key: string): void {
    if (running.has(key)) { queued.add(key); return; }
    running.add(key);
    tellAsking();
    void refreshPanel(key).finally(() => {
      running.delete(key);
      if (queued.delete(key)) refresh(key);
      else tellAsking();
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
    const chosen = (id: string) => choice !== undefined && asksWith(session.results.get(id), choice);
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
        shows[index] = (await (chosen(id) ? session.askWith(id, choice!) : session.requery(id))).id;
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
    void putOptions(key);
  }

  /** Puts results into a panel's view where it holds the data of the one at each index. */
  function putResults(panel: Panel<S>, results: readonly (readonly [index: number, id: string])[]): void {
    panel.view.ingest(results.map(([index, id]) => ({
      version: "1.0",
      updateDataModel: { surfaceId: panel.surfaceId, path: resultPath(panel.boundAt[index]!), value: resultDataModel(session.results.get(id)!) },
    })));
  }

  /** Puts into a panel's view the words for what its user drew for input `name`, which its Draw shows. */
  function putDrawn(panel: Panel<S>, name: string, words: string): void {
    panel.view.ingest([{ version: "1.0", updateDataModel: { surfaceId: panel.surfaceId, path: inputPath(name, "drawn"), value: words } }]);
  }

  /** Lets go of what a panel's user drew, for each of its inputs: the map no longer draws it, and no Run asks within it. */
  function forgetDrawn(key: string, name?: string): void {
    if (name === undefined) for (const at of [...distances.keys()].filter((each) => each.startsWith(`${key}#`))) distances.delete(at);
    for (const at of [...drawnShapes.keys()].filter((each) => (name === undefined ? each.startsWith(`${key}#`) : each === drawKey(key, name)))) {
      drawnShapes.delete(at);
      session.port.undraw(at);
    }
  }

  /** The inputs a panel's results follow, by name, each as the first result following it names it, with that result. */
  function inputsOf(panel: Panel<S>): Map<string, { readonly input: ResultInput; readonly id: string }> {
    const named = new Map<string, { readonly input: ResultInput; readonly id: string }>();
    for (const id of panel.shows) for (const input of session.results.get(id)?.inputs ?? []) if (!named.has(input.name)) named.set(input.name, { input, id });
    return named;
  }

  /** Puts into a panel's view the values each input whose values are picked offers, as its query asks them now; none for a failure. */
  async function putOptions(key: string): Promise<void> {
    const panel = workspace?.getState().panels.find((each) => each.key === key);
    if (!panel) return;
    const picked = [...inputsOf(panel)].filter(([, { input }]) => picksValues(input));
    await Promise.all(picked.map(async ([name, { id }]) => {
      const options = await session.inputOptions(id, name).catch(() => []);
      const now = workspace?.getState().panels.find((each) => each.key === key);
      if (now?.view !== panel.view) return;
      now.view.ingest([{ version: "1.0", updateDataModel: { surfaceId: now.surfaceId, path: inputPath(name, "options"), value: options } }]);
    }));
  }

  /** Per panel and input, how many times its user's typing asked for values to suggest: only the latest is shown. */
  const suggesting = new Map<string, number>();

  /** Puts into a panel's view the values of input `name`'s field for `text`; none for a failure, as they are only advice. */
  async function suggestFor(panel: Panel<S>, name: string, text: string): Promise<void> {
    const at = drawKey(panel.key, name);
    const asked = (suggesting.get(at) ?? 0) + 1;
    suggesting.set(at, asked);
    const id = inputsOf(panel).get(name)?.id;
    let values: readonly string[] = [];
    try {
      if (id !== undefined) values = await session.suggest(id, name, text);
    } catch {
      values = [];
    }
    const now = workspace?.getState().panels.find((each) => each.key === panel.key);
    if (suggesting.get(at) !== asked || now?.view !== panel.view) return;
    now.view.ingest([{ version: "1.0", updateDataModel: { surfaceId: now.surfaceId, path: inputPath(name, "suggested"), value: values } }]);
  }

  /** What the user draws on the map for input `name` of the panel showing `surfaceId` now, with `tool`. */
  async function drawFor(panel: Panel<S>, name: string, tool: DrawTool): Promise<void> {
    const at = drawKey(panel.key, name);
    const before = drawnShapes.get(at);
    const shape = await session.port.draw(at, tool, () => putDrawn(panel, name, `Drawing a ${tool} on the map…`));
    const now = workspace?.getState().panels.find((each) => each.key === panel.key);
    // Given another view meanwhile: what it holds is not this drawing's.
    if (now?.view !== panel.view) { if (shape) session.port.undraw(at); return; }
    if (shape) drawnShapes.set(at, shape);
    const held = shape ?? before;
    putDrawn(panel, name, held ? capitalized(shapeWords(held)) : "");
    if (shape) askedDrawn(panel, name);
  }

  /** With no Run, a shape drawn or cleared for input `name` asks at once, at the distance its user last asked with. */
  function askedDrawn(panel: Panel<S>, name: string): void {
    if (runsIn(panel.from)) return;
    const at = drawKey(panel.key, name);
    ask(panel.key, new Map([[name, { shape: drawnShapes.get(at) ?? null, distance: distances.get(at) ?? null }]]));
  }

  /** Asks a panel's results following `given`'s inputs again with them, with what it was already to ask with. */
  function ask(key: string, given: UserInputs): void {
    pressed.set(key, new Map([...pressed.get(key) ?? [], ...given]));
    refresh(key);
  }

  /** What the Host says on a panel showing `shows` of `surface`: what was chosen, drawn or typed. */
  function noted(surface: Surface, runs: boolean, shows: readonly string[]): Pick<Panel<S>, "note"> {
    const note = noteOf(watchingOf({ surface, shows }, layerOf) !== undefined, runs, shows);
    return note ? { note } : {};
  }

  /** Whether the answer `from` has a Run, which asks again what took the view or the selection as they are at the press. */
  function runsIn(from: string): boolean {
    return componentsOf(answers.get(from)?.messages ?? []).some((component) => component.component === RUN);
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
    if (!pressed.has(key)) pressed.set(key, new Map());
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
    const { note: _note, saved: _saved, ...rest } = panel;
    const next: Panel<S> = {
      ...rest, from: surfaceId, title: answer.title, surface: answer.surface, shows, ...(answer.saved ? { saved: answer.saved } : {}),
      ...noted(answer.surface, runsIn(surfaceId), shows),
    };
    putResults(next, shows.map((id, index) => [index, id]));
    return next;
  }

  function settle(panel: Panel<S>): void {
    markSelection(panel.key);
    markLayers(panel.key);
    void putOptions(panel.key);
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
      // Each input as its queries follow it: a shape is the Host's, with the user's distance; a value or a text the user's own.
      const named = inputsOf(panel);
      const given = new Map<string, InputSet | null>();
      for (const [name, value] of Object.entries(sent)) {
        const input = named.get(name)?.input;
        if (!input) continue;
        if (input.form === "drawn") {
          // A distance not a positive number is none: the queries' own.
          const far = Number(value);
          const distance = typeof value === "string" && value.trim() !== "" && Number.isFinite(far) && far > 0 ? far : null;
          distances.set(drawKey(panel.key, name), distance);
          given.set(name, { shape: drawnShapes.get(drawKey(panel.key, name)) ?? null, distance });
          continue;
        }
        const values = (Array.isArray(value) ? value : [value]).filter((each): each is string | number => (typeof each === "string" && each.trim() !== "") || typeof each === "number");
        given.set(name, values.length > 0 ? { values } : null);
      }
      ask(panel.key, given);
      return true;
    },
    draw(surfaceId, name, tool) {
      const panel = workspace?.getState().panels.find((each) => each.surfaceId === surfaceId);
      if (!panel || typeof name !== "string" || typeof tool !== "string" || (tool !== "" && !(DRAW_TOOLS as readonly string[]).includes(tool))) return false;
      if (tool === "") {
        forgetDrawn(panel.key, name);
        putDrawn(panel, name, "");
        askedDrawn(panel, name);
      } else {
        void drawFor(panel, name, tool as DrawTool);
      }
      return true;
    },
    suggest(surfaceId, name, typed) {
      const panel = workspace?.getState().panels.find((each) => each.surfaceId === surfaceId);
      if (!panel || typeof name !== "string") return false;
      void suggestFor(panel, name, typeof typed === "string" ? typed : "");
      return true;
    },
    inputsSet: (panel) => Object.fromEntries([...inputsOf(panel)].map(([name, { input }]) => [name, setOf(input)])),
    hasUnsent: (panel) => [...inputsOf(panel)].some(([name, { input }]) => {
      if (input.form !== "drawn") return !sameSet(panel.view.read?.(inputPath(name, "value")) ?? input.values, input.values);
      if (JSON.stringify(drawnShapes.get(drawKey(panel.key, name))) !== JSON.stringify(input.shape)) return true;
      const far = panel.view.read?.(inputPath(name, "distance"));
      return input.distance !== undefined && typeof far === "string" && far.trim() !== "" && Number(far) !== input.distance.value;
    }),
    drawAgain(panel) {
      for (const [name, { input }] of inputsOf(panel)) {
        if (input.form !== "drawn") continue;
        const at = drawKey(panel.key, name);
        if (input.distance) distances.set(at, input.distance.value);
        if (!input.shape) continue;
        drawnShapes.set(at, input.shape);
        session.port.drawAgain(at, input.shape);
        putDrawn(panel, name, capitalized(shapeWords(input.shape)));
      }
    },
    asking: () => running.size > 0,
    onAsking(listener) {
      askingListeners.add(listener);
      return () => { askingListeners.delete(listener); };
    },
    dispose: () => {
      askingListeners.clear();
      unfollow.forEach((stop) => stop());
      for (const at of [...drawnShapes.keys()]) session.port.undraw(at);
      drawnShapes.clear();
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

/** Whether two of what an input's control may hold set the same: nothing is none, however it is held. */
function sameSet(one: unknown, other: unknown): boolean {
  const held = (value: unknown) => JSON.stringify((Array.isArray(value) ? value : [value])
    .flatMap((each) => { const text = String(each ?? "").replace(/\s+/g, " ").trim(); return text ? [text] : []; }).sort());
  return held(one) === held(other);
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
