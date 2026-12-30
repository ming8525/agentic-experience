/**
 * The builder's conversation, turn by turn, with no React in it.
 *
 * The same transcript as the app's chat (`createTranscript`), so the same
 * `ChatView` shows it. It opens with the Host's surface (`builder-opening.ts`).
 * Each answer that draws gets its own surface (`builder-<n>`): a question with
 * choices the model wrote, or the ideas the Host drew. Each tool call is a step in
 * the transcript, as the app's are.
 *
 * Whatever a turn's tools wrote is drawn after it as one change, with an Undo
 * the runner answers without the model (`builder-changes.ts`); there is no step
 * between a write and the draft, and Save is the author's one confirmation. A
 * surface still flagged when its turn ended is the author's on that build card:
 * Try again asks the builder in the Host's words; Remove is a change of its own.
 * A surface held until its author says which reading its comparisons mean is
 * theirs on its build card too (`buildHeld`): what it compares writes it with no
 * model, another choice makes it again in the Host's words, and Remove leaves it
 * out. While one is held, Save waits (`held`). Each question is asked once a
 * conversation: no surface made after asks it again.
 *
 * The author's questions (`askAuthor`) are drawn as a card the runner keeps
 * (`builder-ask.ts`): one question asks at a click; with several, each choice
 * is kept here and Send answers sends them as one message, in the Host's
 * words; Other… is the page's, focusing the composer. A card takes answers
 * only until the next turn starts.
 *
 * A new app's plan is drawn as a card with a Build this button the runner
 * answers (`builder-plan.ts`): the click marks the latest plan built and starts
 * the turn that writes it. Each turn is told the latest plan, and whether it
 * was built; only the latest one builds. Until it builds, the author edits it on
 * its card with no model: each edit a new plan, the card's, checked as one
 * proposed.
 *
 * What the app's surfaces let its users do is the Host's reading (`coverageOf`), told to the builder once a kind a
 * conversation and kept here, not in its history: the kinds advised, and those it did without, with why, which every card
 * of a change to the surfaces shows (`coverageLines`), or a note when it said so without one.
 *
 * Surfaces hold the layers of the map they were made on, by id: when the app
 * moves to another map, kept or rewritten, its surfaces go, and its card says so.
 *
 * A map opened that the app was not written for is drawn as a card asking
 * whether to keep the app for it or rewrite it (`builder-map-change.ts`); the
 * runner remembers the layers of the map the app was written for while it is
 * open, to compare. A rewrite starts a new conversation: the one before is
 * kept to read (`earlier`) and not carried.
 */

