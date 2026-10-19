import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { z } from "zod";
import type { ScenarioDefinition } from "../definition.js";
import { ArcGISResponsesError, ArcGISResponsesModel, type ArcGISResponsesConfig } from "./arcgis-responses-model.js";
import type { ResponsesErrorCode } from "./responses-protocol.js";
import {
  definitionSystemPrompt, rejectedProposal, snapshotTurnInput, validateProposal,
  type DefinitionTurnInput, type DefinitionTurnResult, type ProposalRejection,
} from "./definition-contract.js";
import { singleProposalInvocation, type GraphTestOverrides } from "./single-proposal-graph.js";

export type { DefinitionIdentity, DialogueMessage, DefinitionTurnInput, DefinitionTurnResult } from "./definition-contract.js";
export { DEFINITION_TURN_LIMITS } from "./definition-contract.js";

const safeErrors = Object.freeze({
  invalid_input: "仅接受完整的用户/助手文本对话、有效定义身份和已校验参考定义。",
  input_limit: "对话已达到本轮大小上限。请开始新需求，不会自动截断或摘要。",
  policy_violation: "模型请求了未开放的能力，本轮候选已作废。请开始新一轮。",
  model_limit: "本轮已达到四次模型调用上限，未发布候选。",
  proposal_limit: "本轮已达到三次定义提案上限，未发布候选。",
  duplicate_candidate: "本轮只允许一个成功候选，重复提案使本轮失效。",
  invalid_completion: "模型未正常返回完整的最终文本，本轮候选未发布。",
  graph_failed: "定义生成失败，本轮候选未发布。原始 SDK 或工具错误不会显示。",
  aborted: "生成已取消，迟到结果不会成为候选。远端请求是否已执行无法由浏览器保证。",
});
export type DefinitionAgentErrorCode = keyof typeof safeErrors;

/** Error messages cannot contain model output, credentials, SDK causes or remote bodies. */
export class DefinitionAgentError extends Error {
  readonly code: DefinitionAgentErrorCode;
  constructor(code: DefinitionAgentErrorCode) {
    const safeCode = Object.hasOwn(safeErrors, code) ? code : "graph_failed";
    super(safeErrors[safeCode]);
    this.name = "DefinitionAgentError";
    this.code = safeCode;
  }
}

function safeError(error: unknown): DefinitionAgentError | ArcGISResponsesError {
  const seen = new Set<Error>();
  while (error instanceof Error && !seen.has(error) && seen.size < 32) {
    // Reconstruct from a closed code map, not even a trusted instance's mutable .message.
    if (error instanceof DefinitionAgentError) return new DefinitionAgentError(error.code);
    if (error instanceof ArcGISResponsesError) return new ArcGISResponsesError(error.code as ResponsesErrorCode);
    if (error.name === "AbortError") return new DefinitionAgentError("aborted");
    seen.add(error);
    error = error.cause;
  }
  return new DefinitionAgentError("graph_failed");
}
export function formatDefinitionAgentError(error: unknown): string { return safeError(error).message; }

// Zod is intentional: the pinned SDK's plain-JSON-schema validator annotates
// its schema with non-JSON __absolute_uri__ metadata after execution. Public
// Zod input conversion stays a clean snapshot across subsequent tool rounds.
// Only the outer envelope is checked here; compileDefinition is authoritative.
const proposalSchema = z.object({
  id: z.string().describe("Exact app-issued definition id."),
  version: z.string().describe("Exact app-issued definition version."),
  dataSchema: z.record(z.unknown()).describe("Complete flat object/string schema per the shared data meta-schema in the system contract."),
  componentRefs: z.array(z.string()).describe("Unique supported component subset."),
  uiMessages: z.array(z.record(z.unknown())).describe("Exactly createSurface, updateComponents, updateDataModel, with version v0.9.1. Supply all components and empty draft values."),
}).strict();

function preparedInput(input: DefinitionTurnInput): DefinitionTurnInput {
  try { return snapshotTurnInput(input); }
  catch (error) {
    throw new DefinitionAgentError(error instanceof Error && error.message === "input_limit" ? "input_limit" : "invalid_input");
  }
}

function definitionInvocation(model: BaseChatModel, input: DefinitionTurnInput, signal: AbortSignal, testOnly: GraphTestOverrides = {}) {
  return singleProposalInvocation<ScenarioDefinition, ProposalRejection>(model, input.messages, signal, {
    toolName: "propose_definition",
    description: "Propose one complete new ScenarioDefinition, using the exact supplied identity and contract. Local validation only: does not activate a form or save any record. After success finish in plain text; do not propose again this turn.",
    schema: proposalSchema,
    systemPrompt: definitionSystemPrompt(input),
    validate: (value) => {
      const result = validateProposal(value, input.identity);
      return result.error !== undefined ? { error: result.error } : { candidate: result.definition };
    },
    rejected: rejectedProposal,
    inputRejection: "consumer_validation",
    error: (code) => new DefinitionAgentError(code),
    safeError,
  }, testOnly);
}

export async function runDefinitionTurn(
  config: ArcGISResponsesConfig,
  input: DefinitionTurnInput,
  options: { signal: AbortSignal },
): Promise<DefinitionTurnResult> {
  if (options.signal.aborted) throw new DefinitionAgentError("aborted");
  try {
    const snapshot = preparedInput(input);
    return await definitionInvocation(new ArcGISResponsesModel(config), snapshot, options.signal).run();
  } catch (error) {
    if (options.signal.aborted) throw new DefinitionAgentError("aborted");
    throw safeError(error);
  }
}

/** Synthetic-model, real-graph regression seam. Not used by the controller or UI. */
export function createDefinitionAgentForTesting(
  model: BaseChatModel,
  input: DefinitionTurnInput,
  options: { signal: AbortSignal },
  testOnly: GraphTestOverrides = {},
) {
  return definitionInvocation(model, preparedInput(input), options.signal, testOnly);
}
