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
 * A panel may be changed for the app by the surface agent, as its author asks: a condition made an input or taken out, and
 * what keeps it from being saved put right (`app-agent/surface-change.ts`). What comes back is shown (`surface-preview.ts`)
 * and is the app's only once its author uses it; until then, and once undone, the panel is as it was. While it is being
 * changed, or once it is, what it was changed from stays: its conditions and its filter choice are not the author's to set,
 * nor another panel's to move. What comes back after it was cancelled, left out or closed is let go. What its author wrote of
 * a change goes with it: discarded or undone, its purpose is what it was before the change was first asked for.
 *
 * What the panels answer, what the app is called and is for and its starters are written by one model request as it begins;
 * what the author wrote is never replaced by it, and until it comes, or if it does not, each has a default to be saved with.
 * The title is the author's, a box they emptied too, else the name they gave the chat, else the one written, else the map's.
 * One written that says what a panel's conditions compare with, or a number no layer is named by, is not used: the
 * author may change the conditions, and a title says nothing found.
 */

import type { SendUi } from "@agentic-workspace/a2ui/express.js";
import type { AppTexts, PanelToDescribe } from "@agentic-workspace/app-agent/app-texts.js";
import { changeWords, conditionsOf, numbersOf, planChange, stillSaid, valuesFixed, valuesSaid, type ChangePlan, type ConditionChoice, type PanelCondition } from "@agentic-workspace/app-agent/surface-change.js";
import type { SurfaceMade } from "@agentic-workspace/app-agent/surface-maker.js";
import { boundResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { captureSavedSurface, filtersSet, insideWritten, numbersIn, showsTheSame, surfaceAsHeld, withoutFilters, type DrawnSurface, type HeldSurface, type Problem } from "@agentic-workspace/app-agent/surface-kernel.js";
import {
  DEFAULT_INTENT, MAX_OPEN_SURFACES, MAX_STARTERS, MAX_WRITTEN_STARTERS, MAX_PANEL_TITLE, MAX_TITLE_CHARACTERS, parseDefinition, type LayoutNode, type MapAppDefinition, type SavedSurface, type SurfaceIcon,
} from "@agentic-workspace/definition/app-definition.js";
import { surfacesKept } from "@agentic-workspace/definition/layout.js";
import { fixedLine, insideWords, questionWords, readingOptions } from "@agentic-workspace/map/conditions.js";
import type { LayerInfo, MapPort } from "@agentic-workspace/map/port.js";
import type { AnsweredReading, MapResult, ReadingQuestion } from "@agentic-workspace/map/results.js";
import type { MapSession, UserInputs } from "@agentic-workspace/map/session.js";
import { createSurfacePreview, type SurfacePreview } from "./surface-preview.js";
import type { SurfaceRenderer } from "./surface-panels.js";

/** An open panel as it is when the app is begun: its surface, with the result each of its data shows now. */
export interface PanelToSave extends HeldSurface {
  readonly key: string;
  readonly title: string;
  readonly icon?: SurfaceIcon;
  /** What its queries were last asked with. */
  readonly given: UserInputs;
}

/** A panel for the surface agent to change: as it would be saved now, what each query of it is to be, and what is left to put right. */
export interface PanelToChange {
  /** The map as the app opens on it. */
  readonly port: MapPort;
  /** What the app is for. */
  readonly intent: string;
  readonly revise: SavedSurface;
  readonly change: ChangePlan;
  /** In words, by which the layers the change needs are described. */
  readonly instructions: string;
  /** What its author answered of the values it compares. */
  readonly readings: readonly AnsweredReading[];
}

/** What drafting takes of the page: what surfaces are checked by, on any session, and drawn with, and the model's texts and changes. */
export interface DraftingWith {
  changeSurface(asked: PanelToChange, signal: AbortSignal): Promise<SurfaceMade>;
  createSurface: Parameters<typeof createSurfacePreview>[1]["createSurface"];
  sendUiOn(session: MapSession): SendUi;
  writeTexts(panels: readonly PanelToDescribe[], layers: readonly LayerInfo[], signal: AbortSignal): Promise<AppTexts>;
}

export type FilterChoice = "keep" | "without";

/** A condition of a panel, and what its author makes of it. */
export interface DraftCondition extends Pick<PanelCondition, "id" | "words" | "takes" | "why"> {
  readonly choice: "fixed" | ConditionChoice;
}

/** A panel as the surface agent changed it, for its author to use or not. */
export interface DraftChange {
  readonly preview: SurfacePreview;
  /** What of its conditions changed. */
  readonly lines: readonly string[];
  readonly title: { readonly was: string; readonly now: string; readonly problem?: string };
  readonly purpose: { readonly was: string; readonly now: string };
  /** What its author should look at: words still saying what is no longer fixed, what the trial of its inputs found. */
  readonly look: readonly string[];
  /** Which values were meant, asked of its author before it is used; `chosen`: the option taken. */
  readonly questions: readonly { readonly words: string; readonly options: readonly string[]; readonly chosen?: number }[];
}

export interface DraftPanel {
  readonly key: string;
  readonly title: string;
  /** Left out by its author. */
  readonly out: boolean;
  /** Something of it waits for its author, or for the map: the app is not saved until it is settled or left out. */
  readonly open: boolean;
  /** What it always asks, a line a query, in the Host's words. */
  readonly conditions: readonly string[];
  /** Each condition of those, with what it may be made; none once the panel was changed. */
  readonly choices: readonly DraftCondition[];
  /** What changing it does of what keeps it from being saved, said before it is asked for; absent where nothing can. */
  readonly fixes?: readonly string[];
  /** Something is asked of the surface agent, or may be, and nothing stands in its way. */
  readonly canChange: boolean;
  /** It is being changed; or why it was not; or what came of it, to be used or not; or is used. */
  readonly changing?: true;
  readonly failed?: string;
  readonly changed?: DraftChange;
  readonly used?: DraftChange;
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
    /** The panel was changed, or is being, from this choice: it stays until that is let go. */
    readonly locked?: true;
  };
  readonly purpose: string;
  /** Its purpose is still being written, `purpose` standing in until then. */
  readonly waiting?: true;
  /** Why its purpose cannot be saved as it is written. */
  readonly purposeProblem?: string;
  /** What will be otherwise in the app than here. */
  readonly notes: readonly string[];
}

