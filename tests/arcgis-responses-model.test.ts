import test from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, FunctionMessage, type BaseMessage } from '@langchain/core/messages';
import { convertToOpenAITool } from '@langchain/core/utils/function_calling';
import { toJsonSchema } from '@langchain/core/utils/json_schema';
import { createFilesystemMiddleware, StateBackend } from 'deepagents/browser';
import { ArcGISResponsesModel, ArcGISResponsesError, type ArcGISResponsesConfig, type ArcGISResponsesCallOptions } from '../src/agent/arcgis-responses-model.js';
import { RESPONSES_LIMITS, type ResponsesErrorCode, type ResponsesFunctionTool, type JSONObject } from '../src/agent/responses-protocol.js';

// Local fetch stubs and real SDK message/tool types only; never real credentials or services.
const TOKEN = 'synthetic-token-DO-NOT-USE-AS-A-CREDENTIAL';
const BASE_URL = 'https://fixture.invalid/arcgis/rest/ai';
const textItem = (text = 'Done.', id = 'msg_fixture') => ({
  type: 'message', id, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }],
});
const reasoningItem = (id = 'rs_fixture') => ({
  type: 'reasoning', id, summary: [{ type: 'summary_text', text: 'Synthetic replay metadata; never user-visible.' }],
  encrypted_content: `fixture-only-encrypted-${id}`,
});
function functionCallItem({ name = 'read_file', args = { file_path: '/fixture.txt' }, callId = 'call_read', itemId = 'fc_read', ...overrides }: Record<string, unknown> = {}) {
  return { type: 'function_call', id: itemId, call_id: callId, name, arguments: JSON.stringify(args), status: 'completed', ...overrides };
}
const completed = (output: unknown[], overrides: Record<string, unknown> = {}) => ({
  object: 'response', id: 'resp_fixture', status: 'completed', error: null, incomplete_details: null, output, ...overrides,
});
const user = () => new HumanMessage('Use the offered tools.');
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
  tools: ResponsesFunctionTool[];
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
  const tools = createFilesystemMiddleware({ backend: (runtime) => new StateBackend(runtime), tools: ['read_file', 'write_file'] }).tools;
  assert.ok(tools);
  return tools;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('native Responses HTTP contract, runtime token reads and private model serialization', async () => {
  const { fetch, requests } = stubFetch([completed([textItem('First')]), completed([textItem('Second')])]);
  let reads = 0;
  const model = createModel({ baseURL: `${BASE_URL}/`, fetch, getArcGISToken: async () => `${TOKEN}-${++reads}` });
  const before = JSON.stringify(model);
  assert.ok(!before.includes(TOKEN));
  assert.ok(!before.includes('getArcGISToken'));
  assert.ok(!before.includes(BASE_URL));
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
    assert.equal(headers.has('authorization'), false);
    assert.equal(headers.has('cookie'), false);
    assert.deepEqual(Object.keys(request.body).sort(), ['model', 'input', 'tools', 'stream', 'store', 'parallel_tool_calls', 'include'].sort());
    assert.deepEqual(request.body.include, ['reasoning.encrypted_content']);
    assert.equal(request.body.stream, false);
    assert.equal(request.body.store, false);
    assert.equal(request.body.parallel_tool_calls, false);
    assert.equal(request.body.model, 'fixture-model-id');
    assert.ok(!String(request.init.body).includes(TOKEN));
  }
  assert.equal(requests[0].init.signal, controller.signal);
  assert.deepEqual(requests[0].body.input, [{ role: 'system', content: 'Text system prompt.' }, { role: 'user', content: user().text }]);
  assert.ok(!JSON.stringify(model.toJSON()).includes(TOKEN));
});

