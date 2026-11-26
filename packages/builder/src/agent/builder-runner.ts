/**
 * The builder's conversation, turn by turn, with no React in it.
 *
 * The same transcript as the app's chat (`createTranscript`), so the same
 * `ChatView` shows it. It opens with the Host's surface (`builder-opening.ts`).
 * Each answer that draws gets its own surface (`builder-<n>`): a question with
 * choices the model wrote, or a proposal's card. Each tool call is a step in
 * the transcript, as the app's are.
 *
 * A proposal's Apply runs here, without the model: the author has decided, and
 * the proposal is the Host's to write (`builder-proposal.ts`). Its button is
 * disabled while a turn runs and on a map it was not made for; the runner
 * keeps every card's button to that.
 *
 * Whatever moved the draft — a turn's tools, or an Apply — is drawn after it as
 * a change, with an Undo the runner also answers (`builder-changes.ts`).
 *
 * Widgets hold the layers of the map they were made on, by id: when the app
 * moves to another map, kept or rewritten, its widgets go, and its card says so.
 *
 * A map opened that the app was not written for is drawn as a card asking
 * whether to keep the app for it or rewrite it (`builder-map-change.ts`); the
 * runner remembers the layers of the map the app was written for while it is
 * open, to compare. A rewrite starts a new conversation: the one before is
 * kept to read (`earlier`) and not carried.
 */

import { askedText, createTranscript, turnHooks, type AnswerExample, type ChatEntry, type ChatSource, type TurnHooks } from "@agentic-workspace/chat/transcript.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { ActionPayload } from "@agentic-workspace/a2ui/surface.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import type { BuilderAgent, BuilderDraft, BuilderTurn } from "./builder-agent.js";
import type { AppIdea } from "./builder-ideas.js";
import { changeCard, changeState, createChanges, readParts, sameParts, UNDO_CHANGE_ACTION, type ChangeCard } from "./builder-changes.js";
import { createMapChanges, KEEP_FOR_MAP_ACTION, mapChangeCard, mapChangeState, mapDifferences, REWRITE_FOR_MAP_ACTION, REWRITE_REQUEST } from "./builder-map-change.js";
import { builderCatalog, EXPLORE_IDEAS_ACTION, EXPLORE_IDEAS_LABEL } from "./builder-opening.js";
import type { BuilderMapContext } from "./builder-prompt.js";
import { APPLY_PROPOSAL_ACTION, proposalState, type Proposals } from "./builder-proposal.js";

/** The renderer's runtime, as far as the runner needs it. */
export interface BuilderSurface {
  ingest(messages: readonly AgentToRendererMessage[]): void;
}

export interface BuilderRunnerOptions<S extends BuilderSurface> {
  /** Built once, the first time a turn has a connection. */
  /** It may load the model's code then. */
  createAgent(connection: ConnectionSettings, hooks: TurnHooks): BuilderAgent | Promise<BuilderAgent>;
  readConnection(): ConnectionSettings | null;
  onApplied?(): void;
  /** A fresh surface runtime for one answer. */
  createSurface(): S;
  /** The proposals the agent made, and the draft one is applied to. */
  readonly proposals: Proposals;
  readonly draft: BuilderDraft;
  /** What the Host's cards are compiled against; schemas alone by default. */
  readonly catalog?: ComposedCatalog<ComponentApi>;
  /** What the builder shows before anyone asks, as the first answer. */
  readonly opening?: {
    readonly id: string;
    readonly messages: readonly AgentToRendererMessage[];
    /** Its buttons the page answers, such as opening the map picker, by action name. */
    readonly actions?: Readonly<Record<string, () => void>>;
  };
}

export interface BuilderRunner<S extends BuilderSurface = BuilderSurface> extends ChatSource<S> {
  ask(text: string, example?: AnswerExample): Promise<void>;
  /** A button in the opening or an answer. */
  click(action: Pick<ActionPayload, "name" | "context" | "surfaceId">): Promise<void>;
  /** Messages for the opening's surface, such as a change to its data model. */
  updateOpening(messages: readonly AgentToRendererMessage[]): void;
  /** The open map or the definition changed outside a turn: a card's button may no longer hold, or the map is not the app's. */
  draftChanged(): void;
  /** Conversations before this one, oldest first, each ended by a rewrite; the same array until one ends. */
  earlier(): readonly (readonly ChatEntry<S>[])[];
}

