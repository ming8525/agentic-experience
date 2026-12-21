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
 */

import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";

import type { ArcadeEngine } from "@agentic-workspace/a2ui/arcade.js";
import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { sentenceOf, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ANY_ARGUMENTS, ContractTool, lastText, type TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import { reportRefusal } from "@agentic-workspace/core/model/refusals.js";
import { reportSurfaceTrial, type SurfaceFlag, type SurfaceMeasure } from "@agentic-workspace/core/model/surface-measures.js";
import { Attempts, createTurnAgent, modelFor, turnModel } from "@agentic-workspace/core/model/turn-agent.js";
import { answerCatalog, catalogsDrawn, drawsTable } from "@agentic-workspace/app-agent/answer-catalog.js";
import { createSurfaceAgent, measureLines } from "@agentic-workspace/app-agent/surface-agent.js";
import { trySurface } from "@agentic-workspace/app-agent/surface-trial.js";
import { coverageOf, INTERACTION_KINDS, INTERACTION_WORDS, missingKinds, type Coverage, type InteractionKind } from "@agentic-workspace/app-agent/surface-interactions.js";
import { proseOf, sharedWords, withProse } from "@agentic-workspace/app-agent/surface-kernel.js";
import type { SurfaceBrief } from "@agentic-workspace/app-agent/surface-prompt.js";
import {
  APP_CATALOGS, EDGE_SIDES, MAP_CORNERS, checkCatalogs, checkGuidance, checkIntent, checkLayout, checkStarters, checkTitle,
  MAX_INTENT_CHARACTERS, MAX_STARTER_CHARACTERS, MAX_STARTERS, MIN_STARTERS, MAX_TITLE_CHARACTERS, MAX_OPEN_SURFACES, MAX_SURFACES, tooManyOpen, type AppCatalogName, type LayoutNode, type SavedSurface,
} from "@agentic-workspace/definition/app-definition.js";
import type { MapPort } from "@agentic-workspace/map/port.js";
import {
  checkPanelAt, checkPanelSize, describeLayout, gridKeys as gridKeysOf, layoutKeys, usableAt, MAX_SHARE, MIN_SHARE, movedPanel, resizedPanel, surfaceAdded, surfacePutBack, surfaceReplaced, surfacesKept,
  NEW_PANE, sharedPaneAt, withoutPanel, type PanelAt, type SurfacesAndLayout,
} from "@agentic-workspace/definition/layout.js";
import { createSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession, type MapSession, type ValuesRead } from "@agentic-workspace/map/session.js";
import { builderCatalog } from "./builder-opening.js";
import { ASK_AUTHOR_SCHEMA, ASK_AUTHOR_TOOL, checkQuestions, questionsCard, type AuthorQuestions } from "./builder-ask.js";
import { ideaChoices, offerAppIdeas, OFFER_IDEAS, type AppIdea } from "./builder-ideas.js";
import { BUILD_PLAN_LABEL, checkAgainstPlan, checkPlan, MAX_PLAN_INTENT, MAX_PLAN_SHOWS, MAX_SURFACE_BASIS, MAX_SURFACE_NAME, planCard, PROPOSE_PLAN_TOOL, type Plan } from "./builder-plan.js";
import {
  ARRANGE_SURFACES_TOOL, buildBuilderSystemPrompt, buildBuilderTurnMessage, DECLINE_INTERACTIONS_TOOL, DRAFT_SURFACE_TOOL, mapSchema, REMOVE_SURFACE_TOOL, VALUES_TOOL, WRITE_APP_TOOL,
  type BuilderMapContext, type BuilderTurnContext,
} from "./builder-prompt.js";
import type { BuildRow, ChangeTarget, DraftParts, HeldSurface } from "./builder-changes.js";
import { questionWords } from "@agentic-workspace/map/conditions.js";
import type { AnsweredReading, ReadingQuestion } from "@agentic-workspace/map/results.js";


/** Each part of an app as the tools that write it take it. */
const PART_SCHEMAS = {
  title: { type: "string", maxLength: MAX_TITLE_CHARACTERS },
  intent: { type: "string", maxLength: MAX_INTENT_CHARACTERS },
  guidance: { type: "string", maxLength: MAX_INTENT_CHARACTERS },
  catalogs: { type: "array", items: { type: "string", enum: [...APP_CATALOGS] } },
  starters: { type: "array", minItems: MIN_STARTERS, maxItems: MAX_STARTERS, items: { type: "string", maxLength: MAX_STARTER_CHARACTERS } },
} as const;
type Part = keyof typeof PART_SCHEMAS;


/** A surface as the builder asks for it: what it shows, in words, or the one to keep (or change) by key. */
const SURFACE_ENTRY = {
  type: "object",
  properties: {
    instructions: { type: "string", maxLength: MAX_INTENT_CHARACTERS, description: "What the surface shows and for whom, in the author's language and in words: what it counts, ranks or lists, of which layer, what it keeps up with, and what its users set for it (a choice, an area drawn, a text typed), if anything. Not how to draw it." },
    key: { type: "string" },
    name: { type: "string", maxLength: MAX_SURFACE_NAME, description: "For a new surface: a short name, unique in this call, by which a later entry's at names it before its key is known." },
  },
  additionalProperties: false,
} as const;

/** Where a surface goes around the map, as `draftSurface` and `arrangeSurfaces` take it. */
const AT_SCHEMA = {
  type: "object",
  description: "{side, of, share?, pane?, collapsed?} splits the map or a surface that opens with the app (of: \"map\" or its key) and puts this one on that side,"
    + ` taking share percent of it (${MIN_SHARE}–${MAX_SHARE}), in a new dock with pane: true; {tabWith} adds it as a tab beside one, in its dock`
    + " when it is in one; {edge} puts it in the dock at that edge of the app, full height, made if there is none, and"
    + ` shows it there; {controller} puts it in the launcher at that place on the map, made if there is none. ${NEW_PANE.replaceAll("panel", "surface")}`
    + " Surfaces given the same new-dock at in one call share that one dock.",
  properties: {
    side: { type: "string", enum: ["left", "right", "top", "bottom"] },
    of: { type: "string" },
    share: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE },
    pane: { type: "boolean", enum: [true] },
    tabWith: { type: "string", description: "A surface, never \"map\": a tab beside it, in its dock when it is in one. To sit beside the map, give {side, of: \"map\"}." },
    edge: { type: "string", enum: [...EDGE_SIDES] },
    collapsed: { type: "boolean", description: "Into a dock (pane: true, edge, or tabWith a surface in one): whether the dock opens folded to its icon rail." },
    controller: { type: "string", enum: [...MAP_CORNERS] },
  },
  additionalProperties: false,
} as const;

/** How an entry's at names a surface, said once beside each tool's at. */
const AT_NAMES = "A surface at names (of or tabWith) is one that opens with the app, by its key, or one asked earlier in this same call, by its"
  + " name or key: placed once that one is written. Never this surface itself or one asked after it.";

/** A surface is wide when it draws a table: a new one goes below the map. */
const PLACING = { wide: (surface: SavedSurface) => drawsTable(surface.ui) };

/** The parts of an app written whole, each held to the saved definition's checks. */
function checkParts(value: unknown) {
  const args = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const title = checkTitle(args["title"]);
  if (!title) throw new Error("title is empty; give the app a few words.");
  return {
    title,
    intent: checkIntent(args["intent"]),
    guidance: checkGuidance(args["guidance"] ?? ""),
    catalogs: checkCatalogs(args["catalogs"] ?? []),
    starters: checkStarters(args["starters"] ?? []),
  };
}

