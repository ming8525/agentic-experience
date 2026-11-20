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

import { createDeepAgent, createFilesystemMiddleware, StateBackend } from "deepagents/browser";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";

import type { ComponentApi, ComposedCatalog, SurfaceCheck } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, sentenceOf, SurfaceRefusal, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { absolutePaths, componentsOf, eventNames } from "@agentic-workspace/a2ui/tree.js";
import { ASK_ACTION } from "@agentic-workspace/chat/transcript.js";
import { ArcGISResponsesModel } from "@agentic-workspace/core/model/arcgis-responses-model.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ANY_ARGUMENTS, ContractTool, endWhen, lastText, reportActivity, type TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import {
  APP_CATALOGS, checkCatalogs, checkGuidance, checkIntent, checkStarters, checkTitle,
  MAX_INTENT_CHARACTERS, MAX_STARTER_CHARACTERS, MAX_STARTERS, MAX_TITLE_CHARACTERS, type AppCatalogName,
} from "@agentic-workspace/definition/app-definition.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { builderCatalog, builderQuestions } from "./builder-opening.js";
import { ideaChoices, offerAppIdeas, OFFER_IDEAS, type AppIdea } from "./builder-ideas.js";
import { buildBuilderSystemPrompt, buildBuilderTurnMessage, PROPOSE_TOOL, VALUES_TOOL, type BuilderMapContext, type BuilderTurnContext } from "./builder-prompt.js";
import { changedParts, readParts, type ChangeTarget } from "./builder-changes.js";
import { checkProposal, proposalCard, type ProposalTarget, type Proposals } from "./builder-proposal.js";

/** Low enough that nothing a tool says is evicted to a file; these replies are a sentence. */
const TOOL_RESULT_TOKEN_LIMIT = 1500;

/** Refused surfaces and proposals a turn may send before it is told to answer in words. */
const MAX_ATTEMPTS = 3;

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
  rejections: number;
  readonly called: string[];
}

export function createBuilderAgent(options: BuilderAgentOptions): BuilderAgent {
  const { draft, proposals } = options;
  const catalog = options.catalog ?? builderCatalog();
  const sendUi = createSendUi(builderQuestions.catalog, { macros: builderQuestions.macros, checks: [...builderQuestions.checks, onlyAsks, noBindings] });
  const systemPrompt = buildBuilderSystemPrompt({ sendTool: sendUi.name, uiContract: sendUi.prompt });
  const model = options.model ?? (() => {
    const { connection } = options;
    if (!connection) throw new Error("a builder agent needs a connection or an explicit model");
    return ArcGISResponsesModel.fromConnection(connection);
  })();

  function tool(name: string, description: string, property: string, propertySchema: object, write: (value: unknown) => string, { called }: Submission) {
    return new ContractTool({
      name,
      description,
      schema: {
        type: "object",
        properties: { [property]: propertySchema },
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
        options.onCalled?.(name, text.split("\n")[0] ?? "");
        return text;
      },
    });
  }

  function refuse(submission: Submission, name: string, error: unknown): string {
    submission.rejections += 1;
    const reason = error instanceof Error ? error.message : String(error);
    const advice = error instanceof SurfaceRefusal && error.advice ? ` ${error.advice}` : "";
    return submission.rejections < MAX_ATTEMPTS
      ? `${name} was refused, and nothing was shown: ${reason}.${advice} Call ${name} again, corrected.`
      : `${name} was refused, and nothing was shown: ${reason}. No attempts are left: answer the author in words.`;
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
          return refuse(submission, sendUi.name, error);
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
          title: { type: "string", maxLength: MAX_TITLE_CHARACTERS },
          guidance: { type: "string", maxLength: MAX_INTENT_CHARACTERS },
          intent: { type: "string", maxLength: MAX_INTENT_CHARACTERS },
          catalogs: { type: "array", items: { type: "string", enum: [...APP_CATALOGS] } },
          starters: { type: "array", maxItems: MAX_STARTERS, items: { type: "string", maxLength: MAX_STARTER_CHARACTERS } },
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
            text = refuse(submission, PROPOSE_TOOL, error);
          }
        }
        options.onCalled?.(PROPOSE_TOOL, text.split("\n")[0] ?? "");
        return text;
      },
    });
    const tools = [
      send,
      propose,
      tool("setIntent", `Writes the app's intent: what the app is for, addressed to the app's assistant. At most ${MAX_INTENT_CHARACTERS} characters.`, "intent", { type: "string", maxLength: MAX_INTENT_CHARACTERS }, (value) => {
        const intent = checkIntent(value);
        draft.setIntent(intent);
        return `The intent is now (${intent.length} characters): ${intent}`;
      }, submission),
      tool("setGuidance", "Replaces the app’s lasting answer preference, leaving the purpose unchanged.", "guidance", { type: "string", maxLength: MAX_INTENT_CHARACTERS }, (value) => {
        if (value === undefined) throw new Error("guidance is missing; pass an empty string to remove it.");
        const guidance = checkGuidance(value);
        draft.setGuidance(guidance);
        return `The answer preference is now: ${guidance}`;
      }, submission),
      tool("setTitle", `Writes the app's title. At most ${MAX_TITLE_CHARACTERS} characters.`, "title", { type: "string", maxLength: MAX_TITLE_CHARACTERS }, (value) => {
        const title = checkTitle(value);
        if (!title) throw new Error("title is empty; give the app a few words.");
        draft.setTitle(title);
        return `The title is now: ${title}`;
      }, submission),
      tool("setCatalogs", "Writes which catalogs the app's answers may draw with, beyond layout and the map's buttons, which every app has. The whole list each time; [] for none.", "catalogs",
        { type: "array", items: { type: "string", enum: [...APP_CATALOGS] } }, (value) => {
          const catalogs = checkCatalogs(value);
          draft.setCatalogs(catalogs);
          return `The catalogs are now: ${catalogs.join(", ") || "none"}`;
        }, submission),
      tool("setStarters", `Writes the questions the app opens with, shown to its users as buttons. The whole list each time; at most ${MAX_STARTERS}, each at most ${MAX_STARTER_CHARACTERS} characters.`, "starters",
        { type: "array", maxItems: MAX_STARTERS, items: { type: "string", maxLength: MAX_STARTER_CHARACTERS } }, (value) => {
          const starters = checkStarters(value);
          draft.setStarters(starters);
          return `The starters are now: ${starters.map((text) => JSON.stringify(text)).join(", ") || "none"}`;
        }, submission),
    ];
    // Values are read, not guessed: the map package's own tool, over a session of this map that nothing else uses.
    const open = draft.map();
    const reads = open?.port ? createMapSession(open.port).tools({
      onCalled: (name, text) => {
        called.push(name);
        options.onCalled?.(name, text.split("\n")[0] ?? "");
      },
    }).filter((each) => each.name === VALUES_TOOL) : [];
    return createDeepAgent({
      model,
      systemPrompt,
      tools: [...(turn.example ? [propose] : tools), ...reads],
      subagents: [],
      middleware: [
        // A turn that drew is done: its sentence came with the surface.
        endWhen(() => submission.surface !== null),
        reportActivity((activity) => options.onActivity?.(activity)),
        createFilesystemMiddleware({ tools: ["read_file"], backend: new StateBackend(), toolTokenLimitBeforeEvict: TOOL_RESULT_TOKEN_LIMIT }),
      ],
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
      const submission: Submission = { surface: null, rejections: 0, called: [] };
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
