/**
 * One turn of the builder's conversation: the model reads the map and the
 * definition so far, and writes the definition with its tools.
 *
 * The harness is the app's (deepagents, the filesystem middleware narrowed to
 * `read_file`, the ArcGIS transport), not a hand-written loop. Two tools would
 * fit in twenty lines of loop, but the transport's quirks — no reasoning
 * replayed between rounds, the tool-call shapes it accepts — are handled and
 * tested once, there, and the builder is meant to grow into the same kind of
 * agent the app has.
 *
 * The tools are where the rules are kept: the limits are the ones a saved
 * definition is checked against (`checkIntent`, `checkTitle`, `checkCatalogs`, `checkStarters`), so nothing the
 * conversation writes can fail at save; with no map open there is nothing
 * to write an intent about, so every write refuses; and an app is first
 * written whole, through a proposal the author applies (`builder-proposal.ts`),
 * so the tools that write one part refuse until the draft has an intent
 * written for the open map — none yet, or one for the map it was on before.
 *
 * A turn ends in words, in a surface the model writes (`send_ui`, for a
 * question with choices; its buttons only ask), or in a proposal the Host
 * draws. Either surface ends it (`endWhen`): its sentence came with it.
 */

import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";

import type { ComponentApi, ComposedCatalog, SurfaceCheck } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, sentenceOf, SurfaceRefusal, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { absolutePaths, componentsOf, eventNames } from "@agentic-workspace/a2ui/tree.js";
import { ASK_ACTION } from "@agentic-workspace/chat/transcript.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ANY_ARGUMENTS, ContractTool, lastText, type TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import { Attempts, createTurnAgent, modelFor } from "@agentic-workspace/core/model/turn-agent.js";
import {
  APP_CATALOGS, checkCatalogs, checkGuidance, checkIntent, checkStarters, checkTitle,
  MAX_INTENT_CHARACTERS, MAX_STARTER_CHARACTERS, MAX_STARTERS, MAX_TITLE_CHARACTERS, type AppCatalogName,
} from "@agentic-workspace/definition/app-definition.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { builderCatalog, builderQuestions } from "./builder-opening.js";
import { ideaChoices, offerAppIdeas, OFFER_IDEAS, type AppIdea } from "./builder-ideas.js";
import { buildBuilderSystemPrompt, buildBuilderTurnMessage, mapSchema, PROPOSE_TOOL, VALUES_TOOL, type BuilderMapContext, type BuilderTurnContext } from "./builder-prompt.js";
import { changedParts, readParts, type ChangeTarget } from "./builder-changes.js";
import { checkProposal, proposalCard, type ProposalTarget, type Proposals } from "./builder-proposal.js";

/** Each part of an app as the tools that write it, and a proposal, take it. */
const PART_SCHEMAS = {
  title: { type: "string", maxLength: MAX_TITLE_CHARACTERS },
  intent: { type: "string", maxLength: MAX_INTENT_CHARACTERS },
  guidance: { type: "string", maxLength: MAX_INTENT_CHARACTERS },
  catalogs: { type: "array", items: { type: "string", enum: [...APP_CATALOGS] } },
  starters: { type: "array", maxItems: MAX_STARTERS, items: { type: "string", maxLength: MAX_STARTER_CHARACTERS } },
} as const;
type Part = keyof typeof PART_SCHEMAS;

/** A builder surface's buttons ask: there is nothing else in the builder for them to do. */
const onlyAsks: SurfaceCheck = (messages) => {
  const other = [...new Set(eventNames(componentsOf(messages)).filter((name) => name !== ASK_ACTION))];
  return other.length > 0
    ? { reason: `a button's event is ${other.map((name) => `"${name}"`).join(", ")}, which nothing in the builder answers`,
      advice: `A button here asks: Event("${ASK_ACTION}", {text: "<what the author would say>"}). To propose the app, call ${PROPOSE_TOOL}.` }
    : undefined;
};

/** The Host puts no data into a builder surface, so a binding would draw nothing. */
const noBindings: SurfaceCheck = (messages) => {
  const paths = absolutePaths(componentsOf(messages));
  return paths.length > 0
    ? { reason: `the surface binds ${paths.join(", ")}, and there is no data to bind here`, advice: "Write every value as literal text." }
    : undefined;
};

/** The definition being built, as the tools see it. */
export interface BuilderDraft extends ProposalTarget, ChangeTarget {
  map(): BuilderMapContext | null;
}

