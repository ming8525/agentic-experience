/**
 * What a turn reads of the app and its conversation, once, as it starts: the app's saved surfaces, the session, the
 * chat's answers and the workspace. A snapshot, not a store: nothing writes it, and the next turn reads it anew.
 *
 * From it, each key as the turn is told it (`turnSurfaces`). A key is a slot: open or closed, it shows what was last
 * placed on it, and placing on it replaces that, so no earlier instance is kept or told. A saved surface is the app's
 * definition, always told and opened by its key.
 */

import type { SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import type { TurnSlot, TurnSurface } from "@agentic-workspace/app-agent/app-prompt.js";
import { capturePanel } from "@agentic-workspace/app-agent/surface-kernel.js";
import { watchingOf, type ClosedPanel, type Panel, type WorkspaceState } from "../ui/workspace.js";
import type { SurfaceFailure } from "./saved-surfaces.js";
import { showsOf, type ConversationSurface } from "./surface-panels.js";

export interface AppState {
  /** The app's saved surfaces, in its order. */
  readonly saved: readonly SavedSurface[];
  /** Those the app opened with that did not open, and why. */
  readonly failed: readonly SurfaceFailure[];
  /** The map session the conversation asks, holding its results. */
  readonly session: MapSession;
  readonly chat: {
    /** What each answer's surface was given, by its surface id. */
    readonly answers: ReadonlyMap<string, ConversationSurface>;
    /** The answers the chat shows, by surface id, in order. */
    readonly shown: readonly string[];
  };
  /** The workspace, where there is one; a page always has one, a headless conversation none. */
  readonly workspace?: WorkspaceState<unknown>;
}

/** Each key as a turn is told it: the open panels, then the closed ones, latest first, then the app's saved surfaces no slot holds. */
export function turnSurfaces(state: AppState): TurnSurface[] {
  const { panels = [], closed = [] } = state.workspace ?? {};
  const inChat = new Set(state.chat.shown.flatMap((id) => state.chat.answers.get(id)?.saved ?? []));
  const entry = (key: string, slot?: TurnSlot): TurnSurface => {
    const saved = state.saved.find((each) => each.key === key);
    const failed = saved && state.failed.find((each) => each.key === key)?.reason;
    return {
      key, ...(slot ? { slot } : {}), ...(saved ? { saved } : {}), ...(failed !== undefined ? { failed } : {}),
      ...(saved && inChat.has(key) ? { inChat: true as const } : {}),
    };
  };
  const slotted = new Set([...panels, ...closed].map(({ key }) => key));
  return [
    ...panels.map((panel) => entry(panel.key, openSlot(panel, state))),
    ...closed.map((panel) => entry(panel.key, closedSlot(panel, state))),
    ...state.saved.filter(({ key }) => !slotted.has(key)).map(({ key }) => entry(key)),
  ];
}

/** An open panel: what it shows and watches, and its surface as the session holds it now, what a change starts from. */
function openSlot(panel: Panel<unknown>, { session, chat }: AppState): TurnSlot {
  const watching = watchingOf(panel, (result) => session.results.get(result)?.layerId);
  const answer = chat.answers.get(panel.from);
  const made = answer && capturePanel(answer, showsOf(answer), panel.shows, session);
  return {
    open: true, title: panel.title, drawsSaved: panel.saved !== undefined, shows: panel.shows,
    ...(watching ? { watch: watching } : {}), ...(made && !("problems" in made) ? { made } : {}),
  };
}

/**
 * A closed panel: what it showed, and, of the conversation's own, its surface as the session holds it now, what opening
 * it again makes anew. One that drew a saved surface opens again from the app's definition.
 */
function closedSlot(panel: ClosedPanel, { session, chat }: AppState): TurnSlot {
  const { failed, panel: kept } = panel;
  if (failed !== undefined) return { open: false, title: panel.title, drawsSaved: false, shows: [], failed };
  if (kept) {
    return {
      open: false, title: panel.title, drawsSaved: false, shows: panel.shows,
      made: { surface: kept.surface, held: new Map(kept.surface.data.map(({ id }, index) => [id, kept.results[index]!])) },
    };
  }
  const answer = panel.saved === undefined ? chat.answers.get(panel.from) : undefined;
  const made = answer && capturePanel(answer, showsOf(answer), panel.shows, session);
  return {
    open: false, title: panel.title, drawsSaved: panel.saved !== undefined, shows: panel.shows,
    ...(made && !("problems" in made) ? { made } : {}),
  };
}