test('immutable A/B bindings offer actual per-call tools, not shared instance state', async () => {
  const { fetch, requests } = stubFetch(Array.from({ length: 4 }, () => completed([textItem()])));
  const model = createModel({ fetch });
  const read = simpleTool('read_file');
  Object.assign(read.function, { strict: true });
  Object.freeze(read.function);
  const original = structuredClone(read);
  const a = model.bindTools([read]);
  const b = model.bindTools([simpleTool('write_file')], { tool_choice: 'auto' });
  assert.notEqual(a, b);
  assert.notEqual(a, model);
  assert.deepEqual(model.requestedToolNames, []);
  await a.invoke([user()], { callbacks: [] });
  assert.deepEqual(model.requestedToolNames, ['read_file']);
  (model.requestedToolNames as string[]).push('execute');
  assert.deepEqual(model.requestedToolNames, ['read_file']);
  await b.invoke([user()], { callbacks: [] });
  assert.deepEqual(model.requestedToolNames, ['write_file']);
  await a.invoke([user()], { callbacks: [] });
  await model.invoke([user()], { callbacks: [] });
  assert.deepEqual(requests.map((request) => request.body.tools.map((tool) => tool.name)), [['read_file'], ['write_file'], ['read_file'], []]);
  assert.deepEqual(read, original);
  assert.equal(requests[0].body.tools[0].strict, false);
  assert.equal(requests[0].body.tools[0].function, undefined);
  assert.equal(model.calls, 4);
  assert.deepEqual(model.requestedToolNames, []);
});

test('bindings snapshot schemas without retaining mutable original parameters', async () => {
  const { fetch, requests } = stubFetch();
  const model = createModel({ fetch });
  const original = simpleTool();
  const bound = model.bindTools([original]);
  original.function.parameters.properties.file_path.type = 'number';
  await bound.invoke([user()], { callbacks: [] });
  assert.equal(((requests[0].body.tools[0].parameters.properties as JSONObject).file_path as JSONObject).type, 'string');
});

test('public real SDK tool schemas retain optional pagination and original objects', async () => {
  const { fetch, requests } = stubFetch();
  const actualTools = realFileTools();
  const schemas = actualTools.map((tool) => tool.schema);
  const before = actualTools.map((tool) => convertToOpenAITool(tool));
  const model = createModel({ fetch });
  await model.bindTools(actualTools).invoke([user()], { callbacks: [] });
  assert.deepEqual(actualTools.map((tool) => convertToOpenAITool(tool)), before);
  assert.deepEqual(actualTools.map((tool) => tool.schema), schemas);
  const offered = requests[0].body.tools;
  assert.deepEqual(offered.map((tool) => tool.name).sort(), ['read_file', 'write_file']);
  const read = offered.find((tool) => tool.name === 'read_file')!;
  assert.ok((read.parameters.properties as JSONObject).offset);
  assert.ok((read.parameters.properties as JSONObject).limit);
  assert.deepEqual(read.parameters.required, ['file_path']);
  assert.equal(read.strict, false);
  const write = offered.find((tool) => tool.name === 'write_file')!;
  assert.deepEqual([...(write.parameters.required as string[])].sort(), ['content', 'file_path']);
  for (const tool of offered) {
    const original = actualTools.find((entry) => entry.name === tool.name)!;
    assert.deepEqual(tool.parameters, toJsonSchema(original.schema, { io: 'input' }));
  }
  const convertedRead = before.find((entry) => entry.function.name === 'read_file')!.function.parameters as { required: string[] };
  assert.ok(convertedRead.required.includes('offset'));
});

