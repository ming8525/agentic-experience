/**
 * One turn of the builder's conversation: the model reads the map and the
 * definition so far, and writes the definition with its tools.
 *
 * The harness is the app's (LangChain's agent loop, the ArcGIS transport), not
 * a hand-written loop. Two tools would
 * fit in twenty lines of loop, but the transport's quirks — no reasoning
 * replayed between rounds, the tool-call shapes it accepts — are handled and
 * tested once, there, and the builder is meant to grow into the same kind of
 * agent the app has.
 *
 * The tools are where the rules are kept: the limits are the ones a saved
 * definition is checked against (`checkIntent`, `checkTitle`, `checkCatalogs`, `checkStarters`), so nothing the
 * conversation writes can fail at save; with no map open there is nothing
 * to write an intent about, so every write refuses; and an app is first
 * written whole (`writeApp`), so the tools that write one part refuse until
 * the draft has an intent written for the open map — none yet, or one for the
 * map it was on before. Whole, it comes with the surfaces the app opens with:
 * its parts are written first, so the Design view shows it at once, and its surfaces
 * are made as `draftSurface` makes them, each written as it lands. Every write
 * is a change with an Undo (`builder-changes.ts`); Save is the author's one
 * confirmation.
 *
 * Surfaces are made by the app's own assistant, not by this one: `draftSurface`
 * runs the surface agent, once per surface asked and all at once, (`app-agent/surface-agent.ts`) on a session
 * of the open map that leaves it still, given the definition and a brief the
 * Host builds: the builder's instructions, the author's own words this turn, a
 * planned surface's plan entry, the values read of the fields it rests on, and
 * an answer the author referenced from Live as the surface kernel makes it
 * again (`surfaceStart`); never this conversation's transcript. What it accepts is held to what
 * a surface must be — nothing true only today — and is written to the draft at
 * once, like any part, with an Undo; the Design view then opens it as the app will.
 * A new one opens with the app where the builder asked (`at`), or where a new
 * panel goes; `arrangeSurfaces` moves, resizes, takes out of the opening layout
 * or puts back the app's surfaces, held to the layout Save checks (`checkLayout`)
 * and written with the turn's change, like the author's own hand in Design.
 * Surfaces all written end the turn with the app's assistant's sentences: the
 * change's card shows what was written, so the builder has nothing to add. One
 * still flagged once made, after the app's assistant's advice, gives the builder
 * one more round, once a turn, told its measure and what was tried (`stillFlagged`);
 * what is still flagged when the turn ends is the author's, on the build card. So does
 * a kind of use the app's surfaces do not offer, as the Host reads them (`coverageOf`):
 * finding, narrowing, inspecting, orienting, each told once a conversation, kept by the
 * runner and not in the builder's history (`coverageAdvice`). It may ask the author,
 * recommending a surface, or say why the app does without one (`declineInteractions`),
 * which the author's card shows; a surface the author did not ask for is refused until
 * they answer (`unaskedSurfaces`). Advice, never a refusal of what was written.
 *
 * A turn ends in words, in a card the Host draws (the author's questions,
 * `askAuthor`, or a plan), or in the app written whole with every surface made,
 * which its sentence came with (`endWhen`). The model writes no surface here.
 *
 * Its tools are `builder-tools.ts`'s, the surfaces they make `builder-surfaces.ts`'s, the app written whole
 * `builder-write.ts`'s; what they share over a turn is `builder-context.ts`'s.
 */

