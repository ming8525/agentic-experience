/**
 * The builder: a conversation whose product is an app.
 *
 * Mirrors `createSurfaceAgent` — the same harness, one tool, the same in-turn
 * repair budget, refusals written for the model — and differs in exactly one
 * respect, which follows from the builder being a conversation rather than a
 * turn: **the tool is not forced.** Forcing it would make a clarifying question
 * impossible, and "what is this app for?" is frequently the correct turn. So
 * submission is the model's decision, and the turn ends on its own text.
 *
 * The escape hatch is the user's, not the model's: `converse(history, { force:
 * true })` is a "build it now" button, and forces the tool for that call alone.
 *
 * History lives in the caller and is resent each turn. `deepagents` is
 * stateless per `invoke` without a checkpointer, and a checkpointer buys
 * nothing here: the transport already replays no reasoning, so there is no
 * hidden state worth preserving between turns. A later turn may submit a
 * replacement app, which simply becomes the current one — "also give it the
 * map" is a new scope, not a patch to an old one.
 */

import { createDeepAgent, createFilesystemMiddleware, StateBackend } from "deepagents/browser";
import { AIMessage, HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";

import { ArcGISResponsesModel } from "@agentic-workspace/core/model/arcgis-responses-model.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ANY_ARGUMENTS, ContractTool, forceTool, lastText } from "@agentic-workspace/core/model/tool-loop.js";
import type { CapabilityRegistry } from "@agentic-workspace/core/capability/registry.js";
import type { AppScope } from "@agentic-workspace/core/scope/contract.js";
import { skillFiles, SKILL_SOURCES, type AgentSkill } from "@agentic-workspace/core/skills/skill.js";
import { buildScopeBuilderSystemPrompt } from "./builder-prompt.js";
import { createScopeToolSpec, readScopeSubmission } from "./scope-tool.js";

/**
 * How many submissions one conversational turn may make. The same three as the
 * surface agent, and for the same reason: a first attempt, a correction, and
 * one more if the correction broke something else.
 */
export const MAX_SCOPE_ATTEMPTS = 3;

/** One exchange, as the caller keeps it. */
export interface BuilderMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface BuilderTurn {
  /** What the builder said to the user: an answer, or a question. */
  readonly text: string;
  /** The app, if this turn produced one. A turn that asked a question has none. */
  readonly scope?: AppScope;
  /** One entry per refused submission, in order. Shown to the developer, not the user. */
  readonly rejections: readonly string[];
}

export interface ScopeBuilderOptions {
  readonly registry: CapabilityRegistry;
  readonly connection?: ConnectionSettings;
  /** Overrides the transport. Tests pass a scripted model. */
  readonly model?: BaseLanguageModel;
  /**
   * Reference guidance the model may read, name and description only in the
   * prompt. Passed in rather than imported, so this file does not decide which
   * providers ship advice — and so a test can seed its own.
   */
  readonly skills?: readonly AgentSkill[];
}

export interface ScopeBuilderAgent {
  /**
   * One turn of the conversation. `history` ends with the user's new message.
   *
   * @param force Submit on this call whether the model wanted to or not — the
   * user's "build it now". It cannot make a bad app acceptable: the submission
   * goes through the same gate and may still be refused.
   */
  converse(
    history: readonly BuilderMessage[],
    options?: { readonly force?: boolean; readonly signal?: AbortSignal },
  ): Promise<BuilderTurn>;
  readonly systemPrompt: string;
}

/** What one `converse` call learns, and nothing across calls. */
interface Submission {
  scope: AppScope | null;
  readonly rejections: string[];
}

export function createScopeBuilderAgent(options: ScopeBuilderOptions): ScopeBuilderAgent {
  const { registry, connection, skills = [] } = options;
  const systemPrompt = buildScopeBuilderSystemPrompt(registry);
  const toolSpec = createScopeToolSpec(registry);

  const model = options.model ?? (() => {
    if (!connection) throw new Error("a scope builder needs a connection or an explicit model");
    return new ArcGISResponsesModel({
      baseURL: connection.baseURL,
      model: connection.model,
      // Read per call so a reconnect is picked up without rebuilding the
      // agent, and so the token is never captured in agent config or history.
      getArcGISToken: () => connection.token,
    });
  })();

  /**
   * Refuses a submission by telling the model how to fix it.
   *
   * Every refusal `readScopeSubmission` throws already names what to change and
   * lists what was on offer, so nothing is added to it here. What this adds is
   * the budget, because a model that cannot tell how many attempts are left
   * cannot know when to stop and explain itself to the user instead.
   */
  function refuse(submission: Submission, error: unknown): string {
    const reason = error instanceof Error ? error.message : String(error);
    submission.rejections.push(reason);
    const remaining = MAX_SCOPE_ATTEMPTS - submission.rejections.length;
    return [
      `This app was not accepted (attempt ${submission.rejections.length} of ${MAX_SCOPE_ATTEMPTS}). Nothing has been built.`,
      `What is wrong: ${reason}`,
      remaining > 0
        ? `Call ${toolSpec.name} again with the whole corrected app, changing only what this message names. ${remaining} attempt${remaining === 1 ? "" : "s"} left.`
        : `No attempts are left. Do not call ${toolSpec.name} again; reply in plain text saying what you could not build and what you would need from the user.`,
      ].join("\n");
  }

  function buildAgent(submission: Submission, force: boolean) {
    const send = new ContractTool({
      name: toolSpec.name,
      description: toolSpec.description,
      schema: toolSpec.parameters as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        try {
          submission.scope = readScopeSubmission(args, registry);
        } catch (error) {
          return refuse(submission, error);
        }
        return [
          `App "${submission.scope.id}" accepted. It can use: ${submission.scope.methods.map((method) => method.name).join(", ")}.`,
          `Do not call ${toolSpec.name} again. Tell the user in one or two sentences what it does and what it deliberately cannot do.`,
        ].join("\n");
      },
    });

    return createDeepAgent({
      model,
      systemPrompt,
      tools: [send],
      subagents: [],
      // Only name and description reach the prompt; the body is behind the
      // `read_file` the harness already forces us to mount. Declaring no
      // sources when there are no skills keeps the prompt free of a skills
      // section that would list nothing.
      ...(skills.length > 0 ? { skills: SKILL_SOURCES } : {}),
      middleware: [
        // The narrowest the harness allows, over an empty in-memory backend:
        // `read_file` is mandatory and `task` arrives with the subagent
        // middleware regardless. It is also the floor skills need, which is
        // where the prompt fragments are headed.
        createFilesystemMiddleware({ tools: ["read_file"], backend: new StateBackend() }),
        // Only when the user asked for it, and released as soon as there is an
        // app or the attempts are spent, so the turn can still end on text.
        ...(force
          ? [forceTool(toolSpec.name, () =>
            submission.scope !== null || submission.rejections.length >= MAX_SCOPE_ATTEMPTS)]
          : []),
      ],
    });
  }

  return {
    systemPrompt,
    async converse(history, { force = false, signal } = {}) {
      const submission: Submission = { scope: null, rejections: [] };
      const messages: BaseMessage[] = history.map((entry) =>
        (entry.role === "user" ? new HumanMessage(entry.text) : new AIMessage(entry.text)));
      if (force) {
        // Said as a message as well as enforced as a tool choice: the forced
        // choice makes the call happen, and this is what tells the model why it
        // is being asked to decide now rather than ask another question.
        messages.push(new HumanMessage(
          `Build it now with what you know — submit through ${toolSpec.name} using your best reading of what I have said.`,
        ));
      }

      const result = await buildAgent(submission, force).invoke(
        // The skill files are state, so they are seeded on every turn — the
        // harness keeps nothing between invocations.
        { messages, ...(skills.length > 0 ? { files: skillFiles(skills) } : {}) },
        signal ? { signal } : undefined,
      );

      return {
        text: lastText(result.messages as BaseMessage[]).trim(),
        ...(submission.scope ? { scope: submission.scope } : {}),
        rejections: submission.rejections,
      };
    },
  };
}