test('real messages preserve exact reasoning replay over two tool turns without duplication', async () => {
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
  assert.deepEqual(write.response_metadata.responsesReplay, fixture[0].output);
  assert.equal(write.content, 'Writing.');
  const copiedWrite = new AIMessage({ content: write.content, tool_calls: structuredClone(write.tool_calls), response_metadata: structuredClone(write.response_metadata) });
  messages.push(copiedWrite, new ToolMessage({ content: 'Successfully wrote', tool_call_id: 'call_write' }));
  const read = await bound.invoke(messages, { callbacks: [] });
  assert.equal(read.tool_calls![0].id, 'call_read');
  messages.push(read, new ToolMessage({ content: [{ type: 'text', text: '1: Synthetic text' }], tool_call_id: 'call_read' }));
  const final = await bound.invoke(messages, { callbacks: [] });
  assert.equal(final.tool_calls!.length, 0);
  assert.equal(model.calls, 3);
  assert.deepEqual(requests[1].body.input.slice(2), [...fixture[0].output, { type: 'function_call_output', call_id: 'call_write', output: 'Successfully wrote' }]);
  assert.deepEqual(requests[2].body.input.slice(2), [
    ...fixture[0].output, { type: 'function_call_output', call_id: 'call_write', output: 'Successfully wrote' },
    ...fixture[1].output, { type: 'function_call_output', call_id: 'call_read', output: '1: Synthetic text' },
  ]);
  assert.equal(requests[2].body.input.filter((item) => item.id === 'rs_write').length, 1);
  assert.ok(!write.text.includes('Synthetic replay metadata'));
  assert.equal(requests[2].body.previous_response_id, undefined);
  assert.equal(requests[2].body.conversation, undefined);
});

test('different invocations and instances do not inherit hidden model history', async () => {
  const { fetch, requests } = stubFetch(Array.from({ length: 3 }, () => completed([textItem()])));
  const model = createModel({ fetch });
  const first = await model.invoke([new HumanMessage('history one')], { callbacks: [] });
  await model.invoke([new HumanMessage('history two')], { callbacks: [] });
  const independent = createModel({ fetch });
  await independent.invoke([new HumanMessage('history three')], { callbacks: [] });
  assert.deepEqual(requests.map((request) => request.body.input), [
    [{ role: 'user', content: 'history one' }], [{ role: 'user', content: 'history two' }], [{ role: 'user', content: 'history three' }],
  ]);
  assert.equal((first.response_metadata.responsesReplay as unknown[]).length, 1);
  assert.equal(independent.calls, 1);
});

test('base URL, model and token provider are validated before any request', () => {
  const invalidURLs = ['', '   ', 'not a URL', 'http://service.invalid/api', 'ftp://service.invalid/api', 'https://user:pass@service.invalid/api', 'https://service.invalid/api?key=fixture', 'https://service.invalid/api#fragment', 'https://service.invalid/api?', 'https://service.invalid/api#', `${BASE_URL}/responses`, `${BASE_URL}/responses/`, `${BASE_URL}/responses/id`, `${BASE_URL}/chat/completions`, `${BASE_URL}/%72esponses`, `${BASE_URL}/embeddings`];
  for (const baseURL of invalidURLs) assert.throws(() => createModel({ baseURL }), safeError('invalid_config'));
  for (const model of [undefined, null, '', '  ', 42]) assert.throws(() => createModel({ model: model as string }), safeError('invalid_config'));
  assert.throws(() => createModel({ getArcGISToken: undefined }), safeError('invalid_config'));
  assert.throws(() => createModel({ fetch: 42 as unknown as typeof fetch }), safeError('invalid_config'));
  assert.throws(() => new ArcGISResponsesModel(undefined as unknown as ArcGISResponsesConfig), safeError('invalid_config'));
});

test('HTTPS and loopback HTTP are accepted with the exact Responses suffix', async () => {
  for (const baseURL of ['https://service.invalid', 'http://localhost:8080/v1', 'http://127.0.0.1:8080/v1', 'http://[::1]:8080/v1']) {
    const { fetch, requests } = stubFetch();
    await createModel({ baseURL, fetch }).invoke([user()], { callbacks: [] });
    assert.equal(requests[0].url, `${baseURL}/responses`);
  }
});

