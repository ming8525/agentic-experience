/** JSON-only, stateless Responses protocol, deliberately migrated from the local browser spike. */
export type JSONValue = null | boolean | number | string | JSONValue[] | JSONObject;
export interface JSONObject { [key: string]: JSONValue }

export const RESPONSES_LIMITS = Object.freeze({
  requestBytes: 512 * 1024,
  responseBytes: 256 * 1024,
  historyMessages: 128,
  inputItems: 128,
  outputItems: 128,
  jsonDepth: 64,
  jsonNodes: 50_000,
});

const SAFE_ERRORS = {
  invalid_config: "Enter a valid API base URL, model ID and token provider.",
  missing_token: "A non-empty runtime ArcGIS token is required.",
  token_unavailable: "The runtime ArcGIS token could not be obtained.",
  credential_echo: "The request or response contains the current credential. Start a new requirement without credentials.",
  request_limit: "The model request exceeds the local size limit. Start a new requirement with less context.",
  response_limit: "The model response exceeds the local size limit. The task is not complete.",
  authentication: "ArcGIS rejected this credential. Sign in again and start a new run.",
  permission: "The model service denied permission. Check Portal, application and model access; signing in again may not grant access.",
  http_error: "The Responses service returned an HTTP error. The task is not complete.",
  network: "The Responses request failed. Check connectivity, CORS and the service URL.",
  invalid_json: "The Responses service did not return valid JSON.",
  service_error: "The Responses service reported an error. The task is not complete.",
  incomplete_response: "The Responses service did not complete the response. The task is not complete.",
  invalid_response: "The Responses service returned an invalid response. The task is not complete.",
  unsupported_content: "Only text and custom function tools are supported by this adapter.",
  invalid_tools: "The custom function tool definitions are invalid or duplicated.",
  invalid_arguments: "The model returned invalid function arguments; a JSON object is required.",
  unknown_tool: "The model requested a tool that was not offered for this request.",
  invalid_call_id: "A function call ID is missing, duplicated or already used.",
  parallel_tool_calls: "The service returned multiple function calls despite the single-call policy.",
  invalid_history: "The message history has missing, unmatched or inconsistent tool replay data.",
  missing_reasoning_replay: "Reasoning cannot be replayed without encrypted stateless continuation data.",
  refusal: "The model refused the request. The task is not complete.",
  unsupported_options: "This adapter only supports non-streaming stateless Responses requests.",
  aborted: "The run was cancelled. No late model result will be executed.",
} as const;
export type ResponsesErrorCode = keyof typeof SAFE_ERRORS;

/** Never accepts a remote message, body, URL, token, error cause or arbitrary summary. */
export class ArcGISResponsesError extends Error {
  readonly code: ResponsesErrorCode;
  constructor(code: ResponsesErrorCode) {
    const safeCode = Object.hasOwn(SAFE_ERRORS, code) ? code : "invalid_response";
    super(SAFE_ERRORS[safeCode]);
    this.name = "ArcGISResponsesError";
    this.code = safeCode;
  }
}

function fail(code: ResponsesErrorCode): never { throw new ArcGISResponsesError(code); }
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Reject getters, custom serialization, sparse arrays and non-JSON data without evaluating them. */
export function copyJSON(value: unknown, code: ResponsesErrorCode): JSONValue {
  const ancestors = new Set<object>();
  let nodes = 0;
  let characters = 0;
  function budget(text: string): void {
    characters += text.length;
    if (characters > RESPONSES_LIMITS.requestBytes) fail(code);
  }
  function copy(node: unknown, depth: number): JSONValue {
    if (++nodes > RESPONSES_LIMITS.jsonNodes || depth > RESPONSES_LIMITS.jsonDepth) fail(code);
    if (typeof node === "string") { budget(node); return node; }
    if (node === null || typeof node === "boolean") return node;
    if (typeof node === "number" && Number.isFinite(node)) return node;
    if (typeof node !== "object" || node === null || ancestors.has(node)) fail(code);
    const array = Array.isArray(node);
    if (!array && Object.getPrototypeOf(node) !== Object.prototype && Object.getPrototypeOf(node) !== null) fail(code);
    ancestors.add(node);
    const descriptors = Object.getOwnPropertyDescriptors(node);
    const keys = Reflect.ownKeys(descriptors);
    if (array && keys.length !== node.length + 1) fail(code);
    const result: JSONValue[] | JSONObject = array ? [] : {};
    for (const key of keys) {
      if (array && key === "length") continue;
      if (typeof key !== "string") fail(code);
      const descriptor = descriptors[key];
      if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) fail(code);
      if (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length)) fail(code);
      budget(key);
      Object.defineProperty(result, key, { value: copy(descriptor.value, depth + 1), enumerable: true, configurable: true, writable: true });
    }
    ancestors.delete(node);
    return result;
  }
  try { return copy(value, 0); } catch { return fail(code); }
}

export interface ResponsesFunctionTool extends JSONObject {
  type: "function";
  name: string;
  parameters: JSONObject;
  strict: false;
}