/** A surface is made with the app's catalogs and opens only with them: one it draws with stays while it does. */
function checkDrawnWith(catalogs: readonly AppCatalogName[], surfaces: readonly SavedSurface[], advice: string): void {
  const leftOut = surfaces.flatMap((surface) => {
    const missing = catalogsDrawn(surface.ui).filter((name) => !catalogs.includes(name));
    return missing.length > 0 ? [`surface "${surface.key}" draws with ${missing.join(", ")}`] : [];
  });
  if (leftOut.length > 0) throw new Error(`catalogs leaves out what the app's surfaces draw with: ${leftOut.join("; ")}. ${advice}`);
}

/** A surface asked for: what it shows, the one to keep or change, and where it goes as given (checked when written). */
interface SurfaceEntry { readonly instructions: string; readonly key?: string; readonly name?: string; readonly at?: unknown }

/**
 * The builder's one round for surfaces still flagged once made: each one's measure, what the app's assistant did with
 * its advice, and what the builder may do. A preference, not a rule: whatever it does, the next surfaces written end the
 * turn, and what is still flagged then is the author's, on its row.
 */
function stillFlagged(surfaces: readonly {
  readonly key: string; readonly title: string; readonly measure: SurfaceMeasure; readonly advised: readonly SurfaceFlag[] | undefined;
  readonly kept: string | undefined; readonly shows: string | undefined;
  /** Flagged only once all were written, on what it says that another says too: the app's assistant was not advised. */
  readonly unadvised?: boolean;
}[]): string {
  return [
    `${surfaces.length === 1 ? "A surface" : "Surfaces"} may show the app's users little, measured on the results ${surfaces.length === 1 ? "it" : "each"} opened with, or say more in words than a panel needs:`,
    ...surfaces.map(({ key, title, measure, advised, kept, shows, unadvised }) => [
      `"${key}" (${title}):`,
      ...measureLines(measure).map((line) => `- ${line}`),
      unadvised ? "Made side by side with the others, the app's assistant was not advised."
        : advised ? "The app's assistant was advised and sent it again; this is as it was sent again." : `The app's assistant was advised and kept it${kept ? `, answering: ${kept}` : "."}`,
      ...(shows ? [`The plan the author built says it shows: ${shows}`] : []),
    ].join("\n")),
    `You have one round for ${surfaces.length === 1 ? "it" : "them"}: change one with ${DRAFT_SURFACE_TOOL}, by its key, with instructions for a query that shows more`
      + " and still shows what it was asked to, or for fewer words, naming those to leave out; or, when the only fix changes what it shows or puts another surface in its place, ask the author with"
      + ` ${ASK_AUTHOR_TOOL}; or keep it, when a thin result is right, and say why in a sentence. A thin result may be true only today. The next surfaces`
      + " written end your turn; whatever is still flagged then is left to the author, with Try again and Remove on its row.",
  ].join("\n\n");
}

/** The most a reason for doing without a kind may run to: a sentence. */
const MAX_DECLINE_WHY = 200;

/**
 * The builder's advice on what the app's surfaces let its users do, the Host's reading of them (`coverageOf`): what
 * they offer, by surface title, and the kinds `missing`, each told once a conversation. A preference, not a rule.
 */
export function coverageAdvice(coverage: Coverage, missing: readonly InteractionKind[], alone: boolean): string {
  const offered = INTERACTION_KINDS.filter((kind) => coverage[kind].length > 0);
  return [
    offered.length > 0
      ? `The app lets its users ${offered.map((kind) => `${INTERACTION_WORDS[kind].does} (${coverage[kind].map(({ title, by }) => `“${title}”: ${by.join(", ")}`).join("; ")})`).join(", and ")}.`
      : "No surface of the app lets its users act on the map or with it.",
    `It does not let them ${missing.map((kind) => `${INTERACTION_WORDS[kind].does} (${kind}: ${INTERACTION_WORDS[kind].by})`).join(", nor ")}.`,
    `The author has not asked for ${missing.length === 1 ? "it" : "them"}: where the intent calls for ${missing.length === 1 ? "it" : "one"}, ask the author with ${ASK_AUTHOR_TOOL},`
      + ` recommending the surface you would add or the change you would make; where it does not, say so with ${DECLINE_INTERACTIONS_TOOL}, a sentence for each.`
      + ` Until the author answers, ${DRAFT_SURFACE_TOOL} is refused${alone ? "" : " but for the surfaces still flagged"}. You are told this once; the author's card shows what`
      + " the app lets its users do, and why not where you said.",
  ].join("\n");
}

/**
 * Refuses, once the builder was advised this turn of what the app lets its users do, a surface written but for one still
 * flagged then: the author has not asked for another, nor for one to be changed, so a kind of use is theirs to decide.
 */
function unaskedSurfaces(asked: readonly SurfaceEntry[], submission: { readonly onlyFlagged?: ReadonlySet<string> }): string | undefined {
  const only = submission.onlyFlagged;
  if (!only || asked.every(({ key }) => key !== undefined && only.has(key))) return undefined;
  return `${DRAFT_SURFACE_TOOL} was refused: the author has not asked for a surface to be added or changed for a kind of use the app lacks.`
    + (only.size > 0 ? ` This turn it may change only the surfaces still flagged: ${[...only].map((key) => JSON.stringify(key)).join(", ")}.` : "")
    + ` Ask the author with ${ASK_AUTHOR_TOOL}, recommending the surface you would add or the change you would make, or say why the app does without it with ${DECLINE_INTERACTIONS_TOOL}.`;
}

/** What the Host keeps of a builder conversation's advice on what the app lets its users do: the kinds told, and those the builder did without, with why. */
export interface InteractionAdvice {
  readonly advised: ReadonlySet<InteractionKind>;
  readonly declined: ReadonlyMap<InteractionKind, string>;
}

/** A surface not yet made, named by its instructions' first words. */
function shortName(instructions: string): string {
  const words = instructions.split(/\s+/);
  return words.length > 8 ? `${words.slice(0, 8).join(" ")}…` : instructions;
}

/** The surface entries a tool was given, trimmed. */
function surfaceEntries(args: unknown): SurfaceEntry[] {
  const entries = (args as { surfaces?: unknown } | null)?.surfaces;
  return Array.isArray(entries) ? entries.map((entry) => {
    const { instructions, key, name, at } = (entry ?? {}) as Record<string, unknown>;
    return {
      instructions: typeof instructions === "string" ? instructions.trim() : "", ...(typeof key === "string" && key.trim() ? { key: key.trim() } : {}),
      ...(typeof name === "string" && name.trim() ? { name: name.trim().slice(0, MAX_SURFACE_NAME) } : {}),
      ...(at !== undefined && at !== null ? { at } : {}),
    };
  }) : [];
}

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

export interface BuilderAgent {
  readonly systemPrompt: string;
  generate(turn: BuilderTurn, signal?: AbortSignal): Promise<BuilderTurnOutcome>;
}

const NO_MAP = "No web map is open, so there is nothing to describe yet. Tell the author to choose a web map with the Map button in the header; do not call this tool again until they have.";
const NO_DRAFT = `The app has no intent yet, so it is written whole first: call ${WRITE_APP_TOOL} with its parts and the surfaces it opens with.`;
/** A held surface written as it was made, where it was asked to go, as the author chose what it compares. */
export function heldWritten(parts: SurfacesAndLayout, { made, at, replaces }: HeldSurface): SurfacesAndLayout {
  if (replaces && parts.surfaces.some((surface) => surface.key === made.key)) return surfaceReplaced(parts, made);
  const usable = usableAt(parts.layout, at, made.key);
  const { surfaces, layout } = surfaceAdded(parts, made, { ...PLACING, ...(usable ? { at: usable } : {}) });
  return { surfaces, layout };
}

/** The Host's last line when a turn ends with surfaces held until their author chooses a reading. */
export const heldWaits = (titles: readonly string[]) => `Save waits until you choose, on the build card, what ${titles.map((title) => `“${title}”`).join(", ")} ${titles.length === 1 ? "compares" : "compare"}.`;

