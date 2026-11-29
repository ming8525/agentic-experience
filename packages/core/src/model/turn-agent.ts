/**
 * The harness both conversations run a turn in: the app's and the builder's.
 *
 * A turn is deepagents with the filesystem narrowed to `read_file` (an empty
 * tool list is not tool-free) and no `task`, which has no subagent to run, ended as soon as a tool has drawn its answer,
 * and reporting each round to the person waiting. A tool that submits
 * something the Host checks — a surface, an app written whole — is refused with what to
 * fix, a limited number of times per turn, in the same words in both.
 */

import { createDeepAgent, createFilesystemMiddleware, StateBackend, type CreateDeepAgentParams } from "deepagents/browser";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";

import { ArcGISResponsesModel } from "./arcgis-responses-model.js";
import type { ConnectionSettings } from "./dialogue-safety.js";
import type { UsageLabel } from "./model-usage.js";
import { reportRefusal } from "./refusals.js";
import { endWhen, reportActivity, withoutTools, type TurnActivity } from "./tool-loop.js";

/** Refused submissions a turn may make: an attempt, a correction, and one more. */
export const MAX_ATTEMPTS = 3;

/** Low enough that an oversized tool result is evicted to a file, not inlined. */
export const TOOL_RESULT_TOKEN_LIMIT = 1500;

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
  readonly model: CreateDeepAgentParams["model"];
  readonly systemPrompt: string;
  readonly tools: NonNullable<CreateDeepAgentParams["tools"]>;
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

export function createTurnAgent({ model, systemPrompt, tools, done, onActivity, usage }: TurnAgentOptions) {
  return createDeepAgent({
    model: turnModel(model, usage),
    systemPrompt,
    tools,
    subagents: [],
    middleware: [
      endWhen(done),
      reportActivity((activity) => onActivity?.(activity)),
      withoutTools(["task"]),
      createFilesystemMiddleware({ tools: ["read_file"], backend: new StateBackend(), toolTokenLimitBeforeEvict: TOOL_RESULT_TOKEN_LIMIT }),
    ],
  });
}