export interface BuilderAgentOptions {
  readonly draft: BuilderDraft;
  /** Where proposals are kept, so a click applies one whatever agent made it. */
  readonly proposals: Proposals;
  /** What the builder's surfaces draw with; schemas alone by default. */
  readonly catalog?: ComposedCatalog<ComponentApi>;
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
  /** A surface to draw — the model's, or a proposal's card — or empty when the turn answered in words. */
  readonly surface: readonly AgentToRendererMessage[];
  readonly called: readonly string[];
  readonly ideas?: readonly AppIdea[];
}

/** One turn as the builder's runner gives it: what the author said, and the surface a drawn answer goes on. */
export type BuilderTurn = Omit<BuilderTurnContext, "map" | "title" | "intent" | "guidance" | "elsewhere" | "catalogs" | "starters" | "proposal"> & { readonly surfaceId: string; readonly exploreIdeas?: boolean };

export interface BuilderAgent {
  readonly systemPrompt: string;
  generate(turn: BuilderTurn, signal?: AbortSignal): Promise<BuilderTurnOutcome>;
}

const NO_MAP = "No web map is open, so there is nothing to describe yet. Tell the author to choose a web map with the Map button in the header; do not call this tool again until they have.";
const NO_DRAFT = `The app has no intent yet, so it is written whole first: call ${PROPOSE_TOOL} with the title, intent, catalogs and starters; the author applies it.`;
const OTHER_MAP = `The app was written for another web map. The author may keep it for this one, with the card the map change drew; otherwise it is written whole again: call ${PROPOSE_TOOL} with the title, intent, catalogs and starters, keeping what still fits; the author applies it.`;

interface Submission {
  surface: AgentToRendererMessage[] | null;
  said?: string;
  readonly attempts: Attempts;
  readonly called: string[];
}