test('missing tokens and getter exceptions never leak or make a request', async () => {
  for (const token of [undefined, null, '', ' ', 42, 'token\r\ninjected: value']) {
    const { fetch, requests } = stubFetch();
    await assert.rejects(createModel({ fetch, getArcGISToken: () => token as string }).invoke([user()], { callbacks: [] }), safeError('missing_token'));
    assert.equal(requests.length, 0);
  }
  for (const getArcGISToken of [() => { throw new Error(TOKEN); }, async () => { throw new Error(TOKEN); }]) {
    const { fetch, requests } = stubFetch();
    await assert.rejects(createModel({ fetch, getArcGISToken }).invoke([user()], { callbacks: [] }), safeError('token_unavailable'));
    assert.equal(requests.length, 0);
  }
});

test('whitespace-padded tokens reject before native header normalization can bypass echo checks', async () => {
  // Native Request/Headers reproduce the reported identity change without sending a request.
  for (const suffix of [' ', '\t', ' \t']) {
    const headers = new Headers({ 'x-Esri-Authorization': `Bearer ${TOKEN}${suffix}` });
    const request = new Request(`${BASE_URL}/responses`, { method: 'POST', headers, body: '{}' });
    assert.equal(request.headers.get('x-Esri-Authorization'), `Bearer ${TOKEN}`);
  }
  for (const whitespace of [' ', '\t', ' \t', '\r', '\n', String.fromCharCode(0x00a0), String.fromCharCode(0x2003)]) {
    for (const token of [`${whitespace}${TOKEN}`, `${TOKEN}${whitespace}`, `${whitespace}${TOKEN}${whitespace}`]) {
      let calls = 0;
      let outputs = 0;
      const fetch: typeof globalThis.fetch = async (url, init) => {
        calls++;
        new Request(url, init);
        return new Response(JSON.stringify(completed([textItem(TOKEN)])));
      };
      const model = createModel({ fetch, getArcGISToken: () => token });
      // Neither a benign request with an echoed response nor an outgoing bare secret may pass.
      for (const message of [user(), new HumanMessage(TOKEN)]) {
        await assert.rejects(model.invoke([message], { callbacks: [{ handleLLMEnd() { outputs++; } }] }), safeError('missing_token'));
      }
      assert.equal(calls, 0);
      assert.equal(outputs, 0);
    }
  }
});

test('HTTP/authentication errors never read bodies/statusText/URLs and never retry', async () => {
  for (const status of [401, 403, 498, 499, 400, 429, 500, 503, 302]) {
    let calls = 0;
    let reads = 0;
    const unreadable = () => { reads++; throw new Error(TOKEN); };
    const fetch: typeof globalThis.fetch = async () => {
      calls++;
      return { ok: false, status, get statusText() { return unreadable(); }, get url() { return unreadable(); },
        get body() { return unreadable(); }, get headers() { return unreadable(); }, json: unreadable, text: unreadable } as unknown as Response;
    };
    const model = createModel({ fetch });
    await assert.rejects(model.invoke([user()], { callbacks: [] }), safeError(status === 403 ? 'permission' : [401, 498, 499].includes(status) ? 'authentication' : 'http_error'));
    assert.equal(calls, 1);
    assert.equal(model.calls, 1);
    assert.equal(reads, 0);
  }
});

test('network, redirect and JSON failures discard raw messages and causes', async () => {
  let calls = 0;
  const model = createModel({ fetch: async () => { calls++; throw new TypeError(`CORS/redirect ${TOKEN}`, { cause: TOKEN }); } });
  await assert.rejects(model.invoke([user()], { callbacks: [] }), safeError('network'));
  assert.equal(calls, 1);
  for (const body of [`not JSON ${TOKEN}`, new Uint8Array([0xff])]) {
    const badJSON = createModel({ fetch: async () => new Response(body) });
    await assert.rejects(badJSON.invoke([user()], { callbacks: [] }), safeError('invalid_json'));
  }
});

