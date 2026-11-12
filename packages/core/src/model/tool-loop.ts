/**
 * The agent shape both halves of this app use.
 *
 * Each half is one tool, a schema the model generates against, a handler that
 * judges the call, and a refusal the model can repair from inside the same
 * turn. The surface agent proved that shape; the builder agent is the same
 * thing over a different tool, and the three pieces below are what would
 * otherwise be copied between them.
 *
 * What is *not* here is the difference that matters: the surface agent forces
 * its tool, because a turn without a surface is a failed turn, and the builder
 * does not, because a turn that asks a question is often the right one. That is
 * why `forceTool` takes a predicate rather than owning the policy.
 */

import type { CreateDeepAgentParams } from "deepagents/browser";
import type { BaseMessage } from "@langchain/core/messages";
import { DynamicStructuredTool, type ToolRunnableConfig } from "@langchain/core/tools";

export type AgentMiddleware = NonNullable<CreateDeepAgentParams["middleware"]>[number];
type ModelCall = Parameters<NonNullable<AgentMiddleware["wrapModelCall"]>>[0];

/** Accepts any arguments; the handler is what decides whether they are good. */
export const ANY_ARGUMENTS = { type: "object", additionalProperties: true } as const;

/**
 * A tool whose declared schema is the model's contract, not an input filter.
 *
 * `DynamicStructuredTool` runs every JSON-Schema input through
 * `@cfworker/json-schema` on entry. For the surface tool that resolver cannot
 * even load the generated schema — its `#/$defs/catalog/functions/...`
 * references sit under a non-keyword, so they are never registered — and it
 * throws out of the whole run before the handler is reached. Resolved, it would
 * still be the wrong gate: a schema violation would die as an exception instead
 * of coming back as something the model can repair.
 *
 * So the contract is what the model is given and the handler is what judges the
 * call. The swap is held only across the validation the base class does on
 * entry; concurrent calls would see the permissive schema, which is the intent
 * either way.
 */
export class ContractTool extends DynamicStructuredTool<typeof ANY_ARGUMENTS> {
  override async call(arg: never, config?: ToolRunnableConfig, tags?: string[]) {
    const contract = this.schema;
    this.schema = ANY_ARGUMENTS;
    try {
      return await super.call(arg, config, tags);
    } finally {
      this.schema = contract;
    }
  }
}

/**
 * Forces one tool until `done`, then stops forcing.
 *
 * Forcing for a whole loop never terminates: the model cannot answer with text,
 * so it resubmits until the graph's recursion limit. Releasing the choice is
 * what lets the loop end on the model's own last message.
 */
export function forceTool(toolName: string, done: () => boolean): AgentMiddleware {
  return {
    name: "ForceToolChoice",
    wrapModelCall: (request: ModelCall, handler) => {
      // LangChain types `toolChoice` as the keyword forms plus Chat
      // Completions' nested object. A bare tool name is the one form that
      // survives `@langchain/openai`'s Responses path, so it is what goes on
      // the wire — see `normalizeToolChoice` in arcgis-responses-model.ts.
      const toolChoice = done() ? undefined : (toolName as unknown as ModelCall["toolChoice"]);
      return handler({ ...request, toolChoice });
    },
  };
}

/**
 * Ends the loop before the next model call once `done`: what that call would
 * add — a sentence after a tool has already finished the turn — is a round
 * trip the user waits for and the turn does not need.
 */
export function endWhen(done: () => boolean): AgentMiddleware {
  return {
    name: "EndWhenDone",
    beforeModel: {
      canJumpTo: ["end"],
      hook: () => (done() ? { jumpTo: "end" } : undefined),
    },
  } as unknown as AgentMiddleware;
}

/** What a turn is doing now: waiting on the model, or running one of its tools. */
export type TurnActivity = { readonly kind: "model" } | { readonly kind: "tool"; readonly name: string };

/**
 * Reports each model call and tool call as it starts. A model round is most
 * of a turn's time, so the person waiting is told which round it is, not only
 * that something is running.
 */
export function reportActivity(report: (activity: TurnActivity) => void): AgentMiddleware {
  return {
    name: "ReportActivity",
    wrapModelCall: (request: ModelCall, handler) => {
      report({ kind: "model" });
      return handler(request);
    },
    wrapToolCall: (request, handler) => {
      report({ kind: "tool", name: request.toolCall.name });
      return handler(request);
    },
  };
}

/**
 * The assistant's prose for this turn.
 *
 * Scans backwards for the last AI message that actually says something: the
 * message carrying a tool call usually has empty content, and that is not the
 * turn's answer.
 */
export function lastText(messages: readonly BaseMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.getType() !== "ai") continue;
    const { content } = message;
    const text = typeof content === "string"
      ? content
      : content
        .map((part) => (typeof part === "object" && part && "text" in part ? String(part.text) : ""))
        .join("");
    if (text.trim()) return text;
  }
  return "";
}