/** The Host's last line when a turn ends with the intent or starters still held back. */
export const SAVE_WAITS = "Save waits until the app's intent and starters are given again.";
const UNREAD = `a plan is made from the map's data, and this conversation has not read it yet: call ${VALUES_TOOL} on the fields the app's surfaces would count, rank, chart or list, to see what they hold and how their values spread, then propose the plan.`;
const OTHER_MAP = `The app was written for another web map. The author may keep it for this one, with the card the map change drew; otherwise it is written whole again: call ${WRITE_APP_TOOL} with its parts and the surfaces it opens with, keeping what still fits.`;

interface Submission {
  surface: AgentToRendererMessage[] | null;
  said?: string;
  /** What the app's assistant said of each surface written this turn. */
  readonly drafted: string[];
  /** The app written whole's sentence, when its surfaces were all written and a round given only on what they let its users do. */
  wroteSaid?: string;
  /** The turn's writes are done and every surface asked was made: nothing is left for the builder to say. */
  ended: boolean;
  readonly attempts: Attempts;
  readonly called: string[];
  plan?: Plan;
  questions?: AuthorQuestions;
  /** The fields' values the turn read, in order: a plan's basis names them. */
  readonly reads: ValuesRead[];
  /** The parts a surface not made held back this turn and not yet given again: until they are, Save waits. */
  readonly held: Set<"intent" | "starters">;
  /** A plan's surfaces that were not made, and why: the Host tells the author. */
  readonly dropped: { readonly name: string; readonly problem: string }[];
  /** Every surface asked this turn, as its making stands. */
  readonly rows: BuildRow[];
  onBuild?(rows: readonly BuildRow[]): void;
  /** The builder was given its one round, for the surfaces still flagged once made or what the app does not let its users do: the next surfaces written end the turn. */
  reviewed: boolean;
  /** The conversation's advice before this turn. */
  readonly interactions: InteractionAdvice;
  /** The kinds advised this turn, and those the builder did without, with why. */
  readonly advised: InteractionKind[];
  readonly declined: Map<InteractionKind, string>;
  /** Advised this turn of what the app lets its users do, the keys still flagged then: the only surfaces the rest of the turn may write. */
  onlyFlagged?: ReadonlySet<string>;
  /** The plan the author built, which a new app's surfaces were written from. */
  readonly built?: Plan;
  /** What the author typed this turn, which each surface's brief quotes. */
  readonly authorSaid?: string;
  /** The answer the author referenced from Live this turn, and what a surface made from it starts from. */
  readonly referenced?: SurfaceBrief["referenced"];
  /** Questions asked before this turn, which no surface it makes asks again: the author's, and the referenced answer's user's. */
  readonly answered: readonly ReadingQuestion[];
  /** The held surface made again this turn, with its author's choice. */
  readonly again?: BuilderTurn["again"];
  /** Surfaces made this turn and held until the author chooses a reading. */
  readonly heldSurfaces: HeldSurface[];
}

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

  function tool(name: string, description: string, property: Part, write: (value: unknown) => string, { called, held }: Submission) {
    return new ContractTool({
      name,
      description,
      schema: {
        type: "object",
        properties: { [property]: PART_SCHEMAS[property] },
        required: [property],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(name);
        let text = notYet(name);
        if (text === undefined) {
          try {
            text = write((args as Record<string, unknown> | null)?.[property]);
            if (property === "intent" || property === "starters") held.delete(property);
          } catch (error) {
            text = `${name} was refused: ${error instanceof Error ? error.message : String(error)} Call ${name} again with a corrected ${property}.`;
          }
        }
        report(name, text);
        return text;
      },
    });
  }

  /** The app's surfaces, as a refusal names them. */
  const surfaceKeys = () => draft.get().surfaces.map((surface) => `"${surface.key}" (${surface.title})`).join(", ") || "none";

  /**
   * The surface agent making one surface from `instructions` — or changing `revise` — for the app
   * `app` says, told its surfaces `have`: the surface, and what it said; or why it made none.
   */
  async function makeSurface(
    map: BuilderMapContext & { readonly port: MapPort }, app: Pick<DraftParts, "intent" | "guidance" | "catalogs">,
    instructions: string, brief: SurfaceBrief, revise: SavedSurface | undefined, have: readonly SavedSurface[], asked: readonly ReadingQuestion[],
  ): Promise<{ readonly saved: SavedSurface; readonly said: string; readonly measure?: SurfaceMeasure; readonly advised?: readonly SurfaceFlag[]; readonly kept?: string; readonly unasked?: readonly ReadingQuestion[]; readonly tried?: readonly string[] } | { readonly problem: string }> {
    const schema = createSchemaIndex(map.layers);
    const catalog = answerCatalog(app.catalogs, [], options.arcade);
    // Its own session, so nothing it asks is this conversation's, another run's, or moves the preview's map; let go once
    // the surface is made. What was asked and answered before is not asked again.
    const session = createMapSession(map.port, { describeFirst: schema.describeFirst, still: true, asked });
    const agent = createSurfaceAgent({
      catalog, session, intent: app.intent,
      ...(app.guidance ? { guidance: app.guidance } : {}),
      ...(options.connection ? { connection: options.connection } : {}), ...(options.model ? { model: options.model } : {}),
      onCalled: report, ...(options.onActivity ? { onActivity: options.onActivity } : {}),
    });
    try {
      const outcome = await agent.generate({
        instructions, brief, schema: await schema.describe(instructions), mapState: await session.describeState(),
        surfaceId: "builder-surface", have, ...(revise ? { revise } : {}),
      });
      if (!outcome.saved) return { problem: `The app's assistant said: ${outcome.text || "nothing"}` };
      session.dispose();
      // The agent's session let go, its inputs tried once, on the surface as saved, by the Host alone: what fails is the author's, on its row.
      const trial = await trySurface(outcome.saved, { port: map.port, describeFirst: schema.describeFirst, catalog });
      reportSurfaceTrial({ key: outcome.saved.key, title: outcome.saved.title, tried: trial.tried });
      return {
        saved: outcome.saved, said: outcome.text, ...(outcome.measure ? { measure: outcome.measure } : {}), ...(outcome.advised ? { advised: outcome.advised } : {}),
        ...(outcome.kept ? { kept: outcome.kept } : {}), ...(outcome.unasked ? { unasked: outcome.unasked } : {}), ...(trial.lines.length > 0 ? { tried: trial.lines } : {}),
      };
    } catch (error) {
      const detail = error instanceof Error && "detail" in error && error.detail ? ` (${String(error.detail)})` : "";
      return { problem: `${error instanceof Error ? error.message : String(error)}${detail}` };
    } finally {
      session.dispose();
    }
  }

  /**
   * Asks the app's assistant for each surface asked — new, or one to change by key — all at once, and writes each to
   * the draft as it is made. Every one written ends the turn (`Submission.drafted`).
   */
  async function draftSurfaces(asked: readonly SurfaceEntry[], submission: Submission, tool = DRAFT_SURFACE_TOOL, dropped?: Submission["dropped"]): Promise<string> {
    const map = draft.map()!;
    const port = map.port;
    if (!port) return `${tool} was refused: the map is still opening. Try again once it has.`;
    const have = draft.get().surfaces;
    const unknown = asked.find(({ key }) => key !== undefined && !have.some((surface) => surface.key === key));
    if (unknown) return `${tool} was refused: the app has no surface "${unknown.key}". Its surfaces: ${surfaceKeys()}.`;
    const keys = asked.flatMap(({ key }) => key ?? []);
    if (new Set(keys).size < keys.length) return `${tool} was refused: a surface is changed once per call; give all its changes in one instructions.`;
    if (have.length + asked.length - keys.length > MAX_SURFACES) {
      return `${tool} was refused: the app would have more than ${MAX_SURFACES} surfaces, the most it may. Ask for fewer, or remove one first.`;
    }
    // A new one opens with the app: refused before any is made, rather than made and then refused by the layout's check.
    const opening = layoutKeys(draft.get().layout).length + asked.length - keys.length;
    if (opening > MAX_OPEN_SURFACES) {
      const reason = tooManyOpen(opening);
      reportRefusal({ conversation: "builder", agent: "builder", tool, reason });
      return `${tool} was refused: ${reason}`;
    }
    // Where each goes is checked against what opens with the app now, before any is made.
    let places: (PanelAt | undefined)[];
    // One placed by a new one named earlier in the call (its tabWith or of): which, and the at asked, the name in it.
    const byName: ({ readonly index: number; readonly field: "tabWith" | "of"; readonly at: Record<string, unknown> } | undefined)[] = [];
    const paneStarted = new Map<string, string>();
    const at0 = (at: PanelAt | Record<string, unknown> | undefined) => (at && "side" in at && at["pane"] ? JSON.stringify(at) : undefined);
    const newPane = (index: number) => at0(places[index] ?? byName[index]?.at);
    try {
      const named = new Map<string, number>();
      asked.forEach(({ name, key }, index) => {
        if (name === undefined) return;
        if (key !== undefined) throw new Error(`surfaces[${index}] has a key and a name: a name is for a new surface; one being changed is named by its key.`);
        if (named.has(name) || layoutKeys(draft.get().layout).includes(name)) throw new Error(`surfaces[${index}].name "${name}" is already a surface's name or key; give each new one its own.`);
        named.set(name, index);
      });
      places = asked.map(({ at, key }, index) => {
        if (at === undefined) return undefined;
        const where = `surfaces[${index}].at`;
        const given = (at && typeof at === "object" && !Array.isArray(at) ? at : {}) as Record<string, unknown>;
        const field = (["tabWith", "of"] as const).find((each) => typeof given[each] === "string" && named.has(given[each] as string));
        if (!field) return checkPanelAt(at, draft.get().layout, key, where);
        const target = named.get(given[field] as string)!;
        if (target >= index) throw new Error(`${where}.${field} "${given[field]}" is ${target === index ? "this surface" : "asked after this one"}: name one asked before it in this call.`);
        // Its shape is checked now, as if by the map; where it goes, once the named one is written.
        if (field === "of") checkPanelAt({ ...given, of: "map" }, draft.get().layout, key, where);
        else if (given["pane"] !== undefined && given["pane"] !== true) throw new Error(`${where}.pane must be true, to make the group a dock, or left out.`);
        else if (given["collapsed"] !== undefined && typeof given["collapsed"] !== "boolean") throw new Error(`${where}.collapsed must be true or false, or left out.`);
        else if (Object.keys(given).some((name) => !["tabWith", "pane", "collapsed"].includes(name))) throw new Error(`${where}: give one of {side, of, share?, pane?, collapsed?}, {tabWith, pane?, collapsed?}, {edge, collapsed?} or {controller}.`);
        byName[index] = { index: target, field, at: given };
        return undefined;
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      reportRefusal({ conversation: "builder", agent: "builder", tool, reason });
      return `${tool} was refused: ${reason}`;
    }
    // Each is written as soon as it is made, so the Design view opens it while the others are still being made; the runner
    // reads the turn's writes as one change. Each one's key once written, or none when it was not made, is for the ones
    // asked beside it by name.
    const writtenKeys = asked.map(() => {
      let resolve!: (key: string | undefined) => void;
      return { promise: new Promise<string | undefined>((done) => (resolve = done)), resolve: (key: string | undefined) => resolve(key) };
    });
    // A row each, in the order asked, after the turn's earlier ones; each set as its surface's making ends. One this turn
    // made already, changed again, keeps its row.
    const slots = asked.map(({ name, key, instructions }) => {
      const row: BuildRow = { state: "making", name: name ?? have.find((surface) => surface.key === key)?.title ?? shortName(instructions) };
      const earlier = key === undefined ? -1 : submission.rows.findIndex((each) => "key" in each && each.key === key);
      if (earlier >= 0) {
        submission.rows[earlier] = row;
        return earlier;
      }
      return submission.rows.push(row) - 1;
    });
    const setRow = (index: number, row: BuildRow) => {
      submission.rows[slots[index]!] = row;
      submission.onBuild?.([...submission.rows]);
    };
    submission.onBuild?.([...submission.rows]);
    const made = await Promise.all(asked.map(async ({ instructions, key: revised }, index) => {
      try {
        return await makeOne(instructions, revised, index, (key) => writtenKeys[index]!.resolve(key));
      } finally {
        writtenKeys[index]!.resolve(undefined);
      }
    }));
    async function makeOne(instructions: string, revised: string | undefined, index: number, wrote: (key: string) => void) {
      // Its brief: the author's own words this turn, and, for one of the plan the author built, its entry and the reads it
      // rests on; otherwise what the turn read.
      const plannedFor = (entry: SurfaceEntry) => entry.key === undefined ? submission.built?.surfaces.find((surface) => surface.name === entry.name) : undefined;
      const planned = plannedFor(asked[index]!);
      const reads = planned?.basis ?? submission.reads;
      // The others asked beside it, so that it shows what they do not: each by name, and its plan entry or the builder's words.
      const beside = asked.flatMap((entry, other) => other === index ? [] : [{
        name: entry.name ?? have.find((surface) => surface.key === entry.key)?.title ?? shortName(entry.instructions),
        shows: plannedFor(entry)?.shows ?? entry.instructions,
      }]);
      // What was asked and answered of it: a held surface made again with its author's choice (by its key or name, or the one
      // asked alone), and what the users of an answer the author referenced chose.
      const entry = asked[index]!;
      const again = submission.again && (entry.key === submission.again.key || entry.name === submission.again.title || entry.name === submission.again.key || asked.length === 1)
        ? submission.again.readings : [];
      const readings = [...again, ...submission.referenced?.start.readings ?? []];
      const brief: SurfaceBrief = {
        ...(submission.authorSaid ? { authorSaid: submission.authorSaid } : {}), ...(submission.referenced ? { referenced: submission.referenced } : {}),
        ...(planned ? { planned: { name: planned.name, shows: planned.shows } } : {}), ...(reads.length > 0 ? { reads } : {}),
        ...(beside.length > 0 ? { beside } : {}), ...(readings.length > 0 ? { readings } : {}),
      };
      const outcome = await makeSurface({ ...map!, port: port! }, draft.get(), instructions, brief, have.find((surface) => surface.key === revised), have, submission.answered);
      if ("problem" in outcome) {
        setRow(index, { state: "notMade", name: submission.rows[slots[index]!]!.name, problem: outcome.problem });
        reportRefusal({ conversation: "builder", agent: "builder", tool, reason: `"${instructions}": ${outcome.problem}`, notMade: true });
        dropped?.push({ name: asked[index]!.name ?? instructions, problem: outcome.problem });
        return { ...outcome, line: `For "${instructions}", ${tool} made no surface: ${outcome.problem}` };
      }
      // Made side by side, two new ones may choose one key; a new one opens with the app where it was asked to go, or
      // where a new panel goes, until it is moved; a changed one stays where it is, unless it was asked to go elsewhere.
      // A part the place names that went meanwhile places it as if none was named.
      // Ones asked together with the same new pane share it: the first written starts it, the rest join it.
      // One placed by a new one's name is written once that one is, by its key; as if no place was named when it was not made.
      const by = byName[index];
      const target = by ? await writtenKeys[by.index]!.promise : undefined;
      const resolved = (() => {
        if (!by || !target) return places[index];
        try { return checkPanelAt({ ...by.at, [by.field]: target }, draft.get().layout, revised, `surfaces[${index}].at`); } catch { return undefined; }
      })();
      const shared = newPane(index);
      const starter = shared ? paneStarted.get(shared) : undefined;
      const at = starter && gridKeysOf(draft.get().layout).includes(starter) ? { tabWith: starter } : resolved;
      // Its comparisons have other readings: held out of the app, its author asked on its row which they mean; nothing
      // placed by its name, and it shares no dock it would have started.
      if (outcome.unasked) {
        const { saved } = outcome;
        submission.heldSurfaces.push({ made: saved, questions: outcome.unasked, ...(at ? { at } : {}), replaces: revised !== undefined });
        setRow(index, { state: "held", name: saved.title, key: saved.key, questions: outcome.unasked, ...(outcome.tried ? { tried: outcome.tried } : {}) });
        return {
          ...outcome, key: saved.key, title: saved.title, flags: [] as readonly SurfaceFlag[],
          line: [
            `Made surface "${saved.key}": ${JSON.stringify(saved.title)}, and held out of the app: the author is asked on its row ${outcome.unasked.map(questionWords).join(" ")}`
            + " It is written once they choose, as they choose; until then the app does not have it, and Save waits.",
            ...(outcome.said ? [`The app's assistant said: ${outcome.said}`] : []),
          ].join("\n"),
        };
      }
      const usable = usableAt(draft.get().layout, at, outcome.saved.key);
      const written = revised
        ? (() => {
          const replaced = surfaceReplaced(draft.get(), outcome.saved);
          const layout = usable ? movedPanel(replaced.layout, revised, usable) ?? replaced.layout : replaced.layout;
          return { surfaces: replaced.surfaces, layout, surface: outcome.saved };
        })()
        : surfaceAdded(draft.get(), outcome.saved, { ...PLACING, ...(usable ? { at: usable } : {}) });
      const { surface } = written;
      draft.update({ surfaces: written.surfaces, layout: written.layout });
      wrote(surface.key);
      if (shared && !paneStarted.has(shared)) paneStarted.set(shared, surface.key);
      const opens = layoutKeys(written.layout).includes(surface.key);
      const flags = outcome.measure?.flags ?? [];
      const fixed = (outcome.advised ?? []).filter((flag) => !flags.includes(flag));
      const forAuthor = outcome.tried ? { tried: outcome.tried } : {};
      setRow(index, flags.length > 0 || fixed.length > 0
        ? { state: flags.length > 0 ? "flagged" : "fixed", name: surface.title, key: surface.key, opens, fixed, flags, ...forAuthor }
        : { state: "made", name: surface.title, key: surface.key, opens, ...forAuthor });
      return {
        ...outcome, key: surface.key, title: surface.title, flags,
        line: [
          `${revised ? "Changed" : "Drafted"} surface "${surface.key}": ${JSON.stringify(surface.title)} — ${surface.purpose}`,
          `It asks: ${surface.data.map(({ id, query }) => String(query["description"] ?? id)).join("; ")}.`,
          opens ? `It opens with the app, arranged ${describeLayout(written.layout)}; the Design view shows it.` : "It does not open with the app: it is on demand, opened when the app's assistant finds it answers what a user asks.",
          ...(outcome.said ? [`The app's assistant said: ${outcome.said}`] : []),
        ].join("\n"),
      };
    }
    // Made side by side, each was measured alone: once all are written, words one says that a surface before it in the
    // app says too flag the later one, which the builder's round and the author's row are told.
    const surfaces = draft.get().surfaces;
    const measured = made.map((outcome, index) => {
      if (!("saved" in outcome) || !outcome.measure?.prose) return outcome;
      const at = surfaces.findIndex((surface) => surface.key === outcome.key);
      const repeated = surfaces.slice(0, Math.max(0, at)).flatMap((other) => {
        const words = sharedWords(outcome.measure!.prose!.said, proseOf(other.ui));
        return words ? [{ words, in: other.title }] : [];
      });
      if (repeated.length === 0) return outcome;
      const measure = withProse(outcome.measure, { ...outcome.measure.prose, repeated });
      const fixed = (outcome.advised ?? []).filter((flag) => !measure.flags.includes(flag));
      setRow(index, {
        state: "flagged", name: outcome.title, key: outcome.key, opens: layoutKeys(draft.get().layout).includes(outcome.key), fixed, flags: measure.flags,
        ...(outcome.tried ? { tried: outcome.tried } : {}),
      });
      return { ...outcome, measure, flags: measure.flags, ...(outcome.flags.length === 0 ? { unadvised: true } : {}) };
    });
    // Ones still flagged once made, after the app's assistant's advice, and what the app's surfaces do not let its users
    // do, each kind once a conversation, give the builder one more round, once a turn.
    const flagged = submission.reviewed ? [] : measured.flatMap((outcome, index) => ("flags" in outcome && outcome.flags.length > 0 ? [{ outcome, index }] : []));
    const coverage = coverageOf(draft.get().surfaces);
    const { advised, declined } = submission.interactions;
    // Judged once what is held is written: until its author chooses, the app's surfaces are not what they will be.
    const unadvised = submission.reviewed || !measured.some((outcome) => "saved" in outcome) || submission.heldSurfaces.length > 0 ? []
      : missingKinds(coverage).filter((kind) => !advised.has(kind) && !declined.has(kind) && !submission.advised.includes(kind));
    const lines = measured.map((outcome) => outcome.line);
    if (flagged.length > 0 || unadvised.length > 0) {
      submission.reviewed = true;
      if (flagged.length > 0) lines.push(stillFlagged(flagged.map(({ outcome, index }) => ({
        key: outcome.key, title: outcome.title, measure: outcome.measure!, advised: outcome.advised, kept: outcome.kept, unadvised: "unadvised" in outcome,
        shows: submission.built?.surfaces.find((planned) => planned.name === asked[index]!.name)?.shows,
      }))));
      if (unadvised.length > 0) {
        submission.advised.push(...unadvised);
        submission.onlyFlagged = new Set(flagged.map(({ outcome }) => outcome.key));
        lines.push(coverageAdvice(coverage, unadvised, flagged.length === 0));
      }
      // All written and none flagged, what the app's assistant said stays the turn's, should the builder do without.
      if (flagged.length === 0 && measured.every((outcome) => "saved" in outcome)) {
        submission.drafted.push(...measured.map((outcome) => ("said" in outcome ? [outcome.said, outcome.kept].filter(Boolean).join(" ") : "")));
      }
    } else if (measured.every((outcome) => "saved" in outcome)) {
      // All written, the turn ends on what the app's assistant said; one that was not is for the builder to explain.
      // One kept after the advice, with why.
      submission.drafted.push(...measured.map((outcome) => ("said" in outcome ? [outcome.said, outcome.kept].filter(Boolean).join(" ") : "")));
      submission.ended = true;
    }
    return lines.join("\n\n");
  }

  /**
   * Writes the app whole for the open map, `sourceMap` when the turn began: its parts, then the app's surfaces it keeps,
   * at once, so the Design view opens it; then each new or changed surface as it is made. Says what was written, and why
   * one was not made; refused, writes nothing.
   */
  async function writeWhole(args: unknown, sourceMap: string | undefined, submission: Submission, plan: BuilderTurn["plan"]): Promise<string> {
    const map = draft.map();
    if (!map) return `${WRITE_APP_TOOL} was refused: ${NO_MAP}`;
    const now = draft.get();
    const own = written() && now.writtenFor === map.itemId ? now.surfaces : [];
    let entries = surfaceEntries(args);
    const planned = !written();
    // A new app is written only from the plan the author built: its surfaces, by name, in its order, where it put them.
    if (planned) {
      try {
        if (!plan) throw new Error(`a new app is written only from a plan the author built: propose one with ${PROPOSE_PLAN_TOOL}, and write it once they click ${BUILD_PLAN_LABEL}.`);
        if (!plan.built) throw new Error(`the author has not built the latest plan (${plan.plan.id}): wait for them to click ${BUILD_PLAN_LABEL} on its card, or propose a changed plan with ${PROPOSE_PLAN_TOOL}.`);
        if (plan.plan.mapId !== map.itemId) throw new Error(`the plan built (${plan.plan.id}) was made for another web map; propose one for this map with ${PROPOSE_PLAN_TOOL}.`);
        if (entries.some(({ key }) => key !== undefined)) throw new Error("a new app has no surfaces to keep by key: give each of the plan's surfaces its name and instructions.");
        checkAgainstPlan(plan.plan, entries.map(({ name }) => name));
      } catch (error) {
        return submission.attempts.refuse(WRITE_APP_TOOL, error);
      }
      const order = plan.plan.surfaces.map((surface) => surface.name);
      entries = [...entries].sort((one, other) => order.indexOf(one.name!) - order.indexOf(other.name!)).map((entry) => {
        const planned = plan.plan.surfaces.find((surface) => surface.name === entry.name)!;
        return entry.at === undefined && planned.at ? { ...entry, at: planned.at } : entry;
      });
    }
    let parts: ReturnType<typeof checkParts>;
    try {
      if (sourceMap !== map.itemId) throw new Error("The open map changed while considering this request.");
      parts = checkParts(args);
      if (entries.length === 0 || entries.some(({ instructions, key }) => !instructions && !key)) {
        throw new Error("surfaces is missing or has an empty entry; give the surfaces the app opens with, each with instructions that say what it shows, or the key of one the app has.");
      }
      const unknown = entries.find(({ key }) => key && !own.some((surface) => surface.key === key));
      if (unknown) throw new Error(`the app has no surface "${unknown.key}" made for this map. Its surfaces: ${own.map((surface) => `"${surface.key}" (${surface.title})`).join(", ") || "none"}.`);
      const keys = entries.flatMap(({ key }) => key ?? []);
      if (new Set(keys).size < keys.length) throw new Error("surfaces names one surface more than once.");
      if (entries.length > MAX_SURFACES) throw new Error(`surfaces has ${entries.length} entries; an app has at most ${MAX_SURFACES}.`);
      const opening = entries.filter(({ instructions, key }) => instructions && !key).length
        + layoutKeys(now.layout).filter((key) => entries.some((entry) => entry.key === key)).length;
      if (opening > MAX_OPEN_SURFACES) throw new Error(tooManyOpen(opening));
      if (!map.port && entries.some(({ instructions }) => instructions)) throw new Error("the map is still opening, so no surface can be made yet. Try again once it has.");
      checkDrawnWith(parts.catalogs, own.filter((surface) => entries.some(({ instructions, key }) => !instructions && key === surface.key)),
        "Keep those catalogs, or give the surface instructions so it is made again, or leave it out.");
    } catch (error) {
      return submission.attempts.refuse(WRITE_APP_TOOL, error);
    }
    const kept = new Set(entries.flatMap(({ key }) => key ?? []));
    // The app's surfaces it keeps stay where the author arranged them; the others go with the app they were made for.
    draft.update({ ...parts, ...surfacesKept({ surfaces: own, layout: now.layout }, (key) => kept.has(key)), writtenFor: map.itemId });
    const asked = entries.filter(({ instructions }) => instructions);
    const lines = [
      `Wrote the app "${parts.title}" for this map; the Design view shows it.`,
      ...(kept.size > asked.filter(({ key }) => key).length ? [`It keeps: ${surfaceKeys()}.`] : []),
      ...(asked.length > 0 ? [await draftSurfaces(asked, submission, WRITE_APP_TOOL, planned ? submission.dropped : undefined)] : []),
    ];
    // The intent and starters were written for the plan's surfaces: one not made, they would promise what it showed. They
    // are held back, so the app has no intent, and Save waits, until they are given again knowing it.
    submission.held.clear();
    if (submission.dropped.length > 0) {
      draft.update({ intent: "", starters: [] });
      submission.held.add("intent").add("starters");
      const names = submission.dropped.map(({ name }) => `“${name}”`).join(", ");
      lines.push(`Not made: ${names}, so the intent and starters you gave, written for the plan, are held back: the app has no intent until`
        + ` you give them again with setIntent and setStarters, promising nothing ${names} would have shown. The author is told which was not made and why.`);
    }
    if (asked.length === 0) submission.ended = true;
    if (submission.ended) submission.said = sentenceOf(args) ?? "";
    // All written, given a round only on what the app lets its users do: its sentence stays the turn's, should the builder do without.
    else if (submission.drafted.length > 0) submission.wroteSaid = sentenceOf(args) ?? "";
    return lines.join("\n\n");
  }

  function buildAgent(turn: BuilderTurn, submission: Submission, reads: MapSession | undefined) {
    const { called } = submission;
    const askAuthor = new ContractTool({
      name: ASK_AUTHOR_TOOL,
      description: "Asks the author the decisions you cannot reasonably make yourself, together, as a card: each question with the choice you recommend, shown first, and the others,"
        + " and an Other… row for their own words. Writes nothing; ends your turn.",
      schema: ASK_AUTHOR_SCHEMA as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(ASK_AUTHOR_TOOL);
        let text: string;
        if (submission.surface) text = `${ASK_AUTHOR_TOOL} was refused: this turn has already shown the author a card; your turn is over.`;
        else {
          try {
            const asked = checkQuestions(args, turn.surfaceId.replace(/^builder-/, "q"));
            submission.questions = asked;
            submission.surface = questionsCard(catalog, asked, turn.surfaceId);
            submission.said = sentenceOf(args) ?? "";
            text = `The ${asked.questions.length === 1 ? "question is" : `${asked.questions.length} questions are`} shown to the author. Nothing is written; your turn is over.`;
          } catch (error) {
            text = submission.attempts.refuse(ASK_AUTHOR_TOOL, error);
          }
        }
        report(ASK_AUTHOR_TOOL, text);
        return text;
      },
    });
    const proposePlan = new ContractTool({
      name: PROPOSE_PLAN_TOOL,
      description: `Shows the author a new app's plan as a card with a ${BUILD_PLAN_LABEL} button, before anything is written: a short intent, the starters, and the surfaces it opens with. Writes nothing; ends your turn. Only for an app not yet written.`,
      schema: {
        type: "object",
        properties: {
          intent: { type: "string", maxLength: MAX_PLAN_INTENT, description: "What the app is for and for whom, in a sentence or two, in the author's language." },
          starters: { type: "array", minItems: MIN_STARTERS, maxItems: MAX_STARTERS, items: { type: "string", maxLength: MAX_STARTER_CHARACTERS }, description: "The questions the app opens with." },
          surfaces: {
            type: "array", minItems: 1, maxItems: MAX_OPEN_SURFACES,
            description: "The surfaces the app opens with, in order.",
            items: {
              type: "object",
              properties: {
                name: { type: "string", maxLength: MAX_SURFACE_NAME, description: "A short name, unique in the plan, in the author's language: writeApp gives each surface its plan name." },
                shows: { type: "string", maxLength: MAX_PLAN_SHOWS, description: "What it shows, in a few words: what it counts, ranks, charts or lists, what its users set for it, if anything, and what the author asked of it (an order, a limit, how it is drawn); the app's assistant makes it from this." },
                at: { ...AT_SCHEMA, description: `Where it sits; leave it out for where a new panel goes. ${AT_SCHEMA.description} A surface at names is one before it in the plan, by name.` },
                basis: {
                  type: "array", minItems: 1, maxItems: MAX_SURFACE_BASIS,
                  description: `The fields read with ${VALUES_TOOL} in this conversation that it counts, ranks, charts or lists; the card draws what was read under it.`,
                  items: {
                    type: "object",
                    properties: { layer: { type: "string" }, field: { type: "string" } },
                    required: ["layer", "field"],
                    additionalProperties: false,
                  },
                },
              },
              required: ["name", "shows", "basis"],
              additionalProperties: false,
            },
          },
          say: { type: "string", description: "A sentence to the author: what you chose that they may want to change, in their language." },
        },
        required: ["intent", "starters", "surfaces", "say"],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(PROPOSE_PLAN_TOOL);
        const map = draft.map();
        let text: string;
        if (!map) text = `${PROPOSE_PLAN_TOOL} was refused: ${NO_MAP}`;
        else if (written()) {
          text = `${PROPOSE_PLAN_TOOL} was refused: the app is written; change its parts with their tools, or write it whole again with ${WRITE_APP_TOOL}.`;
        } else if ((turn.reads?.length ?? 0) === 0 && submission.reads.length === 0) {
          text = submission.attempts.refuse(PROPOSE_PLAN_TOOL, new Error(UNREAD));
        } else {
          try {
            const plan = checkPlan(args, turn.surfaceId.replace(/^builder-/, "p"), map.itemId, [...(turn.reads ?? []), ...submission.reads]);
            submission.plan = plan;
            submission.surface = planCard(catalog, plan, turn.surfaceId);
            submission.said = sentenceOf(args) ?? "";
            text = `The plan is shown to the author with a ${BUILD_PLAN_LABEL} button. Nothing is written; your turn is over.`;
          } catch (error) {
            text = submission.attempts.refuse(PROPOSE_PLAN_TOOL, error);
          }
        }
        report(PROPOSE_PLAN_TOOL, text);
        return text;
      },
    });
    const sourceMap = draft.map()?.itemId;
    const writeApp = new ContractTool({
      name: WRITE_APP_TOOL,
      description: "Writes the whole app at once, and the Design view shows it: each part as setIntent, setGuidance, setTitle, setCatalogs and setStarters take it,"
        + " and the surfaces it opens with, which the app's assistant makes from your instructions, each written as it is made (as long as an answer in the app)."
        + " The author can undo it. Every surface made ends your turn, unless one may show its users little or say too much: the reply says what then.",
      schema: {
        type: "object",
        properties: {
          ...PART_SCHEMAS,
          surfaces: {
            type: "array", minItems: 1, maxItems: MAX_SURFACES,
            items: { ...SURFACE_ENTRY, properties: {
              ...SURFACE_ENTRY.properties,
              key: { type: "string", description: "One of the app's surfaces: alone, to keep it; with instructions, to change it." },
              at: { ...AT_SCHEMA, description: `Where a new one opens around the map; leave it out for where a new panel goes. ${AT_SCHEMA.description} ${AT_NAMES}` },
            } },
            description: "The surfaces the app opens with: instructions for a new one, or the key of one the app has to keep.",
          },
          say: { type: "string", description: "One short sentence shown when the app is written, in the author's language." },
        },
        required: ["title", "intent", "catalogs", "starters", "surfaces"],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(WRITE_APP_TOOL);
        const text = await writeWhole(args, sourceMap, submission, turn.plan);
        report(WRITE_APP_TOOL, text);
        return text;
      },
    });
    const arrangeSurfaces = new ContractTool({
      name: ARRANGE_SURFACES_TOOL,
      description: "Arranges the surfaces the app opens with around its map, at once, as the author's hand does in the Design view: moves or resizes one,"
        + " takes one out of the opening layout (on demand), or puts one on demand back. All moves are made or none; the author can undo them.",
      schema: {
        type: "object",
        properties: {
          moves: {
            type: "array", minItems: 1,
            description: "In order: {surface, at} moves it, or puts it back when on demand; {surface, width} gives its part that percent of the"
              + " nearest row holding it beside something else, {surface, height} that percent of the nearest column; {surface, onDemand: true}"
              + " takes it out of the opening layout.",
            items: {
              type: "object",
              properties: {
                surface: { type: "string" }, at: AT_SCHEMA, width: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE },
                height: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE }, onDemand: { type: "boolean", enum: [true] },
              },
              required: ["surface"],
              additionalProperties: false,
            },
          },
        },
        required: ["moves"],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(ARRANGE_SURFACES_TOOL);
        let text = notYet(ARRANGE_SURFACES_TOOL);
        if (text === undefined) {
          try {
            const layout = arranged((args as { moves?: unknown } | null)?.moves);
            draft.update({ surfaces: draft.get().surfaces, layout });
            const onDemand = draft.get().surfaces.filter((surface) => !layoutKeys(layout).includes(surface.key));
            text = `Arranged: ${describeLayout(layout)}.${onDemand.length ? ` On demand: ${onDemand.map((surface) => `"${surface.key}"`).join(", ")}.` : ""}`;
          } catch (error) {
            text = `${ARRANGE_SURFACES_TOOL} was refused, and nothing was moved: ${error instanceof Error ? error.message : String(error)}`;
          }
        }
        report(ARRANGE_SURFACES_TOOL, text);
        return text;
      },
    });
    const declineInteractions = new ContractTool({
      name: DECLINE_INTERACTIONS_TOOL,
      description: "Says why the app does without a kind of use the Host advised it lacks (find, narrow, inspect, orient): a sentence each, which the author's card shows"
        + " beside it, so they may ask for it all the same. Writes nothing; ends your turn.",
      schema: {
        type: "object",
        properties: {
          declined: {
            type: "array", minItems: 1, maxItems: INTERACTION_KINDS.length,
            items: {
              type: "object",
              properties: {
                kind: { type: "string", enum: [...INTERACTION_KINDS] },
                why: { type: "string", maxLength: MAX_DECLINE_WHY, description: "Why the intent does not call for it, in a sentence, in the author's language." },
              },
              required: ["kind", "why"],
              additionalProperties: false,
            },
          },
        },
        required: ["declined"],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(DECLINE_INTERACTIONS_TOOL);
        let text = notYet(DECLINE_INTERACTIONS_TOOL);
        if (text === undefined) {
          try {
            const given = (args as { declined?: unknown } | null)?.declined;
            if (!Array.isArray(given) || given.length === 0) throw new Error("give declined: [{kind, why}, …].");
            const coverage = coverageOf(draft.get().surfaces);
            const told = INTERACTION_KINDS.filter((kind) => (submission.interactions.advised.has(kind) || submission.advised.includes(kind)) && coverage[kind].length === 0);
            const entries = given.map((entry, index) => {
              const { kind, why } = (entry ?? {}) as Record<string, unknown>;
              if (!INTERACTION_KINDS.includes(kind as InteractionKind)) throw new Error(`declined[${index}].kind must be one of ${INTERACTION_KINDS.join(", ")}.`);
              const known = kind as InteractionKind;
              if (coverage[known].length > 0) throw new Error(`the app lets its users ${known} already (${coverage[known].map(({ title }) => `“${title}”`).join(", ")}).`);
              if (!told.includes(known)) throw new Error(`the Host has not advised that the app lacks ${known}; only a kind it advised is declined${told.length > 0 ? ` (${told.join(", ")})` : ""}.`);
              const said = typeof why === "string" ? why.trim().replace(/\s+/g, " ") : "";
              if (!said) throw new Error(`declined[${index}].why is empty: say in a sentence why the intent does not call for it.`);
              return [known, said.slice(0, MAX_DECLINE_WHY)] as const;
            });
            for (const [kind, why] of entries) submission.declined.set(kind, why);
            submission.ended = true;
            text = `The author's card shows the app does without ${entries.map(([kind]) => kind).join(", ")}, with why. Nothing is written; your turn is over.`;
          } catch (error) {
            text = submission.attempts.refuse(DECLINE_INTERACTIONS_TOOL, error);
          }
        }
        report(DECLINE_INTERACTIONS_TOOL, text);
        return text;
      },
    });
    const tools = [
      askAuthor,
      declineInteractions,
      proposePlan,
      writeApp,
      arrangeSurfaces,
      tool("setIntent", `Writes the app's intent: what the app is for, addressed to the app's assistant. At most ${MAX_INTENT_CHARACTERS} characters.`, "intent", (value) => {
        const intent = checkIntent(value);
        draft.update({ intent });
        return `The intent is now (${intent.length} characters): ${intent}`;
      }, submission),
      tool("setGuidance", "Replaces the app’s guidance — lasting preferences for how to answer, and what words mean in this app — leaving the purpose unchanged. The whole text each time; \"\" to remove it.", "guidance", (value) => {
        if (value === undefined) throw new Error("guidance is missing; pass an empty string to remove it.");
        const guidance = checkGuidance(value);
        draft.update({ guidance });
        return guidance ? `The guidance is now: ${guidance}` : "The guidance is now empty.";
      }, submission),
      tool("setTitle", `Writes the app's title. At most ${MAX_TITLE_CHARACTERS} characters.`, "title", (value) => {
        const title = checkTitle(value);
        if (!title) throw new Error("title is empty; give the app a few words.");
        draft.update({ title });
        return `The title is now: ${title}`;
      }, submission),
      tool("setCatalogs", "Writes which catalogs the app's answers may draw with, beyond layout and the map's buttons, which every app has. The whole list each time; [] for none.", "catalogs", (value) => {
          const catalogs = checkCatalogs(value);
          checkDrawnWith(catalogs, draft.get().surfaces, `Keep those catalogs, or first change the surface with ${DRAFT_SURFACE_TOOL} or remove it with ${REMOVE_SURFACE_TOOL}.`);
          draft.update({ catalogs });
          return `The catalogs are now: ${catalogs.join(", ") || "none"}`;
        }, submission),
      tool("setStarters", `Writes the questions the app opens with, shown to its users as buttons. The whole list each time; ${MIN_STARTERS} to ${MAX_STARTERS}, each at most ${MAX_STARTER_CHARACTERS} characters.`, "starters", (value) => {
          const starters = checkStarters(value);
          draft.update({ starters });
          return `The starters are now: ${starters.map((text) => JSON.stringify(text)).join(", ") || "none"}`;
        }, submission),
      new ContractTool({
        name: DRAFT_SURFACE_TOOL,
        description: "Asks the app's assistant to make surfaces from your instructions, or to change ones by key, all at once, and writes them to the app;"
          + " the Design view shows them. Takes as long as an answer in the app. Surfaces written end your turn, unless one may show its users little or say too much: the reply says what then.",
        schema: {
          type: "object",
          properties: {
            surfaces: {
              type: "array",
              minItems: 1,
              maxItems: MAX_SURFACES,
              description: "One entry per surface, everything the author asked for at once.",
              items: {
                ...SURFACE_ENTRY,
                properties: {
                  ...SURFACE_ENTRY.properties, key: { type: "string", description: "The surface to change; leave it out for a new one." },
                  at: { ...AT_SCHEMA, description: `Where it opens around the map; leave it out for where a new panel goes. ${AT_SCHEMA.description} ${AT_NAMES}` },
                },
                required: ["instructions"],
              },
            },
          },
          required: ["surfaces"],
          additionalProperties: false,
        } as unknown as typeof ANY_ARGUMENTS,
        func: async (args: unknown) => {
          called.push(DRAFT_SURFACE_TOOL);
          const asked = surfaceEntries(args);
          const text = notYet(DRAFT_SURFACE_TOOL)
            ?? unaskedSurfaces(asked, submission)
            ?? (asked.length === 0 || asked.some(({ instructions }) => !instructions)
              ? `${DRAFT_SURFACE_TOOL} was refused: give surfaces, each with instructions that say what it shows.`
              : await draftSurfaces(asked, submission));
          report(DRAFT_SURFACE_TOOL, text);
          return text;
        },
      }),
      new ContractTool({
        name: REMOVE_SURFACE_TOOL,
        description: "Takes one surface away from the app, at once.",
        schema: { type: "object", properties: { key: { type: "string" } }, required: ["key"], additionalProperties: false } as unknown as typeof ANY_ARGUMENTS,
        func: async (args: unknown) => {
          called.push(REMOVE_SURFACE_TOOL);
          const key = (args as Record<string, unknown> | null)?.["key"];
          let text = notYet(REMOVE_SURFACE_TOOL);
          if (text === undefined) {
            const gone = draft.get().surfaces.find((surface) => surface.key === key);
            if (!gone) {
              text = `${REMOVE_SURFACE_TOOL} was refused: the app has no surface ${JSON.stringify(key)}. Its surfaces: ${surfaceKeys()}.`;
            } else {
              draft.update(surfacesKept(draft.get(), (each) => each !== gone.key));
              text = `Removed surface "${gone.key}" (${gone.title}). The app's surfaces: ${surfaceKeys()}.`;
            }
          }
          report(REMOVE_SURFACE_TOOL, text);
          return text;
        },
      }),
    ];
    // Values are read, not guessed, and a catalog's fields described: the map package's own tools, over the turn's
    // still session of this map, which nothing else uses.
    const readTools = reads?.tools({
      onCalled: (name, text, ok) => {
        called.push(name);
        report(name, text);
      },
      onValues: (read) => submission.reads.push(read),
    }).filter((each) => each.name === VALUES_TOOL || each.name === "describeLayer") ?? [];
    return createTurnAgent({
      model, systemPrompt, tools: [...tools, ...readTools], usage: { conversation: "builder", agent: "builder" },
      done: () => submission.surface !== null || submission.ended,
      onActivity: (activity) => options.onActivity?.(activity),
    });
  }

  /** The draft's layout with `moves` made, in order, held to what Save checks; throws what to fix, naming the surfaces. */
  function arranged(moves: unknown): LayoutNode | undefined {
    if (!Array.isArray(moves) || moves.length === 0) throw new Error("give moves: [{surface, at}, {surface, width}, {surface, height} or {surface, onDemand: true}, …].");
    const { surfaces } = draft.get();
    let layout = draft.get().layout;
    const panes = new Map<string, string>();
    moves.forEach((move, index) => {
      const where = `moves[${index}]`;
      const { surface: key, at, width, height, onDemand, ...rest } = (move && typeof move === "object" ? move : {}) as Record<string, unknown>;
      const open = layoutKeys(layout);
      if (typeof key !== "string" || !surfaces.some((surface) => surface.key === key)) throw new Error(`${where}.surface ${JSON.stringify(key)} is not one of the app's surfaces: ${surfaceKeys()}.`);
      if (Object.keys(rest).length > 0 || [at, width ?? height, onDemand].filter((each) => each !== undefined).length !== 1) {
        throw new Error(`${where}: give one of at, width, height or onDemand: true.`);
      }
      if (onDemand !== undefined) {
        if (onDemand !== true) throw new Error(`${where}.onDemand must be true.`);
        layout = withoutPanel(layout, key);
      } else if (at === undefined) {
        const size = checkPanelSize(width, height, where);
        if (!open.includes(key)) throw new Error(`${where}: "${key}" is on demand, so it has no size; put it back with at first.`);
        layout = resizedPanel(layout, key, size);
      } else {
        const place = sharedPaneAt(panes, checkPanelAt(at, layout, key, `${where}.at`), key, layout);
        layout = open.includes(key) ? movedPanel(layout, key, place) : surfacePutBack({ surfaces, layout }, key, { ...PLACING, at: place });
      }
    });
    return layout && checkLayout(layout, surfaces);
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