test('embedded errors, refusals and unauthorized calls cannot become successful AI messages', async () => {
  const cases: [unknown, ResponsesErrorCode][] = [
    [{ error: { code: 498, message: TOKEN } }, 'authentication'],
    [{ error: { code: 500, message: TOKEN } }, 'service_error'],
    [completed([{ ...textItem(), content: [{ type: 'refusal', refusal: TOKEN }] }]), 'refusal'],
    [completed([functionCallItem({ name: 'execute' })]), 'unknown_tool'],
    [completed([functionCallItem(), functionCallItem({ callId: 'another_call' })]), 'parallel_tool_calls'],
  ];
  for (const [response, code] of cases) {
    const { fetch, requests } = stubFetch([response]);
    await assert.rejects(createModel({ fetch }).bindTools([simpleTool()]).invoke([user()], { callbacks: [] }), safeError(code));
    assert.equal(requests.length, 1);
  }
});

test('unsupported options/tools/history reject before reading credentials or fetching', async () => {
  let reads = 0;
  const { fetch, requests } = stubFetch();
  const model = createModel({ fetch, getArcGISToken: () => { reads++; return TOKEN; } });
  for (const options of [{ stream: true }, { store: true }, { previous_response_id: 'id' }, { conversation: 'id' }, { parallel_tool_calls: true }, { include: [] }, { response_format: {} }, { stop: ['stop'] }, { tool_choice: 'any' }]) {
    await assert.rejects(model._generate([user()], options as ArcGISResponsesCallOptions), safeError('unsupported_options'));
  }
  for (const tool of [{ type: 'web_search' }, { type: 'function', function: { name: 'bad', parameters: null } }]) {
    assert.throws(() => model.bindTools([tool]), safeError('invalid_tools'));
  }
  const call = { type: 'tool_call' as const, name: 'read_file', id: 'call_read', args: { file_path: '/fixture.txt' } };
  const cases = [
    [new AIMessage({ content: '', tool_calls: [call] })],
    [new ToolMessage({ content: 'orphan', tool_call_id: 'call_read' })],
    [new AIMessage({ content: 'legacy', additional_kwargs: { function_call: { name: 'read_file', arguments: '{}' } } })],
    [new AIMessage({ content: '', invalid_tool_calls: [{ name: 'read_file', args: 'bad', id: 'call_read' }] })],
  ];
  for (const messages of cases) await assert.rejects(model.bindTools([simpleTool()]).invoke(messages, { callbacks: [] }), safeError('invalid_history'));
  await assert.rejects(model.invoke([new FunctionMessage({ content: 'legacy', name: 'read_file' })], { callbacks: [] }), safeError('unsupported_content'));
  assert.equal(reads, 0);
  assert.equal(requests.length, 0);
});

test('pre-aborted calls cannot read tokens or fetch and suppress arbitrary reasons', async () => {
  const controller = new AbortController();
  controller.abort(new Error(TOKEN));
  let reads = 0;
  const { fetch, requests } = stubFetch();
  const model = createModel({ fetch, getArcGISToken: () => { reads++; return TOKEN; } });
  await assert.rejects(model._generate([user()], { signal: controller.signal }), safeError('aborted'));
  assert.equal(model.calls, 1);
  assert.equal(reads, 0);
  assert.equal(requests.length, 0);
});

test('cancellation while awaiting a token rejects before fetch despite a late token', async () => {
  const token = deferred<string>();
  const started = deferred<void>();
  const controller = new AbortController();
  const { fetch, requests } = stubFetch();
  const model = createModel({ fetch, getArcGISToken: () => { started.resolve(); return token.promise; } });
  const pending = model._generate([user()], { signal: controller.signal });
  await started.promise;
  controller.abort(TOKEN);
  token.resolve(TOKEN);
  await assert.rejects(pending, safeError('aborted'));
  assert.equal(requests.length, 0);
});