export function createBuilderAgent(options: BuilderAgentOptions): BuilderAgent {
  const { draft, proposals } = options;
  const catalog = options.catalog ?? builderCatalog();
  const sendUi = createSendUi(builderQuestions.catalog, { macros: builderQuestions.macros, checks: [...builderQuestions.checks, onlyAsks, noBindings] });
  const systemPrompt = buildBuilderSystemPrompt({ sendTool: sendUi.name, uiContract: sendUi.prompt });
  const model = modelFor(options.model, options.connection, "a builder agent");

  /** What the author's activity line shows of a tool's reply: its first line. */
  function report(name: string, text: string): void {
    options.onCalled?.(name, text.split("\n")[0] ?? "");
  }

  function tool(name: string, description: string, property: Part, write: (value: unknown) => string, { called }: Submission) {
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
        let text: string;
        const map = draft.map();
        if (!map) {
          text = `${name} was refused: ${NO_MAP}`;
        } else if (!draft.intent()) {
          text = `${name} was refused: ${NO_DRAFT}`;
        } else if (draft.writtenFor() !== map.itemId) {
          text = `${name} was refused: ${OTHER_MAP}`;
        } else {
          try {
            text = write((args as Record<string, unknown> | null)?.[property]);
          } catch (error) {
            text = `${name} was refused: ${error instanceof Error ? error.message : String(error)} Call ${name} again with a corrected ${property}.`;
          }
        }
        report(name, text);
        return text;
      },
    });
  }

  function buildAgent(turn: BuilderTurn, submission: Submission) {
    const { called } = submission;
    const send = new ContractTool({
      name: sendUi.name,
      description: sendUi.description,
      schema: sendUi.parameters as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(sendUi.name);
        try {
          submission.surface = sendUi.parse(args, turn.surfaceId);
        } catch (error) {
          return submission.attempts.refuse(sendUi.name, error, error instanceof SurfaceRefusal ? error.advice : undefined);
        }
        submission.said = sentenceOf(args);
        return "Surface accepted and shown.";
      },
    });
    const sourceMap = draft.map()?.itemId;
    const before = readParts(draft);
    const revising = !!turn.example && !!before.intent && sourceMap === before.writtenFor;
    const propose = new ContractTool({
      name: PROPOSE_TOOL,
      description: revising ? "Propose a change from the selected answer. Pass only changed parts. The author sees a card before it is applied." : "Shows the author the whole app, as a card they apply; nothing is written until they do. Each part as setIntent, setGuidance, setTitle, setCatalogs and setStarters take it.",
      schema: {
        type: "object",
        properties: {
          ...PART_SCHEMAS,
          say: { type: "string", description: "One short sentence shown with the card, in the author's language." },
        },
        required: revising ? [] : ["title", "intent", "catalogs", "starters"],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(PROPOSE_TOOL);
        let text: string;
        const map = draft.map();
        if (!map) {
          text = `${PROPOSE_TOOL} was refused: ${NO_MAP}`;
        } else {
          try {
            if (sourceMap !== map.itemId) throw new Error("The open map changed while considering this request.");
            const proposal = checkProposal(revising ? { ...before, ...(args as Record<string, unknown>) } : args);
            if (revising && !changedParts(before, proposal).length) throw new Error("Nothing in this suggestion changes the app.");
            const id = proposals.add(proposal, turn.surfaceId, map.itemId, turn.example ? before : undefined);
            submission.surface = proposalCard(catalog, id, proposal, turn.surfaceId, !before.intent || before.writtenFor !== sourceMap, revising ? before : undefined);
            submission.said = sentenceOf(args);
            text = `Proposed as ${id}: ${proposal.title}. The author sees it and may apply it.`;
          } catch (error) {
            text = submission.attempts.refuse(PROPOSE_TOOL, error);
          }
        }
        report(PROPOSE_TOOL, text);
        return text;
      },
    });
    const tools = [
      send,
      propose,
      tool("setIntent", `Writes the app's intent: what the app is for, addressed to the app's assistant. At most ${MAX_INTENT_CHARACTERS} characters.`, "intent", (value) => {
        const intent = checkIntent(value);
        draft.setIntent(intent);
        return `The intent is now (${intent.length} characters): ${intent}`;
      }, submission),
      tool("setGuidance", "Replaces the app’s lasting answer preference, leaving the purpose unchanged.", "guidance", (value) => {
        if (value === undefined) throw new Error("guidance is missing; pass an empty string to remove it.");
        const guidance = checkGuidance(value);
        draft.setGuidance(guidance);
        return `The answer preference is now: ${guidance}`;
      }, submission),
      tool("setTitle", `Writes the app's title. At most ${MAX_TITLE_CHARACTERS} characters.`, "title", (value) => {
        const title = checkTitle(value);
        if (!title) throw new Error("title is empty; give the app a few words.");
        draft.setTitle(title);
        return `The title is now: ${title}`;
      }, submission),
      tool("setCatalogs", "Writes which catalogs the app's answers may draw with, beyond layout and the map's buttons, which every app has. The whole list each time; [] for none.", "catalogs", (value) => {
          const catalogs = checkCatalogs(value);
          draft.setCatalogs(catalogs);
          return `The catalogs are now: ${catalogs.join(", ") || "none"}`;
        }, submission),
      tool("setStarters", `Writes the questions the app opens with, shown to its users as buttons. The whole list each time; at most ${MAX_STARTERS}, each at most ${MAX_STARTER_CHARACTERS} characters.`, "starters", (value) => {
          const starters = checkStarters(value);
          draft.setStarters(starters);
          return `The starters are now: ${starters.map((text) => JSON.stringify(text)).join(", ") || "none"}`;
        }, submission),
    ];
    // Values are read, not guessed, and a catalog's fields described: the map package's own tools, over a session
    // of this map that nothing else uses.
    const open = draft.map();
    const reads = open?.port ? createMapSession(open.port, { describeFirst: mapSchema(open.layers).describeFirst }).tools({
      onCalled: (name, text) => {
        called.push(name);
        report(name, text);
      },
    }).filter((each) => each.name === VALUES_TOOL || each.name === "describeLayer") : [];
    return createTurnAgent({
      model, systemPrompt, tools: [...(turn.example ? [propose] : tools), ...reads],
      done: () => submission.surface !== null,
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
        const { ideas, question } = await offerAppIdeas(model, map, options.ideasLanguage, signal);
        const surface = ideas.length ? ideaChoices(catalog, ideas, turn.surfaceId) : [];
        options.onCalled?.(OFFER_IDEAS, ideas.length ? `Offered ${ideas.length} app direction(s).` : "Asked for more context.");
        return { text: question, surface, ideas, called: [OFFER_IDEAS] };
      }
      const submission: Submission = { surface: null, attempts: new Attempts(), called: [] };
      const pending = proposals.pending(map?.itemId);
      const message = buildBuilderTurnMessage({
        ...turn, map, title: draft.title(), intent: draft.intent(), guidance: draft.guidance(), catalogs: draft.catalogs(), starters: draft.starters(),
        elsewhere: map !== null && draft.intent() !== "" && draft.writtenFor() !== map.itemId,
        ...(pending ? { proposal: pending } : {}),
      });
      const result = await buildAgent(turn, submission).invoke({ messages: [new HumanMessage(message)] }, signal ? { signal } : undefined);
      const text = submission.surface ? submission.said ?? "" : lastText(result.messages as BaseMessage[]).trim();
      if (!text && !submission.surface && submission.called.length === 0) throw new Error("The turn ended with neither an answer nor a change.");
      return { text, surface: submission.surface ?? [], called: submission.called };
    },
  };
}
