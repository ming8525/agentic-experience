/**
 * Plays one turn: decides what to run, runs it, and draws the result.
 *
 * The agent used to have exactly one tool — the catalog's
 * `send_ui_to_client` — and the app chose the capability before asking it for
 * a component tree. That left the gap this slice closes: nothing turned a
 * sentence into a call, so every app's front door was a console of one button
 * per capability. The scope's read capabilities are now tools alongside the
 * send tool, and the turn is one agent loop rather than a dispatch step and a
 * generation step.
 *
 * The Host is untouched by that. A tool call enters `invoke` exactly where a
 * click does — see `capability-tools.ts` for why that is enough, and for why
 * writes are not mounted yet.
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

import type { ScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import {
  assertNoAgentDataWrites,
  assertReferencedComponentsExist,
  assertWhatYouSeeIsWhatYouSubmit,
  type ComponentDefinition,
} from "@agentic-workspace/core/a2ui/regions.js";
import type { AppScope } from "@agentic-workspace/core/scope/contract.js";
import { ArcGISResponsesModel } from "@agentic-workspace/core/model/arcgis-responses-model.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { MethodSpec } from "@agentic-workspace/core/capability/contract.js";
import type { InvokeResult } from "@agentic-workspace/core/capability/host.js";
import { buildSurfaceSystemPrompt, buildTurnMessage, type TurnContext } from "./surface-prompt.js";
import { ANY_ARGUMENTS, ContractTool, lastText } from "@agentic-workspace/core/model/tool-loop.js";
import { createCapabilityTools } from "./capability-tools.js";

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

/**
 * When a tool result goes to a file instead of into the context.
 *
 * The middleware's default is 20000 tokens — about 80 KB — which no provider
 * here comes near, so at the default the eviction path is dead code and we
 * would learn nothing about it. At 1500 an ordinary result (a dozen
 * restaurants is around 1 KB) stays inline and the turn costs one round trip,
 * while a result large enough to be a problem lands in
 * `/large_tool_results/` with the path in its place.
 */
export const TOOL_RESULT_TOKEN_LIMIT = 1500;

export interface SurfaceAgentOptions {
  readonly scope: AppScope;
  readonly scoped: ScopedCatalog;
  readonly connection?: ConnectionSettings;
  /** Paths a submit action may carry without being displayed. */
  readonly identityPaths?: readonly string[];
  /** Routed to the Host with `origin: "agent"`, for the capability tools. */
  invoke(name: string, args: Record<string, unknown>): InvokeResult;
  /** Every accepted capability call, so the runner can ingest its writes. */
  onCalled?(method: MethodSpec, messages: readonly SpecA2UIMessage[]): void;
  /**
   * Overrides the transport. Tests pass a scripted model so the plumbing —
   * the forced tool choice, catalog validation, the app's rules and the
   * repair loop — can fail on its own terms rather than inside a live call.
   */
  readonly model?: BaseLanguageModel;
}

export interface TurnOutcome {
  /** The assistant's sentence for the user. */
  readonly text: string;
  /** The surface, or empty when the turn answered in words alone. */
  readonly messages: readonly SpecA2UIMessage[];
  /**
   * Capabilities this turn ran, in order — the click's first, if there was
   * one, then the model's. Not "what the model called": the caller needs to
   * know whether the data model moved, and a click moves it without the
   * model being involved at all.
   */
  readonly called: readonly string[];
}

export interface SurfaceAgent {
  generate(turn: TurnContext, signal?: AbortSignal): Promise<TurnOutcome>;
  readonly systemPrompt: string;
}

/** What one `generate` call learns from the model, and nothing across calls. */
interface Submission {
  /** The last surface that passed every check. Null until one does. */
  accepted: SpecA2UIMessage[] | null;
  /** One entry per refused submission, in order. */
  readonly rejections: string[];
  /** Capabilities the model ran this turn, in order. */
  readonly called: string[];
}

