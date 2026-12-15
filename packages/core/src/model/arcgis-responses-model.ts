/**
 * ArcGIS transport for the OpenAI Responses API.
 *
 * `ChatOpenAI({ useResponsesApi: true })` owns the protocol: tool conversion,
 * message history, tool-call pairing and output parsing. Everything this file
 * adds is the part an SDK cannot do for us — ArcGIS header auth with a per-call
 * token, an exact-token echo guard in both directions, hard size limits, a few
 * waits for a busy service (429), one more ask of a request that stopped answering, a fixed safe error vocabulary, fail-closed validation of the raw response before the
 * SDK is allowed to parse it, dropping reasoning from the replayed history
 * (`stripReasoningFromReplay`), and each request's usage for a development
 * listener (`model-usage.ts`).
 */
import { ChatOpenAI, ChatOpenAIResponses, type ChatOpenAICallOptions } from "@langchain/openai";
import type { BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import type { CallbackManagerForLLMRun } from "@langchain/core/callbacks/manager";
import type { ConnectionSettings } from "./dialogue-safety.js";
import {
  ArcGISResponsesError, assertNotAborted, assertNoCredential, assertValidResponsePayload, fail,
  isAuthenticationCode, isPermissionCode, record, RESPONSES_LIMITS,
} from "./responses-protocol.js";
import { reportModelUsage, serviceCodeOf, tokenCount, usageWatched, type UsageLabel } from "./model-usage.js";

export { ArcGISResponsesError, assertNotAborted } from "./responses-protocol.js";

export interface ArcGISResponsesConfig {
  baseURL: string;
  model: string;
  getArcGISToken: () => string | Promise<string>;
  /** The service refused `token`. Resolves true when one retry with a new token is worth it. */
  onAuthenticationRejected?: (token: string) => Promise<boolean>;
  fetch?: typeof globalThis.fetch;
  /** Whose requests these are, for the usage record (`model-usage.ts`); unlabelled requests are not reported. */
  usage?: UsageLabel;
  /** How long a request may go with no bytes before it is given up and asked once more; `IDLE_TIMEOUT_MS` unless given. */
  idleTimeoutMs?: number;
}
export type ArcGISResponsesCallOptions = ChatOpenAICallOptions;

/**
 * ChatOpenAI insists on a key. ArcGIS authenticates with its own header, so this
 * placeholder exists only to get past that check; the hardened fetch builds the
 * outgoing headers from scratch and it never reaches the network.
 */
const UNUSED_API_KEY = "arcgis-uses-the-x-esri-authorization-header";

type ResponsesInvocationParams = ReturnType<ChatOpenAIResponses["invocationParams"]>;

const RESPONSES_PATH = "/responses";
/**
 * Exactly what this adapter is allowed to put on the wire; anything else fails closed.
 *
 * `include` is deliberately absent. It used to pin `reasoning.encrypted_content`,
 * and that is exactly what the ArcGIS gateway cannot honour (see
 * `stripReasoningFromReplay`), so an SDK change that starts sending it again must
 * fail here rather than silently reintroduce the defect.
 */
const ALLOWED_REQUEST_KEYS = new Set(["model", "input", "tools", "tool_choice", "stream", "store", "parallel_tool_calls", "text"]);

function endpointFor(baseURL: unknown): { base: string; endpoint: string } {
  if (typeof baseURL !== "string" || !baseURL.trim()) throw new ArcGISResponsesError("invalid_config");
  try {
    const url = new URL(baseURL.trim());
    const loopback = url.hostname === "localhost" || url.hostname === "[::1]" || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(url.hostname);
    const path = decodeURIComponent(url.pathname).replace(/\/+$/, "");
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
      url.username || url.password || url.search || url.hash || baseURL.includes("?") || baseURL.includes("#") ||
      /\/(?:responses|chat\/completions|completions|embeddings|messages)(?:\/|$)/i.test(path)) {
      throw new ArcGISResponsesError("invalid_config");
    }
    url.pathname = `${url.pathname.replace(/\/+$/, "")}${RESPONSES_PATH}`;
    // The SDK appends the path itself, so it gets the endpoint minus that suffix
    // rather than a second normalization of the caller's string.
    return { base: url.href.slice(0, -RESPONSES_PATH.length), endpoint: url.href };
  } catch {
    throw new ArcGISResponsesError("invalid_config");
  }
}