export function createBuilderRunner<S extends BuilderSurface>(options: BuilderRunnerOptions<S>): BuilderRunner<S> {
  const transcript = createTranscript<S>();
  const { append } = transcript;
  let agent: { readonly model: string; readonly agent: BuilderAgent } | undefined;
  let opening: S | undefined;
  let openingEntry: ChatEntry<S> | undefined;
  let turns = 0;
  /** Answers' surfaces by id, so a click can change the one it came from. */
  const surfaces = new Map<string, S>();
  // Only the opening can offer ideas. A row is the author choosing that direction, on its map only.
  let offer: { surfaceId: string; mapId: string; ideas: readonly AppIdea[] } | undefined;
  const catalog = options.catalog ?? builderCatalog();
  const changes = createChanges();
  const mapChanges = createMapChanges();
  /** The map the app was written for, as it was when last open. */
  let known: BuilderMapContext | undefined;
  let earlier: readonly (readonly ChatEntry<S>[])[] = [];
  const { draft } = options;
  if (options.opening) {
    const view = opening = options.createSurface();
    view.ingest(options.opening.messages);
    // No text, so it is not a sentence the next turn carries.
    openingEntry = { kind: "assistant", text: "", surface: { id: options.opening.id, view } };
    append(openingEntry);
  }

  /** The app is written for another map now: its widgets were made on the one before. */
  function moveTo(itemId: string): void {
    if (draft.widgets().length > 0) draft.setWidgets([], undefined);
    draft.setWrittenFor(itemId);
  }

  /** The map open now, against the one the app was written for: remembered when they are one, a card when they are not. */
  function noticeMap(): void {
    const map = draft.map();
    const from = draft.writtenFor();
    if (!map || from === null || !draft.intent()) return;
    if (map.itemId === from) {
      known = map;
      return;
    }
    if (mapChanges.find(from, map.itemId)) return;
    const differences = known?.itemId === from ? mapDifferences(known.layers, map.layers) : null;
    const change = mapChanges.add(from, map.itemId);
    const { surfaceId } = change;
    const view = options.createSurface();
    view.ingest(mapChangeCard(catalog, change.id, differences, surfaceId, draft.widgets().length));
    surfaces.set(surfaceId, view);
    append({ kind: "assistant", text: "", surface: { id: surfaceId, view } });
    if (differences?.length === 0) {
      moveTo(map.itemId);
      change.kept = true;
      known = map;
    }
  }

  /** Every card's button, as the map, the draft and the turn now stand. */
  function refreshCards(): void {
    const idle = !transcript.getState().busy;
    if (idle) noticeMap();
    if (offer) surfaces.get(offer.surfaceId)?.ingest([{ version: "1.0", updateDataModel: {
      surfaceId: offer.surfaceId, path: "/available", value: idle && draft.map()?.itemId === offer.mapId,
    } }]);
    for (const state of options.proposals.states(draft.map()?.itemId, readParts(draft))) {
      surfaces.get(state.surfaceId)?.ingest(proposalState(state, idle));
    }
    for (const state of changes.states(readParts(draft))) {
      surfaces.get(state.surfaceId)?.ingest(changeState(state, idle));
    }
    for (const state of mapChanges.states(draft.map()?.itemId, draft.writtenFor())) {
      surfaces.get(state.surfaceId)?.ingest(mapChangeState(state, idle));
    }
  }

  /** A new conversation: the one before is kept to read, if anything was said in it, and never carried. */
  function startOver(): void {
    const entries = transcript.getState().entries;
    if (entries.some((entry) => entry.kind === "user")) earlier = [...earlier, entries];
    openingEntry = undefined;
    opening = undefined;
    offer = undefined;
    transcript.clear();
  }

  function setBusy(busy: boolean): void {
    transcript.setBusy(busy);
    refreshCards();
  }

  let changeCards = 0;
  /** The card for a change, or nothing when the draft did not move. */
  function changeSurface(change: ChangeCard, onUndo?: () => void): { id: string; view: S } | undefined {
    if (sameParts(change.before, change.after)) return undefined;
    changeCards += 1;
    const surfaceId = `builder-change-${changeCards}`;
    const id = changes.add(change.before, change.after, surfaceId, onUndo);
    const view = options.createSurface();
    view.ingest(changeCard(catalog, id, change, surfaceId));
    surfaces.set(surfaceId, view);
    return { id: surfaceId, view };
  }

  async function runTurn(text: string, context: Pick<BuilderTurn, "example" | "exploreIdeas"> = {}): Promise<void> {
    if (transcript.getState().busy) return;
    const connection = options.readConnection();
    const history = transcript.dialogue();
    // The opening is a way in: once the author says anything, it goes. The map is changed from the header after.
    if (openingEntry) {
      transcript.remove(openingEntry);
      openingEntry = undefined;
      opening = undefined;
    }
    append({ kind: "user", text });
    if (!connection) {
      append({ kind: "error", text: "There is no model connection. Sign in again." });
      return;
    }
    turns += 1;
    const surfaceId = `builder-${turns}`;
    setBusy(true);
    const before = readParts(draft);
    try {
      // The model chosen now; the conversation carries sentences, so a switch loses nothing.
      if (agent?.model !== connection.model) {
        agent = { model: connection.model, agent: await options.createAgent(connection, turnHooks(transcript)) };
      }
      const sourceMap = draft.map()?.itemId;
      const outcome = await agent.agent.generate({ userText: text, history, surfaceId, ...context });
      let surface: Extract<ChatEntry<S>, { kind: "assistant" }>["surface"];
      if (outcome.surface.length > 0) {
        const view = options.createSurface();
        view.ingest(outcome.surface);
        surfaces.set(surfaceId, view);
        if (outcome.ideas?.length && sourceMap) {
          offer = { surfaceId, mapId: sourceMap, ideas: outcome.ideas };
          const dialogueText = offer.ideas.map(({ title, description }, i) => `${i + 1}. ${title}: ${description}`).join("\n");
          surface = { id: surfaceId, view, dialogueText, foldable: false };
        } else surface = { id: surfaceId, view };
      }
      // A turn's writes are one change; its card goes with the turn's words when the turn drew nothing else.
      const changed = changeSurface({ label: "Changed", before, after: readParts(draft) });
      if (changed && !surface) {
        append({ kind: "assistant", text: outcome.text, surface: changed });
      } else {
        if (outcome.text || surface) append({ kind: "assistant", text: outcome.text, ...(surface ? { surface } : {}) });
        if (changed) append({ kind: "assistant", text: "", surface: changed });
      }
    } catch (error) {
      append({ kind: "error", text: `The turn failed: ${error instanceof Error ? error.message : String(error)}` });
    } finally {
      setBusy(false);
    }
  }

  return {
    getState: transcript.getState,
    subscribe: transcript.subscribe,
    ask: (text, example) => runTurn(text, { example }),
    updateOpening: (messages) => opening?.ingest(messages),
    draftChanged: refreshCards,
    earlier: () => earlier,
    async click({ name, context, surfaceId }) {
      if (!transcript.getState().entries.some(entry => entry.kind === "assistant" && entry.surface?.id === surfaceId)) return;
      if (name === EXPLORE_IDEAS_ACTION) {
        const map = draft.map();
        if (opening && map && context.mapId === map.itemId) {
          await runTurn(EXPLORE_IDEAS_LABEL, { exploreIdeas: true });
        }
        return;
      }
      const pageAction = options.opening?.actions?.[name];
      if (pageAction) {
        pageAction();
        return;
      }
      if (name === APPLY_PROPOSAL_ACTION) {
        if (transcript.getState().busy) return;
        const before = readParts(draft);
        const outcome = options.proposals.apply(context, draft);
        const { applied } = outcome;
        if (applied) options.onApplied?.();
        // What it wrote is on the proposal's card; this one says what it replaced.
        const changed = applied
          ? changeSurface({ label: outcome.text, before, after: readParts(draft), onlyReplaced: true }, () => options.proposals.reopen(applied.id))
          : undefined;
        append(changed ? { kind: "assistant", text: "", surface: changed } : { kind: outcome.ok ? "note" : "error", text: outcome.text });
        refreshCards();
        return;
      }
      if (name === UNDO_CHANGE_ACTION) {
        if (transcript.getState().busy) return;
        const outcome = changes.undo(context, draft);
        append({ kind: outcome.ok ? "note" : "error", text: outcome.text });
        refreshCards();
        return;
      }
      if (name === KEEP_FOR_MAP_ACTION) {
        if (transcript.getState().busy) return;
        const change = mapChanges.get(context);
        if (change && draft.map()?.itemId === change.to && draft.writtenFor() === change.from) {
          moveTo(change.to);
          change.kept = true;
        } else {
          append({ kind: "error", text: "That map is not open, or the app is no longer written for the map before it." });
        }
        refreshCards();
        return;
      }
      if (name === REWRITE_FOR_MAP_ACTION) {
        if (transcript.getState().busy) return;
        const change = mapChanges.get(context);
        if (!change || draft.map()?.itemId !== change.to) {
          append({ kind: "error", text: "That map is not open." });
          return;
        }
        // Written whole again, by a proposal the author applies: until then it is the other map's.
        if (draft.intent()) draft.setWrittenFor(change.from);
        startOver();
        await runTurn(REWRITE_REQUEST);
        return;
      }
      const asked = askedText(name, context);
      if (asked !== undefined) {
        if (offer && surfaceId === offer.surfaceId) {
          // A direction is the author's answer, on the map it was offered for; the dialogue already holds its description.
          if (offer.ideas.some(idea => idea.title === asked) && draft.map()?.itemId === offer.mapId) await runTurn(asked);
        } else await runTurn(asked);
        return;
      }
      append({ kind: "error", text: `A button named "${name}" was clicked, but nothing in the builder answers it.` });
    },
  };
}
