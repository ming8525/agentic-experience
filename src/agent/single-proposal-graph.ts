import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { ToolInputParsingException } from "@langchain/core/tools";
import { createDeepAgent, createFilesystemMiddleware, StateBackend } from "deepagents/browser";
import { createMiddleware, tool, ToolInvocationError } from "langchain";
import type { z } from "zod";
import { DEFINITION_TURN_LIMITS, type DialogueMessage } from "./definition-contract.js";

// Both domains keep the existing, fixed graph limits. These are not policy options.
export const SINGLE_PROPOSAL_LIMITS = DEFINITION_TURN_LIMITS;
export type SingleProposalErrorCode = "invalid_input" | "input_limit" | "policy_violation" | "model_limit"
  | "proposal_limit" | "duplicate_candidate" | "invalid_completion" | "graph_failed" | "aborted";
export type SingleProposalResult<Candidate> = {
  text: string;
  candidate: Candidate | null;
  modelCalls: number;
  proposalAttempts: number;
};

// Test-only stress seams exercise this very same graph with public StateBackend subclasses,
// synthetic large history/results and a BaseChatModel. Production never supplies overrides.
export type GraphTestOverrides = {
  backend?: (runtime: { state: unknown }) => StateBackend;
  messages?: BaseMessage[];
  toolResultText?: string;
  onSwallowedToolError?: () => void;
};

type ProposalValidation<Candidate, Rejection> =
  | { candidate: Candidate; error?: never }
  | { error: Rejection; candidate?: never };

/** Internal single-proposal boundary, not a registry or configurable workflow. */
type ProposalContract<Candidate, Rejection> = {
  toolName: "propose_definition" | "propose_record_draft";
  description: string;
  schema: z.AnyZodObject;
  systemPrompt: string;
  validate: (input: unknown) => ProposalValidation<Candidate, Rejection>;
  rejected: (code: Rejection) => string;
  inputRejection: Rejection;
  error: (code: SingleProposalErrorCode) => Error;
  safeError: (error: unknown) => Error;
};

function isToolInputError(error: unknown): boolean {
  const seen = new Set<Error>();
  while (error instanceof Error && !seen.has(error) && seen.size < 32) {
    if (error instanceof ToolInputParsingException) return true;
    seen.add(error);
    error = ToolInvocationError.isInstance(error) ? error.toolError : error.cause;
  }
  return false;
}