/*
 * Why nothing is forced any more, and what replaced the guarantee.
 *
 * Forcing the send tool used to be right: it was the only tool, so a turn
 * without a surface was a failed turn, and forcing it made the failure
 * impossible rather than merely detectable.
 *
 * It cannot survive capability tools. `forceTool` pins the choice on every
 * model call, so the first force after the first capability call would end
 * composition — the model could never make a second call whose argument came
 * out of the first, which is the whole reason the capabilities are tools. And
 * the force cannot be made conditional on "the model is done calling", because
 * `wrapModelCall` decides before the model answers, not after.
 *
 * So the rule "data changed ⇒ the screen is redrawn" moves from prevented to
 * *enforced after the fact*: a turn that called a capability and submitted no
 * surface throws, and the runner shows that instead of leaving a stale screen
 * next to fresh data. Weaker in one specific way, and worth naming — a model
 * that simply forgets to draw now costs a failed turn instead of being nudged
 * mid-loop. How often that happens is one of the things this slice measures;
 * if it is common the answer is a nudge in the prompt, not a force that
 * would take composition away again.
 */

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

  /**
   * The one thing the upstream refusal says that is not enough.
   *
   * `child` and `children` hold *another component's id*, and the schema says
   * so plainly. The normalizer's accepted-property list does not: it flattens
   * the type and offers `"child" (required): string`. A model that wrote
   * `Button { label: "Menu" }` reads that and writes
   * `Button { child: "Menu" }` — a repair that satisfies the schema it was
   * just refused by and renders an empty button, because until
   * `assertReferencedComponentsExist` nothing checked that the id resolved.
   *
   * So this is not a line that repeats what beta.11 already says well. It is
   * the sentence the flattened type drops, and it is added only when the
   * refusal is about one of those properties.
   */
  const REFERENCE_ADVICE = `${scoped.referenceProperties.join(" and ")} hold the id of another component in the`
    + " same components array, never text. For a labelled button, define a Text component with its own id and"
    + ' point the button at it: { id: "menuBtn", component: "Button", child: "menuBtnLabel", action: ... } beside'
    + ' { id: "menuBtnLabel", component: "Text", text: "..." }.';

  /** The advice above, but only for a refusal that is actually about one. */
  function referenceAdvice(error: unknown): string | undefined {
    const reason = error instanceof Error ? error.message : String(error);
    const mentioned = scoped.referenceProperties.some((property) => reason.includes(`/${property}`)
      || reason.includes(`"${property}"`));
    return mentioned ? REFERENCE_ADVICE : undefined;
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
          return refuse(submission, error, referenceAdvice(error));
        }

        // The checks the hand-written turns are held to, and the ones
        // tool-mode cannot make: it has no idea which data-model regions
        // belong to the Host, or which paths this app must display, or that a
        // component id has to resolve.
        const components = messages.flatMap((message) =>
          "updateComponents" in message ? message.updateComponents.components : []) as ComponentDefinition[];
        try {
          assertReferencedComponentsExist(components, scoped.referenceProperties);
        } catch (error) {
          return refuse(submission, error, REFERENCE_ADVICE);
        }
        try {
          assertNoAgentDataWrites(messages);
        } catch (error) {
          return refuse(submission, error,
            "Remove that updateDataModel message. The Host has already written the data at the paths the turn message lists; bind to those paths instead of sending values of your own.");
        }
        try {
          assertWhatYouSeeIsWhatYouSubmit(components, { identityPaths });
        } catch (error) {
          return refuse(submission, error,
            "Either add a component that displays that path on this surface, or drop it from the button's action.event.context. A user may only submit what they can see.");
        }

        submission.accepted = messages;
        return "Surface accepted and ready to show. Do not call send_ui_to_client again; reply with one short sentence for the user.";
      },
    });

    const capabilities = createCapabilityTools({
      methods: scope.methods,
      invoke: (name, args) => options.invoke(name, args),
      onCalled: (method, messages) => {
        submission.called.push(method.name);
        options.onCalled?.(method, messages);
      },
    });

    // Beyond these, the standard middleware registers ls, read_file,
    // write_file, edit_file, delete, glob, grep and task. The allowlist below
    // is the narrowest the middleware permits (`read_file` is mandatory) and
    // `task` comes from the subagent middleware regardless, so the floor is
    // those two, pointed at an empty in-memory backend.
    //
    // `read_file` is no longer only a floor to be tolerated. The middleware
    // evicts any tool result over `toolTokenLimitBeforeEvict * 4` characters
    // to a file and leaves the path in its place, and `read_file` is how the
    // model gets it back — which is what lets a capability return its whole
    // result instead of a hand-written summary. The default limit is 20000
    // tokens, about 80 KB, far above anything a provider here produces; left
    // there the mechanism would never run at all. Lowered so that an
    // unusually large result evicts and an ordinary one does not.
    return createDeepAgent({
      model,
      systemPrompt,
      tools: [send, ...capabilities],
      subagents: [],
      middleware: [
        createFilesystemMiddleware({
          tools: ["read_file"],
          backend: new StateBackend(),
          toolTokenLimitBeforeEvict: TOOL_RESULT_TOKEN_LIMIT,
        }),
      ],
    });
  }

  return {
    systemPrompt,
    async generate(turn, signal) {
      // Built per turn: the tool handlers close over this turn's submission,
      // and nothing about one turn may leak into the next.
      const submission: Submission = { accepted: null, rejections: [], called: [] };
      const result = await buildAgent(turn, submission).invoke(
        { messages: [new HumanMessage(buildTurnMessage(turn))] },
        signal ? { signal } : undefined,
      );
      const text = lastText(result.messages as BaseMessage[]).trim();

      // A turn that ran nothing is allowed to answer in words: the model is
      // asking which restaurant, or answering something the screen already
      // says. A turn that ran something is not — the data model has moved and
      // the surface has to move with it.
      //
      // `turn.ran` counts. It is the click case, where the app invoked the
      // capability before the model was asked anything, so `called` is empty
      // and the data moved anyway. Leaving it out made a click that fetched
      // new results and drew nothing a silent stale screen, which is the
      // exact failure this check exists to prevent — found by clicking a
      // button in the browser, not by any test here.
      const moved = [...(turn.ran ? [turn.ran.method.name] : []), ...submission.called];
      if (submission.accepted === null && moved.length > 0) {
        throw new SurfaceGenerationError(
          submission.rejections.length === 0
            ? `This turn ran ${moved.join(", ")} and then ended without drawing the result.`
            : `The model could not produce a surface this app accepts within ${MAX_SURFACE_ATTEMPTS} attempts.`,
          submission.rejections.at(-1) ?? text,
        );
      }
      return { text, messages: submission.accepted ?? [], called: moved };
    },
  };
}
