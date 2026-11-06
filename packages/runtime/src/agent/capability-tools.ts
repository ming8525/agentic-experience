/**
 * The scope's capabilities, as tools the model may call.
 *
 * This is the step that was missing between "the user said a sentence" and
 * "the Host ran something". It is deliberately not a dispatcher: a separate
 * model call that read a sentence and picked a method would be a second
 * prompt, a second round trip and a hand-written agent loop, and it could not
 * compose — "find a noodle place and show me the menu" is two calls whose
 * second argument comes out of the first.
 *
 * Three things make this safe to do without weakening anything:
 *
 *   - the Host is still the gate. A tool call enters `invoke` exactly where a
 *     click does, so narrowing, preconditions and argument validation all
 *     still apply, and a refusal comes back as text the model can act on
 *     inside the same turn.
 *   - only `effect: "read"` capabilities are mounted *for now*. Writes are not
 *     absent because the model may not ask for them — it may, and a user is
 *     entitled to order dinner by typing — but because the prepare/approve
 *     path that renders a Host-authored confirmation card does not exist yet.
 *     Mounting a write today would mean a tool whose every call is refused,
 *     which teaches the model a lesson that stops being true next slice, and
 *     pollutes the convergence measurement this slice exists to take with
 *     retries that will not happen again.
 *   - the full result goes back to the model. That is a reversal: the Host
 *     used to hand-write an `agentSummary` so the context stayed small. It
 *     cost a declaration nobody could derive, and the thing it was protecting
 *     against — one capability returning more than a context can hold — is
 *     already handled generically by the harness, which evicts an oversized
 *     tool result to a file and leaves a path behind.
 *
 * What the model still may not do is write the data model itself. The values
 * below are in the surface's data model already, put there by the provider;
 * the model is being shown them so it can decide what to do next and which
 * paths to bind, not so it can retype them into components.
 */

import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";

import type { MethodSpec, ParamSpec } from "@agentic-workspace/core/capability/contract.js";
import type { InvokeResult } from "@agentic-workspace/core/capability/host.js";
import { ANY_ARGUMENTS, ContractTool } from "@agentic-workspace/core/model/tool-loop.js";

/*
 * Why a tool result is pretty-printed, and why its first line is a sentence.
 *
 * `deepagents`' filesystem middleware evicts any tool result over
 * `toolTokenLimitBeforeEvict * 4` characters to `/large_tool_results/<id>.txt`
 * and replaces it with a preview. That preview is `createContentPreview`:
 * five lines from the head, five from the tail, each cut at 1000 characters.
 *
 * For `JSON.stringify(value)` — one line — that takes the `lines.length <= 10`
 * branch and returns the string **truncated at 1000 characters with no
 * truncation notice**. The model is handed JSON cut mid-token and nothing says
 * so. Pretty-printing puts the result on the many-line branch, which does emit
 * `... [N lines truncated] ...`, and makes the head and tail land on whole
 * fields.
 *
 * So the shape below is written for that preview: a summary sentence first, so
 * the head is informative even when everything after it is gone, and a closing
 * recap last, so the tail is too. Reported upstream; this is the accommodation
 * until it is fixed, not a workaround for something we could do better here.
 */

export interface CapabilityToolOptions {
  /** The scope's resolved methods. Only the read ones become tools. */
  readonly methods: readonly MethodSpec[];
  /** Routed to the Host, with `origin: "agent"`. */
  invoke(name: string, args: Record<string, unknown>): InvokeResult;
  /**
   * Every accepted call, in order.
   *
   * The runner needs these for two reasons it cannot get from the return
   * value: the Host's data-model writes have to be ingested *before* this
   * turn's components, and a turn that called a capability must redraw.
   */
  onCalled(method: MethodSpec, messages: readonly SpecA2UIMessage[]): void;
}

/** One parameter, as JSON Schema. */
function parameterSchema(param: ParamSpec): Record<string, unknown> {
  switch (param.type) {
    case "string":
      return { type: "string" };
    case "string[]":
      return { type: "array", items: { type: "string" } };
    case "object[]":
      return { type: "array", items: { type: "object" } };
  }
}

function argumentsSchema(method: MethodSpec): Record<string, unknown> {
  return {
    type: "object",
    properties: Object.fromEntries(method.input.map((param) => [param.name, parameterSchema(param)])),
    required: method.input.filter((param) => param.required).map((param) => param.name),
    additionalProperties: false,
  };
}

/** The data-model writes a result carries, keyed by the path they landed at. */
function writtenValues(messages: readonly SpecA2UIMessage[]): Record<string, unknown> {
  const written: Record<string, unknown> = {};
  for (const message of messages) {
    if (!("updateDataModel" in message)) continue;
    const { path, value } = message.updateDataModel;
    // The protocol allows the path to be omitted, meaning the root.
    written[path ?? "/"] = value;
  }
  return written;
}

/** "12 restaurants" — the one number worth putting in the first line. */
function countOf(method: MethodSpec, written: Record<string, unknown>): string {
  const value = written[method.output.path];
  if (method.output.kind === "object[]" && Array.isArray(value)) {
    return `${value.length} item${value.length === 1 ? "" : "s"}`;
  }
  return "1 result";
}

function describeResult(method: MethodSpec, messages: readonly SpecA2UIMessage[]): string {
  const written = writtenValues(messages);
  const count = countOf(method, written);
  const paths = Object.keys(written);
  return [
    `${method.name} ran: ${count} at ${paths.join(", ")}.`,
    "This data is already in the surface's data model. Bind components to the paths above;"
    + " do not copy these values into a component as a literal.",
    "",
    JSON.stringify(written, null, 2),
    "",
    `(end of ${method.name}: ${count} at ${paths.join(", ")})`,
  ].join("\n");
}

/**
 * Tells the model what to do about a refusal, in its own terms.
 *
 * `precondition_failed` is the one worth distinguishing: it is not a mistake
 * the model made, it is a capability that is not available yet in this
 * session, and the repair is to run whatever establishes it or to say so —
 * not to retry with different arguments.
 */
function describeRefusal(method: MethodSpec, result: InvokeResult & { ok: false }): string {
  const advice = result.code === "precondition_failed"
    ? "Do not retry this call with different arguments. Either call a capability that establishes what it needs, or tell the user what is missing."
    : result.code === "invalid_args"
      ? "Fix the arguments this message names and call it again."
      : "Do not call this capability again this turn.";
  return `${method.name} was refused (${result.code}): ${result.message}\n${advice}`;
}

export function createCapabilityTools(options: CapabilityToolOptions): ContractTool[] {
  const { methods, invoke, onCalled } = options;

  return methods
    .filter((method) => method.effect === "read")
    .map((method) => new ContractTool({
      name: method.name,
      description: method.description,
      schema: argumentsSchema(method) as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        const result = invoke(method.name, (args ?? {}) as Record<string, unknown>);
        if (!result.ok) return describeRefusal(method, result);
        onCalled(method, result.messages);
        return describeResult(method, result.messages);
      },
    }));
}