test('late fetch responses after cancellation cannot return calls or pollute a new run', async () => {
  const delayed = deferred<Response>();
  const started = deferred<void>();
  const controller = new AbortController();
  const old = createModel({ fetch: async (_url, init) => { assert.equal(init!.signal, controller.signal); started.resolve(); return delayed.promise; } });
  const pending = old.bindTools([simpleTool()]).invoke([new HumanMessage('old run')], { signal: controller.signal, callbacks: [] });
  await started.promise;
  controller.abort(new Error(TOKEN));
  const { fetch, requests } = stubFetch([completed([textItem('New run result')])]);
  const fresh = createModel({ fetch });
  const newResult = await fresh.invoke([new HumanMessage('new run')], { callbacks: [] });
  delayed.resolve(new Response(JSON.stringify(completed([reasoningItem(), functionCallItem()]))));
  await assert.rejects(pending, safeError('aborted'));
  assert.equal(newResult.text, 'New run result');
  assert.deepEqual(requests[0].body.input, [{ role: 'user', content: 'new run' }]);
  assert.equal(old.calls, 1);
  assert.equal(fresh.calls, 1);
});

test('cancel while reading a successful body cancels the stream and returns a safe error', async () => {
  const started = deferred<void>();
  let cancelled = 0;
  const body = new ReadableStream<Uint8Array>({ pull() { started.resolve(); }, cancel() { cancelled++; } }, { highWaterMark: 0 });
  const controller = new AbortController();
  const model = createModel({ fetch: async () => new Response(body) });
  const pending = model._generate([user()], { signal: controller.signal });
  await started.promise;
  controller.abort(TOKEN);
  await assert.rejects(pending, safeError('aborted'));
  assert.equal(cancelled, 1);
});

test('stream read failures and native fetch aborts suppress raw details', async () => {
  const body = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new Error(TOKEN)); } });
  await assert.rejects(createModel({ fetch: async () => new Response(body) })._generate([user()], {}), safeError('invalid_json'));
  const controller = new AbortController();
  const model = createModel({ fetch: async () => { controller.abort(TOKEN); throw new Error(TOKEN); } });
  await assert.rejects(model._generate([user()], { signal: controller.signal }), safeError('aborted'));
});

test('stream() still makes exactly one non-streaming HTTP request', async () => {
  const { fetch, requests } = stubFetch();
  const stream = await createModel({ fetch }).stream([user()], { callbacks: [] });
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.equal(chunks.length, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.stream, false);
});

