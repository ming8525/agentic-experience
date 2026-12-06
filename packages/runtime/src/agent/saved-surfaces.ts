/**
 * The app's saved surfaces in one conversation (`app-agent/surface-kernel.ts`),
 * with no model.
 *
 * The ones its layout names are made again from their data as the
 * conversation starts, set out together as the layout says, and then the
 * conversation's like any other panel. The others are on demand: a turn opens
 * one by key when it answers what the user asks (`send_ui`'s `saved`), and so
 * does one the user closed and asks for again. Each is opened by the kernel
 * (`openSurface`). An answer set out on a saved surface's key is that panel's
 * latest, as on any other key.
 */

import type { SendUi } from "@agentic-workspace/a2ui/express.js";
import type { ChatEntry, Transcript } from "@agentic-workspace/chat/transcript.js";
import type { LayoutNode, SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys } from "@agentic-workspace/definition/layout.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { withResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { captureSurface, openSurface } from "@agentic-workspace/app-agent/surface-kernel.js";
import type { Workspace } from "../ui/workspace.js";
import type { ConversationSurface, SurfacePanels, SurfaceRenderer } from "./surface-panels.js";

/** An app's saved surfaces, where the ones it opens with go, and what they are compiled and checked by. */
export interface AppSurfaces {
  readonly surfaces: readonly SavedSurface[];
  readonly layout?: LayoutNode;
  /** What they are compiled and checked by, as a turn's are. */
  readonly sendUi: SendUi;
}

/** A surface that did not open, and why. */
export interface SurfaceFailure {
  readonly key: string;
  readonly title: string;
  readonly reason: string;
}

/**
 * Each surface made again as an answer, with no model, under the surface id `next` gives, in order: through the
 * session's and `send_ui`'s checks, as a turn's are. Why not, for each that no longer holds.
 */
export async function makeSurfaces(list: readonly SavedSurface[], options: {
  readonly session: MapSession; readonly sendUi: SendUi; readonly answers: Map<string, ConversationSurface>; next(): string;
}): Promise<{ readonly made: string[]; readonly failed: SurfaceFailure[] }> {
  const { session, sendUi, answers } = options;
  const made: string[] = [];
  const failed: SurfaceFailure[] = [];
  for (const surface of list) {
    const surfaceId = options.next();
    try {
      const surfaceMade = await openSurface(surface, { session, sendUi, surfaceId });
      const results = surfaceMade.shows.flatMap((id) => session.results.get(id) ?? []);
      // The live surface it draws, as the session holds the results it was just made with.
      const held = captureSurface(surfaceMade, session, { mode: "live", ...(surface.watch ? { watch: surface.watch } : {}) });
      if ("problems" in held) throw new Error(held.problems.join("; "));
      const messages = withResults(surfaceMade.messages, results, session.layersData());
      answers.set(surfaceId, {
        ...held, messages, title: surface.title, key: surface.key, saved: surface.key, ...(surface.icon ? { icon: surface.icon } : {}),
      });
      made.push(surfaceId);
    } catch (error) {
      failed.push({ key: surface.key, title: surface.title, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { made, failed };
}

export interface SavedSurfaces {
  /** Settles once the surfaces the conversation opened with are set out. */
  ready(): Promise<void>;
  /** The app's surfaces as they are now. */
  list(): readonly SavedSurface[];
  savedOf(key: string): SavedSurface | undefined;
  /**
   * What a turn is told of each surface, by key: how it stands in this conversation. Open as a panel, closed by the user,
   * shown in the chat (an answer it opened, not in a panel), did not open with the app, or not opened. Without `placing`,
   * as when the page has no room for the workspace, its panels are not told.
   */
  notes(placing: boolean): Record<string, string>;
}

export function createSavedSurfaces<S extends SurfaceRenderer>(options: {
  readonly session: MapSession;
  readonly workspace: Workspace<S> | undefined;
  canPlace(): boolean;
  readonly answers: Map<string, ConversationSurface>;
  readonly panels: SurfacePanels<S>;
  readonly transcript: Pick<Transcript<S>, "append" | "getState" | "setBusy">;
  createSurface(): S;
  readonly saved?: AppSurfaces;
}): SavedSurfaces {
  const { session, workspace, canPlace, answers, panels, transcript } = options;
  const { saved } = options;
  const savedOf = (key: string) => saved?.surfaces.find((surface) => surface.key === key);
  /** Surfaces of the layout that did not open, as each turn is told. */
  let failed: readonly SurfaceFailure[] = [];
  const note = (entry: ChatEntry<S> & { readonly kind: "note" }) => transcript.append(entry);

  let opened = 0;
  const makeEach = (list: readonly SavedSurface[], sendUi: SendUi) => makeSurfaces(list, { session, sendUi, answers, next: () => `surface-${++opened}` });

  const said = (list: readonly SurfaceFailure[]) => list.forEach(({ title, reason }) => note({ kind: "note", text: `The surface "${title}" did not open: ${reason}` }));

  async function whileBusy<T>(run: () => Promise<T>): Promise<T> {
    transcript.setBusy(true);
    try {
      return await run();
    } finally {
      transcript.setBusy(false);
    }
  }

  /** Without room for a workspace, a surface is an answer in the chat. */
  function inChat(surfaceId: string): void {
    const view = options.createSurface();
    view.ingest(answers.get(surfaceId)!.messages);
    transcript.append({ kind: "assistant", text: "", surface: { id: surfaceId, view } });
  }

  /** Answers made for a layout, set out together as it says. */
  function setOutAll(made: readonly string[], layout: LayoutNode): void {
    const set = made.flatMap((surfaceId) => panels.panelOf(surfaceId) ?? []);
    workspace!.open(set, layout);
    set.forEach(panels.settle);
  }

  /** The surfaces the app opens with, made again before anyone asks and set out together as its layout says. */
  async function openLayout({ surfaces: list, layout, sendUi }: AppSurfaces): Promise<void> {
    await whileBusy(async () => {
      const outcome = await makeEach(layoutKeys(layout).flatMap((key) => list.find((each) => each.key === key) ?? []), sendUi);
      failed = outcome.failed;
      if (workspace && layout && canPlace()) setOutAll(outcome.made, layout);
      else outcome.made.forEach(inChat);
      said(outcome.failed);
    });
  }

  /** What a turn waits for: the surfaces the conversation opened with. */
  const started = options.saved && layoutKeys(options.saved.layout).length > 0 ? openLayout(options.saved) : Promise.resolve();

  return {
    ready: () => started,
    list: () => saved?.surfaces ?? [],
    savedOf,
    notes: (placing) => {
      const { panels = [], closed = [] } = (placing && workspace?.getState()) || {};
      const inChat = transcript.getState().entries.flatMap((entry) => (entry.kind === "assistant" && entry.surface ? answers.get(entry.surface.id)?.saved ?? [] : []));
      return Object.fromEntries((saved?.surfaces ?? []).map(({ key }) => {
        const failure = failed.find((each) => each.key === key);
        return [key, panels.some((panel) => panel.saved === key) ? "open as a panel"
          : closed.some((panel) => panel.saved === key) ? "closed by the user"
            : inChat.includes(key) ? "shown in the chat"
              : failure ? `it did not open with the app: ${failure.reason}`
                : "not opened"];
      }));
    },
  };
}
