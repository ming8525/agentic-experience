/**
 * Generates one turn's surface with a model.
 *
 * The agent has exactly one tool: the catalog's `send_ui_to_client`. The app
 * still decides which service method runs and the Host still writes the data;
 * the only thing delegated here is the component tree.
 *
 * The tool is what makes a bad surface recoverable. When generation was prose
 * plus an `<a2ui-json>` envelope, every rejection was terminal — the app fell
 * back to a hand-written turn and the model never learned what was wrong. A
 * rejected tool call comes back to the model as a tool result it can read and
 * repair inside the same turn. Only the last accepted submission is ingested,
 * so an intermediate surface that failed never reaches the runtime.
 *
 * It is built on `deepagents/browser` because the builder side will need the
 * harness and there is no reason for the two halves to differ. Filesystem,
 * skills, planning and subagents are all unused at this depth.
 */

import { createDeepAgent, createFilesystemMiddleware, StateBackend } from "deepagents/browser";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";

import type { ScopedCatalog } from "../a2ui/scoped-catalog.js";
import { assertNoAgentDataWrites, assertWhatYouSeeIsWhatYouSubmit, type ComponentDefinition } from "../a2ui/regions.js";
import type { AppScope } from "../scope/contract.js";
import { ArcGISResponsesModel } from "./arcgis-responses-model.js";
import type { ConnectionSettings } from "./dialogue-safety.js";
import { buildSurfaceSystemPrompt, buildTurnMessage, type TurnContext } from "./surface-prompt.js";
import { ANY_ARGUMENTS, ContractTool, forceTool, lastText } from "./tool-loop.js";

/**
 * How many submissions one turn may make. Three is enough for the repair the
 * loop exists for — a first attempt, a correction, and one more if the
 * correction broke something else — and short enough that a model which
 * cannot satisfy the catalog fails in one extra round trip rather than
 * burning the graph's recursion budget.
 */
export const MAX_SURFACE_ATTEMPTS = 3;

export class SurfaceGenerationError extends Error {
  constructor(message: string, readonly detail?: string) {
    super(message);
  }
}

export interface SurfaceAgentOptions {
  readonly scope: AppScope;
  readonly scoped: ScopedCatalog;
  readonly connection?: ConnectionSettings;
  /** Paths a submit action may carry without being displayed. */
  readonly identityPaths?: readonly string[];
  /**
   * Overrides the transport. Tests pass a scripted model so the plumbing —
   * the forced tool choice, catalog validation, the app's rules and the
   * repair loop — can fail on its own terms rather than inside a live call.
   */
  readonly model?: BaseLanguageModel;
}

export interface SurfaceAgent {
  /** The assistant's conversational text and the surface it emitted. */
  generate(turn: TurnContext, signal?: AbortSignal): Promise<{
    readonly text: string;
    readonly messages: SpecA2UIMessage[];
  }>;
  readonly systemPrompt: string;
}

/** What one `generate` call learns from the model, and nothing across calls. */
interface Submission {
  /** The last surface that passed every check. Null until one does. */
  accepted: SpecA2UIMessage[] | null;
  /** One entry per refused submission, in order. */
  readonly rejections: string[];
}

/**
 * The send tool is forced until the turn has a surface, because a turn without
 * one is a failed turn. The builder's tool is deliberately not forced — see
 * `forceTool` in tool-loop.ts.
 */
function surfaceSubmitted(submission: Submission): boolean {
  return submission.accepted !== null || submission.rejections.length >= MAX_SURFACE_ATTEMPTS;
}