export interface DraftState {
  readonly title: string;
  /** Whose the title is: its author's, here or as the chat's name; written; or the map's, until or for want of one written. */
  readonly titled: "author" | "written" | "map";
  readonly intent: string;
  /** `MAX_STARTERS` at most, a blank one not saved. */
  readonly starters: readonly string[];
  /** Which of these is still being written, what stands in for it given until then. */
  readonly waiting: { readonly title: boolean; readonly intent: boolean; readonly starters: boolean };
  readonly panels: readonly DraftPanel[];
  readonly texts: "writing" | "written" | "failed";
  /** Its author changed something here, which letting it go loses. */
  readonly touched: boolean;
  /** Begun again as the panels changed: what its author wrote of the app was taken over, what they set of the panels was not. */
  readonly renewed: boolean;
  /** Why it cannot be saved as it is. */
  readonly blocked?: string;
}

/** What a draft's author wrote of the app itself, which holds whatever its panels are. */
export interface AuthorWords {
  readonly title?: string;
  readonly intent?: string;
  readonly starters?: readonly string[];
  /** Something was set of a panel, which is not taken over. */
  readonly panelsSet: boolean;
}

/** What a draft is of: the panels as they are open now, where they sit, on the session that holds their results. */
export interface DraftOf {
  readonly session: MapSession;
  readonly panels: readonly PanelToSave[];
  readonly layout?: LayoutNode;
  /** What of the app is the workspace's: its map and catalogs, and its title, `named` by its user or else the map's. */
  readonly app: Pick<MapAppDefinition, "map" | "catalogs"> & { readonly title: string; readonly named: boolean };
}

