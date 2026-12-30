/**
 * A conversation's workspace as it is saved and opened again (`definition/workspace-record.ts`), with no model.
 *
 * Kept: the map's state (`MapSession.saved`), each open panel by the surface it draws and what its queries were last
 * asked with, the workspace's layout, and how its user's hand left the panels. A panel its user closed is not. Nothing is saved by itself: the page asks for
 * what the workspace holds now (`content`), and says when it was kept (`kept`).
 *
 * Opened: the map first, then each panel made again from its queries with what its user had set, through the same checks
 * as any surface (`saved-surfaces.ts`), then the layout. One that cannot be, or whose filter could not be put
 * back, which would show other features than it did, stays in its slot saying why: kept as it was when saved again,
 * until it is opened, replaced or its user removes it. So does a filter (`map/src/session/saved.ts`).
 *
 * Where the opening itself fails part way, what was not reached is in no slot: what the workspace then holds is not what
 * was saved, so nothing of it is kept (`content` throws why), and the record stays as it was, to be opened again.
 *
 * What is unsaved is told by comparing what the workspace holds with what was last kept: moving the view alone changes
 * nothing, nor does folding a dock or showing another tab, which are kept with it, nor does the page fitting the layout to the room it has.
 */

import type { SendUi } from "@agentic-workspace/a2ui/express.js";
import type { Transcript } from "@agentic-workspace/chat/transcript.js";
import type { WorkspaceContent, WorkspaceHand, WorkspacePanel } from "@agentic-workspace/definition/workspace-record.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import type { ClosedPanel, Workspace } from "../ui/workspace.js";
import { makeSurface } from "./saved-surfaces.js";
import { createAppDraft, type AppDraft, type DraftingWith, type PanelToSave } from "./app-draft.js";
import { showsOf, type ConversationSurface, type SurfacePanels, type SurfaceRenderer } from "./surface-panels.js";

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
  readonly lost: readonly LostItem[];
  /** No panel is open. */
  readonly empty?: true;
  /** Why the workspace was not opened whole: it cannot be saved over what it was opened from, only opened again. */
  readonly failed?: string;
}

export interface SavedWorkspace {
  getStatus(): WorkspaceStatus;
  subscribe(listener: () => void): () => void;
  /** What the workspace holds now, to be kept. Throws where it was not opened whole (`WorkspaceStatus.failed`). */
  content(): WorkspaceContent;
  /** `content` was kept: what the workspace holds is unsaved only where it is not that. */
  kept(content: WorkspaceContent): void;
  /** The titles of panels holding something their user set or drew and has not asked with, which is not kept. */
  unsent(): string[];
  /** Tries something lost once more. */
  retry(item: LostItem): Promise<void>;
  /** Lets go of something lost: it is kept no more, and a panel asked inside a filter may then be opened without it. */
  remove(item: LostItem): void;
  /** An app begun of the panels open now, for its author to look over (`app-draft.ts`): nothing of the workspace changes. */
  draftApp(app: Parameters<typeof createAppDraft>[0]["app"]): AppDraft;
}

