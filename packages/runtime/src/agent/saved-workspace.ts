/**
 * A conversation and its workspace as they are saved and opened again (`definition/workspace-record.ts`), with no model.
 *
 * Kept: the map's state (`MapSession.saved`), each open panel by the surface it draws and what its queries were last
 * asked with, those its user closed by their surface, the workspace's layout, how its user's hand left the panels, and the
 * conversation (`saved-conversation.ts`). Of a panel's results, only the ids. When it is saved is not decided here (`autosave.ts`):
 * it is told of each change (`onEdited`), asks for what the workspace holds now (`content`), and says when that was kept (`kept`).
 *
 * Opened: the conversation first, taken back from the record before there is a map (`takeBack`) and only read until all of it
 * is set out, then the map, then each open panel made again from its queries with
 * what its user had set, through the same checks as any surface (`saved-surfaces.ts`), its results under the ids they had,
 * then the layout. One closed is asked again only as it is opened again. One that cannot be, or whose filter could not be put
 * back, which would show other features than it did, stays in its slot saying why: kept as it was when saved again,
 * until it is opened, replaced or its user removes it. So does a filter (`map/src/session/saved.ts`).
 *
 * Where the opening itself fails part way, what was not reached is in no slot: what the workspace then holds is not what
 * was saved, so nothing of it is kept (`content` throws why), and the record stays as it was, to be opened again.
 *
 * What is unsaved is told by comparing what the workspace holds with what was last kept: moving the view alone changes
 * nothing, nor does folding a dock or showing another tab, which are kept with it, nor does the page fitting the layout to the room it has,
 * nor a panel asked again on what it watches. How it is left is told apart (`onLeft`, `left`), to be kept beside the record: the view, and
 * what its user's hand did, never what the page did to fit its room. The conversation is compared by how much of it there is, never whole.
 */

import type { SendUi } from "@agentic-workspace/a2ui/express.js";
import type { Transcript } from "@agentic-workspace/chat/transcript.js";
import { handOn, type WorkspaceContent, type WorkspaceLook, type WorkspacePanel, type WorkspaceRecord } from "@agentic-workspace/definition/workspace-record.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { capturePanel, type HeldSurface } from "@agentic-workspace/app-agent/surface-kernel.js";
import type { ClosedPanel, Panel, Workspace } from "../ui/workspace.js";
import type { ConversationKeeping, TakenBack } from "./saved-conversation.js";
import { makeSurface } from "./saved-surfaces.js";
import { createAppDraft, type AppDraft, type DraftingWith, type PanelToSave } from "./app-draft.js";
import { shownBy, showsOf, type ConversationSurface, type SurfacePanels, type SurfaceRenderer } from "./surface-panels.js";

/** Something of the workspace opened that could not be put back: a panel by its key, a filter by its layer's id. */
export interface LostItem {
  readonly kind: "panel" | "filter";
  readonly id: string;
  readonly title: string;
  readonly reason: string;
}

export interface WorkspaceStatus {
  /** It is being opened, an answer is on its way, or something is being asked: what it holds now is about to change. */
  readonly busy: boolean;
  readonly unsaved: boolean;
  /** Busy with an answer to its user, not only panels asked again. */
  readonly answering?: true;
  /** A panel holds something its user set or drew and has not asked with, which is not kept. */
  readonly unsent?: true;
  readonly lost: readonly LostItem[];
  /** No panel is open. */
  readonly empty?: true;
  /** Why the workspace was not opened whole: it cannot be saved over what it was opened from, only opened again. */
  readonly failed?: string;
}

export interface SavedWorkspace {
  getStatus(): WorkspaceStatus;
  subscribe(listener: () => void): () => void;
  /**
   * Told each time something kept changed by its user's hand or an answer, so what it holds is unsaved: not the view, a
   * dock folded, a panel asked again, the page fitting the layout to its room, nor the opening itself.
   */
  onEdited(listener: () => void): () => void;
  /** What the workspace holds now, to be kept. Throws where it was not opened whole (`WorkspaceStatus.failed`). */
  content(): WorkspaceContent;
  /** `content` was kept: what the workspace holds is unsaved only where it is not that. */
  kept(content: WorkspaceContent): void;
  /** Told as the view comes to rest elsewhere, or its user's hand folds a dock, shows a tab or opens a launcher's panel, once it is set out. */
  onLeft(listener: () => void): () => void;
  /** How it is left now, where that is not how it was opened, last kept or last told kept (`keptLeft`). */
  left(): WorkspaceLook | undefined;
  keptLeft(look: WorkspaceLook): void;
  /** The first question asked in it, if any was. */
  firstAsked(): string | undefined;
  /** Tries something lost once more. */
  retry(item: LostItem): Promise<void>;
  /** Lets go of something lost: it is kept no more, and a panel asked inside a filter may then be opened without it. */
  remove(item: LostItem): void;
  /**
   * An app begun of the panels open now, for its author to look over (`app-draft.ts`): nothing of the workspace changes.
   * `earlier`, one begun before, is gone on with where the panels are as they were; else what its author wrote of the app is taken from it.
   */
  draftApp(app: Parameters<typeof createAppDraft>[0]["app"], earlier?: AppDraft): AppDraft;
}