/** Bound successful bodies while reading; error bodies are never read. `onBytes` hears each chunk as it arrives. */
async function readPayload(response: Response, signal?: AbortSignal, onBytes?: () => void): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > RESPONSES_LIMITS.responseBytes) {
    void response.body?.cancel().catch(() => {});
    throw new ArcGISResponsesError("response_limit");
  }
  if (!response.body) throw new ArcGISResponsesError("invalid_json");
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  let complete = false;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let text = "";
    for (;;) {
      assertNotAborted(signal);
      const { done, value } = await reader.read();
      assertNotAborted(signal);
      if (done) { complete = true; break; }
      onBytes?.();
      bytes += value.byteLength;
      if (bytes > RESPONSES_LIMITS.responseBytes) throw new ArcGISResponsesError("response_limit");
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    assertNotAborted(signal);
    if (error instanceof ArcGISResponsesError && error.code === "response_limit") throw error;
    throw new ArcGISResponsesError("invalid_json");
  } finally {
    signal?.removeEventListener("abort", cancel);
    if (!complete) cancel();
    reader.releaseLock();
  }
}

/**
 * The request defaults are enforced by inspection, not by patching: if the SDK
 * ever stops sending one of them, the run fails instead of quietly turning into
 * a stored, streaming or parallel-tool-call request.
 */
function assertConformingRequest(body: unknown): Set<string> {
  if (!record(body)) fail("unsupported_options");
  for (const key of Object.keys(body)) if (!ALLOWED_REQUEST_KEYS.has(key)) fail("unsupported_options");
  if (body.stream !== false || body.store !== false || body.parallel_tool_calls !== false) fail("unsupported_options");
  // `text` is where response_format and verbosity would arrive; this adapter sends neither.
  if (body.text !== undefined && (!record(body.text) || Object.keys(body.text).length > 0)) fail("unsupported_options");
  if (typeof body.model !== "string" || !body.model.trim()) fail("invalid_config");
  if (!Array.isArray(body.input)) fail("unsupported_options");
  if (body.input.length > RESPONSES_LIMITS.inputItems) fail("request_limit");
  if (body.tools !== undefined && !Array.isArray(body.tools)) fail("invalid_tools");
  const names = new Set<string>();
  for (const tool of (body.tools ?? []) as unknown[]) {
    if (!record(tool) || tool.type !== "function" || typeof tool.name !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name) || names.has(tool.name) || !record(tool.parameters)) fail("invalid_tools");
    names.add(tool.name);
  }
  const choice = body.tool_choice;
  if (typeof choice === "string") {
    if (choice !== "auto" && choice !== "none" && choice !== "required") fail("unsupported_options");
  } else if (record(choice) && choice.type === "function") {
    if (typeof choice.name !== "string" || !names.has(choice.name)) fail("unknown_tool");
  } else if (choice !== undefined) {
    fail("unsupported_options");
  }
  return names;
}

interface TransportState { calls: number; toolNames: string[] }

/** How long a busy service (429) is waited for when it does not say, before each of the requests that follow. */
const BUSY_WAITS_MS = [2_000, 4_000, 8_000];
/** A service that asks for a longer wait is not waited for: the turn says to try again. */
const MAX_BUSY_WAIT_MS = 30_000;

/** The service answered 429; `waitMs` is its `Retry-After`, when it gave one. Never leaves the hardened fetch. */
class ServiceBusy {
  constructor(readonly waitMs: number | undefined) {}
}

/**
 * How long a request may go with no bytes before it is given up and asked once more. Requests are not streamed
 * (`stream: false`), so the service sends nothing, its headers included, until the whole answer is ready: this bounds
 * the whole answer, its reasoning included, and then each gap while its body is read. Streaming would let it time
 * only the silences between chunks.
 */
export const IDLE_TIMEOUT_MS = 180_000;

/** No bytes came for the idle time. Never leaves the hardened fetch. */
class Stalled {}

/**
 * A signal that aborts when `outer` does, or when `ms` pass with no `poke()`; `stalled()` says it was the second.
 * `stop()` clears its timer and listener.
 */
