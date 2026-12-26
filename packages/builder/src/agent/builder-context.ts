/**
 * What the builder's tools share over a turn: the agent's draft, options and helpers (`BuilderContext`), what the turn's
 * tools did and were told (`Submission`), and the surfaces a tool is asked for.
 */

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { Attempts } from "@agentic-workspace/core/model/turn-agent.js";
import { drawsTable } from "@agentic-workspace/app-agent/answer-catalog.js";
import type { InteractionKind } from "@agentic-workspace/app-agent/surface-interactions.js";
import type { SurfaceBrief } from "@agentic-workspace/app-agent/surface-prompt.js";
import type { SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import type { ValuesRead } from "@agentic-workspace/map/session.js";
import type { AuthorQuestions } from "./builder-ask.js";
import { MAX_SURFACE_NAME, type Plan } from "./builder-plan.js";
import type { BuildRow, HeldSurface } from "./builder-changes.js";
import type { ReadingQuestion } from "@agentic-workspace/map/results.js";
import type { BuilderAgentOptions, BuilderDraft, BuilderTurn, InteractionAdvice } from "./builder-agent.js";

/** The builder agent's own, which every tool of a turn reads: its draft, its options and the helpers over them. */
export interface BuilderContext {
  readonly draft: BuilderDraft;
  readonly options: BuilderAgentOptions;
  /** What the Host's cards in the builder draw with. */
  readonly catalog: ComposedCatalog<ComponentApi>;
  /** What the author's activity line shows of a tool's reply. */
  report(name: string, text: string): void;
  /** The app has been written: it has an intent, or surfaces whose intent and starters were held back. */
  written(): boolean;
  /** Why a tool that writes one part cannot yet, or undefined: there is an app, written for the map open. */
  notYet(name: string): string | undefined;
  /** The app's surfaces, as a refusal names them. */
  surfaceKeys(): string;
}

export const NO_MAP = "No web map is open, so there is nothing to describe yet. Tell the author to choose a web map with the Map button in the header; do not call this tool again until they have.";

/** A surface is wide when it draws a table: a new one goes below the map. */
export const PLACING = { wide: (surface: SavedSurface) => drawsTable(surface.ui) };

/** A surface asked for: what it shows, the one to keep or change, and where it goes as given (checked when written). */
export interface SurfaceEntry { readonly instructions: string; readonly key?: string; readonly name?: string; readonly at?: unknown }

/** A surface not yet made, named by its instructions' first words. */
export function shortName(instructions: string): string {
  const words = instructions.split(/\s+/);
  return words.length > 8 ? `${words.slice(0, 8).join(" ")}…` : instructions;
}

/** The surface entries a tool was given, trimmed. */
export function surfaceEntries(args: unknown): SurfaceEntry[] {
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

export interface Submission {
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
