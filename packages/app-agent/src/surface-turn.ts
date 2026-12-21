/**
 * One run of an agent that answers through `send_ui`: the app agent
 * (`app-agent.ts`) and the surface agent (`surface-agent.ts`). What is
 * the same for both is here: the turn harness (`createTurnAgent`), the
 * session's tools, the compile-and-check of `send_ui` and its repair within
 * the run. What a call is accepted as is each agent's own.
 *
 * `send_ui` takes A2UI Express and refuses with what to fix, so the model
 * repairs it inside the same run. Compiling and the catalog's own checks are
 * `@a2ui/agent`'s; the checks of each catalog part come with it
 * (`ComposedCatalog.checks`); what is checked for a map app is listed here,
 * each where it lives, as it stands today and open to change with live runs:
 *
 * - the surface binds the results the session holds, by paths and columns
 *   they have, and writes no data (`result-bindings.ts`);
 * - a button names an action something answers (`actions.ts`);
 * - a filter control's options are a breakdown's rows (`filter-control.ts`), which also gives it its actions;
 * - a row's checkbox stands in a template over feature rows (`row-check.ts`), which also gives it its state and actions;
 * - an `arcade` value is a tone in a row, and gives one for every row it will draw (`arcade-check.ts`).
 */

import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { sentenceOf, SurfaceRefusal, type AgentToRendererMessage, type SendUi } from "@agentic-workspace/a2ui/express.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { UsageLabel } from "@agentic-workspace/core/model/model-usage.js";
import { ContractTool, ANY_ARGUMENTS, lastText, type TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import { Attempts, createTurnAgent, MAX_ATTEMPTS, modelFor } from "@agentic-workspace/core/model/turn-agent.js";
import type { KeptCondition, MapResult, ReadingQuestion, Replacing, ReplyScope } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { answerSendUi } from "./answer-checks.js";
import { surfaceTargets } from "./result-bindings.js";
import { TurnError } from "@agentic-workspace/core/model/turn-error.js";

/** What either agent is made with. */
export interface SurfaceTurnOptions {
  /** What answers are drawn with; the agent needs its schemas, not its implementations. */
  readonly catalog: ComposedCatalog<ComponentApi>;
  readonly session: MapSession;
  /** What the app is for: the binding's intent, written by the builder. */
  readonly intent: string;
  readonly guidance?: string;
  readonly connection?: ConnectionSettings;
  /** Overrides the transport. Tests pass a scripted model. */
  readonly model?: BaseLanguageModel;
  /** Every tool call, with the first line of what the model was told. */
  onCalled?(name: string, summary: string): void;
  /** Each model call and tool call as it starts. */
  onActivity?(activity: TurnActivity): void;
}

/** What one accepted `send_ui` call made: its surface, the Express it came from, and what the agent makes of it. */
export type Made<T> = { readonly messages: readonly AgentToRendererMessage[]; readonly ui?: string } & T;

/** A query asked as the model's own queryFeatures call would be: its result, or why not; for a change, with the query it replaces. */
export type Ask = (query: Readonly<Record<string, unknown>>, replacing?: Replacing) => Promise<MapResult>;

/** One run, as an agent asks for it. */
export interface SurfaceRun<T> {
  /** The run's message: what the model is asked. */
  readonly message: string;
  /** `send_ui`'s parameters, as this agent's calls take them. */
  readonly parameters: object;
  /** What a call is accepted as, or throws what to fix. */
  accept(args: unknown, ask: Ask): Made<T> | Promise<Made<T>>;
  /** What the model is told of an accepted call. */
  acceptedReply(made: Made<T>): string;
  /**
   * Advice on an accepted call, given once: the run goes on, the call kept, and the model may send again. What it sends
   * next, if accepted, is made instead; if it answers in words or is refused to the end, the call kept is made.
   */
  advise?(made: Made<T>): string | undefined;
  /** The answer a reply is about, which every query and surface stays within. */
  readonly scope?: ReplyScope | undefined;
  /** This agent's own tools, beside `send_ui` and the session's. */
  readonly tools?: readonly ContractTool[];
}

/** How a run went. */
export interface PlayedRun<T> {
  readonly text: string;
  /** The accepted call, its surface with what the app puts in (`SendUiOptions.complete`), or null when the run answered in words. */
  readonly made: Made<T> | null;
  /** This run's results, in order. */
  readonly results: readonly MapResult[];
  /** The successful operations of the run. */
  readonly targets: readonly string[];
  readonly called: readonly string[];
  /** What the filters the model set kept of earlier questions. */
  readonly kept: readonly KeptCondition[];
  /** The advice given, and whether what was made is what was sent after it; if not, what the model answered it. */
  readonly advised?: { readonly advice: string; readonly sentAgain: boolean; readonly reply?: string };
  /**
   * What the user is asked before the question is answered (`MapSessionHooks.onQuestion`): the run ended there, and nothing
   * it made is drawn, so `made` is null and `text` empty.
   */
  readonly question?: readonly ReadingQuestion[];
}

export interface SurfaceTurn {
  readonly sendUi: SendUi;
  play<T>(run: SurfaceRun<T>, systemPrompt: string, signal?: AbortSignal): Promise<PlayedRun<T>>;
}

/** The harness both agents run on, for `what` ("an app agent") as a missing connection names it, its turns labelled `usage`. */
export function createSurfaceTurn(options: SurfaceTurnOptions, what: string, usage: UsageLabel): SurfaceTurn {
  const { session } = options;
  const sendUi = answerSendUi(options.catalog, session);
  const model = modelFor(options.model, options.connection, what);

  return {
    sendUi,
    async play(run, systemPrompt, signal) {
      type T = Parameters<typeof run.acceptedReply>[0];
      const attempts = new Attempts(usage);
      const results: MapResult[] = [];
      const targets = new Set<string>();
      const called: string[] = [];
      const kept: KeptCondition[] = [];
      let replacing: Replacing | undefined;
      let made: PlayedRun<T>["made"] = null;
      let said: string | undefined;
      let question: ReadingQuestion[] | undefined;
      // The call advice was given on, kept until another is accepted.
      let advised: { advice: string; made: NonNullable<PlayedRun<T>["made"]>; said: string | undefined } | undefined;
      const { scope } = run;

      const tools = session.tools({
        onResult: (result) => results.push(result),
        onTarget: (handle) => targets.add(handle),
        onKept: (each) => kept.push(...each),
        onQuestion: (asked) => { (question ??= []).push(...asked); },
        replacing: () => replacing,
        onCalled: (name, text) => {
          called.push(name);
          options.onCalled?.(name, text.split("\n")[0] ?? "");
        },
      }, scope);

      const ask: Ask = async (query, replaced) => {
        const before = results.length;
        replacing = replaced;
        const reply = String(await tools.find((tool) => tool.name === "queryFeatures")!.invoke({ ...query }).finally(() => { replacing = undefined; }));
        const result = results[before];
        if (!result) throw new Error(reply);
        if (result.unheld) throw new Error(`it matched nothing. ${result.unheld.join(" ")}`);
        return result;
      };

      const send = new ContractTool({
        name: sendUi.name,
        description: sendUi.description,
        schema: run.parameters as unknown as typeof ANY_ARGUMENTS,
        func: async (args: unknown) => {
          let accepted: Made<T>;
          try {
            accepted = await run.accept(args, ask);
            if (scope) {
              const outside = surfaceTargets(accepted.messages, session.results).find((handle) => !scope.allows(handle));
              if (outside) throw new Error(scope.refusal(outside));
            }
          } catch (error) {
            return attempts.refuse(sendUi.name, error, error instanceof SurfaceRefusal ? error.advice : undefined);
          }
          const advice = advised ? undefined : run.advise?.(accepted);
          if (advice) {
            advised = { advice, made: accepted, said: sentenceOf(args) };
            return advice;
          }
          made = accepted;
          said = sentenceOf(args);
          // The run ends here (`endWhen`): the sentence came with the surface.
          return run.acceptedReply(accepted);
        },
      });

      const agent = createTurnAgent({
        model, systemPrompt, tools: [send, ...tools, ...run.tools ?? []], usage,
        // A question ends it as an accepted surface does: the user is asked before anything is answered.
        done: () => made !== null || question !== undefined,
        onActivity: (activity) => options.onActivity?.(activity),
      });
      const result = await agent.invoke({ messages: [new HumanMessage(run.message)] }, signal ? { signal } : undefined);
      // Clarified first, then answered: what else the run made is not drawn, nor any words it wrote on the way.
      if (question) return { text: "", made: null, results, targets: [], called, kept: [], question };
      const sentAgain = made !== null;
      const reply = !sentAgain && advised ? lastText(result.messages as BaseMessage[]).trim() : "";
      if (made === null && advised) {
        made = advised.made;
        said = advised.said;
      }
      const text = made ? said ?? "" : lastText(result.messages as BaseMessage[]).trim();
      if (made === null && attempts.exhausted) {
        throw new TurnError(`The model could not produce a surface this app accepts within ${MAX_ATTEMPTS} attempts.`, attempts.reasons.at(-1));
      }
      if (!text && made === null) throw new TurnError("The turn ended with neither an answer nor a surface.");
      return { text, made, results, targets: [...targets], called, kept, ...(advised ? { advised: { advice: advised.advice, sentAgain, ...(reply ? { reply } : {}) } } : {}) };
    },
  };
}
