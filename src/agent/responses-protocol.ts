/**
 * The parts of the Responses contract the SDK does not hold for us: bounded JSON
 * copying, the exact-token echo guard, a fixed safe error vocabulary, and
 * fail-closed validation of a raw response before `@langchain/openai` parses it.
 * Protocol shape, tool conversion, history and output parsing are the SDK's job.
 */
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

export function fail(code: ResponsesErrorCode): never { throw new ArcGISResponsesError(code); }
export function record(value: unknown): value is Record<string, unknown> {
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

function parseArguments(value: unknown): JSONObject {
  if (typeof value !== "string") fail("invalid_arguments");
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { fail("invalid_arguments"); }
  if (!record(parsed)) fail("invalid_arguments");
  return copyJSON(parsed, "invalid_arguments") as JSONObject;
}

/** The text a block list renders as, so a split credential cannot slip through. */
function joinText(blocks: readonly JSONValue[]): string {
  return blocks.map((block) => typeof block === "string" ? block
    : record(block) && typeof block.text === "string" ? block.text : "").join("");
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
      // A secret split across adjacent text blocks is still the secret.
      if (Array.isArray(node.content)) pending.push(joinText(node.content));
    }
  }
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

/**
 * The SDK accepts a refusal, an unfinished response and an unoffered tool as
 * ordinary output. None of those may ever become an AIMessage here, so the raw
 * payload is judged before it is parsed.
 *
 * A reasoning item carrying no `encrypted_content` used to be rejected, because
 * replaying the ciphertext was the policy. It no longer is — the adapter neither
 * requests reasoning ciphertext nor replays reasoning items at all — so a bare
 * reasoning item is now the normal shape and is simply shape-checked.
 */
function assertValidOutput(value: unknown, toolNames: ReadonlySet<string>): string {
  if (!Array.isArray(value) || value.length === 0) fail("invalid_response");
  if (value.length > RESPONSES_LIMITS.outputItems) fail("response_limit");
  let text = "";
  let calls = 0;
  const callIds = new Set<string>();
  for (const item of value) {
    if (!record(item) || typeof item.type !== "string") fail("invalid_response");
    // status is optional on standard reasoning / function_call items.
    if (item.status !== undefined && item.status !== "completed") fail("incomplete_response");
    switch (item.type) {
      case "reasoning":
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
          text += block.text;
        }
        break;
      case "function_call":
        if (!nonempty(item.call_id) || callIds.has(item.call_id)) fail("invalid_call_id");
        callIds.add(item.call_id);
        if (typeof item.name !== "string" || !toolNames.has(item.name)) fail("unknown_tool");
        parseArguments(item.arguments);
        calls += 1;
        break;
      default:
        fail("unsupported_content");
    }
  }
  if (calls > 1) fail("parallel_tool_calls");
  if (!text.trim() && calls === 0) fail("invalid_response");
  return text;
}

/**
 * Returns the hardened snapshot the SDK is allowed to see, plus the assistant
 * text joined across output items — a credential split over two messages is
 * only visible once they are joined. Callers hand the SDK the copy rather than
 * the original so a getter cannot present one value to validation and another
 * to parsing.
 */
export function assertValidResponsePayload(value: unknown, toolNames: ReadonlySet<string>): { payload: JSONObject; text: string } {
  const snapshot = copyJSON(value, "invalid_response");
  if (!record(snapshot)) fail("invalid_response");
  if (snapshot.error != null) {
    const error = snapshot.error;
    if (record(error) && (isPermissionCode(error.code) || isPermissionCode(error.status))) fail("permission");
    if (record(error) && (isAuthenticationCode(error.code) || isAuthenticationCode(error.status))) fail("authentication");
    fail("service_error");
  }
  if (snapshot.status !== "completed" || snapshot.incomplete_details != null) fail("incomplete_response");
  const text = assertValidOutput(snapshot.output, toolNames);
  return { payload: snapshot as JSONObject, text };
}

export function assertNotAborted(signal?: AbortSignal): void {
  // Never throw signal.reason: it can contain credentials or an arbitrary error.
  if (signal?.aborted) fail("aborted");
}