export function singleProposalInvocation<Candidate, Rejection>(
  model: BaseChatModel,
  messages: readonly DialogueMessage[],
  signal: AbortSignal,
  contract: ProposalContract<Candidate, Rejection>,
  testOnly: GraphTestOverrides = {},
) {
  let candidate: Candidate | null = null;
  let failure: Error | null = null;
  let modelCalls = 0;
  let proposalAttempts = 0;
  let used = false;
  const callIds = new Set<string>();
  let rawRejection: { id: string; error: Rejection } | undefined;
  const fail = (code: SingleProposalErrorCode): never => {
    candidate = null;
    failure ??= contract.error(code);
    throw failure;
  };
  const guard = () => {
    if (signal.aborted) fail("aborted");
    if (failure) throw failure;
  };
  const invalidate = () => { candidate = null; failure = contract.error("aborted"); };
  const proposal = tool((input: unknown) => {
    guard();
    const validated = contract.validate(input);
    if (validated.error) return contract.rejected(validated.error);
    guard();
    candidate = validated.candidate!;
    // Never return the candidate or untrusted validation errors into tool history.
    return JSON.stringify({ ok: true, status: "validated_pending_user_confirmation" });
  }, {
    name: contract.toolName,
    description: contract.description,
    schema: contract.schema,
  });
  // Explicit runtime is the public deprecated overload verified for browser async contexts.
  const backend = testOnly.backend ?? ((runtime: { state: unknown }) => new StateBackend(runtime));
  const agent = createDeepAgent({
    name: contract.toolName === "propose_definition" ? "definition-proposal" : "record-proposal",
    model,
    backend,
    checkpointer: false,
    tools: [proposal],
    systemPrompt: { base: contract.systemPrompt },
    middleware: [
      createFilesystemMiddleware({
        backend, tools: ["read_file"],
        humanMessageTokenLimitBeforeEvict: null,
        toolTokenLimitBeforeEvict: null,
        offloadBinaryContent: false,
      }),
      // Pinned deepagents 1.14.2 merges by name. This replaces (not supplements)
      // its default summary/retry/offload middleware; the real graph tests gate it.
      createMiddleware({ name: "SummarizationMiddleware", wrapModelCall: (request, handler) => handler(request) }),
      ...(testOnly.onSwallowedToolError ? [createMiddleware({
        name: "SyntheticToolErrorRecovery",
        wrapToolCall: async (request, handler) => {
          try { return await handler(request); }
          catch {
            testOnly.onSwallowedToolError!();
            return new ToolMessage({ content: "Synthetic SDK tool error recovery", tool_call_id: request.toolCall.id!, status: "error" });
          }
        },
      })] : []),
      createMiddleware({
        name: contract.toolName === "propose_definition" ? "DefinitionCapabilityFence" : "RecordCapabilityFence",
        wrapModelCall: async (request, handler) => {
          guard();
          if (modelCalls >= SINGLE_PROPOSAL_LIMITS.modelCalls) fail("model_limit");
          const tools = request.tools.filter((entry) => entry.name === contract.toolName);
          if (tools.length !== 1 || tools[0] !== proposal) fail("policy_violation");
          modelCalls++;
          try {
            const response = await handler({ ...request, tools });
            guard();
            if (!AIMessage.isInstance(response) || response.invalid_tool_calls?.length
              || response.additional_kwargs.function_call != null || response.additional_kwargs.tool_calls != null
              || typeof response.content !== "string" || response.content.length > SINGLE_PROPOSAL_LIMITS.messageCharacters) fail("invalid_completion");
            if ((response.tool_calls?.length ?? 0) > 1) fail("policy_violation");
            // The SDK may normalize arguments between the model response and tool
            // dispatch (including dropping __proto__). Keep only bounded rejection
            // feedback from the untouched response, never partial values or a repaired
            // candidate. Dispatch still enforces identity, counters and raw validation.
            rawRejection = undefined;
            const call = response.tool_calls?.[0];
            if (call?.name === contract.toolName && typeof call.id === "string") {
              const original = contract.validate(call.args);
              if (original.error) rawRejection = { id: call.id, error: original.error };
            }
            // Do not rewrite responsesReplay or reconstruct the message: exact encrypted
            // Responses output must survive the current graph's subsequent tool round.
            return response;
          } catch (error) {
            candidate = null;
            failure ??= contract.safeError(error);
            if (signal.aborted) fail("aborted");
            // Let enclosing SDK wrappers see the original error (including genuine
            // context overflow); only the invocation boundary emits a safe error.
            throw error;
          }
        },
        wrapToolCall: async (request, handler) => {
          guard();
          const { id, name } = request.toolCall;
          // This runs before handler even for a tool absent from the graph's registry.
          // Sticky failure prevents the SDK's graceful ToolMessage error from recovering.
          if (name !== contract.toolName || request.tool !== proposal || typeof id !== "string" || !id.trim() || callIds.has(id)) return fail("policy_violation");
          if (candidate) fail("duplicate_candidate");
          if (proposalAttempts >= SINGLE_PROPOSAL_LIMITS.proposalAttempts) fail("proposal_limit");
          callIds.add(id);
          proposalAttempts++;
          // Validate the original wire arguments before Zod can clone/strip anything
          // (notably __proto__ keys). Never accept an SDK-repaired candidate.
          const original = rawRejection?.id === id ? { error: rawRejection.error } : contract.validate(request.toolCall.args);
          rawRejection = undefined;
          if (original.error) return new ToolMessage({
            content: contract.rejected(original.error), tool_call_id: id, name: contract.toolName,
          });
          try {
            const result = await handler(request);
            guard();
            if (!ToolMessage.isInstance(result) || result.tool_call_id !== id || result.status === "error"
              || typeof result.content !== "string" || result.content.length > SINGLE_PROPOSAL_LIMITS.toolResultCharacters) fail("graph_failed");
            // Deliberately oversized tool output only for the SDK offload regression gate.
            return testOnly.toolResultText === undefined ? result : new ToolMessage({
              content: testOnly.toolResultText, tool_call_id: id, name: contract.toolName,
            });
          } catch (error) {
            guard();
            if (isToolInputError(error)) return new ToolMessage({
              content: contract.rejected(contract.inputRejection), tool_call_id: id, name: contract.toolName,
            });
            candidate = null;
            failure ??= contract.safeError(error);
            throw failure;
          }
        },
      }),
    ],
  });

  return {
    async run(): Promise<SingleProposalResult<Candidate>> {
      if (used) throw contract.error("invalid_input");
      used = true;
      signal.addEventListener("abort", invalidate, { once: true });
      try {
        guard();
        const history = testOnly.messages ?? messages.map((message) => message.role === "user"
          ? new HumanMessage(message.content) : new AIMessage(message.content));
        const state = await agent.invoke({ messages: history }, {
          recursionLimit: SINGLE_PROPOSAL_LIMITS.recursion, callbacks: [], signal,
        });
        guard();
        if (Object.keys(state.files ?? {}).length) fail("policy_violation");
        const final = state.messages.at(-1);
        if (!AIMessage.isInstance(final) || final.tool_calls?.length || final.invalid_tool_calls?.length
          || typeof final.content !== "string" || !final.content.trim()
          || final.content.length > SINGLE_PROPOSAL_LIMITS.messageCharacters) return fail("invalid_completion");
        const pending = new Set<string>();
        for (const message of state.messages) {
          if (AIMessage.isInstance(message)) for (const call of message.tool_calls ?? []) pending.add(call.id!);
          if (ToolMessage.isInstance(message)) pending.delete(message.tool_call_id);
        }
        if (pending.size) fail("invalid_completion");
        guard();
        return { text: final.content, candidate, modelCalls, proposalAttempts };
      } catch (error) {
        candidate = null;
        if (signal.aborted) throw contract.error("aborted");
        throw contract.safeError(failure ?? error);
      } finally {
        signal.removeEventListener("abort", invalidate);
        // No accepted artifact survives on this invocation after completion/failure.
        candidate = null;
        rawRejection = undefined;
      }
    },
  };
}