import { coverageOf, type InteractionKind } from "@agentic-workspace/app-agent/surface-interactions.js";
import { askedText, createTranscript, turnHooks, type AnswerExample, type ChatEntry, type ChatSource, type TurnHooks } from "@agentic-workspace/chat/transcript.js";
import type { SurfaceStart } from "@agentic-workspace/app-agent/surface-kernel.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { ActionPayload } from "@agentic-workspace/a2ui/surface.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import type { BuilderAgent, BuilderDraft, BuilderTurn } from "./builder-agent.js";
import { heldWritten } from "./builder-surfaces.js";
import { readingOptions } from "@agentic-workspace/map/conditions.js";
import type { AnsweredReading } from "@agentic-workspace/map/results.js";
import { reportReadingQuestion } from "@agentic-workspace/core/model/surface-measures.js";
import { ideaShows, type AppIdea } from "./builder-ideas.js";
import {
  buildCard, buildFixes, buildHeld, buildRows, buildText, builtChange, builtNothing, changeCard, changeState, CHOOSE_HELD_ACTION, coverageLines, createChanges, heldAgainText, REMOVE_FLAGGED_ACTION,
  REMOVE_HELD_ACTION, sameParts, SHOW_SURFACE_ACTION, placeIn, TRY_AGAIN_ACTION, tryAgainText, UNDO_CHANGE_ACTION, type BuildRow, type ChangeCard, type FlaggedSurface, type HeldSurface,
} from "./builder-changes.js";
import type { SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import { surfacesKept } from "@agentic-workspace/definition/layout.js";
import { createMapChanges, KEEP_FOR_MAP_ACTION, mapChangeCard, mapChangeState, mapDifferences, REWRITE_FOR_MAP_ACTION, REWRITE_REQUEST } from "./builder-map-change.js";
import { builderCatalog, EXPLORE_IDEAS_ACTION, EXPLORE_IDEAS_LABEL } from "./builder-opening.js";
import { BUILD_PLAN_ACTION, BUILD_PLAN_LABEL, EDIT_PLAN_ACTION, NO_REVISION, planEdited, planState, planText, revisePlan, type Plan, type PlanEditing, type PlanRevision } from "./builder-plan.js";
import { allChosen, ANSWER_OTHER_ACTION, answersText, CHOOSE_ANSWER_ACTION, questionsState, questionsText, SEND_ANSWERS_ACTION, type AuthorQuestions } from "./builder-ask.js";
import type { BuilderMapContext } from "./builder-prompt.js";
import type { ValuesRead } from "@agentic-workspace/map/session.js";

/** The renderer's runtime, as far as the runner needs it. */
export interface BuilderSurface {
  ingest(messages: readonly AgentToRendererMessage[]): void;
}

export interface BuilderRunnerOptions<S extends BuilderSurface> {
  /** Built once, the first time a turn has a connection. */
  /** It may load the model's code then. */
  createAgent(connection: ConnectionSettings, hooks: TurnHooks): BuilderAgent | Promise<BuilderAgent>;
  readConnection(): ConnectionSettings | null;
  /** A fresh surface runtime for one answer. */
  createSurface(): S;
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
  /** Other… on a question card: the author answers in their own words, so the page focuses the composer. */
  onAnswerOther?(): void;
  /** A build card's row: the page shows that surface in the Design view. */
  onShowSurface?(key: string): void;
}

export interface BuilderRunner<S extends BuilderSurface = BuilderSurface> extends ChatSource<S> {
  /** What the author typed, with an answer they referenced from Live and what a surface made from it starts from. */
  ask(text: string, example?: AnswerExample, start?: SurfaceStart): Promise<void>;
  /** A button in the opening or an answer. */
  click(action: Pick<ActionPayload, "name" | "context" | "surfaceId">): Promise<void>;
  /** Messages for the opening's surface, such as a change to its data model. */
  updateOpening(messages: readonly AgentToRendererMessage[]): void;
  /** The open map or the definition changed outside a turn: a card's button may no longer hold, or the map is not the app's. */
  draftChanged(): void;
  /** Conversations before this one, oldest first, each ended by a rewrite; the same array until one ends. */
  earlier(): readonly (readonly ChatEntry<S>[])[];
  /** The titles of the surfaces held until their author chooses a reading: while there are any, Save waits. The same array until one changes. */
  held(): readonly string[];
}

export function createBuilderRunner<S extends BuilderSurface>(options: BuilderRunnerOptions<S>): BuilderRunner<S> {
  const transcript = createTranscript<S>();
  const { append } = transcript;
  let agent: { readonly connection: ConnectionSettings; readonly agent: BuilderAgent } | undefined;
  let opening: S | undefined;
  let openingEntry: ChatEntry<S> | undefined;
  let turns = 0;
  /** Answers' surfaces by id, so a click can change the one it came from. */
  const surfaces = new Map<string, S>();
  // Only the opening can offer ideas. A row is the author choosing that direction, on its map only.
  let offer: { surfaceId: string; mapId: string; ideas: readonly AppIdea[] } | undefined;
  // Plans drawn, by card, each as the author's edits left it; the latest is the one a turn is told of, and the only one
  // that builds.
  let plans: { plan: Plan; readonly surfaceId: string; editing: PlanEditing; edits: number }[] = [];
  let built: string | undefined;
  // Question cards drawn, with the choice taken for each question; a card takes answers until the next turn starts.
  let asking: { readonly asked: AuthorQuestions; readonly surfaceId: string; readonly chosen: (number | undefined)[]; open: boolean }[] = [];
  const askingOn = (surfaceId: string, id: unknown) => asking.find((card) => card.surfaceId === surfaceId && card.asked.id === id);
  const latestPlan = () => plans.at(-1);
  // The fields' values this conversation read, by map: a plan is made from them, and its basis names them.
  let reads = new Map<string, readonly ValuesRead[]>();
  const catalog = options.catalog ?? builderCatalog();
  const changes = createChanges();
  // Each build card's surfaces still flagged when its turn ended, as they were made: the author's to try again or remove.
  let fixing: { readonly surfaceId: string; readonly flagged: readonly (FlaggedSurface & { readonly made: SavedSurface })[] }[] = [];
  /** A card's flagged surfaces the app still holds as they were made. */
  const standing = (flagged: (typeof fixing)[number]["flagged"]) => flagged.filter(({ key, made }) => {
    const now = draft.get().surfaces.find((surface) => surface.key === key);
    return now !== undefined && JSON.stringify(now) === JSON.stringify(made);
  });
  // Each build card's surfaces held until their author chooses a reading, with the choices so far; and every card that held one.
  let holding: { readonly surfaceId: string; readonly held: HeldSurface; readonly chosen: (number | undefined)[] }[] = [];
  const heldCards = new Set<string>();
  let heldTitles: readonly string[] = [];
  const noteHeld = () => {
    const titles = holding.map(({ held }) => held.made.title);
    if (JSON.stringify(titles) !== JSON.stringify(heldTitles)) heldTitles = titles;
  };
  // The questions the author answered, with what they chose: asked once a conversation, none is asked again.
  let readings: AnsweredReading[] = [];
  // The kinds of use the builder was advised the app lacks, each once a conversation, and those it did without, with why.
  let advised = new Set<InteractionKind>();
  let declined = new Map<InteractionKind, string>();
  /** What the app's surfaces let its users do now, as a card says it. */
  const coverageNow = () => coverageLines(coverageOf(draft.get().surfaces), declined, draft.get().surfaces.length);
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

  /** The app is written for another map now: its surfaces were made on the one before. */
  function moveTo(itemId: string): void {
    draft.update({ writtenFor: itemId, ...(draft.get().surfaces.length > 0 ? { surfaces: [], layout: undefined } : {}) });
  }

  /** The map open now, against the one the app was written for: remembered when they are one, a card when they are not. */
  function noticeMap(): void {
    const map = draft.map();
    const { writtenFor: from, intent } = draft.get();
    if (!map || from === null || !intent) return;
    if (map.itemId === from) {
      known = map;
      return;
    }
    if (mapChanges.find(from, map.itemId)) return;
    const differences = known?.itemId === from ? mapDifferences(known.layers, map.layers) : null;
    const change = mapChanges.add(from, map.itemId);
    const { surfaceId } = change;
    const view = options.createSurface();
    view.ingest(mapChangeCard(catalog, change.id, differences, surfaceId, draft.get().surfaces.length));
    surfaces.set(surfaceId, view);
    append({ kind: "assistant", text: "", surface: { id: surfaceId, view } });
    if (differences?.length === 0) {
      moveTo(map.itemId);
      change.kept = true;
      known = map;
    }
  }

  /** Built, a plan builds again, and is edited again, only once the app it wrote is undone. */
  const planFresh = (plan: Plan) => built !== plan.id || (!draft.get().intent && draft.get().surfaces.length === 0);

  /** The author's edit on the latest plan's card, with no model: a new plan, or the card says why not. */
  function editPlan(card: (typeof plans)[number], context: Readonly<Record<string, unknown>>): void {
    const { edit, name } = context;
    const { proposed, revision } = card.editing;
    const named = typeof name === "string" && proposed.surfaces.some((surface) => surface.name === name) ? name : undefined;
    let next: PlanRevision | undefined;
    // The starters being rewritten stay open while a surface is left out or put back.
    const { problem: _, ...shown } = card.editing;
    let editing: PlanEditing = shown;
    if (edit === "starters") editing = { ...editing, starters: true };
    else if (edit === "cancel") editing = { ...editing, starters: undefined };
    else if (edit === "leave" && named && !revision.left.includes(named)) next = { ...revision, left: [...revision.left, named] };
    else if (edit === "putBack" && named) next = { ...revision, left: revision.left.filter((each) => each !== named) };
    else if (edit === "setStarters") {
      const starters = ["s0", "s1", "s2"].map((field) => context[field]).filter((text): text is string => typeof text === "string" && text.trim() !== "").map((text) => text.trim());
      next = { ...revision, starters };
    } else if (edit !== "cancel") return;
    let problem: string | undefined;
    if (next) {
      try {
        const plan = revisePlan(proposed, next, `${proposed.id}.${card.edits + 1}`);
        card.edits += 1;
        card.plan = plan;
        editing = { ...editing, revision: next, ...(edit === "setStarters" ? { starters: undefined } : {}) };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        problem = edit === "setStarters" ? `Those starters were not taken: ${next.starters?.length ? reason : "give one at least."}`
          : `That would leave a plan the app cannot open with, so it is unchanged: ${reason}`;
      }
    }
    card.editing = { ...editing, ...(problem ? { problem } : {}) };
    surfaces.get(card.surfaceId)?.ingest(planEdited(card.surfaceId, card.plan, card.editing, { starters: edit === "starters" }));
    refreshCards();
  }

  /** Every card's button, as the map, the draft and the turn now stand. */
  function refreshCards(): void {
    const idle = !transcript.getState().busy;
    if (idle) noticeMap();
    if (offer) surfaces.get(offer.surfaceId)?.ingest([{ version: "1.0", updateDataModel: {
      surfaceId: offer.surfaceId, path: "/available", value: idle && draft.map()?.itemId === offer.mapId,
    } }]);
    for (const { plan, surfaceId } of plans) {
      surfaces.get(surfaceId)?.ingest(planState(surfaceId, { fresh: planFresh(plan), latest: latestPlan()?.plan.id === plan.id, onMap: draft.map()?.itemId === plan.mapId, idle }));
    }
    for (const { asked, surfaceId, chosen, open } of asking) {
      surfaces.get(surfaceId)?.ingest(questionsState(surfaceId, asked, chosen, open && idle));
    }
    for (const state of changes.states(draft.get())) {
      surfaces.get(state.surfaceId)?.ingest(changeState(state, idle));
    }
    for (const { surfaceId, flagged } of fixing) surfaces.get(surfaceId)?.ingest(buildFixes(surfaceId, standing(flagged), idle));
    for (const surfaceId of heldCards) {
      const held = holding.filter((each) => each.surfaceId === surfaceId).map(({ held: one, chosen }) => ({ ...one, chosen }));
      surfaces.get(surfaceId)?.ingest(buildHeld(surfaceId, held, idle));
    }
    for (const state of mapChanges.states(draft.map()?.itemId, draft.get().writtenFor)) {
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
    plans = [];
    built = undefined;
    asking = [];
    fixing = [];
    holding = [];
    heldCards.clear();
    readings = [];
    reads = new Map();
    advised = new Set();
    declined = new Map();
    transcript.clear();
  }

  function setBusy(busy: boolean): void {
    transcript.setBusy(busy);
    refreshCards();
  }

  let changeCards = 0;
  /** The card for a change, or nothing when the draft did not move. */
  function changeSurface(change: ChangeCard): { id: string; view: S } | undefined {
    if (sameParts(change.before, change.after)) return undefined;
    changeCards += 1;
    const surfaceId = `builder-change-${changeCards}`;
    const id = changes.add(change.before, change.after, surfaceId);
    const view = options.createSurface();
    const touched = JSON.stringify(change.before.surfaces) !== JSON.stringify(change.after.surfaces);
    view.ingest(changeCard(catalog, id, change, surfaceId, touched ? coverageNow() : []));
    surfaces.set(surfaceId, view);
    return { id: surfaceId, view };
  }

  /**
   * The turn's build card, drawn when its first surface starts and kept current as each one's making ends; once the
   * turn ends, it is the turn's change.
   */
  function startBuild(): {
    readonly onBuild: (rows: readonly BuildRow[]) => void;
    readonly drawn: () => { readonly surfaceId: string; readonly view: S; readonly rows: readonly BuildRow[] } | undefined;
    /** The turn ended: each made row says where its surface sits now. */
    readonly settle: (place: (key: string) => string) => void;
  } {
    let drawn: { surfaceId: string; view: S } | undefined;
    let rows: readonly BuildRow[] = [];
    let placed: ((key: string) => string) | undefined;
    return {
      drawn: () => drawn && { ...drawn, rows },
      settle: (place) => { placed = place; },
      onBuild(next) {
        rows = next;
        if (drawn) {
          drawn.view.ingest(buildRows(drawn.surfaceId, rows));
          return;
        }
        changeCards += 1;
        const surfaceId = `builder-change-${changeCards}`;
        const view = options.createSurface();
        view.ingest(buildCard(catalog, rows, surfaceId));
        surfaces.set(surfaceId, view);
        drawn = { surfaceId, view };
        // The rows as they stand when the next turn reads them.
        append({ kind: "assistant", text: "", surface: { id: surfaceId, view, get dialogueText() { return buildText(rows, placed); } } });
      },
    };
  }

  async function runTurn(text: string, context: Pick<BuilderTurn, "example" | "start" | "exploreIdeas" | "typed" | "again"> = {}): Promise<void> {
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
    // Whatever the author says next answers, or puts aside, every question card.
    for (const card of asking) card.open = false;
    if (!connection) {
      append({ kind: "error", text: "There is no model connection. Sign in again." });
      return;
    }
    turns += 1;
    const surfaceId = `builder-${turns}`;
    setBusy(true);
    const before = draft.get();
    const build = startBuild();
    try {
      // The model chosen now; the conversation carries sentences, so a switch loses nothing.
      if (agent?.connection !== connection) {
        agent = { connection, agent: await options.createAgent(connection, turnHooks(transcript)) };
      }
      const sourceMap = draft.map()?.itemId;
      const latest = latestPlan();
      const plan = latest ? { plan: latest.plan, built: built === latest.plan.id } : undefined;
      const outcome = await agent.agent.generate({
        userText: text, history, surfaceId, onBuild: build.onBuild, interactions: { advised, declined }, ...(readings.length > 0 ? { readings } : {}), ...context, ...(plan ? { plan } : {}), ...(sourceMap && reads.has(sourceMap) ? { reads: reads.get(sourceMap) } : {}),
      });
      if (outcome.reads && sourceMap) reads.set(sourceMap, [...(reads.get(sourceMap) ?? []), ...outcome.reads]);
      advised = new Set([...advised, ...(outcome.advised ?? [])]);
      declined = new Map([...declined, ...(outcome.declined ?? [])]);
      // One the app now offers was not done without after all.
      const offered = coverageOf(draft.get().surfaces);
      for (const kind of declined.keys()) if (offered[kind].length > 0) declined.delete(kind);
      let surface: Extract<ChatEntry<S>, { kind: "assistant" }>["surface"];
      if (outcome.surface.length > 0) {
        const view = options.createSurface();
        view.ingest(outcome.surface);
        surfaces.set(surfaceId, view);
        if (outcome.ideas?.length && sourceMap) {
          offer = { surfaceId, mapId: sourceMap, ideas: outcome.ideas };
          const dialogueText = offer.ideas.map((idea, i) => `${i + 1}. ${idea.title}: ${idea.description} ${ideaShows(idea)}`).join("\n");
          surface = { id: surfaceId, view, dialogueText, foldable: false };
        } else if (outcome.questions) {
          asking = [...asking, { asked: outcome.questions, surfaceId, chosen: outcome.questions.questions.map(() => undefined), open: true }];
          surface = { id: surfaceId, view, dialogueText: questionsText(outcome.questions), foldable: false };
        } else if (outcome.plan) {
          const card = { plan: outcome.plan, surfaceId, editing: { proposed: outcome.plan, revision: NO_REVISION }, edits: 0 };
          plans = [...plans, card];
          // The plan as the author's edits leave it.
          surface = { id: surfaceId, view, get dialogueText() { return planText(card.plan, false); }, foldable: false };
        } else surface = { id: surfaceId, view };
      }
      // A turn's writes are one change: on its build card, when it made surfaces; otherwise its own card, which goes with
      // the turn's words when the turn drew nothing else.
      const card = build.drawn();
      if (card) {
        const after = draft.get();
        if (sameParts(before, after)) card.view.ingest(builtNothing(card.surfaceId));
        else card.view.ingest(builtChange(card.surfaceId, changes.add(before, after, card.surfaceId), { label: "Changed", before, after }, card.rows, coverageNow()));
        // Where each sits as the turn left it; one later moved is the next change's to say.
        const settled = { surfaces: after.surfaces, layout: after.layout };
        build.settle((key) => placeIn(settled, key));
        const flagged = card.rows.flatMap((row) => {
          const made = row.state === "flagged" ? after.surfaces.find((surface) => surface.key === row.key) : undefined;
          return made && row.state === "flagged" ? [{ key: row.key, title: made.title, flags: row.flags, made }] : [];
        });
        // A surface this turn made again is no earlier card's to fix, however it came out.
        const remade = new Set(card.rows.flatMap((row) => ("key" in row ? [row.key] : [])));
        fixing = fixing.map((each) => ({ ...each, flagged: each.flagged.filter(({ key }) => !remade.has(key)) }));
        if (flagged.length > 0) fixing = [...fixing, { surfaceId: card.surfaceId, flagged }];
        // Held until the author chooses: an earlier card's held one made again this turn is this card's, or written.
        holding = holding.filter(({ held }) => !remade.has(held.made.key));
        if (outcome.held) {
          holding = [...holding, ...outcome.held.map((held) => ({ surfaceId: card.surfaceId, held, chosen: held.questions.map(() => undefined) }))];
          heldCards.add(card.surfaceId);
          for (const held of outcome.held) reportReadingQuestion({ conversation: "builder", on: held.made.key, options: held.questions.flatMap((question) => readingOptions(question).map(({ text }) => text)) });
        }
        if (outcome.text || surface) append({ kind: "assistant", text: outcome.text, ...(surface ? { surface } : {}) });
        return;
      }
      const changed = changeSurface({ label: "Changed", before, after: draft.get() });
      // Done without a kind of use with no change to show it on: the Host says so in a note.
      if (outcome.declined && !changed) append({ kind: "note", text: coverageNow().map(({ text }) => text).join("\n") });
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
    ask: (text, example, start) => runTurn(text, { example, ...(example && start ? { start } : {}), typed: true }),
    updateOpening: (messages) => opening?.ingest(messages),
    draftChanged: refreshCards,
    earlier: () => earlier,
    held: () => {
      noteHeld();
      return heldTitles;
    },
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
      if (name === EDIT_PLAN_ACTION) {
        // Only the latest plan, while it would build and the builder is not at work.
        const latest = latestPlan();
        if (transcript.getState().busy || !latest || surfaceId !== latest.surfaceId || context["id"] !== latest.plan.id || !planFresh(latest.plan)) return;
        editPlan(latest, context);
        return;
      }
      if (name === BUILD_PLAN_ACTION) {
        // Only the latest plan builds, on the map it was made for, and only the author's click builds it.
        const latest = latestPlan();
        if (transcript.getState().busy || !latest || context["id"] !== latest.plan.id || surfaceId !== latest.surfaceId) return;
        if (draft.map()?.itemId !== latest.plan.mapId) {
          append({ kind: "error", text: "That plan's map is not open." });
          return;
        }
        built = latest.plan.id;
        await runTurn(BUILD_PLAN_LABEL);
        return;
      }
      if (name === CHOOSE_ANSWER_ACTION || name === SEND_ANSWERS_ACTION || name === ANSWER_OTHER_ACTION) {
        const card = askingOn(surfaceId, context["id"]);
        if (!card?.open || transcript.getState().busy) return;
        if (name === ANSWER_OTHER_ACTION) options.onAnswerOther?.();
        else if (name === CHOOSE_ANSWER_ACTION) {
          const q = context["q"], c = context["c"];
          if (typeof q !== "number" || typeof c !== "number" || !card.asked.questions[q]?.choices[c]) return;
          card.chosen[q] = c;
          refreshCards();
        } else if (allChosen(card.asked, card.chosen)) await runTurn(answersText(card.asked, card.chosen as number[]));
        return;
      }
      if (name === SHOW_SURFACE_ACTION) {
        if (typeof context["key"] === "string" && context["key"] && draft.get().surfaces.some((surface) => surface.key === context["key"])) options.onShowSurface?.(context["key"]);
        return;
      }
      if (name === TRY_AGAIN_ACTION || name === REMOVE_FLAGGED_ACTION) {
        // Only a surface the app still holds as its turn left it, flagged, and only between turns.
        const fix = standing(fixing.find((card) => card.surfaceId === surfaceId)?.flagged ?? []).find(({ key }) => key === context["key"]);
        if (!fix || transcript.getState().busy) return;
        if (name === TRY_AGAIN_ACTION) {
          await runTurn(tryAgainText(fix));
          return;
        }
        const before = draft.get();
        draft.update(surfacesKept(before, (key) => key !== fix.key));
        const changed = changeSurface({ label: `Removed “${fix.title}”`, before, after: draft.get() });
        if (changed) append({ kind: "assistant", text: "", surface: changed });
        refreshCards();
        return;
      }
      if (name === CHOOSE_HELD_ACTION || name === REMOVE_HELD_ACTION) {
        // Only a surface this card holds, and only between turns.
        const entry = holding.find((each) => each.surfaceId === surfaceId && each.held.made.key === context["key"]);
        if (!entry || transcript.getState().busy) return;
        const { held } = entry;
        if (name === REMOVE_HELD_ACTION) {
          holding = holding.filter((each) => each !== entry);
          append({ kind: "note", text: `“${held.made.title}” was not written: the app does not have it.` });
          refreshCards();
          return;
        }
        const q = context["q"], c = context["c"];
        if (typeof q !== "number" || typeof c !== "number" || !held.questions[q] || !readingOptions(held.questions[q])[c]) return;
        entry.chosen[q] = c;
        if (entry.chosen.some((each) => each === undefined)) {
          refreshCards();
          return;
        }
        const answers = held.questions.map((question, index) => ({ question, reply: readingOptions(question)[entry.chosen[index]!]!.text }));
        readings = [...readings, ...answers];
        holding = holding.filter((each) => each !== entry);
        reportReadingQuestion({ conversation: "builder", on: held.made.key, options: held.questions.flatMap((question) => readingOptions(question).map(({ text }) => text)), chosen: answers.map(({ reply }) => reply).join("; ") });
        // What it compares, each question's first option: written as it was made, a change of its own with no model.
        if (entry.chosen.every((each) => each === 0)) {
          const before = draft.get();
          if (!held.replaces && before.surfaces.some((surface) => surface.key === held.made.key)) {
            append({ kind: "error", text: `“${held.made.title}” was not written: the app has another surface on its key "${held.made.key}" now. Ask the builder to make it again.` });
          } else {
            draft.update(heldWritten(before, held));
            const changed = changeSurface({ label: `Wrote “${held.made.title}”`, before, after: draft.get() });
            if (changed) append({ kind: "assistant", text: "", surface: changed });
          }
          refreshCards();
          return;
        }
        refreshCards();
        await runTurn(heldAgainText(held, answers.map(({ reply }) => reply).join("; ")), { again: { key: held.made.key, title: held.made.title, readings: answers } });
        return;
      }
      if (name === UNDO_CHANGE_ACTION) {
        if (transcript.getState().busy) return;
        const outcome = changes.undo(context, draft);
        // Its surfaces held go with it.
        if (outcome.ok) holding = holding.filter((each) => each.surfaceId !== surfaceId);
        append({ kind: outcome.ok ? "note" : "error", text: outcome.text });
        refreshCards();
        return;
      }
      if (name === KEEP_FOR_MAP_ACTION) {
        if (transcript.getState().busy) return;
        const change = mapChanges.get(context);
        if (change && draft.map()?.itemId === change.to && draft.get().writtenFor === change.from) {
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
        // Written whole again by the builder: until then it is the other map's.
        if (draft.get().intent) draft.update({ writtenFor: change.from });
        startOver();
        await runTurn(REWRITE_REQUEST);
        return;
      }
      const asked = askedText(name, context);
      if (asked !== undefined) {
        const card = asking.find((each) => each.surfaceId === surfaceId);
        if (card) {
          // A choice of a card's one question, while it takes answers.
          if (card.open && card.asked.questions[0]?.choices.some((choice) => choice.title === asked)) await runTurn(asked);
        } else if (offer && surfaceId === offer.surfaceId) {
          // A direction is the author's answer, on the map it was offered for; the dialogue already holds its description.
          if (offer.ideas.some(idea => idea.title === asked) && draft.map()?.itemId === offer.mapId) await runTurn(asked);
        } else await runTurn(asked);
        return;
      }
      append({ kind: "error", text: `A button named "${name}" was clicked, but nothing in the builder answers it.` });
    },
  };
}