import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { ArcadeEngine } from "@agentic-workspace/a2ui/arcade.js";
import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { lastText, type TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import { Attempts, createTurnAgent, modelFor, turnModel } from "@agentic-workspace/core/model/turn-agent.js";
import type { InteractionKind } from "@agentic-workspace/app-agent/surface-interactions.js";
import { createMapSession, type MapSession, type ValuesRead } from "@agentic-workspace/map/session.js";
import { builderCatalog } from "./builder-opening.js";
import type { AuthorQuestions } from "./builder-ask.js";
import { ideaChoices, offerAppIdeas, OFFER_IDEAS, type AppIdea } from "./builder-ideas.js";
import type { Plan } from "./builder-plan.js";
import {
  buildBuilderSystemPrompt, buildBuilderTurnMessage, mapSchema, WRITE_APP_TOOL, type BuilderMapContext, type BuilderTurnContext,
} from "./builder-prompt.js";
import type { BuildRow, ChangeTarget, HeldSurface } from "./builder-changes.js";
import type { AnsweredReading } from "@agentic-workspace/map/results.js";
import { NO_MAP, type BuilderContext, type Submission } from "./builder-context.js";
import { createSurfaceDrafting } from "./builder-surfaces.js";
import { createBuilderTools } from "./builder-tools.js";
import { createWriteWhole } from "./builder-write.js";

/** The definition being built, as the tools see it. */
export interface BuilderDraft extends ChangeTarget {
  map(): BuilderMapContext | null;
}

export interface BuilderAgentOptions {
  readonly draft: BuilderDraft;
  /** What the builder's surfaces draw with; schemas alone by default. */
  readonly catalog?: ComposedCatalog<ComponentApi>;
  /** What the app's `arcade` values run on as its surface agent makes a surface: the SDK's, in the page; without one they are refused. */
  readonly arcade?: ArcadeEngine;
  readonly connection?: ConnectionSettings;
  /** The fixed ideas button has no author-written text from which to infer a language. */
  readonly ideasLanguage?: string;
  /** Overrides the transport. Tests pass a scripted model. */
  readonly model?: BaseChatModel;
  onCalled?(name: string, summary: string): void;
  /** Each model call and tool call as it starts. */
  onActivity?(activity: TurnActivity): void;
}

export interface BuilderTurnOutcome {
  readonly text: string;
  /** A surface to draw — the author's questions, a plan, or the ideas — or empty when the turn answered in words. */
  readonly surface: readonly AgentToRendererMessage[];
  readonly called: readonly string[];
  readonly ideas?: readonly AppIdea[];
  /** A new app's plan, drawn as the turn's surface. */
  readonly plan?: Plan;
  /** The author's questions, drawn as the turn's surface. */
  readonly questions?: AuthorQuestions;
  /** The fields' values the turn read on the open map, in order. */
  readonly reads?: readonly ValuesRead[];
  /** The kinds of use the turn advised the builder of, and those it did without, with why: the conversation's to keep. */
  readonly advised?: readonly InteractionKind[];
  readonly declined?: ReadonlyMap<InteractionKind, string>;
  /** Surfaces made and held out of the app until the author says which reading their comparisons mean. */
  readonly held?: readonly HeldSurface[];
}

/** One turn as the builder's runner gives it: what the author said, and the surface a drawn answer goes on. */
export type BuilderTurn = Omit<BuilderTurnContext, "map" | "title" | "intent" | "guidance" | "elsewhere" | "catalogs" | "starters" | "surfaces" | "layout"> & {
  readonly surfaceId: string;
  readonly exploreIdeas?: boolean;
  /** Every surface the turn makes, as its making stands, each time one starts or ends: the Host's build card. */
  onBuild?(rows: readonly BuildRow[]): void;
  /** The conversation's advice so far on what the app lets its users do; none when absent. */
  readonly interactions?: InteractionAdvice;
  /** The questions the author answered in this conversation: asked once, none is asked again of a surface made. */
  readonly readings?: readonly AnsweredReading[];
  /** A held surface made again with the author's choice of reading: its key, and what it was asked and answered. */
  readonly again?: { readonly key: string; readonly title: string; readonly readings: readonly AnsweredReading[] };
};

/** What the Host keeps of a builder conversation's advice on what the app lets its users do: the kinds told, and those the builder did without, with why. */
export interface InteractionAdvice {
  readonly advised: ReadonlySet<InteractionKind>;
  readonly declined: ReadonlyMap<InteractionKind, string>;
}

export interface BuilderAgent {
  readonly systemPrompt: string;
  generate(turn: BuilderTurn, signal?: AbortSignal): Promise<BuilderTurnOutcome>;
}

const NO_DRAFT = `The app has no intent yet, so it is written whole first: call ${WRITE_APP_TOOL} with its parts and the surfaces it opens with.`;

/** The Host's last line when a turn ends with surfaces held until their author chooses a reading. */
export const heldWaits = (titles: readonly string[]) => `Save waits until you choose, on the build card, what ${titles.map((title) => `“${title}”`).join(", ")} ${titles.length === 1 ? "compares" : "compare"}.`;

/** The Host's last line when a turn ends with the intent or starters still held back. */
export const SAVE_WAITS = "Save waits until the app's intent and starters are given again.";

const OTHER_MAP = `The app was written for another web map. The author may keep it for this one, with the card the map change drew; otherwise it is written whole again: call ${WRITE_APP_TOOL} with its parts and the surfaces it opens with, keeping what still fits.`;

export function createBuilderAgent(options: BuilderAgentOptions): BuilderAgent {
  const { draft } = options;
  const catalog = options.catalog ?? builderCatalog();
  const systemPrompt = buildBuilderSystemPrompt();
  const model = modelFor(options.model, options.connection, "a builder agent");

  /** What the author's activity line shows of a tool's reply: its first line. */
  function report(name: string, text: string): void {
    options.onCalled?.(name, text.split("\n")[0] ?? "");
  }

  /** Why a tool that writes one part cannot yet, or undefined: there is an app, written for the map open. */
  /** The app has been written: it has an intent, or surfaces whose intent and starters were held back (`writeWhole`). */
  const written = () => !!draft.get().intent || draft.get().surfaces.length > 0;

  function notYet(name: string): string | undefined {
    const map = draft.map();
    if (!map) return `${name} was refused: ${NO_MAP}`;
    const { writtenFor } = draft.get();
    if (!written()) return `${name} was refused: ${NO_DRAFT}`;
    if (writtenFor !== map.itemId) return `${name} was refused: ${OTHER_MAP}`;
    return undefined;
  }

  /** The app's surfaces, as a refusal names them. */
  const surfaceKeys = () => draft.get().surfaces.map((surface) => `"${surface.key}" (${surface.title})`).join(", ") || "none";

  const context: BuilderContext = { draft, options, catalog, report, written, notYet, surfaceKeys };
  const { draftSurfaces } = createSurfaceDrafting(context);
  const writeWhole = createWriteWhole(context, draftSurfaces);
  const turnTools = createBuilderTools(context, { draftSurfaces, writeWhole });

  /** The turn's agent over its tools: done once a card is drawn or the turn's writes end it. */
  function buildAgent(turn: BuilderTurn, submission: Submission, reads: MapSession | undefined) {
    return createTurnAgent({
      model, systemPrompt, tools: turnTools(turn, submission, reads), usage: { conversation: "builder", agent: "builder" },
      done: () => submission.surface !== null || submission.ended,
      onActivity: (activity) => options.onActivity?.(activity),
    });
  }

  return {
    systemPrompt,
    async generate(turn, signal) {
      const map = draft.map();
      if (turn.exploreIdeas) {
        if (!map) throw new Error("Choose a web map to explore app ideas.");
        options.onActivity?.({ kind: "model" });
        const { ideas, question } = await offerAppIdeas(turnModel(model, { conversation: "builder", agent: "ideas" }), map, options.ideasLanguage, signal);
        const surface = ideas.length ? ideaChoices(catalog, ideas, turn.surfaceId) : [];
        options.onCalled?.(OFFER_IDEAS, ideas.length ? `Offered ${ideas.length} app direction(s).` : "Asked for more context.");
        return { text: question, surface, ideas, called: [OFFER_IDEAS] };
      }
      const submission: Submission = {
        surface: null, attempts: new Attempts({ conversation: "builder", agent: "builder" }), called: [], drafted: [], dropped: [], held: new Set(), ended: false, rows: [], reads: [],
        answered: [...(turn.readings ?? []), ...turn.start?.readings ?? []].map(({ question }) => question), heldSurfaces: [], ...(turn.again ? { again: turn.again } : {}),
        reviewed: false, interactions: turn.interactions ?? { advised: new Set(), declined: new Map() }, advised: [], declined: new Map(),
        ...(turn.onBuild ? { onBuild: turn.onBuild } : {}), ...(turn.plan?.built ? { built: turn.plan.plan } : {}),
        ...(turn.typed && turn.userText.trim() ? { authorSaid: turn.userText.trim() } : {}),
        ...(turn.example && turn.start ? { referenced: { question: turn.example.question, start: turn.start } } : {}),
      };
      const { writtenFor, ...parts } = draft.get();
      const message = buildBuilderTurnMessage({
        ...turn, map, ...parts, elsewhere: map !== null && parts.intent !== "" && writtenFor !== map.itemId,
      });
      const reads = map?.port ? createMapSession(map.port, { describeFirst: mapSchema(map.layers).describeFirst, still: true }) : undefined;
      let result;
      try {
        result = await buildAgent(turn, submission, reads).invoke({ messages: [new HumanMessage(message)] }, signal ? { signal } : undefined);
      } finally {
        reads?.dispose();
      }
      // A surface, or the app written whole, came with its sentence; surfaces drafted alone, with the app's assistant's.
      // Done without a kind of use, the card says why; a round answered in words is the builder's.
      const said = submission.said !== undefined ? submission.said
        : submission.ended && submission.wroteSaid !== undefined ? submission.wroteSaid
        : submission.ended && submission.drafted.length > 0 ? submission.drafted.filter(Boolean).join(" ")
        : submission.declined.size > 0 ? "" : lastText(result.messages as BaseMessage[]).trim();
      // A plan's surface not made is told to the author by the Host, whatever the builder says of it.
      const text = [
        said, ...submission.dropped.map(({ name, problem }) => `“${name}” was not made: ${problem}`),
        // Held this turn, or still without the intent a surface not made took away (only that leaves surfaces without one).
        ...(submission.held.size > 0 || (!draft.get().intent && draft.get().surfaces.length > 0) ? [SAVE_WAITS] : []),
        ...(submission.heldSurfaces.length > 0 ? [heldWaits(submission.heldSurfaces.map(({ made }) => made.title))] : []),
      ].filter(Boolean).join("\n\n");
      if (!text && !submission.surface && submission.called.length === 0) throw new Error("The turn ended with neither an answer nor a change.");
      return {
        text, surface: submission.surface ?? [], called: submission.called,
        ...(submission.plan ? { plan: submission.plan } : {}), ...(submission.questions ? { questions: submission.questions } : {}), ...(submission.reads.length > 0 ? { reads: submission.reads } : {}),
        ...(submission.advised.length > 0 ? { advised: submission.advised } : {}), ...(submission.declined.size > 0 ? { declined: submission.declined } : {}),
        ...(submission.heldSurfaces.length > 0 ? { held: submission.heldSurfaces } : {}),
      };
    },
  };
}