/** Input is the public convertToOpenAITool(tool) result, without strict overrides. */
export function toResponsesTools(converted: readonly unknown[]): ResponsesFunctionTool[] {
  const snapshot = copyJSON(converted, "invalid_tools");
  if (!Array.isArray(snapshot)) fail("invalid_tools");
  const names = new Set<string>();
  return snapshot.map((tool) => {
    if (!record(tool) || tool.type !== "function" || !record(tool.function)) fail("invalid_tools");
    const fn = tool.function;
    if (!nonempty(fn.name) || !/^[A-Za-z0-9_-]{1,64}$/.test(fn.name) || names.has(fn.name)) fail("invalid_tools");
    if (!record(fn.parameters)) fail("invalid_tools");
    if (fn.description !== undefined && typeof fn.description !== "string") fail("invalid_tools");
    names.add(fn.name);
    // No schema normalization: optional/defaulted inputs stay optional.
    return {
      type: "function", name: fn.name,
      ...(fn.description !== undefined ? { description: fn.description } : {}),
      parameters: fn.parameters as JSONObject, strict: false,
    };
  });
}

export interface ResponsesToolCall {
  type: "tool_call";
  id: string;
  name: string;
  args: JSONObject;
}
export interface ParsedResponsesOutput {
  text: string;
  toolCalls: ResponsesToolCall[];
  output: JSONObject[];
}

function parseArguments(value: unknown): JSONObject {
  if (typeof value !== "string") fail("invalid_arguments");
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { fail("invalid_arguments"); }
  if (!record(parsed)) fail("invalid_arguments");
  return copyJSON(parsed, "invalid_arguments") as JSONObject;
}

/** Exact current-token matches only, including JSON-escaped function arguments; not arbitrary encodings. */
export function assertNoCredential(value: unknown, token: string): void {
  const pending = [copyJSON(value, "invalid_response")];
  while (pending.length) {
    const node = pending.pop()!;
    if (typeof node === "string") {
      if (node.includes(token)) fail("credential_echo");
    } else if (Array.isArray(node)) {
      pending.push(...node);
    } else if (node !== null && typeof node === "object") {
      for (const [key, entry] of Object.entries(node)) {
        if (key.includes(token)) fail("credential_echo");
        pending.push(entry);
      }
      if (node.type === "function_call" && typeof node.arguments === "string") pending.push(parseArguments(node.arguments));
    }
  }
}

function parseOutput(value: unknown, toolNames: ReadonlySet<string>): ParsedResponsesOutput {
  if (!Array.isArray(value) || value.length === 0) fail("invalid_response");
  if (value.length > RESPONSES_LIMITS.outputItems) fail("response_limit");
  const output = copyJSON(value, "invalid_response") as JSONObject[];
  const texts: string[] = [];
  const toolCalls: ResponsesToolCall[] = [];
  const callIds = new Set<string>();
  for (const item of output) {
    if (!record(item) || typeof item.type !== "string") fail("invalid_response");
    // status is optional on standard reasoning / function_call items.
    if (item.status !== undefined && item.status !== "completed") fail("incomplete_response");
    switch (item.type) {
      case "reasoning":
        if (!nonempty(item.encrypted_content)) fail("missing_reasoning_replay");
        if (item.summary !== undefined && (!Array.isArray(item.summary) || item.summary.some((block) =>
          !record(block) || block.type !== "summary_text" || typeof block.text !== "string"))) fail("invalid_response");
        if (item.content !== undefined && (!Array.isArray(item.content) || item.content.some((block) =>
          !record(block) || block.type !== "reasoning_text" || typeof block.text !== "string"))) fail("unsupported_content");
        break;
      case "message":
        // Unlike reasoning/function_call, an output message requires a status.
        if (item.status !== "completed") fail("incomplete_response");
        if (item.role !== "assistant" || !Array.isArray(item.content)) fail("invalid_response");
        for (const block of item.content) {
          if (!record(block)) fail("invalid_response");
          if (block.type === "refusal") fail("refusal");
          if (block.type !== "output_text") fail("unsupported_content");
          if (typeof block.text !== "string") fail("invalid_response");
          texts.push(block.text);
        }
        break;
      case "function_call":
        if (!nonempty(item.call_id) || callIds.has(item.call_id)) fail("invalid_call_id");
        callIds.add(item.call_id);
        if (typeof item.name !== "string" || !toolNames.has(item.name)) fail("unknown_tool");
        toolCalls.push({ type: "tool_call", id: item.call_id, name: item.name, args: parseArguments(item.arguments) });
        break;
      default:
        fail("unsupported_content");
    }
  }
  if (toolCalls.length > 1) fail("parallel_tool_calls");
  const text = texts.join("");
  if (!text.trim() && toolCalls.length === 0) fail("invalid_response");
  return { text, toolCalls, output };
}

export function isAuthenticationCode(code: unknown): boolean {
  return [401, 498, 499, "401", "498", "499", "invalid_token", "token_expired", "invalid_api_key", "authentication_error"].includes(code as string | number);
}
export function isPermissionCode(code: unknown): boolean {
  return [403, "403", "insufficient_permissions", "permission_denied", "insufficient_scope"].includes(code as string | number);
}