/** A saved workspace to open, with when it was saved. */
export type SavedWorkspaceOpening = WorkspaceContent & Pick<WorkspaceRecord, "savedAt">;

export interface KeptWorkspace extends SavedWorkspace {
  /** Settles once the workspace opened is set out; at once for a new one. */
  ready(): Promise<void>;
  /** A saved workspace's panel not open, made again as an answer: its surface id. Throws why it cannot be. */
  reopen(panel: WorkspacePanel): Promise<string>;
  /** Counts something asked with no model as under way until it settles. */
  during<T>(running: Promise<T>): Promise<T>;
  dispose(): void;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What is told unsaved: all of it but the view, how the hand left the panels and which results they show; the layout apart, as the page may fit it; `said`, how much was said. */
interface Compared { readonly held: string; readonly layout: string; readonly said: string }

/** Whether two views are one, but for what putting one back rounds. */
function sameView(one: WorkspaceLook["view"], other: WorkspaceLook["view"]): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));
  return near(one.center.x, other.center.x) && near(one.center.y, other.center.y) && near(one.scale, other.scale) && near(one.rotation, other.rotation);
}

export function createSavedWorkspace<S extends SurfaceRenderer>(options: {
  readonly session: MapSession;
  readonly workspace: Workspace<S>;
  readonly panels: SurfacePanels<S>;
  readonly answers: Map<string, ConversationSurface>;
  readonly transcript: Pick<Transcript<S>, "append" | "getState" | "setBusy" | "subscribe">;
  readonly conversation: ConversationKeeping;
  readonly sendUi: SendUi;
  /** What an app of its panels is drafted with. */
  readonly drafting: DraftingWith;
  /** The workspace to open; a new one without it. */
  readonly opening?: SavedWorkspaceOpening;
  /** Why its conversation could not be taken back whole, if it could not. */
  readonly taken: Pick<TakenBack<S>, "failure">;
  /** Opens or shows the panel on a key, as the chat's note of it does. */
  show(key: string): Promise<void>;
}): KeptWorkspace {
  const { session, workspace, panels, answers, transcript, conversation, sendUi, opening } = options;
  let disposed = false;
  let made = 0;
  let asking = 0;
  /** The workspace is being set out: what differs from what was kept is not its user's doing. */
  let settingOut = opening !== undefined;
  /** Why the opening failed part way. */
  let failure: string | undefined;

  /** The answer of the chat a panel's words are, where the chat has it. */
  function saidBy(from: string): { readonly from?: string } {
    const said = answers.get(from)?.said ?? from;
    return conversation.holds(said) ? { from: said } : {};
  }

  /** How a panel is made, with the ids its data's results have. */
  function panelKept({ key, title, from }: Pick<Panel<S>, "key" | "title" | "from">, icon: Panel<S>["icon"], surface: HeldSurface["surface"], shown: ReadonlyMap<string, string>): WorkspacePanel {
    return { key, title, ...(icon ? { icon } : {}), surface, results: surface.data.map(({ id }) => shown.get(id)!), ...saidBy(from) };
  }

  /** Those its user closed, but one that cannot be made again, which opening it here would say too. */
  function closedKept(slot: ClosedPanel): WorkspacePanel[] {
    if (slot.failed !== undefined) return [];
    if (slot.panel) return [slot.panel];
    const answer = answers.get(slot.from);
    const made = answer && capturePanel(answer, showsOf(answer), slot.shows, session);
    return !made || "problems" in made ? [] : [panelKept(slot, answer.icon, made.surface, made.held)];
  }

  /** All but the conversation, which is only gathered to be saved. */
  function held(): Omit<WorkspaceContent, "conversation"> {
    const { panels: open, closed, layout } = workspace.getState();
    const kept: WorkspacePanel[] = [
      ...open.map((panel): WorkspacePanel => {
        const inputs = panels.inputsSet(panel);
        return { ...panelKept(panel, panel.icon, panel.surface, shownBy(panel, answers.get(panel.from)!)), ...(Object.keys(inputs).length > 0 ? { inputs } : {}) };
      }),
      ...closed.flatMap(({ failed, panel }) => (failed !== undefined ? [panel!] : [])),
    ];
    return { state: session.saved.capture(), panels: kept, closed: closed.flatMap(closedKept), ...(layout ? { layout } : {}), hand: workspace.hand() };
  }

  function compared(): Compared {
    const { state: { view: _, ...state }, panels: kept, closed, layout } = held();
    const made = (list: readonly WorkspacePanel[]) => list.map(({ results: __, ...panel }) => panel);
    return { held: JSON.stringify([state, made(kept), made(closed), session.saved.these()]), layout: JSON.stringify(layout ?? null), said: conversation.extent() };
  }

  function lost(): LostItem[] {
    return [
      ...session.saved.lost().map(({ layerId, title, words, reason }): LostItem => ({ kind: "filter", id: layerId, title: `“${title}”: ${words}`, reason })),
      ...workspace.getState().closed.flatMap(({ key, title, failed }): LostItem[] => (failed !== undefined ? [{ kind: "panel", id: key, title, reason: failed }] : [])),
    ];
  }

  /** What was last kept, and what the workspace was last seen to hold. */
  let last = compared();
  let seen = last;
  /** What the workspace held as each content was gathered: what is said while it is being written is not in it. */
  const gathered = new WeakMap<WorkspaceContent, Compared>();
  let latest: WorkspaceContent | undefined;
  /** How its user's hand last left the panels: not as the page drew them since. */
  let handLeft = workspace.hand();
  let look: WorkspaceLook = { view: session.port.viewpoint(), hand: handLeft };
  const leftListeners = new Set<() => void>();
  function onLeft(): void {
    if (!disposed && !settingOut) for (const listener of leftListeners) listener();
  }
  const listeners = new Set<() => void>();
  const editedListeners = new Set<() => void>();
  const differs = (one: Compared, other: Compared) => one.held !== other.held || one.layout !== other.layout || one.said !== other.said;
  const read = (now: Compared): WorkspaceStatus => {
    const answering = transcript.getState().busy;
    const busy = answering || panels.asking() || asking > 0;
    if (failure !== undefined) return { busy, unsaved: false, lost: [], failed: failure };
    return { busy, ...(answering ? { answering: true as const } : {}), unsaved: !settingOut && differs(now, last), ...(workspace.getState().panels.some((panel) => panels.hasUnsent(panel)) ? { unsent: true as const } : {}), lost: lost(), ...(workspace.getState().panels.length === 0 ? { empty: true as const } : {}) };
  };
  let status = read(last);
  function changed(): void {
    if (disposed) return;
    const now = compared();
    const next = read(now);
    const edited = next.unsaved && differs(now, seen);
    seen = now;
    if (JSON.stringify(next) !== JSON.stringify(status)) {
      status = next;
      for (const listener of listeners) listener();
    }
    if (edited) for (const listener of editedListeners) listener();
  }

  /** What each open panel's user sets in it, told as it is set: only its own view knows. */
  const setIn = new Map<S, () => void>();
  function followInputs(): void {
    const open = new Set(workspace.getState().panels.map(({ view }) => view));
    for (const [view, stop] of setIn) if (!open.has(view)) { stop(); setIn.delete(view); }
    // Told once it is written, not amid it.
    for (const view of open) if (!setIn.has(view)) setIn.set(view, view.onWritten?.("/inputs", () => queueMicrotask(changed)) ?? (() => undefined));
  }

  async function during<T>(running: Promise<T>): Promise<T> {
    asking += 1;
    changed();
    try {
      return await running;
    } finally {
      asking -= 1;
      changed();
    }
  }

  async function reopen(panel: WorkspacePanel): Promise<string> {
    // Asked without the filter it was in, it would count other features and not say so.
    const unfiltered = session.saved.lost().find(({ layerId }) => panel.surface.data.some(({ query }) => query["layer"] === layerId && query["ignoreFilter"] !== true));
    if (unfiltered) throw new Error(`it was asked inside the filter on “${unfiltered.title}”, which could not be set again; remove that filter to open it without`);
    return await makeSurface(panel.surface, { key: panel.key, title: panel.title, ...(panel.icon ? { icon: panel.icon } : {}), ...(panel.from !== undefined ? { said: panel.from } : {}) }, {
      session, sendUi, answers, next: () => `kept-${++made}`, given: new Map(Object.entries(panel.inputs ?? {})),
      numbers: new Map(panel.surface.data.map(({ id }, index) => [id, panel.results[index]!])),
    });
  }

  async function open({ state, panels: list, closed, layout, hand, conversation: said, savedAt }: SavedWorkspaceOpening): Promise<void> {
    if (!transcript.getState().opening) transcript.setBusy(true);
    try {
      if (options.taken.failure !== undefined) throw options.taken.failure;
      session.saved.recall(state.places, said.results, savedAt);
      await session.saved.restore(state);
      const surfaces: string[] = [];
      const failed: ClosedPanel[] = [];
      for (const panel of list) {
        if (disposed) return;
        try {
          surfaces.push(await reopen(panel));
        } catch (error) {
          failed.push({ key: panel.key, title: panel.title, shows: [], from: panel.from ?? "", panel, failed: reasonOf(error) });
        }
      }
      if (disposed) return;
      const set = surfaces.flatMap((surfaceId) => panels.panelOf(surfaceId) ?? []);
      if (set.length > 0) workspace.open(set, layout ?? { map: true }, handOn(hand, set.map(({ key }) => key)));
      workspace.keepClosed([...failed, ...closed.map((panel): ClosedPanel => ({ key: panel.key, title: panel.title, shows: panel.results, from: panel.from ?? "", panel }))]);
      for (const panel of set) {
        panels.drawAgain(panel);
        panels.settle(panel);
      }
      for (const { kind, title, reason } of lost()) conversation.sayOnce(`The ${kind} ${kind === "panel" ? `“${title}”` : `on ${title}`} was not put back: ${reason}.`);
      for (const note of session.saved.notes()) conversation.sayOnce(`Not put back as saved: ${note}.`);
      last = compared();
      handLeft = workspace.hand();
      look = { view: session.port.viewpoint(), hand: handLeft };
    } catch (error) {
      failure = reasonOf(error);
      if (!disposed) transcript.append({ kind: "error", text: `The chat was not opened whole: ${failure}. What was saved is unchanged; open it again.` });
    } finally {
      settingOut = false;
      transcript.setBusy(false);
      changed();
    }
  }

  const unfollow = [
    workspace.subscribe(() => { followInputs(); changed(); }), transcript.subscribe(changed), panels.onAsking(changed), session.saved.onChange(changed),
    session.onSelectionChange(changed), session.port.onFilterChange(changed), session.port.onVisibilityChange(changed), session.onMarksChange(changed),
    session.port.onViewChange(onLeft), workspace.onLeft(() => { if (!settingOut) handLeft = workspace.hand(); onLeft(); }),
    // The page's own doing: what is compared moves with it, what is being written too.
    workspace.onFitted((was, now) => {
      const [before, after] = [JSON.stringify(was ?? null), JSON.stringify(now ?? null)];
      const fitted = (held: Compared): Compared => (held.layout === before ? { ...held, layout: after } : held);
      last = fitted(last);
      seen = fitted(seen);
      if (latest) gathered.set(latest, fitted(gathered.get(latest)!));
    }),
  ];
  followInputs();
  const ready = opening ? open(opening) : Promise.resolve();

  return {
    ready: () => ready,
    getStatus: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    onEdited(listener) {
      editedListeners.add(listener);
      return () => { editedListeners.delete(listener); };
    },
    content() {
      if (failure !== undefined) throw new Error(`the chat was not opened whole (${failure}); open it again`);
      const { panels: open, closed } = workspace.getState();
      const content = { ...held(), conversation: conversation.capture([...open, ...closed].flatMap(({ shows }) => shows)) };
      gathered.set(content, compared());
      latest = content;
      handLeft = content.hand;
      return content;
    },
    kept(given) {
      last = gathered.get(given)!;
      look = { view: given.state.view, hand: given.hand };
      changed();
    },
    onLeft(listener) {
      leftListeners.add(listener);
      return () => { leftListeners.delete(listener); };
    },
    left() {
      if (disposed || settingOut || failure !== undefined) return undefined;
      const now = { view: session.port.viewpoint(), hand: handLeft };
      return sameView(now.view, look.view) && JSON.stringify(now.hand) === JSON.stringify(look.hand) ? undefined : now;
    },
    keptLeft(kept) { look = kept; },
    draftApp(app, earlier) {
      const { panels: open, layout } = workspace.getState();
      const of = {
        session, app, ...(layout ? { layout } : {}),
        panels: open.map((panel): PanelToSave => {
          const held = shownBy(panel, answers.get(panel.from)!);
          return { key: panel.key, title: panel.title, ...(panel.icon ? { icon: panel.icon } : {}), surface: panel.surface, held, given: new Map(Object.entries(panels.inputsSet(panel))) };
        }),
      };
      return earlier?.resume(of) ? earlier : createAppDraft({ ...of, sendUi, by: options.drafting, ...(earlier ? { words: earlier.words() } : {}) });
    },
    firstAsked: () => transcript.getState().entries.find((entry) => entry.kind === "user")?.text,
    reopen,
    during,
    retry: ({ kind, id }) => (kind === "panel" ? options.show(id) : during(session.saved.retry(id))),
    remove({ kind, id }) {
      if (kind === "panel") workspace.forget(id);
      else session.saved.remove(id);
    },
    dispose() {
      disposed = true;
      listeners.clear();
      editedListeners.clear();
      leftListeners.clear();
      setIn.forEach((stop) => stop());
      unfollow.forEach((stop) => stop());
    },
  };
}