test('response text, parsed argument strings and all metadata echoes reject the whole turn', async (t) => {
  const escaped = [...TOKEN].map((letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
  const cases: [string, unknown][] = [
    ['text', completed([textItem(`Do not expose ${TOKEN}`)])],
    ['joined text blocks', completed([textItem(TOKEN.slice(0, 10)), textItem(TOKEN.slice(10))])],
    ['arguments', completed([functionCallItem({ args: { definition: { label: TOKEN } } })])],
    ['escaped arguments', completed([functionCallItem({ arguments: `{"definition":{"label":"${escaped}"}}` })])],
    ['escaped argument key', completed([functionCallItem({ arguments: `{"${escaped}":"value"}` })])],
    ['output metadata', completed([{ ...textItem(), provider_extra: { nested: [TOKEN] } }])],
    ['root metadata', completed([functionCallItem()], { metadata: { private: TOKEN } })],
    ['reasoning summary', completed([{ ...reasoningItem(), summary: [{ type: 'summary_text', text: TOKEN }] }, functionCallItem()])],
    ['reasoning ciphertext', completed([{ ...reasoningItem(), encrypted_content: TOKEN }, functionCallItem()])],
    ['call id', completed([functionCallItem({ callId: TOKEN })])],
  ];
  for (const [name, payload] of cases) await t.test(name, async () => {
    const original = structuredClone(payload);
    const { fetch, requests } = stubFetch([payload]);
    const model = createModel({ fetch });
    let outputs = 0;
    await assert.rejects(model.bindTools([simpleTool()]).invoke([user()], {
      callbacks: [{ handleLLMEnd() { outputs++; } }],
    }), safeError('credential_echo'));
    assert.equal(outputs, 0, 'no AI message reaches the model completion callback');
    assert.equal(requests.length, 1);
    assert.deepEqual(payload, original, 'never redact or repair an echoed definition/replay');
    assert.ok(!JSON.stringify(model).includes(TOKEN));
  });
});

test('current-token leaks in requests, conversation, candidate/tool schemas or replay never reach fetch', async (t) => {
  const escaped = [...TOKEN].map((letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
  const replay = functionCallItem({ arguments: `{"label":"${escaped}"}` });
  const replayAI = new AIMessage({ content: '', tool_calls: [{ type: 'tool_call', name: 'read_file', id: 'call_read', args: { label: TOKEN } }], response_metadata: { responsesReplay: [replay] } });
  const cases: [string, BaseMessage[], ReturnType<typeof simpleTool>?, Partial<ArcGISResponsesConfig>?][] = [
    ['requirement', [new HumanMessage(TOKEN)]],
    ['system/candidate context', [new SystemMessage(`Reference candidate: {"label":"${TOKEN}"}`), user()]],
    ['completed conversation', [new HumanMessage('old requirement'), new AIMessage(TOKEN), user()]],
    ['joined user blocks', [new HumanMessage({ content: [{ type: 'text', text: TOKEN.slice(0, 10) }, { type: 'text', text: TOKEN.slice(10) }] })]],
    ['escaped replay arguments', [user(), replayAI, new ToolMessage({ content: 'rejected', tool_call_id: 'call_read' })], simpleTool()],
    ['tool result', [user(), new AIMessage({ content: '', tool_calls: [{ type: 'tool_call', name: 'read_file', id: 'call_read', args: { file_path: '/fixture.txt' } }], response_metadata: { responsesReplay: [functionCallItem()] } }), new ToolMessage({ content: TOKEN, tool_call_id: 'call_read' })], simpleTool()],
    ['schema description', [user()], { ...simpleTool(), function: { ...simpleTool().function, description: TOKEN } }],
    ['model ID', [user()], undefined, { model: TOKEN }],
    ['endpoint', [user()], undefined, { baseURL: `https://fixture.invalid/${TOKEN}` }],
  ];
  for (const [name, messages, tool, config] of cases) await t.test(name, async () => {
    const { fetch, requests } = stubFetch();
    const model = createModel({ fetch, ...config });
    const original = JSON.stringify(messages);
    await assert.rejects((tool ? model.bindTools([tool]) : model).invoke(messages, { callbacks: [] }), safeError('credential_echo'));
    assert.equal(requests.length, 0);
    assert.equal(JSON.stringify(messages), original);
  });
});

test('quote and backslash tokens are checked as decoded values, not serialized substrings', async () => {
  const token = 'synthetic-"quoted"\\token-not-a-credential';
  const escaped = [...token].map((letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
  const call = functionCallItem({ arguments: `{"label":"${escaped}"}` });
  const payload = completed([call]);
  assert.equal(JSON.stringify(payload).includes(token), false);
  const { fetch, requests } = stubFetch([payload]);
  const model = createModel({ fetch, getArcGISToken: () => token });
  const errorCheck = (error: unknown) => {
    safeError('credential_echo')(error);
    assert.ok(!String(error).includes(token));
    assert.ok(!JSON.stringify(error).includes(token));
    return true;
  };
  await assert.rejects(model.invoke([new HumanMessage(token)], { callbacks: [] }), errorCheck);
  assert.equal(requests.length, 0);
  const bound = model.bindTools([simpleTool()]);
  await assert.rejects(bound.invoke([user()], { callbacks: [] }), errorCheck);
  assert.equal(requests.length, 1);
  const replay = new AIMessage({ content: '', tool_calls: [{ type: 'tool_call', name: 'read_file', id: 'call_read', args: { label: token } }], response_metadata: { responsesReplay: [call] } });
  await assert.rejects(bound.invoke([user(), replay, new ToolMessage({ content: 'result', tool_call_id: 'call_read' })], { callbacks: [] }), errorCheck);
  assert.equal(requests.length, 1);
});

test('each request checks its newly obtained token rather than retaining a stale credential', async () => {
  const nextToken = 'synthetic-rotated-token-not-a-credential';
  const { fetch, requests } = stubFetch();
  let reads = 0;
  const model = createModel({ fetch, getArcGISToken: () => ++reads === 1 ? TOKEN : nextToken });
  await model.invoke([user()], { callbacks: [] });
  await assert.rejects(model.invoke([new HumanMessage(nextToken)], { callbacks: [] }), safeError('credential_echo'));
  assert.equal(reads, 2);
  assert.equal(requests.length, 1);
});

test('request bytes and history counts reject before token access, without silent truncation', async () => {
  let tokenReads = 0;
  const { fetch, requests } = stubFetch();
  const model = createModel({ fetch, getArcGISToken: () => { tokenReads++; return TOKEN; } });
  for (const messages of [
    [new HumanMessage('x'.repeat(RESPONSES_LIMITS.requestBytes + 1))],
    [new HumanMessage('€'.repeat(Math.ceil(RESPONSES_LIMITS.requestBytes / 3)))],
    Array.from({ length: RESPONSES_LIMITS.historyMessages + 1 }, () => user()),
  ]) await assert.rejects(model._generate(messages, {}), safeError('request_limit'));
  assert.equal(tokenReads, 0);
  assert.equal(requests.length, 0);
});

test('successful payload byte limit is enforced incrementally even with a false Content-Length', async () => {
  for (const declaredLength of [undefined, '1']) {
    let reads = 0;
    let cancelled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { reads++; controller.enqueue(new Uint8Array(64 * 1024).fill(32)); },
      cancel() { cancelled++; },
    }, { highWaterMark: 0 });
    const headers = declaredLength ? { 'Content-Length': declaredLength } : undefined;
    let calls = 0;
    const model = createModel({ fetch: async () => { calls++; return new Response(body, { headers }); } });
    await assert.rejects(model._generate([user()], {}), safeError('response_limit'));
    assert.equal(calls, 1);
    assert.equal(reads, 5);
    assert.equal(cancelled, 1);
  }
});

test('oversized declared successful bodies are cancelled without reading; exact byte limit works', async () => {
  let reads = 0;
  let cancelled = 0;
  const body = new ReadableStream<Uint8Array>({ pull() { reads++; }, cancel() { cancelled++; } }, { highWaterMark: 0 });
  const model = createModel({ fetch: async () => new Response(body, { headers: { 'Content-Length': String(RESPONSES_LIMITS.responseBytes + 1) } }) });
  await assert.rejects(model._generate([user()], {}), safeError('response_limit'));
  assert.equal(reads, 0);
  assert.equal(cancelled, 1);
  const overhead = JSON.stringify(completed([textItem('')])).length;
  const text = 'x'.repeat(RESPONSES_LIMITS.responseBytes - overhead);
  const encoded = JSON.stringify(completed([textItem(text)]));
  assert.equal(new TextEncoder().encode(encoded).byteLength, RESPONSES_LIMITS.responseBytes);
  const accepted = createModel({ fetch: async () => new Response(encoded) });
  assert.equal((await accepted.invoke([user()], { callbacks: [] })).text, text);
});

test('UTF-8 decoding preserves multi-byte characters split across network chunks', async () => {
  const text = 'sample 🧪';
  const bytes = new TextEncoder().encode(JSON.stringify(completed([textItem(text)])));
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset === bytes.length) controller.close();
      else controller.enqueue(bytes.slice(offset, ++offset));
    },
  });
  const model = createModel({ fetch: async () => new Response(body) });
  assert.equal((await model.invoke([user()], { callbacks: [] })).text, text);
});
