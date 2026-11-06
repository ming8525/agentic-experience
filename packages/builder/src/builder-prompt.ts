/**
 * The builder's system prompt, as named fragments rather than one string.
 *
 * Guidance for a builder only grows, so where each piece lives is decided by
 * one question — *what happens if the model never reads it?* Anything that must
 * hold is code: the submission's schema enums, `parseAppScope`,
 * `assertScopeCanRender`, the Host's gate. Anything a builder cannot design
 * without is here and always sent, which is the job, the submission protocol
 * and the capability catalogue — the catalogue is the *input*, not reference
 * material. What is left is reference: long, situational, and read when
 * relevant.
 *
 * So each fragment carries a name and a one-line description as well as a body,
 * which is exactly the shape `deepagents` injects a skill as. Promoting one to
 * a skill later is then moving its body into a `SKILL.md`, not rewriting it —
 * and the thing worth being honest about is what changes when it moves: a skill
 * is loaded only if the model chooses to read it, so a constraint expressed as
 * a skill is a suggestion. That is fine for "prefer the narrower app" and wrong
 * for anything in `scope-tool.ts`.
 */

import type { CapabilityRegistry } from "@agentic-workspace/core/capability/registry.js";
import { renderingComponentHints } from "@agentic-workspace/core/scope/can-render.js";
import { describeCapabilitiesForBuilder, describeDrawingKit } from "./registry-prompt.js";
import { SCOPE_TOOL_NAME } from "./scope-tool.js";

export interface PromptFragment {
  /** Kebab-case, and the directory name if this ever becomes a skill. */
  readonly name: string;
  /** One line, as the model would see it in a skill listing. */
  readonly description: string;
  readonly body: string;
}

/**
 * What the builder is for, and how a conversation ends.
 *
 * The one thing this has to get right is that submitting is a decision, not a
 * reflex. The surface agent's tool is forced because a turn without a surface
 * is a failed turn; here a turn without a submission is often the correct turn
 * — the user said "something for my morning walk" and the honest next move is a
 * question.
 */
function job(): PromptFragment {
  return {
    name: "builder-job",
    description: "What you are doing and how an app gets submitted.",
    body: [
      "You design apps by conversation.",
      "",
      "An app here is not a screen and not a program: it is a scope — a set of capabilities this build already"
      + " provides, the components and functions its screens may be drawn with, and one or two sentences saying"
      + " what it is for. Nothing else. When the user later talks to the app, each screen is generated from that"
      + " scope, so the scope is the whole of what you are deciding.",
      "",
      `Submit an app by calling ${SCOPE_TOOL_NAME} once. Submit only when you know what the app is for; until`
      + " then, ask. A question is a better turn than a guessed app, because the user cannot see what you chose"
      + " unless you tell them.",
      "",
      `If ${SCOPE_TOOL_NAME} refuses, the refusal names exactly what to change — a capability nothing provides,`
      + " a missing precondition, a component subset that cannot draw a shape. Read it, change that, and submit"
      + " again.",
      "",
      "After a submission is accepted, tell the user in one or two sentences what the app can do and what it"
      + " deliberately cannot. They may then ask for a change, which means submitting a replacement app.",
    ].join("\n"),
  };
}

/** The input: everything that exists to choose from. */
function catalogue(registry: CapabilityRegistry): PromptFragment {
  return {
    name: "capability-catalogue",
    description: "Every capability this build provides, with its arguments, effects and preconditions.",
    body: describeCapabilitiesForBuilder(registry),
  };
}

function drawingKit(): PromptFragment {
  return {
    name: "drawing-kit",
    description: "The components and render-time functions an app's screens may be drawn with.",
    body: describeDrawingKit(),
  };
}

/**
 * How to shape a scope. The first fragment that should become a skill: it is
 * advice, it is long, and nothing downstream depends on it having been read.
 */
function design(): PromptFragment {
  return {
    name: "scope-design",
    description: "How to choose capabilities, components and an intent that hold together.",
    body: [
      "Narrower is better. An app that does one thing well is the point of designing a scope at all — if an app"
      + " got every capability, there would be nothing to design. Leave out what the user did not ask for.",
      "",
      "A capability is all-or-nothing and cannot be reshaped. You may re-word one so the generating model reads"
      + " it in this app's terms, and that is all: its arguments, what it writes and whether it needs a click"
      + " are the provider's and stay as they are.",
      "",
      "A capability that needs another one is not optional about it. If one says it needs something another"
      + " establishes, choose both, or choose neither — otherwise the app ships a button that can only ever be"
      + " refused. A precondition nothing establishes comes from the user acting outside the screen; that is"
      + " fine, and worth saying in the intent.",
      "",
      "Choose components from the shapes the chosen capabilities declare, not from how an app ought to look:",
      ...renderingComponentHints().map((hint) => `  - ${hint}`),
      "Beyond that floor, add only what the app's screens need; Card and Divider are presentation, and a scope"
      + " that includes every component has decided nothing.",
      "Row and Column are not presentation: they are how any screen with more than one thing on it is laid out."
      + " Include both. The model drawing the screens puts a label beside its value with a Row whether or not"
      + " the scope has one, and every such screen is refused and redrawn when it does not.",
      "",
      "Choose functions the same way: formatCurrency and divide if a capability writes money in cents,"
      + " formatString if text has to be composed from bound values, and nothing speculative.",
      "",
      "The intent is the prior every generated screen is produced under, and nothing validates it. So it may"
      + " not promise anything the chosen capabilities cannot do — an intent mentioning payment in an app with"
      + " no payment capability produces screens offering a button that does not exist. Say what the app is for,"
      + " and say how its screens should read.",
    ].join("\n"),
  };
}

/** Every fragment, in prompt order. */
export function builderFragments(registry: CapabilityRegistry): readonly PromptFragment[] {
  return [job(), catalogue(registry), drawingKit(), design()];
}

export function buildScopeBuilderSystemPrompt(registry: CapabilityRegistry): string {
  return builderFragments(registry)
    .map((fragment) => `== ${fragment.name} ==\n${fragment.body}`)
    .join("\n\n");
}
