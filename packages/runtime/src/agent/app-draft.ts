/**
 * An app being made of a workspace's open panels, for its author to look over before it is saved: a copy of the panels as
 * they were when it was begun, which nothing done to it changes in the workspace.
 *
 * Each panel is held to what a saved surface is (`captureSavedSurface`), as an app is another day's and another person's.
 * One refused only for a fixed day may keep it, once its author says so for that panel and those days; refused for
 * anything else, it is left out. An app keeps no filter of the map's layers, so a panel whose results ran inside one is
 * saved with the filter written into its queries (`insideWritten`) or without it: which is the author's to change, and
 * only without it, for them to confirm, where it cannot be written. Written in, the panel is asked again as the app will
 * ask it, and one that shows something else is said, not refused, as the data may have changed. Where a panel to be saved
 * sets that layer's filter itself, it is without the filter unless its author says otherwise: a filter fixed in the
 * queries would leave nothing for any other choice.
 *
 * What the panels answer, what the app is for and its starters are written by one model request as it begins; what the
 * author wrote is never replaced by it, and until it comes, or if it does not, each has a default to be saved with.
 */

import type { SendUi } from "@agentic-workspace/a2ui/express.js";
import type { AppTexts, PanelToDescribe } from "@agentic-workspace/app-agent/app-texts.js";
import { boundResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { captureSavedSurface, filtersSet, insideWritten, showsTheSame, surfaceAsHeld, type DrawnSurface, type HeldSurface } from "@agentic-workspace/app-agent/surface-kernel.js";
import {
  DEFAULT_INTENT, MAX_OPEN_SURFACES, MAX_STARTERS, MAX_TITLE_CHARACTERS, parseDefinition, type LayoutNode, type MapAppDefinition, type SavedSurface, type SurfaceIcon,
} from "@agentic-workspace/definition/app-definition.js";
import { surfacesKept } from "@agentic-workspace/definition/layout.js";
import { fixedLine, insideWords } from "@agentic-workspace/map/conditions.js";
import type { LayerInfo } from "@agentic-workspace/map/port.js";
import type { MapResult } from "@agentic-workspace/map/results.js";
import type { MapSession, UserInputs } from "@agentic-workspace/map/session.js";

/** An open panel as it is when the app is begun: its surface, with the result each of its data shows now. */
export interface PanelToSave extends HeldSurface {
  readonly key: string;
  readonly title: string;
  readonly icon?: SurfaceIcon;
  /** What its queries were last asked with. */
  readonly given: UserInputs;
}

/** What drafting takes of the page: what surfaces are checked by, on any session, and the model's texts. */
export interface DraftingWith {
  sendUiOn(session: MapSession): SendUi;
  writeTexts(panels: readonly PanelToDescribe[], layers: readonly LayerInfo[], signal: AbortSignal): Promise<AppTexts>;
}

export type FilterChoice = "keep" | "without";

export interface DraftPanel {
  readonly key: string;
  readonly title: string;
  /** Left out by its author. */
  readonly out: boolean;
  /** Something of it waits for its author, or for the map: the app is not saved until it is settled or left out. */
  readonly open: boolean;
  /** What it always asks, a line a query, in the Host's words. */
  readonly conditions: readonly string[];
  /** Why it cannot be saved, for anything but a fixed day. */
  readonly problems: readonly string[];
  /** The fixed days in it, and whether its author keeps them. */
  readonly dates: readonly string[];
  readonly datesKept: boolean;
  /** The map's filter its results ran inside, when they did. */
  readonly filter?: {
    readonly words: string;
    /** What is saved: absent until its author says, where it cannot be kept. */
    readonly choice?: FilterChoice;
    /** Why it cannot be kept in the panel. */
    readonly cannotKeep?: string;
    /** A panel to be saved sets the layer's filter: by title, why the filter is not kept unless its author says so. */
    readonly setBy?: string;
    /** With it written in, asked again: still being asked, or showing something else than the panel now. */
    readonly asked?: "asking" | "differs";
  };
  readonly purpose: string;
  /** Why its purpose cannot be saved as it is written. */
  readonly purposeProblem?: string;
  /** What will be otherwise in the app than here. */
  readonly notes: readonly string[];
}

export interface DraftState {
  readonly title: string;
  readonly intent: string;
  /** Always `MAX_STARTERS`, a blank one not saved. */
  readonly starters: readonly string[];
  readonly panels: readonly DraftPanel[];
  readonly texts: "writing" | "written" | "failed";
  /** Why it cannot be saved as it is. */
  readonly blocked?: string;
}

export interface AppDraft {
  getState(): DraftState;
  subscribe(listener: () => void): () => void;
  setTitle(title: string): void;
  setIntent(intent: string): void;
  setStarter(index: number, text: string): void;
  setPurpose(key: string, purpose: string): void;
  setFilter(key: string, choice: FilterChoice): void;
  keepDates(key: string, keep: boolean): void;
  leaveOut(key: string, out: boolean): void;
  /** The app as it would be saved; throws why it cannot be. */
  definition(): MapAppDefinition;
  dispose(): void;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const sentence = (text: string): string => { const said = text.charAt(0).toUpperCase() + text.slice(1); return /[.!?]$/.test(said) ? said : `${said}.`; };

type Captured = ReturnType<typeof captureSavedSurface>;
/** What saving a panel comes to with its filter written in or not, its purpose apart. */
interface Checked { readonly problems: readonly string[]; readonly dates: readonly string[] }

/** One panel, and what its author said of it. */
interface Held {
  readonly panel: PanelToSave;
  readonly drawn?: DrawnSurface;
  /** Its results, by the surface's data. */
  readonly shown: ReadonlyMap<string, MapResult>;
  readonly queries?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  /** The filters its results ran inside, by layer. */
  readonly inside: ReadonlyMap<string, string>;
  readonly checks: { readonly without: Checked; readonly keep?: Checked };
  readonly sets: readonly string[];
  readonly notes: readonly string[];
  cannotKeep?: string;
  asked?: "asking" | "differs";
  out: boolean;
  choice?: FilterChoice;
  purpose?: string;
  datesKept: readonly string[];
}

export function createAppDraft(options: {
  readonly session: MapSession;
  readonly sendUi: SendUi;
  readonly panels: readonly PanelToSave[];
  readonly layout?: LayoutNode;
  /** What of the app is the workspace's: its title, map and catalogs. */
  readonly app: Pick<MapAppDefinition, "map" | "catalogs"> & { readonly title: string };
  readonly by: DraftingWith;
}): AppDraft {
  const { session, sendUi, layout, app, by } = options;
  const { layers } = session.port;
  const layerOf = (id: string) => layers.find((layer) => layer.id === id)!;
  const life = new AbortController();
  const listeners = new Set<() => void>();
  let title = app.title.slice(0, MAX_TITLE_CHARACTERS);
  let intent: string | undefined;
  let starters: readonly string[] | undefined;
  let written: AppTexts | undefined;
  let texts: DraftState["texts"] = "writing";
  const held: Held[] = options.panels.map((panel) => ({ ...look(panel), out: false, datesKept: [] }));

  function capture({ panel, drawn, queries }: Pick<Held, "panel" | "drawn" | "queries">, choice: FilterChoice, purpose: string, keepDates: boolean): Captured {
    const { key, icon, surface: { watch } } = panel;
    return captureSavedSurface(drawn!, { key, title: panel.title, purpose, ...(watch ? { watch } : {}), ...(icon ? { icon } : {}) }, session, {
      keepDates, ...(choice === "keep" && queries ? { queries } : {}),
    });
  }

  /** A panel as it can be saved, before its author says anything. */
  function look(panel: PanelToSave): Omit<Held, "out" | "datesKept"> {
    const shown = new Map([...panel.held].flatMap(([id, result]) => { const found = session.results.get(result); return found ? [[id, found] as const] : []; }));
    const inside = new Map([...shown.values()].flatMap((result) => { const words = insideWords(result, layerOf(result.layerId)); return words ? [[result.layerId, words] as const] : []; }));
    const none = { panel, shown, inside, sets: [], notes: [] };
    let drawn: DrawnSurface;
    try {
      const { ui } = surfaceAsHeld(panel);
      const messages = sendUi.parse({ ui }, `save-${panel.key}`);
      drawn = { ui, messages, shows: boundResults(messages) };
    } catch (error) {
      return { ...none, checks: { without: { problems: [reasonOf(error)], dates: [] } } };
    }
    const checkedAs = (choice: FilterChoice, queries?: Held["queries"]): Checked => {
      const captured = capture({ panel, drawn, queries }, choice, panel.title, false);
      return "saved" in captured ? { problems: [], dates: [] } : { problems: captured.others, dates: captured.dates };
    };
    const without = checkedAs("without");
    let kept: Pick<Held, "queries" | "cannotKeep"> & { readonly keep?: Checked } = {};
    if (inside.size > 0) {
      const queries = new Map<string, Readonly<Record<string, unknown>>>();
      let why: string | undefined;
      for (const { id, query } of panel.surface.data) {
        const result = shown.get(id);
        const put = result?.ranInside && insideWritten(query, result.ranInside.condition);
        if (put && "why" in put) why ??= put.why;
        else if (result && put) queries.set(result.id, put.query);
      }
      const keep = why === undefined ? checkedAs("keep", queries) : undefined;
      // What only the filter brings that cannot be saved, features by id among it, is no reason to leave the panel out.
      const brought = keep?.problems.filter((problem) => !without.problems.includes(problem)) ?? [];
      if (brought.length > 0) why = brought.join(" ");
      kept = why === undefined ? { queries, ...(keep ? { keep } : {}) } : { cannotKeep: why };
    }
    const { queries, cannotKeep, keep } = kept;
    return {
      panel, drawn, shown, inside, sets: filtersSet(drawn, session), notes: notesOf(panel, [...shown.values()]),
      checks: { without, ...(keep ? { keep } : {}) }, ...(queries ? { queries } : {}), ...(cannotKeep ? { cannotKeep } : {}),
    };
  }

  function notesOf({ surface }: PanelToSave, shown: readonly MapResult[]): string[] {
    const same = (one: unknown, other: unknown) => JSON.stringify(one ?? null) === JSON.stringify(other ?? null);
    const set = shown.flatMap((result) => result.inputs ?? []).some((input) => (input.form === "drawn" ? input.shape !== undefined : !same(input.values, input.initial)));
    return [
      ...set ? ["What is picked, typed or drawn in it now is not saved: it opens as it was first made."] : [],
      ...shown.some(({ view }) => view) ? ["It asks within the map's view, so its numbers follow the view the app opens with."] : [],
      ...shown.some(({ selection }) => selection) ? ["It asks on what is selected on the map, which is nothing as the app opens."] : [],
      ...surface.data.length === 0 ? ["It shows the map's layers, as the map has them when the app opens."] : [],
    ];
  }

  /** The title of a panel to be saved that sets a filter `one`'s results ran inside. */
  const setBy = (one: Held) => held.find(({ out, sets }) => !out && sets.some((layer) => one.inside.has(layer)))?.panel.title;
  function choiceOf(one: Held): FilterChoice | undefined {
    if (one.inside.size === 0) return "without";
    if (one.cannotKeep !== undefined) return one.choice === "without" ? "without" : undefined;
    return one.choice ?? (setBy(one) !== undefined ? "without" : "keep");
  }
  const checkOf = (one: Held, choice = choiceOf(one)): Checked => (choice === "keep" ? one.checks.keep : undefined) ?? one.checks.without;
  const datesKept = (one: Held) => { const { dates } = checkOf(one); return dates.length > 0 && dates.every((date) => one.datesKept.includes(date)); };

  /** What a panel's purpose is and why it cannot be saved: the author's own, else the model's where it can be, else its title. */
  function purposeOf(one: Held): { readonly purpose: string; readonly purposeProblem?: string } {
    const { panel, purpose } = one;
    const choice = choiceOf(one) ?? "without";
    const problem = (text: string): string | undefined => {
      if (!text.trim()) return "Say what it answers.";
      if (!one.drawn) return undefined;
      const captured = capture(one, choice, text, true);
      if ("saved" in captured) return undefined;
      const own = captured.others.filter((each) => !checkOf(one).problems.includes(each));
      return own.length > 0 ? own.map(sentence).join(" ") : undefined;
    };
    if (purpose !== undefined) { const why = problem(purpose); return { purpose, ...(why ? { purposeProblem: why } : {}) }; }
    const made = written?.purposes.get(panel.key);
    const given = choice === "keep" ? made?.inFilter : made?.purpose;
    return { purpose: given !== undefined && problem(given) === undefined ? given : panel.title };
  }

  function panelState(one: Held): DraftPanel {
    const { panel, shown, out, inside, cannotKeep, asked, notes } = one;
    const choice = choiceOf(one);
    const { problems, dates } = checkOf(one);
    const purpose = purposeOf(one);
    const by = setBy(one);
    const kept = datesKept(one);
    const asking = choice === "keep" ? asked : undefined;
    return {
      key: panel.key, title: panel.title, out, problems: problems.map(sentence), dates: dates.map(sentence), datesKept: kept, ...purpose,
      open: !out && (problems.length > 0 || (dates.length > 0 && !kept) || choice === undefined || asking === "asking" || purpose.purposeProblem !== undefined),
      conditions: [...new Set(panel.surface.data.flatMap(({ id, query }) => { const result = shown.get(id); return result ? [fixedLine(query, result, layerOf(result.layerId), choice === "keep")] : []; }))],
      ...(inside.size > 0 ? {
        filter: {
          words: [...inside].map(([layer, words]) => `“${layerOf(layer).title}”: ${words}`).join("; "), ...(choice ? { choice } : {}),
          ...(cannotKeep !== undefined ? { cannotKeep: sentence(cannotKeep) } : {}), ...(by !== undefined ? { setBy: by } : {}), ...(asking ? { asked: asking } : {}),
        },
      } : {}),
      notes: [...notes, ...inside.size > 0 && choice === "without" ? ["Its title and words stay as they are: check that they do not speak of the filter."] : []],
    };
  }

  function read(): DraftState {
    const panels = held.map(panelState);
    const saved = panels.filter(({ out }) => !out);
    const open = saved.filter((panel) => panel.open).map((panel) => `“${panel.title}”`);
    const words = intent ?? written?.intent ?? DEFAULT_INTENT;
    const blocked = saved.length === 0 ? "Every panel is left out: an app of this workspace needs at least one."
      : saved.length > MAX_OPEN_SURFACES ? `An app opens with at most ${MAX_OPEN_SURFACES} panels, and this has ${saved.length}: leave out ${saved.length - MAX_OPEN_SURFACES}.`
      : open.length > 0 ? `Still to settle: ${open.join(", ")}.`
      : !title.trim() ? "Give the app a title." : !words.trim() ? "Say what the app is for." : undefined;
    return {
      title, intent: words, starters: Array.from({ length: MAX_STARTERS }, (_, index) => (starters ?? written?.starters ?? [])[index] ?? ""), panels, texts, ...(blocked ? { blocked } : {}),
    };
  }

  /** Asks a panel again as the app would, with its filter written in. */
  async function askKept(one: Held): Promise<void> {
    if (one.cannotKeep !== undefined || one.inside.size === 0) return;
    one.asked = "asking";
    const captured = capture(one, "keep", one.panel.title, true);
    // One that cannot be saved, whatever its author says, is not asked.
    if (!("saved" in captured)) { delete one.asked; return; }
    try {
      if (await showsTheSame(captured.saved, one.shown, one.panel.given, { session, sendUiOn: by.sendUiOn })) delete one.asked;
      else one.asked = "differs";
    } catch (error) {
      delete one.asked;
      one.cannotKeep = `with the filter written into it, it could not be asked again: ${reasonOf(error)}`;
    }
    changed();
  }

  // Begun before what the draft holds is first read.
  for (const one of held) void askKept(one);
  let state = read();
  function changed(): void {
    if (life.signal.aborted) return;
    state = read();
    for (const listener of listeners) listener();
  }
  const change = (key: string, next: (one: Held) => void) => { const one = held.find(({ panel }) => panel.key === key); if (one) next(one); changed(); };

  void by.writeTexts(held.map(({ panel, inside, queries }) => ({
    key: panel.key, title: panel.title, data: panel.surface.data, ui: panel.surface.ui, ...(queries ? { filter: [...inside.values()].join("; ") } : {}),
  })), layers, life.signal).then((made) => { written = made; texts = "written"; }, () => { texts = "failed"; }).then(changed);

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setTitle(next) { title = next; changed(); },
    setIntent(next) { intent = next; changed(); },
    setStarter(index, text) { starters = state.starters.map((each, at) => (at === index ? text : each)); changed(); },
    setPurpose: (key, purpose) => change(key, (one) => { one.purpose = purpose; }),
    setFilter: (key, choice) => change(key, (one) => { one.choice = choice; }),
    keepDates: (key, keep) => change(key, (one) => { one.datesKept = keep ? checkOf(one).dates : []; }),
    leaveOut: (key, out) => change(key, (one) => { one.out = out; }),
    definition() {
      if (state.blocked) throw new Error(state.blocked);
      const surfaces = held.filter(({ out }) => !out).map((one): SavedSurface => {
        const captured = capture(one, choiceOf(one) ?? "without", purposeOf(one).purpose, datesKept(one));
        if ("saved" in captured) return captured.saved;
        throw new Error(`“${one.panel.title}” cannot be saved: ${captured.problems.join(" ")}`);
      });
      const kept = surfacesKept({ surfaces, layout }, (key) => surfaces.some((surface) => surface.key === key));
      const asked = state.starters.map((text) => text.trim()).filter(Boolean);
      return parseDefinition({
        title: title.trim(), map: app.map, intent: state.intent.trim(), ...(app.catalogs ? { catalogs: app.catalogs } : {}), ...(asked.length > 0 ? { starters: asked } : {}),
        surfaces: kept.surfaces, ...(kept.layout ? { layout: kept.layout } : {}),
      });
    },
    dispose() {
      life.abort();
      listeners.clear();
    },
  };
}