export interface KeptWorkspace extends SavedWorkspace {
  /** Settles once the workspace opened is set out; at once for a new one. */
  ready(): Promise<void>;
  /** A panel that could not be opened, made again as an answer: its surface id. Throws why it cannot be. */
  reopen(panel: WorkspacePanel): Promise<string>;
  /** Counts something asked with no model as under way until it settles. */
  during<T>(running: Promise<T>): Promise<T>;
  dispose(): void;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What is told unsaved: all of it but the view and how the hand left the panels; the layout apart, as the page may fit it. */
function comparable({ state: { view: _, ...state }, panels, layout }: WorkspaceContent): { readonly held: string; readonly layout: string } {
  return { held: JSON.stringify([state, panels]), layout: JSON.stringify(layout ?? null) };
}

/** How the hand left the panels that opened: a dock is known by its panels, so one is without those that did not. */
function handOn({ put, focused, docks, shown, launcher }: WorkspaceHand, open: readonly string[]): WorkspaceHand {
  const kept = (keys: readonly string[]) => keys.filter((key) => open.includes(key));
  return {
    put: kept(put), shown: kept(shown), docks: docks.map(({ panels, folded }) => ({ panels: kept(panels), folded })),
    ...(focused !== undefined && open.includes(focused) ? { focused } : {}), ...(launcher !== undefined && open.includes(launcher) ? { launcher } : {}),
  };
}

export function createSavedWorkspace<S extends SurfaceRenderer>(options: {
  readonly session: MapSession;
  readonly workspace: Workspace<S>;
  readonly panels: SurfacePanels<S>;
  readonly answers: Map<string, ConversationSurface>;
  readonly transcript: Pick<Transcript<S>, "append" | "getState" | "setBusy" | "subscribe">;
  readonly sendUi: SendUi;
  /** What an app of its panels is drafted with. */
  readonly drafting: DraftingWith;
  /** The workspace to open; a new one without it. */
  readonly opening?: WorkspaceContent;
  /** Opens or shows the panel on a key, as the chat's note of it does. */
  show(key: string): Promise<void>;
}): KeptWorkspace {
  const { session, workspace, panels, answers, transcript, sendUi, opening } = options;
  let disposed = false;
  let made = 0;
  let asking = 0;
  /** Why the opening failed part way. */
  let failure: string | undefined;

  function held(): WorkspaceContent {
    const { panels: open, closed, layout } = workspace.getState();
    const kept: WorkspacePanel[] = [
      ...open.map((panel): WorkspacePanel => {
        const inputs = panels.inputsSet(panel);
        return {
          key: panel.key, title: panel.title, ...(panel.icon ? { icon: panel.icon } : {}), surface: panel.surface, ...(Object.keys(inputs).length > 0 ? { inputs } : {}),
        };
      }),
      ...closed.flatMap(({ failed }) => (failed ? [failed.panel] : [])),
    ];
    return structuredClone({ state: session.saved.capture(), panels: kept, ...(layout ? { layout } : {}), hand: workspace.hand() });
  }

  function lost(): LostItem[] {
    return [
      ...session.saved.lost().map(({ layerId, title, words, reason }): LostItem => ({ kind: "filter", id: layerId, title: `“${title}”: ${words}`, reason })),
      ...workspace.getState().closed.flatMap(({ key, title, failed }): LostItem[] => (failed ? [{ kind: "panel", id: key, title, reason: failed.reason }] : [])),
    ];
  }

  let last = comparable(held());
  const listeners = new Set<() => void>();
  const read = (): WorkspaceStatus => {
    const busy = transcript.getState().busy || panels.asking() || asking > 0;
    if (failure !== undefined) return { busy, unsaved: false, lost: [], failed: failure };
    const now = comparable(held());
    return { busy, unsaved: now.held !== last.held || now.layout !== last.layout, lost: lost(), ...(workspace.getState().panels.length === 0 ? { empty: true as const } : {}) };
  };
  let status = read();
  function changed(): void {
    if (disposed) return;
    const next = read();
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    for (const listener of listeners) listener();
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
    return await makeSurface(panel.surface, { key: panel.key, title: panel.title, ...(panel.icon ? { icon: panel.icon } : {}) }, {
      session, sendUi, answers, next: () => `kept-${++made}`, given: new Map(Object.entries(panel.inputs ?? {})),
    });
  }

  async function open({ state, panels: list, layout, hand }: WorkspaceContent): Promise<void> {
    transcript.setBusy(true);
    try {
      await session.saved.restore(state);
      const surfaces: string[] = [];
      const failed: ClosedPanel[] = [];
      for (const panel of list) {
        if (disposed) return;
        try {
          surfaces.push(await reopen(panel));
        } catch (error) {
          failed.push({ key: panel.key, title: panel.title, shows: [], from: "", failed: { panel, reason: reasonOf(error) } });
        }
      }
      if (disposed) return;
      const set = surfaces.flatMap((surfaceId) => panels.panelOf(surfaceId) ?? []);
      if (set.length > 0) workspace.open(set, layout ?? { map: true }, handOn(hand, set.map(({ key }) => key)));
      workspace.lost(failed);
      for (const panel of set) {
        panels.drawAgain(panel);
        panels.settle(panel);
      }
      const say = (text: string) => transcript.append({ kind: "note", text });
      for (const { kind, title, reason } of lost()) say(`The ${kind} ${kind === "panel" ? `“${title}”` : `on ${title}`} was not put back: ${reason}.`);
      for (const note of session.saved.notes()) say(`Not put back as saved: ${note}.`);
      last = comparable(held());
    } catch (error) {
      failure = reasonOf(error);
      if (!disposed) transcript.append({ kind: "error", text: `The workspace was not opened whole: ${failure}. What was saved is unchanged; open it again.` });
    } finally {
      transcript.setBusy(false);
      changed();
    }
  }

  const unfollow = [
    workspace.subscribe(changed), transcript.subscribe(changed), panels.onAsking(changed), session.saved.onChange(changed),
    session.onSelectionChange(changed), session.port.onFilterChange(changed), session.port.onVisibilityChange(changed), session.onMarksChange(changed),
    workspace.onFitted((was, now) => { if (JSON.stringify(was ?? null) === last.layout) last = { ...last, layout: JSON.stringify(now ?? null) }; }),
  ];
  const ready = opening ? open(opening) : Promise.resolve();

  return {
    ready: () => ready,
    getStatus: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    content() {
      if (failure !== undefined) throw new Error(`the workspace was not opened whole (${failure}); open it again`);
      return held();
    },
    kept(given) {
      last = comparable(given);
      changed();
    },
    draftApp(app) {
      const { panels: open, layout } = workspace.getState();
      return createAppDraft({
        session, sendUi, app, by: options.drafting, ...(layout ? { layout } : {}),
        panels: open.map((panel): PanelToSave => {
          const answer = answers.get(panel.from)!;
          // What each of its data shows now, asked again since it was answered or not.
          const at = showsOf(answer);
          const held = new Map([...answer.held].map(([id, result]) => [id, panel.shows[at.indexOf(result)] ?? result]));
          return { key: panel.key, title: panel.title, ...(panel.icon ? { icon: panel.icon } : {}), surface: panel.surface, held, given: new Map(Object.entries(panels.inputsSet(panel))) };
        }),
      });
    },
    unsent: () => workspace.getState().panels.filter((panel) => panels.hasUnsent(panel)).map(({ title }) => title),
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
      unfollow.forEach((stop) => stop());
    },
  };
}
