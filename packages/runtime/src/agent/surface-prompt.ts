/**
 * Turns a scope into the prompt that generates one turn's surface.
 *
 * The model is asked for structure only. It never chooses which service
 * method runs — that is still the app's decision — and it never sees the
 * Host's data, only the declared shape of it and a bounded summary. So the
 * prompt's whole job is to say: here is what you may draw with, here is where
 * the values already are, draw the surface.
 */

import type { AppScope } from "@agentic-workspace/core/scope/contract.js";
import type { FieldSpec, MethodSpec, ShapeSpec } from "@agentic-workspace/core/capability/contract.js";

/**
 * Lists a shape's fields.
 *
 * Nested arrays get their absolute path spelled out, because that is the
 * string a `{ componentId, path }` template needs and composing it from a
 * parent path plus a field name is exactly the kind of thing worth not
 * asking a model to do. Fields inside an array are relative instead, which
 * is what bindings in a template scope actually take.
 */
function describeFields(fields: readonly FieldSpec[], indent: string, base: string | null): string[] {
  return fields.flatMap((field) => {
    const where = base === null ? field.name : `${base}/${field.name}`;
    if (field.type === "object[]") {
      return [
        `${indent}${where}  (array — iterate it with { componentId, path: "${where}" }; the fields below are relative paths inside the template)`
        + (field.note ? `  — ${field.note}` : ""),
        ...describeFields(field.fields ?? [], `${indent}  `, null),
      ];
    }
    return [`${indent}${where}: ${field.type}${field.note ? `  — ${field.note}` : ""}`];
  });
}

function describeShape(label: string, shape: ShapeSpec): string[] {
  const isArray = shape.kind === "object[]";
  const header = isArray
    ? `  ${label} ${shape.path}  (array — iterate it with { componentId, path: "${shape.path}" }; the fields below are relative paths inside the template)`
    : `  ${label} ${shape.path}`;
  return [
    `${header}${shape.note ? `  — ${shape.note}` : ""}`,
    ...describeFields(shape.fields, "    ", isArray ? null : shape.path),
  ];
}

function describeMethod(method: MethodSpec): string {
  const params = method.input
    .map((param) => `${param.name}${param.required ? "" : "?"}: ${param.type}`)
    .join(", ");
  const gate = method.effect === "write"
    ? "  [write: only a user click may trigger it. It is not one of your tools, and you cannot call it — draw a button for it instead]"
    : "  [read: also one of your tools, so you may call it yourself]";
  const context = method.input.map((param) => param.name).join(", ");
  return [
    `${method.name}(${params})${gate}`,
    `  ${method.description}`,
    // The action name is how the app finds the method to run next, so it has
    // to be stated. The first live run failed here: the model invented a
    // sensible name, nothing matched it, and the click did nothing at all.
    `  To trigger it from a button: action.event.name = "${method.name}", and the context keys must be ${context}`,
    ...describeShape("writes", method.output),
    ...(method.seed ? describeShape("and derives an editable draft at", method.seed) : []),
  ].join("\n");
}

export function describeServiceContract(scope: AppScope): string {
  return [
    "Everything this app can do is listed below. The read capabilities are also your tools: call them to answer what the",
    "user asked, then draw the surface that renders what they wrote. The Host runs them and writes the data at the paths",
    "marked below — you never write the data model yourself.",
    "",
    ...scope.methods.map(describeMethod),
  ].join("\n");
}

/**
 * Rules that are about this app rather than about A2UI.
 *
 * Everything the `send_ui_to_client` description already states is gone from
 * here: the catalog id, full surface replacement, the `root` id, flat
 * component arrays, one template over an array instead of N copies, relative
 * paths inside a template, and the ban on emitting markup. What is left is
 * what the tool cannot know — that the Host owns the data model and has
 * already written it, what the paths and action names in this contract mean,
 * and how this app renders money.
 *
 * The first rule is the one that now has to argue: the tool description's own
 * worked example writes the data model with literal values, which is exactly
 * what this app must not do.
 */
const APP_RULES: readonly string[] = [
  "A capability writes to one fixed path. Calling the same capability twice in a turn makes the second result replace the"
  + " first, so you cannot show two of them side by side — to compare, call it twice and say the comparison in your sentence,"
  + " and draw the one the user is most likely to want.",
  "Emit only createSurface and updateComponents. Never emit updateDataModel, including in the template pattern the tool description demonstrates — the Host has already written this turn's data, and writing it again replaces real values with ones you made up.",
  "Every name, price and quantity on screen must be bound to one of the paths listed above; do not write such a value as a literal. Fixed wording like titles and button labels is literal.",
  "Every path that appears in a submit button's action.event.context must be displayed by some component on the same screen; only identifiers such as ids are exempt.",
  "Money fields are in cents, so render them as currency with formatCurrency(value: divide(thatField, 100), currency: 'CNY').",
  "A button's action.event.name must be one of the method names listed above; do not invent one. The app uses that name to decide which method to run next.",
];

