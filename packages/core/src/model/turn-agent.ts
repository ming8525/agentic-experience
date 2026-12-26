/**
 * The harness both conversations run a turn in: the app's and the builder's.
 *
 * A turn is LangChain's agent loop with only the tools it is given, ended as
 * soon as a tool has drawn its answer, and reporting each round to the person
 * waiting. A tool's reply reaches the model whole: replies are bounded where
 * they are written (`map/src/schema-index.ts`, `map/src/session/replies.ts`). A tool that submits
 * something the Host checks — a surface, an app written whole — is refused with what to
 * fix, a limited number of times per turn, in the same words in both.
 */

import { createAgent, type CreateAgentParams } from "langchain";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";

import { ArcGISResponsesModel } from "./arcgis-responses-model.js";
import type { ConnectionSettings } from "./dialogue-safety.js";
import { LONG_REPLY_CHARACTERS, longRepliesWatched, reportLongReply, type UsageLabel } from "./model-usage.js";
import { reportRefusal } from "./refusals.js";
import { endWhen, measureReplies, reportActivity, type TurnActivity } from "./tool-loop.js";
import { TurnError } from "./turn-error.js";

/** Refused submissions a turn may make: an attempt, a correction, and one more. */
export const MAX_ATTEMPTS = 3;

/**
 * Graph steps a turn may take, three a model round: 33 rounds, one tool call
 * each (the transport asks for no parallel calls). Twice the most tools a whole
 * builder evaluation run has called (16), so a turn stopped here is a model
 * calling tools without end.
 */
export const TURN_STEP_LIMIT = 100;

/** The model a conversation was given, or the transport for its connection. */
export function modelFor<M extends BaseLanguageModel>(model: M | undefined, connection: ConnectionSettings | undefined, who: string): M | ArcGISResponsesModel {
  if (model) return model;
  if (!connection) throw new Error(`${who} needs a connection or an explicit model`);
  return ArcGISResponsesModel.fromConnection(connection);
}

/** One turn's refused submissions, and what the model is told after each. */
export class Attempts {
  readonly reasons: string[] = [];

  /** `usage`: whose turn it is, for the refusals reported in development (`refusals.ts`). */
  constructor(private readonly usage?: UsageLabel) {}

  get exhausted(): boolean {
    return this.reasons.length >= MAX_ATTEMPTS;
  }

  refuse(tool: string, error: unknown, advice?: string): string {
    const reason = error instanceof Error ? error.message : String(error);
    this.reasons.push(reason);
    reportRefusal({ ...this.usage, tool, reason });
    const remaining = MAX_ATTEMPTS - this.reasons.length;
    return [
      `${tool} was not accepted (attempt ${this.reasons.length} of ${MAX_ATTEMPTS}), and nothing was shown.`,
      `What is wrong: ${reason}`,
      ...(advice ? [`What to do: ${advice}`] : []),
      remaining > 0
        ? `Call ${tool} again, corrected, changing only what this message names. ${remaining} attempt${remaining === 1 ? "" : "s"} left.`
        : `No attempts are left. Do not call ${tool} again; answer in words.`,
    ].join("\n");
  }
}

export interface TurnAgentOptions {
  readonly model: CreateAgentParams["model"];
  readonly systemPrompt: string;
  readonly tools: NonNullable<CreateAgentParams["tools"]>;
  /** A turn that drew is done: its sentence came with what it drew. */
  done(): boolean;
  onActivity?(activity: TurnActivity): void;
  /** Whose turn it is, for the usage record: the transport counts the turn's rounds under it. */
  readonly usage?: UsageLabel;
}

/** The model for one turn: the transport, labelled for the usage record; any other model as it is. */
export function turnModel<M>(model: M, usage: UsageLabel | undefined): M | ArcGISResponsesModel {
  return usage && model instanceof ArcGISResponsesModel ? model.forTurn(usage) : model;
}

/** A turn's agent: `invoke` ends in a `TurnError` naming the tools it kept calling, should it run out of steps. */
export function createTurnAgent({ model, systemPrompt, tools, done, onActivity, usage }: TurnAgentOptions) {
  const called: string[] = [];
  const agent = createAgent({
    model: turnModel(model, usage),
    systemPrompt,
    tools,
    middleware: [
      endWhen(done),
      reportActivity((activity) => {
        if (activity.kind === "tool") called.push(activity.name);
        onActivity?.(activity);
      }),
      measureReplies(LONG_REPLY_CHARACTERS, longRepliesWatched, (tool, characters) => reportLongReply({ ...usage, tool, characters })),
    ],
  }).withConfig({ recursionLimit: TURN_STEP_LIMIT });
  return {
    invoke: (...args: Parameters<typeof agent.invoke>) => agent.invoke(...args).catch((error: unknown) => {
      if (!(error instanceof Error && error.name === "GraphRecursionError")) throw error;
      const last = [...new Set(called.slice(-6))].join(", ");
      throw new TurnError(`The turn was stopped after ${TURN_STEP_LIMIT} steps: the model kept calling tools (${called.length} calls) without finishing.`,
        last ? `last called: ${last}` : undefined);
    }),
  };
}