function idleWatch(outer: AbortSignal | undefined, ms: number) {
  const controller = new AbortController();
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poke = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { stalled = true; controller.abort(); }, ms);
  };
  const follow = () => controller.abort();
  outer?.addEventListener("abort", follow, { once: true });
  if (outer?.aborted) controller.abort();
  poke();
  return {
    signal: controller.signal, poke, stalled: () => stalled,
    stop: () => { clearTimeout(timer); outer?.removeEventListener("abort", follow); },
  };
}

/** `Retry-After` as milliseconds from now: delay-seconds or an HTTP date. */
function retryAfterMs(value: string | null): number | undefined {
  if (value === null) return undefined;
  const ms = /^\s*\d+\s*$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

/** Resolves after `ms`, or at once when `signal` aborts; the caller checks which. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
    if (signal?.aborted) done();
  }).then(() => assertNotAborted(signal));
}

/** What a watched request saw, for its usage entry: numbers and codes only. */
interface Seen {
  retries: number;
  status?: number;
  serviceCode?: string;
  model?: string;
  usage?: unknown;
  calls?: string[];
}

function createHardenedFetch(
  config: ArcGISResponsesConfig,
  endpoint: string,
  state: TransportState,
): typeof globalThis.fetch {
  const baseFetch = config.fetch ?? globalThis.fetch.bind(globalThis);
  const getToken = config.getArcGISToken;
  const label = config.usage;
  return async (input, init) => {
    if (!label || !usageWatched()) return request(input, init);
    const round = state.calls;
    const started = Date.now();
    const seen: Seen = { retries: 0 };
    const report = (error?: unknown) => {
      const usage = record(seen.usage) ? seen.usage : {};
      const counts = {
        inputTokens: tokenCount(usage.input_tokens),
        cachedInputTokens: tokenCount(record(usage.input_tokens_details) ? usage.input_tokens_details.cached_tokens : undefined),
        outputTokens: tokenCount(usage.output_tokens),
        reasoningTokens: tokenCount(record(usage.output_tokens_details) ? usage.output_tokens_details.reasoning_tokens : undefined),
      };
      reportModelUsage({
        conversation: label.conversation, agent: label.agent, round, ok: error === undefined,
        ...(error === undefined ? {} : { code: error instanceof ArcGISResponsesError ? error.code : "network" as const }),
        ...(seen.status !== undefined ? { status: seen.status } : {}),
        ...(seen.serviceCode ? { serviceCode: seen.serviceCode } : {}),
        ...(seen.model ? { model: seen.model } : {}),
        ...(seen.calls ? { calls: seen.calls } : {}),
        ...Object.fromEntries(Object.entries(counts).filter(([, value]) => value !== undefined)),
        retries: seen.retries, ms: Date.now() - started,
      });
    };
    try {
      const response = await request(input, init, seen);
      report();
      return response;
    } catch (error) {
      report(error);
      throw error;
    }
  };

  async function request(input: Parameters<typeof globalThis.fetch>[0], init: RequestInit | undefined, seen?: Seen): Promise<Response> {
    const signal = init?.signal ?? undefined;
    assertNotAborted(signal);
    // The SDK must not be able to retarget the request, stream it, or send a body we have not read.
    if (String(input) !== endpoint || init?.method !== "POST" || typeof init.body !== "string") fail("invalid_config");
    const body = init.body;
    if (new TextEncoder().encode(body).byteLength > RESPONSES_LIMITS.requestBytes) fail("request_limit");
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { fail("unsupported_options"); }
    state.toolNames = [...assertConformingRequest(parsed)];

    // A refused token gets one refresh and one retry; a busy service is asked again after the wait it names, or a
    // growing one, a few times; a request that stopped answering is asked once more. The body is a string, so it can
    // be resent as is.
    let refreshed = false;
    let stalledOnce = false;
    for (let busy = 0; ;) {
      const token = await readToken(signal);
      try { return await send(token); }
      catch (error) {
        if (error instanceof Stalled) {
          if (stalledOnce) throw new ArcGISResponsesError("stalled");
          stalledOnce = true;
          if (seen) seen.retries += 1;
          continue;
        }
        if (error instanceof ServiceBusy) {
          const wait = error.waitMs ?? BUSY_WAITS_MS[busy];
          if (busy++ === BUSY_WAITS_MS.length || wait === undefined || wait > MAX_BUSY_WAIT_MS) throw new ArcGISResponsesError("rate_limited");
          await pause(wait, signal);
          if (seen) seen.retries += 1;
          continue;
        }
        if (!(error instanceof ArcGISResponsesError) || error.code !== "authentication" || !config.onAuthenticationRejected) throw error;
        let retry = false;
        try { retry = await config.onAuthenticationRejected(token); } catch { /* No retry. */ }
        assertNotAborted(signal);
        if (!retry || refreshed) throw error;
        refreshed = true;
        if (seen) seen.retries += 1;
      }
    }

    async function send(token: string): Promise<Response> {
      // Reject the whole request, never redact/repair definitions, tool arguments or replay.
      assertNoCredential(parsed, token);
      assertNoCredential(endpoint, token);

      // Given up when no bytes come for the idle time: before its headers, or between chunks of its body.
      const idle = idleWatch(signal, config.idleTimeoutMs ?? IDLE_TIMEOUT_MS);
      try {
        return await sendWatched(token, idle);
      } catch (error) {
        assertNotAborted(signal);
        if (idle.stalled()) throw new Stalled();
        throw error;
      } finally {
        idle.stop();
      }
    }

    async function sendWatched(token: string, idle: ReturnType<typeof idleWatch>): Promise<Response> {
      let response: Response;
      try {
        // Headers are rebuilt, not merged: that is what drops the placeholder
        // Authorization header and the SDK's client-identification headers.
        response = await baseFetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-Esri-Authorization": `Bearer ${token}` },
          body, signal: idle.signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        });
      } catch (error) {
        assertNotAborted(signal);
        if (error instanceof ArcGISResponsesError) throw error;
        throw new ArcGISResponsesError("network");
      }
      idle.poke();
      assertNotAborted(signal);
      if (seen) seen.status = response.status;
      if (response.status === 429) throw new ServiceBusy(retryAfterMs(response.headers.get("retry-after")));
      if (!response.ok) {
        // Do not read error bodies, statusText or the response URL into an error. Watched, only the
        // service's error code is read, for the usage record; it never reaches the error.
        if (seen) seen.serviceCode = await errorCodeOf(response, token, idle.signal);
        throw new ArcGISResponsesError(isPermissionCode(response.status) ? "permission" : isAuthenticationCode(response.status) ? "authentication" : "http_error");
      }
      const payload = await readPayload(response, idle.signal, idle.poke);
      assertNotAborted(signal);
      if (seen && record(payload)) {
        seen.usage = payload.usage;
        seen.model = serviceCodeOf(payload.model, token);
        if (record(payload.error)) seen.serviceCode = serviceCodeOf(payload.error.code, token);
      }
      const validated = assertValidResponsePayload(payload, new Set(state.toolNames));
      // Check all payload metadata, the joined assistant text and decoded arguments
      // before the SDK builds an AIMessage.
      assertNoCredential(validated.payload, token);
      assertNoCredential(validated.text, token);
      // Validated and clean, each call names a tool this request offered: a name of ours, never anything the model wrote.
      if (seen && Array.isArray(validated.payload.output)) {
        seen.calls = validated.payload.output.flatMap((item) => (record(item) && item.type === "function_call" && typeof item.name === "string" ? [item.name] : []));
      }
      assertNotAborted(signal);
      // Hand the SDK the validated snapshot, so a getter cannot show one value to
      // validation and another to parsing.
      return new Response(JSON.stringify(validated.payload), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  }

  /** The service's error code in an error body, read bounded, or nothing. */
  async function errorCodeOf(response: Response, token: string, signal: AbortSignal | undefined): Promise<string | undefined> {
    try {
      const payload = await readPayload(response, signal);
      return record(payload) && record(payload.error) ? serviceCodeOf(payload.error.code, token) : undefined;
    } catch {
      assertNotAborted(signal);
      return undefined;
    }
  }

  async function readToken(signal: AbortSignal | undefined): Promise<string> {
    let token: string;
    try {
      token = await getToken();
    } catch {
      assertNotAborted(signal);
      throw new ArcGISResponsesError("token_unavailable");
    }
    assertNotAborted(signal);
    // Headers may trim whitespace; reject instead of changing the credential checked for echoes.
    if (typeof token !== "string" || !token.trim() || token !== token.trim() || /[\r\n]/.test(token)) {
      throw new ArcGISResponsesError("missing_token");
    }
    return token;
  }
}

/**
 * `tool_choice` must name a bound tool. Rejecting here means an unbound name
 * never reaches the service and never costs a token read.
 *
 * LangChain's input contract is `"auto" | "none" | "any" | "required"`, a bare
 * tool name, or Chat Completions' `{ type: "function", function: { name } }`.
 * The Responses path converts both name forms correctly but **drops the bare
 * strings**: `formatToOpenAIToolChoice` returns a string, and the caller only
 * keeps object results, so `tool_choice` comes out `undefined`. Verified in
 * 1.6.2 and still present in 1.7.1 — that is the one thing patched here.
 *
 * Responses' own `{ type: "function", name }` is NOT a LangChain input shape;
 * passing it makes the SDK throw. It is accepted below because it is the shape
 * the service itself documents and a caller will reach for it, but it is our
 * convenience, not an SDK defect.
 */
function normalizeToolChoice(choice: unknown, tools: readonly unknown[] | undefined): ResponsesInvocationParams["tool_choice"] {
  if (choice === undefined || choice === null) return undefined;
  const names = new Set((tools ?? []).flatMap((tool) => record(tool) && typeof tool.name === "string" ? [tool.name] : []));
  if (choice === "auto" || choice === "none") return choice;
  if (choice === "required" || choice === "any") {
    if (names.size === 0) fail("unknown_tool");
    return "required";
  }
  const name = typeof choice === "string" ? choice
    : record(choice) && choice.type === "function"
      ? typeof choice.name === "string" ? choice.name
        : record(choice.function) && typeof choice.function.name === "string" ? choice.function.name : undefined
      : undefined;
  if (typeof name !== "string") fail("unsupported_options");
  if (!names.has(name)) fail("unknown_tool");
  return { type: "function", name };
}

/**
 * Reasoning items are dropped from the record the next request replays.
 *
 * A ZDR encrypted-reasoning blob is bound to the backend that minted it.
 * `aimodelsdev.arcgis.com` keeps a client on one backend only by a cookie
 * (`__ago-oai-aff-<hash>`: host-only, `SameSite=None`, `Secure`, `HttpOnly`),
 * which this fetch never returns (`credentials: "omit"`). Re-verified on
 * 2026-11-29: without it, replay fails in windows that come and go (in one,
 * 6/6 pairs and 5/5 chains failed with `invalid_encrypted_content`; outside
 * them 39/39 pairs passed); with `credentials: "include"` every run passed,
 * 6/6 in a failing window and 4/4 four-round chains, though only one failing
 * window covered both. The cookie is third-party to the app, so a browser
 * that blocks those loses affinity, and replay would need a fallback that
 * resends without reasoning on `invalid_encrypted_content`; `gpt-6-astra`
 * emitted no reasoning item, so it is untested. Replay stays off: the
 * ciphertext is not requested — but not requesting it is not enough. For an assistant
 * message with a `response_metadata.output` array, `@langchain/openai`'s
 * converter replays that array verbatim and never reaches its reasoning-aware
 * branch, so a reasoning item would still go back out: no ciphertext, but a
 * server-assigned `id` under `store: false`, which is a different failure
 * rather than a fix.
 *
 * This is replay policy, not reporting, so it lives here — where the history
 * for the next request is shaped — and not in the hardened fetch, whose job is
 * to say faithfully what the service returned. The cost is that the model loses
 * its chain of thought between tool rounds; the tool result text carries what
 * the next round needs.
 */
function stripReasoningFromReplay(result: ChatResult): ChatResult {
  for (const generation of result.generations) {
    const metadata = (generation as { message?: BaseMessage }).message?.response_metadata;
    if (record(metadata) && Array.isArray(metadata.output)) {
      metadata.output = metadata.output.filter((item) => !(record(item) && item.type === "reasoning"));
    }
  }
  return result;
}

/**
 * `ChatOpenAI.withConfig` — which is what `bindTools` returns — rebuilds a plain
 * `ChatOpenAI` from the original fields, so a subclass override of `_generate`
 * is silently dropped for every bound model. The per-call guards therefore live
 * on the shared Responses delegate, which the clones do carry over.
 *
 * It is also the only place the dropped-string `tool_choice` can be repaired.
 */
class ArcGISResponsesTransport extends ChatOpenAIResponses {
  readonly #state: TransportState;

  constructor(fields: ConstructorParameters<typeof ChatOpenAIResponses>[0], state: TransportState) {
    super(fields);
    this.#state = state;
  }

  invocationParams(options?: this["ParsedCallOptions"]): ResponsesInvocationParams {
    const params = super.invocationParams(options ? { ...options, tool_choice: undefined } : options);
    const choice = normalizeToolChoice(options?.tool_choice, params.tools);
    if (choice !== undefined) params.tool_choice = choice;
    return params;
  }

  async _generate(messages: BaseMessage[], options: this["ParsedCallOptions"], runManager?: CallbackManagerForLLMRun): Promise<ChatResult> {
    this.#state.calls += 1;
    this.#state.toolNames = [];
    assertNotAborted(options?.signal);
    if (messages.length > RESPONSES_LIMITS.historyMessages) fail("request_limit");
    try {
      return stripReasoningFromReplay(await super._generate(messages, options, runManager));
    } catch (error) {
      throw toSafeError(error, options?.signal);
    }
  }
}

/** Reduce any SDK or client wrapper back to this adapter's fixed error codes. */
function toSafeError(error: unknown, signal?: AbortSignal): ArcGISResponsesError {
  assertNotAborted(signal);
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current instanceof Error && !seen.has(current) && seen.size < 32) {
    if (current instanceof ArcGISResponsesError) return current;
    seen.add(current);
    current = current.cause;
  }
  return new ArcGISResponsesError("network");
}