export interface SurfacePromptOptions {
  readonly scope: AppScope;
}

/**
 * The catalog is no longer described here. `scoped.sendTool` carries the
 * component schemas, the protocol rules and the catalog id in the one place
 * the model is generating against; repeating them in the system prompt would
 * be ~29 KB of duplicate text that can drift out of agreement with the schema
 * the call is actually checked by.
 */
export function buildSurfaceSystemPrompt({ scope }: SurfacePromptOptions): string {
  return [
    `You are this app, talking to the user. The app's intent: ${scope.intent}`,
    "",
    "A turn goes: call whichever read capabilities answer what the user asked (none, one, or several — a later call may use a"
    + " value an earlier one returned), then call send_ui_to_client exactly once with the whole screen, then say one short"
    + " sentence. The send tool checks the surface against this app's catalog and rules; if it refuses, read what it says,"
    + " fix that, and call it again.",
    "",
    "Some turns do not end in a surface. If you need something from the user before you can act — which restaurant, which"
    + " date — ask in plain text and stop; the screen stays as it is. And if you called no capability and nothing on screen"
    + " changed, a plain sentence is a complete answer. Otherwise the screen must be redrawn: data that changed without the"
    + " surface changing is a screen that lies.",
    "",
    "That last allowance has one exception, and it is absolute: **while the screen is empty, every turn must draw**. There"
    + " is no \"as it is\" to leave it in. If you cannot answer without knowing more, draw the question — a line of text and"
    + " a button or a TextField — rather than saying it and leaving a blank page.",
    "",
    "== This app's service contract ==",
    describeServiceContract(scope),
    "",
    "== This app's rules ==",
    ...APP_RULES.map((rule, index) => `${index + 1}. ${rule}`),
  ].join("\n");
}

/** One line of the conversation. Sentences only — never a tool result. */
export interface DialogueMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface TurnContext {
  /** What the user said, or what their click meant. */
  readonly userIntent: string;
  /** Earlier turns, oldest first. Excludes `userIntent`. */
  readonly history: readonly DialogueMessage[];
  /**
   * A capability the app ran before the model was asked anything.
   *
   * Only a click produces one: the button already names the method and the
   * arguments, and it is a user action, so routing it back through the model
   * to be re-decided would be slower and would lose the gating. Typed
   * requests leave this unset and the model calls the tools itself.
   */
  readonly ran?: { readonly method: MethodSpec; readonly written: readonly string[] };
  /** The surface's data model as it stands, or undefined when empty. */
  readonly workspace?: string;
  /**
   * The app has just opened and nobody has said anything yet.
   *
   * A scope says what an app can do, not how its conversation starts, which
   * used to be the argument for having no opening turn at all — and left a
   * freshly opened app as a blank page waiting to be typed at. The scope is
   * enough to introduce the app and offer a way in; it just cannot be done
   * ahead of time, because what to offer depends on which capabilities this
   * particular app chose. So it is generated, like everything else here.
   */
  readonly opening?: boolean;
  readonly surfaceId: string;
}

/**
 * What the model is asked for when the app opens.
 *
 * Buttons rather than prose, and the reason is that a button's
 * `action.event.context` may carry literal values — pinned in
 * `tests/a2ui-renderer-contract.test.ts`, because the whole opening screen
 * depends on it. So a suggestion is not a hint for the user to retype; it is
 * a real call, through the same gate, with the arguments already in it.
 */
const OPENING_INSTRUCTION = [
  "The app has just opened. Nobody has said anything yet and the screen is empty.",
  "Draw its opening screen: one short line saying what this app is for, then a Button for each",
  "sensible way to begin. Set each button's action.event.name to a read capability's name and put",
  "plausible starting arguments in its action.event.context as literal values — the label the user",
  "reads must match the arguments the button carries.",
  "Do not call any capability yet: there is nothing to show until the user picks one.",
].join("\n");

export function buildTurnMessage(turn: TurnContext): string {
  if (turn.opening) {
    return `${OPENING_INSTRUCTION}\n\nUse "${turn.surfaceId}" as the surfaceId.`;
  }
  return [
    ...turn.history.map((message) => `${message.role === "user" ? "User" : "You"}: ${message.text}`),
    ...(turn.history.length > 0 ? [""] : []),
    // Said explicitly, because "nothing on screen" is the one state in which
    // answering in words alone is wrong, and the absence of a snapshot is not
    // something a model should have to infer.
    ...(turn.workspace ? [turn.workspace, ""] : ["The screen is empty: nothing is drawn yet.", ""]),
    ...(turn.ran
      ? [
        `The user clicked, so the app already ran ${turn.ran.method.name} and it wrote ${turn.ran.written.join(", ")}.`
        + " Do not call it again. Call other capabilities only if this turn needs them.",
        "",
      ]
      : []),
    `User: ${turn.userIntent}`,
    "",
    `Answer it. If you draw a surface, use "${turn.surfaceId}" as the surfaceId.`,
  ].join("\n");
}
