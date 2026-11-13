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
 */

import { askedText, createTranscript, turnHooks, type ChatEntry, type ChatSource, type TurnHooks } from "@agentic-workspace/chat/transcript.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import type { BuilderAgent, BuilderDraft } from "./builder-agent.js";
import { changeCard, changeState, createChanges, readParts, sameParts, UNDO_CHANGE_ACTION, type ChangeCard } from "./builder-changes.js";
import { builderCatalog } from "./builder-opening.js";
import { APPLY_PROPOSAL_ACTION, proposalState, type Proposals } from "./builder-proposal.js";

/** The renderer's runtime, as far as the runner needs it. */
export interface BuilderSurface {
  ingest(messages: readonly AgentToRendererMessage[]): void;
}

export interface BuilderRunnerOptions<S extends BuilderSurface> {
  /** Built once, the first time a turn has a connection. */
  createAgent(connection: ConnectionSettings, hooks: TurnHooks): BuilderAgent;
  readConnection(): ConnectionSettings | null;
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
  /** A button in the opening or an answer. */
  click(name: string, context: Record<string, unknown>): Promise<void>;
  /** Messages for the opening's surface, such as a change to its data model. */
  updateOpening(messages: readonly AgentToRendererMessage[]): void;
  /** The open map or the definition changed outside a turn: a card's button may no longer hold. */
  draftChanged(): void;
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
  const catalog = options.catalog ?? builderCatalog();
  const changes = createChanges();
  const { draft } = options;
  if (options.opening) {
    const view = opening = options.createSurface();
    view.ingest(options.opening.messages);
    // No text, so it is not a sentence the next turn carries.
    openingEntry = { kind: "assistant", text: "", surface: { id: options.opening.id, view } };
    append(openingEntry);
  }

  /** Every card's button, as the map, the draft and the turn now stand. */
  function refreshCards(): void {
    const idle = !transcript.getState().busy;
    for (const state of options.proposals.states(draft.map()?.itemId)) {
      surfaces.get(state.surfaceId)?.ingest(proposalState(state, idle));
    }
    for (const state of changes.states(readParts(draft))) {
      surfaces.get(state.surfaceId)?.ingest(changeState(state, idle));
    }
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

  async function ask(text: string): Promise<void> {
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
        agent = { model: connection.model, agent: options.createAgent(connection, turnHooks(transcript)) };
      }
      const outcome = await agent.agent.generate({ userText: text, history, surfaceId });
      let surface: { id: string; view: S } | undefined;
      if (outcome.surface.length > 0) {
        const view = options.createSurface();
        view.ingest(outcome.surface);
        surfaces.set(surfaceId, view);
        surface = { id: surfaceId, view };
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
    ask,
    updateOpening: (messages) => opening?.ingest(messages),
    draftChanged: refreshCards,
    async click(name, context) {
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
      const asked = askedText(name, context);
      if (asked !== undefined) {
        await ask(asked);
        return;
      }
      append({ kind: "error", text: `A button named "${name}" was clicked, but nothing in the builder answers it.` });
    },
  };
}