export function createSurfaceAgent(options: SurfaceAgentOptions): SurfaceAgent {
  const { scope, scoped, connection } = options;
  const systemPrompt = buildSurfaceSystemPrompt({ scope });
  const identityPaths = options.identityPaths ?? [];

  const model = options.model ?? (() => {
    if (!connection) throw new Error("a surface agent needs a connection or an explicit model");
    return new ArcGISResponsesModel({
      baseURL: connection.baseURL,
      model: connection.model,
      // Read per call so a reconnect is picked up without rebuilding the
      // agent, and so the token is never captured in agent config or in
      // message history.
      getArcGISToken: () => connection.token,
    });
  })();

  /**
   * Refuses a submission by telling the model how to fix it.
   *
   * This text is the whole mechanism, so it is written for the reader it has:
   * what was refused, the component id or path that caused it, the concrete
   * edit to make instead, and how many attempts are left. A developer log
   * line here would be a rejection the model cannot act on.
   *
   * `advice` is for refusals whose reason is about this app rather than about
   * A2UI — the two rules below, which no catalog message could prescribe.
   *
   * The catalog branch no longer carries one. Up to 0.0.1-beta.10 it had to:
   * an unknown component was answered with "Register it in the catalog
   * descriptor", addressed to whoever builds the catalog rather than to the
   * model submitting into it, and a wrong function argument never named the
   * accepted arguments. 0.0.1-beta.11 answers both in a form the model can act
   * on — it lists the available components, and lists a function's accepted
   * properties with their types — so a line of ours would only repeat it.
   */
  function refuse(submission: Submission, error: unknown, advice?: string): string {
    const reason = error instanceof Error ? error.message : String(error);
    submission.rejections.push(reason);
    const remaining = MAX_SURFACE_ATTEMPTS - submission.rejections.length;
    return [
      `This surface was not accepted (attempt ${submission.rejections.length} of ${MAX_SURFACE_ATTEMPTS}). It has not been shown to the user.`,
      `What is wrong: ${reason}`,
      ...(advice ? [`What to do: ${advice}`] : []),
      remaining > 0
        ? `Call send_ui_to_client again with the whole corrected surface, changing only what this message names. ${remaining} attempt${remaining === 1 ? "" : "s"} left.`
        : "No attempts are left. Do not call send_ui_to_client again; reply with plain text saying you could not build the screen.",
    ].join("\n");
  }

  function buildAgent(turn: TurnContext, submission: Submission) {
    const send = new ContractTool({
      name: scoped.sendTool.name,
      description: scoped.sendTool.description,
      schema: scoped.sendTool.parameters as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        let messages: SpecA2UIMessage[];
        try {
          messages = scoped.parseToolArguments(args, turn.surfaceId);
        } catch (error) {
          return refuse(submission, error);
        }

        // The checks the hand-written turns are held to, and the ones
        // tool-mode cannot make: it has no idea which data-model regions
        // belong to the Host, or which paths this app must display.
        try {
          assertNoAgentDataWrites(messages);
        } catch (error) {
          return refuse(submission, error,
            "Remove that updateDataModel message. The Host has already written the data at the paths the turn message lists; bind to those paths instead of sending values of your own.");
        }
        try {
          const components = messages.flatMap((message) =>
            "updateComponents" in message ? message.updateComponents.components : []) as ComponentDefinition[];
          assertWhatYouSeeIsWhatYouSubmit(components, { identityPaths });
        } catch (error) {
          return refuse(submission, error,
            "Either add a component that displays that path on this surface, or drop it from the button's action.event.context. A user may only submit what they can see.");
        }

        submission.accepted = messages;
        return "Surface accepted and ready to show. Do not call send_ui_to_client again; reply with one short sentence for the user.";
      },
    });

    // The send tool is not the only one the model sees: the standard
    // middleware registers ls, read_file, write_file, edit_file, delete,
    // glob, grep and task. The allowlist below is the narrowest the
    // middleware permits (`read_file` is mandatory) and `task` comes from the
    // subagent middleware regardless, so the floor is those two, pointed at
    // an empty in-memory backend. The prompt no longer argues with them:
    // while the surface is outstanding the forced tool choice makes them
    // unreachable, and afterwards the model has nothing left to do but write
    // a sentence.
    return createDeepAgent({
      model,
      systemPrompt,
      tools: [send],
      subagents: [],
      middleware: [
        createFilesystemMiddleware({ tools: ["read_file"], backend: new StateBackend() }),
        forceTool(scoped.sendTool.name, () => surfaceSubmitted(submission)),
      ],
    });
  }

  return {
    systemPrompt,
    async generate(turn, signal) {
      // Built per turn: the tool handler and the tool-choice gate both close
      // over this turn's submission, and nothing about one turn may leak into
      // the next.
      const submission: Submission = { accepted: null, rejections: [] };
      const result = await buildAgent(turn, submission).invoke(
        { messages: [new HumanMessage(buildTurnMessage(turn))] },
        signal ? { signal } : undefined,
      );

      if (submission.accepted === null) {
        throw new SurfaceGenerationError(
          submission.rejections.length === 0
            ? "The model ended the turn without submitting a surface."
            : `The model could not produce a surface this app accepts within ${MAX_SURFACE_ATTEMPTS} attempts.`,
          submission.rejections.at(-1) ?? lastText(result.messages as BaseMessage[]),
        );
      }
      return { text: lastText(result.messages as BaseMessage[]).trim(), messages: submission.accepted };
    },
  };
}
