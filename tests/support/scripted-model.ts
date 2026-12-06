/**
 * A model that replays a fixed script, and records what it was asked with.
 *
 * Both agents in this repository are a tool, a prompt and a repair loop around
 * one of these. Replacing the transport with a script is what lets the loop
 * fail on its own terms — a refused submission, a spent attempt budget, a
 * forced tool choice — instead of inside a live call that may also be wrong for
 * reasons of its own.
 *
 * Written for the surface agent first and generalised when the builder agent
 * needed the same thing; the only difference between the two uses is which tool
 * a step calls, so that is what a step carries.
 */

import { BaseChatModel, type BaseChatModelParams } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";

/** One scripted model turn: either a tool call or the model's own text. */
export type ScriptStep =
  | { readonly calls: string; readonly args: unknown }
  | { readonly says: string };

export class ScriptedModel extends BaseChatModel {
  /** The flattened content of every message the model was given, per call. */
  readonly seen: string[] = [];
  /** The system messages of every call, as their text: what the model was told it is. */
  readonly systems: string[][] = [];
  /** The tool names bound on the most recent call. */
  boundTools: string[] = [];
  /** One entry per model call, so a force that is lifted later is visible. */
  readonly toolChoices: unknown[] = [];
  calls = 0;

  constructor(private readonly script: readonly ScriptStep[], params: BaseChatModelParams = {}) {
    super({ ...params, maxRetries: 0 });
  }

  _llmType(): string {
    return "scripted";
  }

  override bindTools(tools: unknown[], kwargs?: Record<string, unknown>): this {
    this.boundTools = tools.map((entry) => {
      const named = entry as { name?: string; function?: { name?: string } };
      return named.name ?? named.function?.name ?? "?";
    });
    this.toolChoices.push(kwargs?.["tool_choice"]);
    return this;
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    // A system prompt may come in blocks: read as their text.
    const text = (content: BaseMessage["content"]) => (Array.isArray(content)
      ? content.map((block) => (typeof block === "string" ? block : "text" in block ? String(block.text) : "")).join("\n") : String(content));
    this.seen.push(messages.map((message) => text(message.content)).join("\n"));
    this.systems.push(messages.filter((message) => message.getType() === "system").map((message) => text(message.content)));
    const step = this.script[this.calls];
    this.calls += 1;
    // Running off the end of the script ends the turn rather than looping: a
    // script that forgot its last line should fail as a missing submission.
    if (!step || "says" in step) {
      const text = step && "says" in step ? step.says : "";
      return { generations: [{ text, message: new AIMessage(text) }] };
    }
    const message = new AIMessage({
      content: "",
      tool_calls: [{ id: `call-${this.calls}`, name: step.calls, args: step.args as Record<string, unknown> }],
    });
    return { generations: [{ text: "", message }] };
  }
}