/** Follow bounded SDK causes by class/code only, never by remote English text. */
export function isCredentialRejection(error: unknown): boolean {
  const seen = new Set<Error>();
  try {
    while (error instanceof Error && !seen.has(error) && seen.size < 32) {
      if (error instanceof ArcGISResponsesError) return error.code === "authentication";
      seen.add(error);
      error = error.cause;
    }
  } catch { /* Unknown errors cannot revoke credentials. */ }
  return false;
}

export function parseResponsesResponse(
  value: unknown,
  tools: readonly ResponsesFunctionTool[],
  previousCallIds: readonly string[] = [],
): ParsedResponsesOutput {
  const snapshot = copyJSON(value, "invalid_response");
  if (!record(snapshot)) fail("invalid_response");
  if (snapshot.error != null) {
    const error = snapshot.error;
    if (record(error) && (isPermissionCode(error.code) || isPermissionCode(error.status))) fail("permission");
    if (record(error) && (isAuthenticationCode(error.code) || isAuthenticationCode(error.status))) fail("authentication");
    fail("service_error");
  }
  if (snapshot.status !== "completed" || snapshot.incomplete_details != null) fail("incomplete_response");
  const parsed = parseOutput(snapshot.output, new Set(tools.map((tool) => tool.name)));
  if (parsed.toolCalls.some((call) => previousCallIds.includes(call.id))) fail("invalid_call_id");
  return parsed;
}

export interface ResponsesHistoryMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: unknown;
  toolCalls?: unknown;
  toolCallId?: unknown;
  replay?: unknown;
}

/** LangChain string or text-block content only; no lossy image/audio conversion. */
function textContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) fail("unsupported_content");
  const blocks = copyJSON(content, "unsupported_content") as JSONValue[];
  return blocks.map((block) => {
    if (!record(block) || block.type !== "text" || typeof block.text !== "string") fail("unsupported_content");
    return block.text;
  }).join("");
}

function equalJSON(a: JSONValue, b: JSONValue): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((entry, index) => equalJSON(entry, b[index]));
  if (record(a) && record(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && equalJSON(a[key] as JSONValue, b[key] as JSONValue));
  }
  return false;
}

export function toResponsesInput(history: readonly ResponsesHistoryMessage[], tools: readonly ResponsesFunctionTool[]): {
  input: JSONObject[];
  callIds: string[];
} {
  if (history.length > RESPONSES_LIMITS.historyMessages) fail("request_limit");
  const input: JSONObject[] = [];
  const seen = new Set<string>();
  const pending = new Set<string>();
  const toolNames = new Set(tools.map((tool) => tool.name));
  for (const message of history) {
    const text = textContent(message.content);
    if (text.length > RESPONSES_LIMITS.requestBytes) fail("request_limit");
    if (message.role === "tool") {
      if (!nonempty(message.toolCallId) || !pending.delete(message.toolCallId)) fail("invalid_history");
      input.push({ type: "function_call_output", call_id: message.toolCallId, output: text });
    } else {
      if (pending.size > 0) fail("invalid_history");
      if (message.role === "assistant" && message.replay !== undefined) {
        const calls = message.toolCalls ?? [];
        if (!Array.isArray(calls)) fail("invalid_history");
        const replay = parseOutput(message.replay, toolNames);
        // Fail closed if another layer has dropped or changed the executable call.
        if (replay.text !== text || calls.length !== replay.toolCalls.length) fail("invalid_history");
        replay.toolCalls.forEach((expected, index) => {
          const call: unknown = calls[index];
          if (!record(call) || call.id !== expected.id || call.name !== expected.name ||
            (call.type !== undefined && call.type !== "tool_call") ||
            !equalJSON(copyJSON(call.args, "invalid_history"), expected.args)) fail("invalid_history");
          if (seen.has(expected.id)) fail("invalid_call_id");
          seen.add(expected.id);
          pending.add(expected.id);
        });
        // Replay the exact ordered JSON items once, never regenerate assistant text.
        input.push(...replay.output);
      } else {
        if (message.role === "assistant") {
          const calls = message.toolCalls ?? [];
          if (!Array.isArray(calls) || calls.length > 0) fail("invalid_history");
        } else if (message.role !== "system" && message.role !== "user") fail("unsupported_content");
        input.push({ role: message.role, content: text });
      }
    }
    if (input.length > RESPONSES_LIMITS.inputItems) fail("request_limit");
  }
  if (pending.size > 0) fail("invalid_history");
  if (new TextEncoder().encode(JSON.stringify(input)).byteLength > RESPONSES_LIMITS.requestBytes) fail("request_limit");
  return { input, callIds: [...seen] };
}

export function assertNotAborted(signal?: AbortSignal): void {
  // Never throw signal.reason: it can contain credentials or an arbitrary error.
  if (signal?.aborted) fail("aborted");
}
