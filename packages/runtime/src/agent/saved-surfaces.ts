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
 *
 * A panel the user closed opens again here too, with no model (`reopen`):
 * from the app's definition when it drew a saved surface, else from the
 * surface of the answer it showed, its data asked again on the map as it is.
 */

import type { SendUi } from "@agentic-workspace/a2ui/express.js";
import type { ChatEntry, Transcript } from "@agentic-workspace/chat/transcript.js";
import type { LayoutNode, SavedSurface, Surface } from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys } from "@agentic-workspace/definition/layout.js";
import type { MapSession, UserInputs } from "@agentic-workspace/map/session.js";
import { withResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { capturePanel, captureSurface, openSurface } from "@agentic-workspace/app-agent/surface-kernel.js";
import type { ClosedPanel, Workspace } from "../ui/workspace.js";
import { panelFailed } from "./failure-words.js";
import { showsOf, type ConversationSurface, type SurfacePanels, type SurfaceRenderer } from "./surface-panels.js";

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

export interface MakeOptions {
  readonly session: MapSession; readonly sendUi: SendUi; readonly answers: Map<string, ConversationSurface>; next(): string;
  /** What its user had set for its inputs, for a panel of a saved workspace. */
  readonly given?: UserInputs;
  /** The id each of its data's results had, which it takes again (`OpenOptions.numbers`). */
  readonly numbers?: ReadonlyMap<string, string>;
}

/**
 * A surface made again as an answer under `as`, with no model, under the surface id `next` gives: through the session's
 * and `send_ui`'s checks, as a turn's are. Throws why, when it no longer holds.
 */
export async function makeSurface(
  surface: Surface, as: Pick<ConversationSurface, "key" | "title" | "saved" | "icon" | "said">, { session, sendUi, answers, next, given, numbers }: MakeOptions,
): Promise<string> {
  const surfaceId = next();
  const surfaceMade = await openSurface(surface, { session, sendUi, surfaceId, ...(given ? { given } : {}), ...(numbers ? { numbers } : {}) });
  const results = surfaceMade.shows.flatMap((id) => session.results.get(id) ?? []);
  // The live surface it draws, as the session holds the results it was just made with.
  const held = captureSurface(surfaceMade, session, { mode: "live", ...(surface.watch ? { watch: surface.watch } : {}) });
  if ("problems" in held) throw new Error(held.problems.join("; "));
  answers.set(surfaceId, { ...held, messages: withResults(surfaceMade.messages, results, session.layersData()), ...as });
  return surfaceId;
}

/** What an answer made from saved surface `surface` is called and drawn as. */
const savedAs = (surface: SavedSurface): Pick<ConversationSurface, "key" | "title" | "saved" | "icon"> => ({
  key: surface.key, title: surface.title, saved: surface.key, ...(surface.icon ? { icon: surface.icon } : {}),
});

/**
 * Each surface made again as an answer, with no model, under the surface id `next` gives, in order: through the
 * session's and `send_ui`'s checks, as a turn's are. Why not, for each that no longer holds.
 */
export async function makeSurfaces(list: readonly SavedSurface[], options: MakeOptions): Promise<{ readonly made: string[]; readonly failed: SurfaceFailure[] }> {
  const made: string[] = [];
  const failed: SurfaceFailure[] = [];
  for (const surface of list) {
    try {
      made.push(await makeSurface(surface, savedAs(surface), options));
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
  /** Settles once they are: whether there were any and none opened. */
  noneOpened(): Promise<boolean>;
  /** The surfaces the app opened with that did not open, and why. */
  failed(): readonly SurfaceFailure[];
  /**
   * A panel the user closed, made again as an answer with no model, to set out on its key: the answer's surface id. Throws
   * why it cannot be.
   */
  reopen(closed: ClosedPanel): Promise<string>;
}

export function createSavedSurfaces<S extends SurfaceRenderer>(options: {
  readonly session: MapSession;
  readonly workspace: Workspace<S> | undefined;
  readonly answers: Map<string, ConversationSurface>;
  readonly panels: SurfacePanels<S>;
  readonly transcript: Pick<Transcript<S>, "append" | "getState" | "setBusy">;
  createSurface(): S;
  readonly saved?: AppSurfaces;
}): SavedSurfaces {
  const { session, workspace, answers, panels, transcript } = options;
  const { saved } = options;
  const savedOf = (key: string) => saved?.surfaces.find((surface) => surface.key === key);
  /** Surfaces of the layout that did not open, as each turn is told. */
  let failed: readonly SurfaceFailure[] = [];
  /** Whether any did. */
  let anyOpened = false;
  const note = (entry: ChatEntry<S> & { readonly kind: "note" }) => transcript.append(entry);

  let opened = 0;
  const makeEach = (list: readonly SavedSurface[], sendUi: SendUi) => makeSurfaces(list, { session, sendUi, answers, next: () => `surface-${++opened}` });

  const said = (list: readonly SurfaceFailure[]) => list.forEach(({ title, reason }) => note({ kind: "note", text: `The surface "${title}" did not open: ${reason}`, failed: panelFailed(title, reason) }));

  async function whileBusy<T>(run: () => Promise<T>): Promise<T> {
    transcript.setBusy(true);
    try {
      return await run();
    } finally {
      transcript.setBusy(false);
    }
  }

  /** Without a workspace, as headless, a surface is an answer in the chat. */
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
      anyOpened = outcome.made.length > 0;
      if (workspace && layout) setOutAll(outcome.made, layout);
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
    noneOpened: async () => { await started; return failed.length > 0 && !anyOpened; },
    failed: () => failed,
    async reopen(closed) {
      if (!saved) throw new Error("this conversation has nothing to check a surface with");
      const make = { session, sendUi: saved.sendUi, answers, next: () => `surface-${++opened}` };
      // One that drew a saved surface is the app's, made from its definition.
      if (closed.saved !== undefined) {
        const surface = savedOf(closed.saved);
        if (!surface) throw new Error("the app no longer has its saved surface");
        return await makeSurface(surface, savedAs(surface), make);
      }
      const answer = answers.get(closed.from);
      const held = answer && capturePanel(answer, showsOf(answer), closed.shows, session);
      if (!held || "problems" in held) throw new Error(held && "problems" in held ? held.problems.join("; ") : "what it showed is no longer held");
      return await makeSurface(held.surface, { key: closed.key, title: closed.title, ...(answer.icon ? { icon: answer.icon } : {}), said: answer.said ?? closed.from }, make);
    },
  };
}
