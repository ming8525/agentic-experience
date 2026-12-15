import test from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { DynamicStructuredTool } from '@langchain/core/tools';
import { ArcGISResponsesModel, ArcGISResponsesError, type ArcGISResponsesConfig, type ArcGISResponsesCallOptions } from '@agentic-workspace/core/model/arcgis-responses-model.js';
import { RESPONSES_LIMITS, type JSONObject, type ResponsesErrorCode } from '@agentic-workspace/core/model/responses-protocol.js';
import { watchModelUsage, type ModelUsage } from '@agentic-workspace/core/model/model-usage.js';

// Local fetch stubs and real SDK message/tool types only; never real credentials or services.
const TOKEN = 'synthetic-token-DO-NOT-USE-AS-A-CREDENTIAL';
const BASE_URL = 'https://fixture.invalid/arcgis/rest/ai';
const textItem = (text = 'Done.', id = 'msg_fixture') => ({
  type: 'message', id, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }],
});
// No `encrypted_content`: the adapter no longer asks for it, so this is the
// shape the service now returns, and nothing here may be replayed.
const reasoningItem = (id = 'rs_fixture') => ({
  type: 'reasoning', id, summary: [{ type: 'summary_text', text: 'Synthetic reasoning metadata; never user-visible.' }],
});
function functionCallItem({ name = 'read_file', args = { file_path: '/fixture.txt' }, callId = 'call_read', itemId = 'fc_read', ...overrides }: Record<string, unknown> = {}) {
  return { type: 'function_call', id: itemId, call_id: callId, name, arguments: JSON.stringify(args), status: 'completed', ...overrides };
}
const completed = (output: unknown[], overrides: Record<string, unknown> = {}) => ({
  object: 'response', id: 'resp_fixture', status: 'completed', error: null, incomplete_details: null, output, ...overrides,
});
const user = () => new HumanMessage('Use the offered tools.');
const userItem = (content = user().text) => ({ type: 'message', role: 'user', content });
/** A Responses function tool, which is what the SDK emits for a bound tool. */
const simpleTool = (name = 'read_file') => ({
  type: 'function' as const, function: { name, description: 'Synthetic tool', parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } },
});
const safeError = (code: ResponsesErrorCode) => (error: unknown) => {
  assert.ok(error instanceof ArcGISResponsesError);
  assert.equal(error.code, code);
  assert.equal(error.cause, undefined);
  assert.ok(!String(error).includes(TOKEN));
  assert.ok(!JSON.stringify(error).includes(TOKEN));
  assert.ok(!error.stack?.includes(TOKEN));
  return true;
};
interface RequestBody {
  input: JSONObject[];
  tools?: { name: string; parameters: JSONObject; strict?: unknown }[];
  [key: string]: unknown;
}
function stubFetch(queue: unknown[] = [completed([textItem()])]) {
  const requests: { url: string; init: RequestInit; body: RequestBody }[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    assert.ok(init && typeof init.body === 'string');
    requests.push({ url: String(url), init, body: JSON.parse(init.body) as RequestBody });
    const next = queue.shift();
    assert.notEqual(next, undefined, 'unexpected request: retries are forbidden');
    if (typeof next === 'function') return next(url, init);
    return new Response(JSON.stringify(next), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetch, requests };
}
function createModel(overrides: Partial<ArcGISResponsesConfig> = {}) {
  return new ArcGISResponsesModel({ baseURL: BASE_URL, model: 'fixture-model-id', getArcGISToken: () => TOKEN, ...overrides });
}
function realFileTools() {
  const file = (name: string, properties: Record<string, { type: 'string' }>) => new DynamicStructuredTool({
    name, description: 'Synthetic tool', schema: { type: 'object', properties, required: Object.keys(properties) }, func: async () => '',
  });
  return [file('write_file', { file_path: { type: 'string' }, content: { type: 'string' } }), file('read_file', { file_path: { type: 'string' } })];
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('a request is the native Responses HTTP contract, with a fresh token per call only in its header', async () => {
  const { fetch, requests } = stubFetch([completed([textItem('First')]), completed([textItem('Second')])]);
  let reads = 0;
  const model = createModel({ baseURL: `${BASE_URL}/`, fetch, getArcGISToken: async () => `${TOKEN}-${++reads}` });
  const before = JSON.stringify(model);
  assert.ok(!before.includes(TOKEN));
  assert.ok(!before.includes('getArcGISToken'));
  assert.equal(model.disableStreaming, true);
  const controller = new AbortController();
  const first = await model.invoke([new SystemMessage('Text system prompt.'), user()], { signal: controller.signal, callbacks: [] });
  const second = await model.invoke([user()], { callbacks: [] });
  assert.ok(AIMessage.isInstance(first));
  assert.equal(first.text, 'First');
  assert.equal(second.text, 'Second');
  assert.equal(reads, 2);
  assert.equal(model.calls, 2);
  assert.deepEqual(model.requestedToolNames, []);
  for (const [index, request] of requests.entries()) {
    assert.equal(request.url, `${BASE_URL}/responses`);
    assert.equal(request.init.method, 'POST');
    assert.equal(request.init.credentials, 'omit');
    assert.equal(request.init.redirect, 'error');
    assert.equal(request.init.referrerPolicy, 'no-referrer');
    const headers = new Headers(request.init.headers);
    assert.equal(headers.get('x-Esri-Authorization'), `Bearer ${TOKEN}-${index + 1}`);
    assert.equal(headers.get('content-type'), 'application/json');
    // The placeholder key ChatOpenAI demands, and the SDK's client headers, are dropped.
    assert.deepEqual([...headers.keys()].sort(), ['content-type', 'x-esri-authorization']);
    assert.deepEqual(Object.keys(request.body).sort(), ['model', 'input', 'stream', 'store', 'parallel_tool_calls', 'text'].sort());
    // The gateway cannot verify its own encrypted reasoning, so it is never requested.
    assert.equal(request.body.include, undefined);
    assert.equal(request.body.stream, false);
    assert.equal(request.body.store, false);
    assert.equal(request.body.parallel_tool_calls, false);
    assert.deepEqual(request.body.text, {});
    assert.equal(request.body.model, 'fixture-model-id');
    assert.ok(!String(request.init.body).includes(TOKEN));
  }
  assert.deepEqual(requests[0].body.input, [{ type: 'message', role: 'system', content: 'Text system prompt.' }, userItem()]);
  assert.ok(!JSON.stringify(model.toJSON()).includes(TOKEN));
});

test('real messages replay calls and results over two tool turns, with no reasoning on the wire', async () => {
  const fixture = [
    completed([reasoningItem('rs_write'), textItem('Writing.', 'msg_write'), functionCallItem({ name: 'write_file', args: { file_path: '/fixture.txt', content: 'Synthetic text' }, callId: 'call_write', itemId: 'fc_write' })]),
    completed([reasoningItem('rs_read'), textItem('Reading.', 'msg_read'), functionCallItem()]),
    completed([textItem('Finished.')]),
  ];
  const { fetch, requests } = stubFetch(structuredClone(fixture));
  const model = createModel({ fetch });
  const bound = model.bindTools(realFileTools());
  const messages: BaseMessage[] = [new SystemMessage('Use offered tools.'), user()];
  const write = await bound.invoke(messages, { callbacks: [] });
  assert.equal(write.tool_calls![0].id, 'call_write');
  assert.deepEqual(write.tool_calls![0].args, { file_path: '/fixture.txt', content: 'Synthetic text' });
  assert.equal(write.text, 'Writing.');
  messages.push(write, new ToolMessage({ content: 'Successfully wrote', tool_call_id: 'call_write' }));
  const read = await bound.invoke(messages, { callbacks: [] });
  assert.equal(read.tool_calls![0].id, 'call_read');
  messages.push(read, new ToolMessage({ content: [{ type: 'text', text: '1: Synthetic text' }], tool_call_id: 'call_read' }));
  const final = await bound.invoke(messages, { callbacks: [] });
  assert.equal(final.tool_calls!.length, 0);
  assert.equal(model.calls, 3);
  // No reasoning item reaches the wire on any turn: the ArcGIS gateway cannot
  // verify the ciphertext it minted, and an id-only reasoning item under
  // `store: false` is a different failure rather than a fix. This asserts on
  // what fetch received, not on the AIMessage, because the SDK's converter
  // replays `response_metadata.output` verbatim.
  for (const request of requests) assert.deepEqual(request.body.input.filter((item) => item.type === 'reasoning'), []);
  // Everything else is still replayed in order, exactly once: the assistant's
  // function_call and the matching function_call_output, with matching call_ids.
  // A ToolMessage carrying text blocks is sent as the JSON of those blocks, not
  // as the text they render to — the hand-rolled transport used to flatten it.
  // String content still travels as a plain string (call_write, above), so tool
  // results this app produces should be strings.
  const withoutReasoning = (output: unknown[]) => output.filter((item) => (item as { type: string }).type !== 'reasoning');
  assert.deepEqual(requests[2].body.input.slice(2), [
    ...withoutReasoning(fixture[0].output), { type: 'function_call_output', call_id: 'call_write', output: 'Successfully wrote' },
    ...withoutReasoning(fixture[1].output),
    { type: 'function_call_output', call_id: 'call_read', output: '[{"type":"text","text":"1: Synthetic text"}]' },
  ]);
  assert.deepEqual(requests[1].body.input.slice(2), [
    ...withoutReasoning(fixture[0].output), { type: 'function_call_output', call_id: 'call_write', output: 'Successfully wrote' },
  ]);
  const calls = requests[2].body.input.filter((item) => item.type === 'function_call');
  const results = requests[2].body.input.filter((item) => item.type === 'function_call_output');
  assert.deepEqual(calls.map((item) => item.call_id), ['call_write', 'call_read']);
  assert.deepEqual(results.map((item) => item.call_id), ['call_write', 'call_read']);
  assert.ok(!write.text.includes('Synthetic replay metadata'));
  assert.equal(requests[2].body.previous_response_id, undefined);
});

test('a non-conforming config or request is refused rather than repaired, before any token read', async () => {
  for (const baseURL of ['http://service.invalid/api', 'https://service.invalid/api?key=fixture', `${BASE_URL}/responses`, `${BASE_URL}/chat/completions`]) {
    assert.throws(() => createModel({ baseURL }), safeError('invalid_config'));
  }
  let reads = 0;
  const { fetch, requests } = stubFetch();
  const model = createModel({ fetch, getArcGISToken: () => { reads++; return TOKEN; } });
  for (const options of [{ response_format: { type: 'json_object' } }, { previous_response_id: 'resp_other' }, { truncation: 'auto' }]) {
    await assert.rejects(model.invoke([user()], { ...options, callbacks: [] } as ArcGISResponsesCallOptions), safeError('unsupported_options'));
  }
  // `include` is forbidden rather than pinned, so an SDK or caller that
  // reintroduces encrypted-reasoning replay fails closed instead of silently
  // re-arming the gateway defect.
  for (const include of [[], ['reasoning.encrypted_content']]) {
    await assert.rejects(model.withConfig({ include } as never).invoke([user()], { callbacks: [] }), safeError('unsupported_options'));
  }
  // A built-in (non-function) tool never reaches the service, and a tool choice
  // naming an unbound tool cannot be satisfied.
  await assert.rejects(model.bindTools([{ type: 'web_search' }] as never).invoke([user()], { callbacks: [] }), safeError('invalid_tools'));
  await assert.rejects(model.bindTools([simpleTool('read_file')], { tool_choice: 'execute' }).invoke([user()], { callbacks: [] }), safeError('unknown_tool'));
  assert.equal(reads, 0);
  assert.equal(requests.length, 0);
});

test('the current token never reaches fetch, and a response that echoes it fails the whole turn; the usage record, watched, holds only numbers and names', async () => {
  const replayAI = new AIMessage({
    content: 'Reading.',
    tool_calls: [{ type: 'tool_call', name: 'read_file', id: 'call_read', args: { label: TOKEN } }],
  });
  const outgoing: [BaseMessage[], ReturnType<typeof simpleTool>?][] = [
    [[new HumanMessage(TOKEN)]],
    [[new HumanMessage('old requirement'), new AIMessage(TOKEN), user()]],
    [[user(), replayAI, new ToolMessage({ content: 'rejected', tool_call_id: 'call_read' })], simpleTool()],
    [[user(), new AIMessage({ content: '', tool_calls: [{ type: 'tool_call', name: 'read_file', id: 'call_read', args: { file_path: '/fixture.txt' } }] }), new ToolMessage({ content: TOKEN, tool_call_id: 'call_read' })], simpleTool()],
    [[user()], { ...simpleTool(), function: { ...simpleTool().function, description: TOKEN } }],
  ];
  for (const [messages, tool] of outgoing) {
    const { fetch, requests } = stubFetch();
    const model = createModel({ fetch });
    const original = JSON.stringify(messages);
    await assert.rejects((tool ? model.bindTools([tool]) : model).invoke(messages, { callbacks: [] }), safeError('credential_echo'));
    assert.equal(requests.length, 0);
    assert.equal(JSON.stringify(messages), original, 'never redact or repair');
  }
  const escaped = [...TOKEN].map((letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
  const incoming = [
    completed([textItem(`Do not expose ${TOKEN}`)]),
    completed([functionCallItem({ arguments: `{"definition":{"label":"${escaped}"}}` })]),
    completed([functionCallItem()], { metadata: { private: TOKEN } }),
  ];
  for (const payload of incoming) {
    const { fetch, requests } = stubFetch([payload]);
    let outputs = 0;
    await assert.rejects(createModel({ fetch }).bindTools([simpleTool()]).invoke([user()], {
      callbacks: [{ handleLLMEnd() { outputs++; } }],
    }), safeError('credential_echo'));
    assert.equal(outputs, 0, 'no AI message reaches the model completion callback');
    assert.equal(requests.length, 1);
  }

  // Watched, a labelled turn reports each round: its tokens, or how it failed, and the service's code and the model that
  // answered only when each is an identifier, and the tools it called by name; never the token, a header, a call's
  // arguments or anything asked or answered. An unlabelled model reports nothing.
  const entries: ModelUsage[] = [];
  const unwatch = watchModelUsage((usage) => entries.push(usage));
  try {
    const usage = { input_tokens: 1200, input_tokens_details: { cached_tokens: 1024 }, output_tokens: 30, output_tokens_details: { reasoning_tokens: 0 } };
    const errorBody = (code: string) => () => new Response(JSON.stringify({ error: { code, message: `asked-marker ${TOKEN}` } }), { status: 400 });
    const { fetch } = stubFetch([
      completed([textItem('answered-marker')], { usage, model: 'gpt-6-sol-2026-11-12' }),
      errorBody('invalid_encrypted_content'), errorBody(TOKEN), errorBody('a message, not a code'),
      completed([textItem(`echo ${TOKEN}`)], { usage, model: TOKEN }),
      completed([textItem()], { usage }),
      completed([functionCallItem({ args: { file_path: '/called-marker.txt' } })], { usage }),
    ]);
    const turn = createModel({ fetch }).forTurn({ conversation: 'app', agent: 'answer' });
    const asked = [new HumanMessage('asked-marker')];
    await turn.invoke(asked, { callbacks: [] });
    for (let i = 0; i < 3; i++) await assert.rejects(turn.invoke(asked, { callbacks: [] }), safeError('http_error'));
    await assert.rejects(turn.invoke(asked, { callbacks: [] }), safeError('credential_echo'));
    await createModel({ fetch }).invoke(asked, { callbacks: [] });
    await turn.bindTools([simpleTool()]).invoke(asked, { callbacks: [] });
    assert.deepEqual(entries.map(({ ms, ...entry }) => (assert.ok(ms >= 0), entry)), [
      { conversation: 'app', agent: 'answer', round: 1, ok: true, status: 200, model: 'gpt-6-sol-2026-11-12', calls: [], inputTokens: 1200, cachedInputTokens: 1024, outputTokens: 30, reasoningTokens: 0, retries: 0 },
      { conversation: 'app', agent: 'answer', round: 2, ok: false, code: 'http_error', status: 400, serviceCode: 'invalid_encrypted_content', retries: 0 },
      { conversation: 'app', agent: 'answer', round: 3, ok: false, code: 'http_error', status: 400, retries: 0 },
      { conversation: 'app', agent: 'answer', round: 4, ok: false, code: 'http_error', status: 400, retries: 0 },
      { conversation: 'app', agent: 'answer', round: 5, ok: false, code: 'credential_echo', status: 200, inputTokens: 1200, cachedInputTokens: 1024, outputTokens: 30, reasoningTokens: 0, retries: 0 },
      { conversation: 'app', agent: 'answer', round: 6, ok: true, status: 200, calls: ['read_file'], inputTokens: 1200, cachedInputTokens: 1024, outputTokens: 30, reasoningTokens: 0, retries: 0 },
    ]);
    const recorded = JSON.stringify(entries);
    for (const secret of [TOKEN, 'Bearer', 'marker', 'Authorization']) assert.ok(!recorded.includes(secret), secret);
  } finally {
    unwatch();
  }
});

test('HTTP, network, JSON and embedded errors become controlled summaries, read no body and are not retried, but for a refused token, a busy service or a request that stopped answering', async () => {
  for (const status of [401, 403, 498, 500, 302]) {
    let calls = 0;
    let reads = 0;
    const unreadable = () => { reads++; throw new Error(TOKEN); };
    const fetch: typeof globalThis.fetch = async () => {
      calls++;
      return { ok: false, status, get statusText() { return unreadable(); }, get url() { return unreadable(); },
        get body() { return unreadable(); }, get headers() { return unreadable(); }, json: unreadable, text: unreadable } as unknown as Response;
    };
    await assert.rejects(createModel({ fetch }).invoke([user()], { callbacks: [] }), safeError(status === 403 ? 'permission' : [401, 498].includes(status) ? 'authentication' : 'http_error'));
    assert.equal(calls, 1);
    assert.equal(reads, 0);
  }
  // With a session to ask, a refused token gets one refresh and one retry, and no more.
  for (const refused of [[401], [498, 401]]) {
    const queue: unknown[] = [...refused.map((status) => () => new Response(null, { status })), completed([textItem()])];
    const { fetch, requests } = stubFetch(queue);
    const rejected: string[] = [];
    let reads = 0;
    const model = createModel({ fetch, getArcGISToken: () => `${TOKEN}-${++reads}`, onAuthenticationRejected: async (token) => { rejected.push(token); return true; } });
    if (refused.length === 1) await model.invoke([user()], { callbacks: [] });
    else await assert.rejects(model.invoke([user()], { callbacks: [] }), safeError('authentication'));
    assert.equal(requests.length, 2);
    assert.deepEqual(requests.map((r) => (r.init.headers as Record<string, string>)['x-Esri-Authorization']), [`Bearer ${TOKEN}-1`, `Bearer ${TOKEN}-2`]);
    assert.deepEqual(rejected, refused.map((_, i) => `${TOKEN}-${i + 1}`));
  }
  // A busy service (429) is asked again, the same request, after the wait it names, three times at most; a longer
  // wait than the transport keeps a turn for, or a cancel while waiting, ends it.
  const busy = (after: string) => () => new Response(null, { status: 429, headers: { 'Retry-After': after } });
  for (const [queue, made, outcome] of [
    [[busy('0'), busy('0'), completed([textItem()])], 3, null],
    [[busy('0'), busy('0'), busy('0'), busy('0')], 4, 'rate_limited'],
    [[busy('120')], 1, 'rate_limited'],
  ] as const) {
    const { fetch, requests } = stubFetch([...queue]);
    const reply = createModel({ fetch }).invoke([user()], { callbacks: [] });
    if (outcome) await assert.rejects(reply, safeError(outcome));
    else assert.equal((await reply).text, 'Done.');
    assert.equal(requests.length, made);
    assert.equal(new Set(requests.map((request) => request.init.body)).size, 1);
  }
  const cancel = new AbortController();
  const { fetch: waiting, requests: waited } = stubFetch([() => { setTimeout(() => cancel.abort(), 0); return busy('20')(); }]);
  await assert.rejects(createModel({ fetch: waiting }).invoke([user()], { signal: cancel.signal, callbacks: [] }), safeError('aborted'));
  assert.equal(waited.length, 1);

  // A request that sends no bytes for the idle time, before its headers or between chunks of its body, is given up and
  // asked once more, the same request; given up again, the turn says the model stopped answering. A cancel stays one.
  const silent = (_url: unknown, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  });
  const halfBody = () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"object":')); } }), { status: 200 });
  for (const [queue, made, outcome] of [
    [[silent, silent], 2, 'stalled'],
    [[silent, completed([textItem()])], 2, null],
    [[halfBody, completed([textItem()])], 2, null],
    [[halfBody, halfBody], 2, 'stalled'],
  ] as const) {
    const { fetch, requests } = stubFetch([...queue]);
    const reply = createModel({ fetch, idleTimeoutMs: 20 }).invoke([user()], { callbacks: [] });
    if (outcome) await assert.rejects(reply, safeError(outcome));
    else assert.equal((await reply).text, 'Done.');
    assert.equal(requests.length, made);
    assert.equal(new Set(requests.map((request) => request.init.body)).size, 1);
  }
  const stop = new AbortController();
  const { fetch: hanging, requests: hung } = stubFetch([(url: unknown, init: RequestInit) => { setTimeout(() => stop.abort(), 0); return silent(url, init); }]);
  await assert.rejects(createModel({ fetch: hanging, idleTimeoutMs: 1_000 }).invoke([user()], { signal: stop.signal, callbacks: [] }), safeError('aborted'));
  assert.equal(hung.length, 1);

  const offline = createModel({ fetch: async () => { throw new TypeError(`CORS/redirect ${TOKEN}`, { cause: TOKEN }); } });
  await assert.rejects(offline.invoke([user()], { callbacks: [] }), safeError('network'));
  await assert.rejects(createModel({ fetch: async () => new Response(`not JSON ${TOKEN}`) }).invoke([user()], { callbacks: [] }), safeError('invalid_json'));

  // An HTTP 200 that carries an error, a refusal or an unusable call cannot become a successful AI message.
  const cases: [unknown, ResponsesErrorCode][] = [
    [{ error: { code: 498, message: TOKEN } }, 'authentication'],
    [{ error: { code: 500, message: TOKEN } }, 'service_error'],
    [completed([{ ...textItem(), content: [{ type: 'refusal', refusal: TOKEN }] }]), 'refusal'],
    [completed([functionCallItem({ name: 'execute' })]), 'unknown_tool'],
    [completed([functionCallItem({ arguments: '[]' })]), 'invalid_arguments'],
    [completed([functionCallItem(), functionCallItem({ callId: 'another_call' })]), 'parallel_tool_calls'],
    [completed([textItem()], { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), 'incomplete_response'],
    [completed([{ type: 'web_search_call', status: 'completed' }]), 'unsupported_content'],
  ];
  for (const [response, code] of cases) {
    const { fetch, requests } = stubFetch([response]);
    let outputs = 0;
    await assert.rejects(createModel({ fetch }).bindTools([simpleTool()]).invoke([user()], {
      callbacks: [{ handleLLMEnd() { outputs++; } }],
    }), safeError(code));
    assert.equal(outputs, 0, 'no AI message reaches the model completion callback');
    assert.equal(requests.length, 1);
  }
});

test('a missing token, or a call cancelled before fetch, makes no request', async () => {
  for (const token of [undefined, '', 'token\r\ninjected: value', ` ${TOKEN}`]) {
    const { fetch, requests } = stubFetch();
    await assert.rejects(createModel({ fetch, getArcGISToken: () => token as string }).invoke([user()], { callbacks: [] }), safeError('missing_token'));
    assert.equal(requests.length, 0);
  }
  const { fetch, requests } = stubFetch();
  await assert.rejects(createModel({ fetch, getArcGISToken: () => { throw new Error(TOKEN); } }).invoke([user()], { callbacks: [] }), safeError('token_unavailable'));

  const aborted = new AbortController();
  aborted.abort(new Error(TOKEN));
  let reads = 0;
  const model = createModel({ fetch, getArcGISToken: () => { reads++; return TOKEN; } });
  await assert.rejects(model.invoke([user()], { signal: aborted.signal, callbacks: [] }), safeError('aborted'));
  assert.equal(reads, 0);

  // Cancelled while the token is awaited: a late token does not reach fetch.
  const token = deferred<string>();
  const started = deferred<void>();
  const controller = new AbortController();
  const pending = createModel({ fetch, getArcGISToken: () => { started.resolve(); return token.promise; } })
    .invoke([user()], { signal: controller.signal, callbacks: [] });
  await started.promise;
  controller.abort(TOKEN);
  token.resolve(TOKEN);
  await assert.rejects(pending, safeError('aborted'));
  assert.equal(requests.length, 0);
});

test('request and response sizes are bounded, refused rather than truncated', async () => {
  let tokenReads = 0;
  const { fetch, requests } = stubFetch();
  const model = createModel({ fetch, getArcGISToken: () => { tokenReads++; return TOKEN; } });
  for (const messages of [
    [new HumanMessage('x'.repeat(RESPONSES_LIMITS.requestBytes + 1))],
    Array.from({ length: RESPONSES_LIMITS.historyMessages + 1 }, () => user()),
  ]) await assert.rejects(model.invoke(messages, { callbacks: [] }), safeError('request_limit'));
  assert.equal(tokenReads, 0);
  assert.equal(requests.length, 0);

  // A body declared too large is cancelled unread; one that lies about its
  // length is cut off as it streams.
  for (const declaredLength of [String(RESPONSES_LIMITS.responseBytes + 1), '1']) {
    let cancelled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(64 * 1024).fill(32)); },
      cancel() { cancelled++; },
    }, { highWaterMark: 0 });
    const sized = createModel({ fetch: async () => new Response(body, { headers: { 'Content-Length': declaredLength } }) });
    await assert.rejects(sized.invoke([user()], { callbacks: [] }), safeError('response_limit'));
    assert.equal(cancelled, 1);
  }
  const many = Array.from({ length: RESPONSES_LIMITS.outputItems + 1 }, () => textItem());
  await assert.rejects(createModel({ fetch: stubFetch([completed(many)]).fetch }).invoke([user()], { callbacks: [] }), safeError('response_limit'));
});