export class ArcGISResponsesModel extends ChatOpenAI {
  readonly #state: TransportState;
  readonly #config: ArcGISResponsesConfig;

  static fromConnection(connection: ConnectionSettings): ArcGISResponsesModel {
    return new ArcGISResponsesModel({
      baseURL: connection.baseURL, model: connection.model,
      getArcGISToken: () => connection.getToken?.() ?? connection.token,
      onAuthenticationRejected: connection.onCredentialRejected,
    });
  }

  constructor(config: ArcGISResponsesConfig) {
    if (!config || typeof config.model !== "string" || !config.model.trim() || typeof config.getArcGISToken !== "function" ||
      (config.fetch !== undefined && typeof config.fetch !== "function")
      || (config.onAuthenticationRejected !== undefined && typeof config.onAuthenticationRejected !== "function")) throw new ArcGISResponsesError("invalid_config");
    const { base, endpoint } = endpointFor(config.baseURL);
    // Created before super() so the token getter is reachable only from the
    // fetch closure, never from a field the model can serialize or trace.
    const state: TransportState = { calls: 0, toolNames: [] };
    const fields = {
      model: config.model.trim(),
      apiKey: UNUSED_API_KEY,
      useResponsesApi: true,
      maxRetries: 0,
      disableStreaming: true,
      streaming: false,
      cache: false,
      // Stateless: no `store`, no reasoning replay, and no service-assigned item
      // ids carried across turns.
      zdrEnabled: true,
      supportsStrictToolCalling: false,
      // `parallel_tool_calls` is not a constructor field on ChatOpenAI; modelKwargs
      // is spread last into the Responses body, so this is where it can be pinned.
      modelKwargs: { parallel_tool_calls: false },
      configuration: {
        baseURL: base,
        fetch: createHardenedFetch(config, endpoint, state),
        dangerouslyAllowBrowser: true,
      },
    };
    super({ ...fields, responses: new ArcGISResponsesTransport(fields, state) });
    this.#state = state;
    this.#config = config;
  }

  /** The same transport for one turn: its requests are reported under `label`, their rounds counted from 1. */
  forTurn(label: UsageLabel): ArcGISResponsesModel {
    return new ArcGISResponsesModel({ ...this.#config, usage: label });
  }

  _llmType() { return "arcgis-responses"; }
  /** Shared with every model `withConfig`/`bindTools` derives from this one. */
  get calls(): number { return this.#state.calls; }
  get requestedToolNames(): string[] { return [...this.#state.toolNames]; }
}