export interface AppDraft {
  getState(): DraftState;
  subscribe(listener: () => void): () => void;
  setTitle(title: string): void;
  setIntent(intent: string): void;
  setStarter(index: number, text: string): void;
  /** Adds a blank one, up to `MAX_STARTERS`. */
  addStarter(): void;
  removeStarter(index: number): void;
  setPurpose(key: string, purpose: string): void;
  setFilter(key: string, choice: FilterChoice): void;
  keepDates(key: string, keep: boolean): void;
  leaveOut(key: string, out: boolean): void;
  /** Makes a condition an input or takes it out, once the panel is changed (`change`); nothing while that is under way or used. */
  setCondition(key: string, id: string, choice: "fixed" | ConditionChoice): void;
  /** Asks the surface agent for what is chosen of a panel and what keeps it from being saved, in one request; settles as it ends. */
  change(key: string): Promise<void>;
  cancelChange(key: string): void;
  /** Answers which values the changed panel compares: as it was made, or made again with the choice. */
  answerReading(key: string, question: number, option: number): Promise<void>;
  useChange(key: string): void;
  /** Lets a change go, used or not: the panel is what it was. */
  dropChange(key: string): void;
  /** The changed panel's title, its author's from then on. */
  setPanelTitle(key: string, title: string): void;
  words(): AuthorWords;
  /** Goes on with it, laid out and named as the workspace is now; false, and nothing done, where its panels are not what they were. */
  resume(now: DraftOf): boolean;
  /** The app as it would be saved; throws why it cannot be. */
  definition(): MapAppDefinition;
  dispose(): void;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const sentence = (text: string): string => { const said = text.charAt(0).toUpperCase() + text.slice(1); return /[.!?]$/.test(said) ? said : `${said}.`; };

type Captured = ReturnType<typeof captureSavedSurface>;
/** What saving a panel comes to with its filter written in or not, its purpose apart: `days`, the fixed days it holds. */
interface Checked { readonly problems: readonly string[]; readonly dates: readonly string[]; readonly days: readonly string[]; readonly found: readonly Problem[] }

/** A panel as it can be saved, on the session that holds its results. */
interface Looked {
  readonly panel: PanelToSave;
  readonly session: MapSession;
  readonly drawn?: DrawnSurface;
  /** Its results, by the surface's data. */
  readonly shown: ReadonlyMap<string, MapResult>;
  readonly queries?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  /** The filters its results ran inside, by layer. */
  readonly inside: ReadonlyMap<string, string>;
  readonly checks: { readonly without: Checked; readonly keep?: Checked };
  readonly sets: readonly string[];
  readonly notes: readonly string[];
  readonly cannotKeep?: string;
}

/** A panel changed: from which filter choice, by which plan, and as it opened. */
interface Made {
  readonly state: "made";
  readonly choice: FilterChoice;
  readonly plan: ChangePlan;
  readonly saved: SavedSurface;
  readonly preview: SurfacePreview;
  readonly looked: Looked;
  readonly tried: readonly string[];
  readonly questions: readonly ReadingQuestion[];
  /** What was answered before it was made. */
  readonly readings: readonly AnsweredReading[];
  readonly chosen: readonly (number | undefined)[];
}
/** `again`: made again with what its author answered of one they were shown. */
type Change = { readonly state: "making"; readonly again: boolean; readonly choice: FilterChoice; readonly abort: AbortController } | { readonly state: "failed"; readonly reason: string } | Made;

/** One panel, and what its author said of it. */
interface Held extends Looked {
  cannotKeep?: string;
  readonly picks: Map<string, ConditionChoice>;
  change?: Change;
  used?: Made;
  /** Its title once changed, as its author wrote it. */
  title?: string;
  /** The purpose its author had written, or none, when the change it is in was first asked for. */
  before?: { readonly purpose?: string };
  asked?: "asking" | "differs";
  out: boolean;
  choice?: FilterChoice;
  purpose?: string;
  datesKept: readonly string[];
}

/** What a draft makes of its panels, told apart by: how each is asked, by its user and the map's filter too, never what it shows, which only asking again changes. */
const panelsAs = ({ session, panels }: DraftOf): string => JSON.stringify(panels.map(({ key, title, icon, surface, given, held }) => [
  key, title, icon, surface, [...given], [...held].map(([id, result]) => [id, session.results.get(result)?.ranInside?.condition]),
]));

export function createAppDraft(options: DraftOf & {
  readonly sendUi: SendUi;
  readonly by: DraftingWith;
  /** What its author wrote in one begun before of other panels. */
  readonly words?: AuthorWords;
}): AppDraft {
  const { session, sendUi, by, words: carried } = options;
  let { layout, app } = options;
  const made = panelsAs(options);
  const { layers } = session.port;
  const layerOf = (id: string) => layers.find((layer) => layer.id === id)!;
  const life = new AbortController();
  const listeners = new Set<() => void>();
  /** As its author wrote it here, emptied or not. */
  let title = carried?.title;
  let intent = carried?.intent;
  let starters = carried?.starters;
  let written: AppTexts | undefined;
  let texts: DraftState["texts"] = "writing";
  let touched = [title, intent, starters].some((each) => each !== undefined);
  let panelsSet = false;
  const held: Held[] = options.panels.map((panel) => ({ ...look(panel, session, sendUi), out: false, picks: new Map(), datesKept: [] }));

  /** Saves a panel, or says what stands in its way; `days` and `stated`: what the Host lets through (`SaveOptions`). */
  function capture(
    { panel, drawn, queries, session: own }: Pick<Looked, "panel" | "drawn" | "queries" | "session">, choice: FilterChoice, purpose: string, days: Iterable<string>,
    { title: called = panel.title, stated }: { readonly title?: string; readonly stated?: ReadonlySet<string> } = {},
  ): Captured {
    const { key, icon, surface: { watch } } = panel;
    return captureSavedSurface(drawn!, { key, title: called, purpose, ...(watch ? { watch } : {}), ...(icon ? { icon } : {}) }, own, {
      days: new Set(days), ...(stated ? { stated } : {}), ...(choice === "keep" && queries ? { queries } : {}),
    });
  }

  /** A panel as it can be saved, before its author says anything. */
  function look(panel: PanelToSave, own: MapSession, checks: SendUi, allowed: { readonly days?: ReadonlySet<string>; readonly stated?: ReadonlySet<string> } = {}): Looked {
    const shown = new Map([...panel.held].flatMap(([id, result]) => { const found = own.results.get(result); return found ? [[id, found] as const] : []; }));
    const inside = new Map([...shown.values()].flatMap((result) => { const words = insideWords(result, layerOf(result.layerId)); return words ? [[result.layerId, words] as const] : []; }));
    const none = { panel, session: own, shown, inside, sets: [], notes: [] };
    let drawn: DrawnSurface;
    try {
      const { ui } = surfaceAsHeld(panel);
      const messages = checks.parse({ ui }, `save-${panel.key}`);
      drawn = { ui, messages, shows: boundResults(messages) };
    } catch (error) {
      return { ...none, checks: { without: { problems: [reasonOf(error)], dates: [], days: [], found: [{ what: reasonOf(error) }] } } };
    }
    const checkedAs = (choice: FilterChoice, queries?: Held["queries"]): Checked => {
      const captured = capture({ panel, session: own, drawn, queries }, choice, panel.title, allowed.days ?? [], allowed);
      if ("saved" in captured) return { problems: [], dates: [], days: [], found: [] };
      return { problems: captured.others, dates: captured.dates, days: [...new Set(captured.found.flatMap(({ days = [] }) => days))].filter((day) => !allowed.days?.has(day)), found: captured.found };
    };
    const without = checkedAs("without");
    let kept: Pick<Looked, "queries" | "cannotKeep"> & { readonly keep?: Checked } = {};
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
      panel, session: own, drawn, shown, inside, sets: filtersSet(drawn, own), notes: notesOf(panel, [...shown.values()]),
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

  /** A panel as it is to be saved: as it was changed, once its author uses that. */
  const now = (one: Held): Looked => one.used?.looked ?? one;
  /** The title of a panel to be saved that sets a filter `one`'s results ran inside. */
  const setBy = (one: Held) => { const by = held.find((each) => !each.out && now(each).sets.some((layer) => one.inside.has(layer))); return by && titleOf(by); };
  /** The filter choice it was changed from, which stays as long as the change does. */
  const pinned = (one: Held) => one.used?.choice ?? (one.change && one.change.state !== "failed" ? one.change.choice : undefined);
  function choiceOf(one: Held): FilterChoice | undefined {
    const from = pinned(one);
    if (from) return from;
    if (one.inside.size === 0) return "without";
    if (one.cannotKeep !== undefined) return one.choice === "without" ? "without" : undefined;
    return one.choice ?? (setBy(one) !== undefined ? "without" : "keep");
  }
  const locked = (one: Held) => pinned(one) !== undefined;
  const checkOf = (one: Held, choice = choiceOf(one)): Checked => { const { checks } = now(one); return (choice === "keep" ? checks.keep : undefined) ?? checks.without; };
  const datesKept = (one: Held) => { const { days } = checkOf(one); return days.length > 0 && days.every((day) => one.datesKept.includes(day)); };
  const allowedOf = (made: Made) => ({ days: made.plan.startDays, stated: numbersOf(made.plan) });
  const titleOf = (one: Held) => (one.used ? one.title ?? one.used.saved.title : one.panel.title);

  /** Captures a panel as it is to be saved, `made`: as it was changed. */
  function captureAs(one: Held, made: Made | undefined, purpose: string, days: Iterable<string>, called?: string): Captured {
    if (!made) return capture(one, choiceOf(one) ?? "without", purpose, days);
    const allowed = allowedOf(made);
    return capture(made.looked, "without", purpose, [...days, ...allowed.days], { title: called ?? one.title ?? made.saved.title, stated: allowed.stated });
  }
  const everyDay = (one: Held, made: Made | undefined) => (made ? made.looked.checks.without : checkOf(one)).days;

  /** What a panel's purpose is and why it cannot be saved: the author's own, else the model's where it can be, else its title. */
  function purposeOf(one: Held, made = one.used): { readonly purpose: string; readonly purposeProblem?: string } {
    const { panel, purpose } = one;
    const choice = choiceOf(one) ?? "without";
    const before = (made ? made.looked.checks.without : checkOf(one)).problems;
    const problem = (text: string): string | undefined => {
      if (!text.trim()) return "Say what it answers.";
      if (!one.drawn && !made) return undefined;
      const captured = captureAs(one, made, text, everyDay(one, made), made?.saved.title);
      if ("saved" in captured) return undefined;
      const own = captured.others.filter((each) => !before.includes(each));
      return own.length > 0 ? own.map(sentence).join(" ") : undefined;
    };
    if (purpose !== undefined) { const why = problem(purpose); return { purpose, ...(why ? { purposeProblem: why } : {}) }; }
    if (made) return { purpose: made.saved.purpose };
    const texts = written?.purposes.get(panel.key);
    const given = choice === "keep" ? texts?.inFilter : texts?.purpose;
    return { purpose: given !== undefined && problem(given) === undefined ? given : panel.title };
  }

  /** Why a changed panel's title cannot be saved as its author wrote it. */
  function titleProblem(one: Held, made: Made): string | undefined {
    if (one.title === undefined) return undefined;
    if (!one.title.trim()) return "Give the panel a title.";
    if (one.title.length > MAX_PANEL_TITLE) return `Its title is at most ${MAX_PANEL_TITLE} characters.`;
    const captured = captureAs(one, made, made.saved.purpose, everyDay(one, made));
    return "saved" in captured ? undefined : captured.others.map(sentence).join(" ") || undefined;
  }

  /** The panel's surface as it would be saved with its filter written in or not, whether it can be or not. */
  function surfaceNow({ panel, shown, queries }: Looked, choice: FilterChoice) {
    const { surface } = panel;
    return { ...surface, data: surface.data.map(({ id, query }) => { const result = shown.get(id); return { id, query: (choice === "keep" && result && queries?.get(result.id)) || query }; }) };
  }

  /** What changing a panel would do now: its plan, and what of it its author chose. */
  function planOf(one: Held, choice: FilterChoice): ChangePlan {
    const { data, ui } = surfaceNow(one, choice);
    const known = conditionsOf(data, layers);
    const picks = new Map([...one.picks].filter(([id, pick]) => known.some((condition) => condition.id === id && condition.takes.includes(pick))));
    return planChange({ data, ui }, picks, checkOf(one, choice).found, new Set(one.datesKept), layers);
  }

  /** What changing it does of what keeps it from being saved, as its author is told before; none where something cannot be put right. */
  function fixesOf({ found }: Checked, plan: ChangePlan): string[] | undefined {
    if (found.some(({ kind }) => kind === undefined)) return undefined;
    const drawn = plan.data.some(({ query }) => JSON.stringify(query["inputs"] ?? {}).includes('"drawn"')) && found.some(({ kind }) => kind === "place");
    const [ids, days] = ["object ids", "a fixed day"].map((what) => [...plan.open.values()].flat().some((part) => part.what.includes(what)));
    return [
      ...(drawn ? ["The app's users draw the place on the map themselves, asked within the same distance of it. Until they do, it shows everything, so its numbers will be different."] : []),
      ...(ids ? ["The features named one by one become the ones its users select, or a condition on a field, so its numbers may be different."] : []),
      ...(days ? ["The day that cannot be taken apart from other conditions becomes one relative to today, or its users' to choose, so its numbers may be different."] : []),
      ...(plan.problems.length > 0 ? [plan.open.size > 0 || drawn ? "Its words or buttons that would be wrong another day are put right." : "Its words or buttons that would be wrong another day are put right; what it asks stays the same."] : []),
    ];
  }

  function changeState(one: Held, made: Made): DraftChange {
    const { saved, plan, tried, questions, chosen, preview, looked } = made;
    const [title, purpose] = [one.title ?? saved.title, purposeOf(one, made).purpose];
    const problem = titleProblem(one, made);
    const was = one.used ? undefined : purposeOf(one, undefined);
    return {
      preview, lines: [...plan.lines, ...[...plan.open].flatMap(([id, parts]) => parts.map(({ what }) => `Put right: ${what}. It now asks ${asksNow(saved, looked, id)}.`)), ...(plan.problems.length > 0 ? ["Put right in its words or buttons: what would be wrong another day."] : [])],
      title: { was: one.panel.title, now: title, ...(problem ? { problem } : {}) }, purpose: { was: was?.purpose ?? "", now: purpose },
      look: [
        ...stillSaid(plan.values, { title, purpose, messages: looked.drawn?.messages ?? [] }),
        ...(one.purpose !== undefined ? ["What it answers is as you wrote it: check that it still says what the panel does."] : []),
        ...tried.map(sentence),
      ],
      questions: questions.map((question, index) => ({ words: questionWords(question), options: readingOptions(question).map(({ label }) => label), ...(chosen[index] !== undefined ? { chosen: chosen[index] } : {}) })),
    };
  }
  /** What one of a changed panel's data asks, in the Host's words. */
  function asksNow({ data }: SavedSurface, { shown }: Looked, id: string): string {
    const entry = data.find((each) => each.id === id), result = shown.get(id);
    return entry && result ? [fixedLine(entry.query, result, layerOf(result.layerId), false), ...(result.selection ? ["on what is selected"] : []), ...(result.inputs?.length ? ["as its users set it"] : [])].join(", ") : id;
  }
  const settled = ({ questions, chosen }: Made) => questions.every((_, index) => chosen[index] === 0);

  function panelState(one: Held): DraftPanel {
    const { out, inside, cannotKeep, asked, change } = one;
    const { panel, shown, notes } = now(one);
    const choice = choiceOf(one);
    const check = checkOf(one);
    const { problems, dates } = check;
    const purpose = purposeOf(one);
    const by = setBy(one);
    const kept = datesKept(one);
    const asking = !one.used && choice === "keep" ? asked : undefined;
    const plan = !one.used && one.drawn && choice ? planOf(one, choice) : undefined;
    const fixes = plan && fixesOf(check, plan);
    const known = one.used || !choice || !one.drawn ? [] : conditionsOf(surfaceNow(one, choice).data, layers);
    const choices = known.map(({ id, words, takes, why }): DraftCondition => { const pick = one.picks.get(id); return { id, words, takes, ...(why ? { why } : {}), choice: pick && takes.includes(pick) ? pick : "fixed" }; });
    const chosen = choices.some((each) => each.choice !== "fixed");
    const used = one.used && changeState(one, one.used);
    const moving = change?.state === "making" || change?.state === "made";
    return {
      key: panel.key, title: titleOf(one), out, problems: problems.map(sentence), dates: dates.map(sentence), datesKept: kept, ...purpose,
      ...(texts === "writing" && one.purpose === undefined && !one.used && change?.state !== "made" ? { waiting: true as const } : {}),
      open: !out && (moving || chosen || problems.length > 0 || (dates.length > 0 && !kept) || choice === undefined || asking === "asking" || purpose.purposeProblem !== undefined || used?.title.problem !== undefined),
      conditions: [...new Set(panel.surface.data.flatMap(({ id, query }) => { const result = shown.get(id); return result ? [fixedLine(query, result, layerOf(result.layerId), !one.used && choice === "keep")] : []; }))],
      choices, canChange: !out && !moving && asking !== "asking" && fixes !== undefined && (chosen || fixes.length > 0), ...(fixes?.length ? { fixes } : {}),
      ...(change?.state === "making" ? { changing: true as const } : change?.state === "failed" ? { failed: sentence(change.reason) } : change ? { changed: changeState(one, change) } : {}), ...(used ? { used } : {}),
      ...(inside.size > 0 ? {
        filter: {
          words: [...inside].map(([layer, words]) => `“${layerOf(layer).title}”: ${words}`).join("; "), ...(choice ? { choice } : {}),
          ...(cannotKeep !== undefined ? { cannotKeep: sentence(cannotKeep) } : {}), ...(by !== undefined ? { setBy: by } : {}), ...(asking ? { asked: asking } : {}),
          ...(locked(one) ? { locked: true as const } : {}),
        },
      } : {}),
      notes: [...notes, ...inside.size > 0 && choice === "without" && !one.used ? ["Its title and words stay as they are: check that they do not speak of the filter."] : []],
    };
  }

  /** The title written, where it holds whatever its author makes of the panels' conditions. */
  function titleWritten(): string | undefined {
    const text = written?.title;
    if (text === undefined) return undefined;
    const values = held.flatMap((one) => (["without", "keep"] as const).flatMap((choice) => valuesFixed(surfaceNow(one, choice).data, layers)));
    const named = new Set(layers.flatMap((layer) => numbersIn(layer.title)));
    return valuesSaid(text, values).length > 0 || numbersIn(text).some((number) => !named.has(number)) ? undefined : text;
  }

  function read(): DraftState {
    const panels = held.map(panelState);
    const saved = panels.filter(({ out }) => !out);
    const open = saved.filter((panel) => panel.open).map((panel) => `“${panel.title}”`);
    const suggested = title === undefined && !app.named ? titleWritten() : undefined;
    const called = title ?? suggested ?? app.title.slice(0, MAX_TITLE_CHARACTERS);
    const words = intent ?? written?.intent ?? DEFAULT_INTENT;
    const blocked = saved.length === 0 ? "Every panel is left out: an app of this chat needs at least one."
      : saved.length > MAX_OPEN_SURFACES ? `An app opens with at most ${MAX_OPEN_SURFACES} panels, and this has ${saved.length}: leave out ${saved.length - MAX_OPEN_SURFACES}.`
      : open.length > 0 ? `Still to settle: ${open.join(", ")}.`
      : !called.trim() ? "Give the app a title." : !words.trim() ? "Say what the app is for." : undefined;
    return {
      title: called, titled: title !== undefined || app.named ? "author" : suggested !== undefined ? "written" : "map", intent: words, starters: starters ?? written?.starters ?? [],
      waiting: { title: texts === "writing" && title === undefined && !app.named, intent: texts === "writing" && intent === undefined, starters: texts === "writing" && carried?.starters === undefined },
      panels, texts, touched, renewed: carried?.panelsSet ?? false, ...(blocked ? { blocked } : {}),
    };
  }

  /** Asks a panel again as the app would, with its filter written in. */
  async function askKept(one: Held): Promise<void> {
    if (one.cannotKeep !== undefined || one.inside.size === 0) return;
    one.asked = "asking";
    const captured = capture(one, "keep", one.panel.title, one.checks.keep?.days ?? []);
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
  const change = (key: string, next: (one: Held) => void) => { const one = held.find(({ panel }) => panel.key === key); touched = true; panelsSet = true; if (one) next(one); changed(); };

  /** Lets go of what was being made of a panel, or was: what comes back of it after is no longer waited for. */
  function letGo(one: Held): void {
    if (one.change?.state === "making") one.change.abort.abort();
    if (one.change?.state === "made") one.change.preview.dispose();
    delete one.change;
  }

  /** The author's words as they were before the change: what they wrote since was of what it made. */
  function wordsBack(one: Held): void {
    delete one.title;
    if (!one.before) return;
    const { purpose } = one.before;
    delete one.purpose;
    if (purpose !== undefined) one.purpose = purpose;
    delete one.before;
  }

  /** Stops what is being made of a panel. Words written before anything of it was shown are of the panel as it is, and stay. */
  function stop(one: Held): void {
    if (one.change?.state !== "making") return;
    if (one.change.again) wordsBack(one);
    else delete one.before;
    letGo(one);
  }

  /** Asks the surface agent for a panel changed as its author chose, `readings` answered; what comes back is theirs to use. */
  async function askChange(one: Held, readings: readonly AnsweredReading[] = []): Promise<void> {
    const choice = choiceOf(one);
    if (!choice || one.out || one.used || !one.drawn) return;
    const plan = planOf(one, choice);
    letGo(one);
    const again = readings.length > 0;
    if (!again) {
      delete one.title;
      one.before = one.purpose === undefined ? {} : { purpose: one.purpose };
    }
    const run: Change = { state: "making", again, choice, abort: new AbortController() };
    one.change = run;
    touched = true;
    panelsSet = true;
    changed();
    const mine = () => one.change === run && !life.signal.aborted;
    const { key, icon } = one.panel;
    const port = withoutFilters(session.port);
    try {
      const outcome = await by.changeSurface({
        port, intent: (intent ?? written?.intent)?.trim() || DEFAULT_INTENT, change: plan, instructions: changeWords(plan), readings,
        revise: { ...surfaceNow(one, choice), key, title: one.panel.title, purpose: purposeOf(one).purpose, mode: "live", ...(icon ? { icon } : {}) },
      }, AbortSignal.any([life.signal, run.abort.signal]));
      if (!mine()) return;
      if ("problem" in outcome) throw new Error(outcome.problem);
      const preview = await createSurfacePreview(outcome.saved, { port: session.port, sendUiOn: by.sendUiOn, createSurface: by.createSurface });
      if (!mine()) { preview.dispose(); return; }
      const { saved, tried = [], unasked: questions = [] } = outcome;
      const looked = look({ key, title: saved.title, ...(icon ? { icon } : {}), ...preview.opened, given: new Map() }, preview.session, by.sendUiOn(preview.session), { days: plan.startDays, stated: numbersOf(plan) });
      one.change = { state: "made", choice, plan, saved, preview, looked, tried, questions, readings, chosen: questions.map(() => undefined) };
    } catch (error) {
      if (!mine()) return;
      if (again) wordsBack(one);
      else delete one.before;
      one.change = { state: "failed", reason: reasonOf(error) };
    }
    changed();
  }

  void by.writeTexts(held.map(({ panel, inside, queries }) => ({
    key: panel.key, title: panel.title, data: panel.surface.data, ui: panel.surface.ui, ...(queries ? { filter: [...inside.values()].join("; ") } : {}),
  })), layers, life.signal).then((made) => {
    written = made;
    texts = "written";
    // Those its author began meanwhile stay, and come first.
    if (starters && !carried?.starters) starters = [...starters, ...made.starters.filter((text) => !starters!.includes(text)).slice(0, Math.max(0, MAX_WRITTEN_STARTERS - starters.length))];
  }, () => { texts = "failed"; }).then(changed);

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setTitle(next) { touched = true; title = next; changed(); },
    setIntent(next) { touched = true; intent = next; changed(); },
    setStarter(index, text) { touched = true; starters = state.starters.map((each, at) => (at === index ? text : each)); changed(); },
    addStarter() { if (state.starters.length < MAX_STARTERS) { touched = true; starters = [...state.starters, ""]; changed(); } },
    removeStarter(index) { touched = true; starters = state.starters.filter((_, at) => at !== index); changed(); },
    setPurpose: (key, purpose) => change(key, (one) => { one.purpose = purpose; }),
    setFilter: (key, choice) => change(key, (one) => { if (!locked(one)) one.choice = choice; }),
    keepDates: (key, keep) => change(key, (one) => { if (one.used || !locked(one)) one.datesKept = keep ? checkOf(one).days : []; }),
    leaveOut: (key, out) => change(key, (one) => { one.out = out; if (out) stop(one); }),
    setCondition: (key, id, choice) => change(key, (one) => {
      if (locked(one)) return;
      if (choice === "fixed") one.picks.delete(id);
      else one.picks.set(id, choice);
    }),
    async change(key) {
      const one = held.find(({ panel }) => panel.key === key);
      if (one && panelState(one).canChange) await askChange(one);
    },
    cancelChange: (key) => change(key, stop),
    async answerReading(key, question, option) {
      const one = held.find(({ panel }) => panel.key === key);
      const made = one?.change;
      if (!one || made?.state !== "made" || !made.questions[question] || !readingOptions(made.questions[question])[option]) return;
      const chosen = made.questions.map((_, index) => (index === question ? option : made.chosen[index]));
      one.change = { ...made, chosen };
      changed();
      // Compared as it was made, it stands; another reading makes it again, once each has its answer.
      if (chosen.some((each) => each === undefined) || chosen.every((each) => each === 0)) return;
      await askChange(one, [...made.readings, ...made.questions.map((asked, index) => ({ question: asked, reply: readingOptions(asked)[chosen[index]!]!.text }))]);
    },
    useChange: (key) => change(key, (one) => {
      if (one.change?.state !== "made" || !settled(one.change)) return;
      one.used = one.change;
      delete one.change;
      one.picks.clear();
    }),
    dropChange: (key) => change(key, (one) => {
      letGo(one);
      one.used?.preview.dispose();
      delete one.used;
      wordsBack(one);
      one.picks.clear();
    }),
    setPanelTitle: (key, next) => change(key, (one) => { one.title = next; }),
    words: () => ({ ...(title !== undefined ? { title } : {}), ...(intent !== undefined ? { intent } : {}), ...(starters ? { starters } : {}), panelsSet }),
    resume(now) {
      if (now.session !== session || panelsAs(now) !== made) return false;
      ({ layout, app } = now);
      changed();
      return true;
    },
    definition() {
      if (state.blocked) throw new Error(state.blocked);
      const surfaces = held.filter(({ out }) => !out).map((one): SavedSurface => {
        const captured = captureAs(one, one.used, purposeOf(one).purpose, datesKept(one) ? checkOf(one).days : []);
        if ("saved" in captured) return captured.saved;
        throw new Error(`“${titleOf(one)}” cannot be saved: ${captured.problems.join(" ")}`);
      });
      const kept = surfacesKept({ surfaces, layout }, (key) => surfaces.some((surface) => surface.key === key));
      const asked = state.starters.map((text) => text.trim()).filter(Boolean);
      return parseDefinition({
        title: state.title.trim(), map: app.map, intent: state.intent.trim(), ...(app.catalogs ? { catalogs: app.catalogs } : {}), ...(asked.length > 0 ? { starters: asked } : {}),
        surfaces: kept.surfaces, ...(kept.layout ? { layout: kept.layout } : {}),
      });
    },
    dispose() {
      life.abort();
      for (const one of held) { letGo(one); one.used?.preview.dispose(); }
      listeners.clear();
    },
  };
}
