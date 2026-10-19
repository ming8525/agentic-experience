import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ArcGISResponsesError, assertNoCredential, assertNotAborted, copyJSON, RESPONSES_LIMITS,
  toResponsesTools, toResponsesInput, parseResponsesResponse,
  type JSONObject, type ParsedResponsesOutput, type ResponsesErrorCode, type ResponsesHistoryMessage,
} from '../src/agent/responses-protocol.js';

// Migrated protocol fixtures are synthetic JSON only, not a service integration.
const TOKEN = 'synthetic-token-DO-NOT-USE-AS-A-CREDENTIAL';
const textItem = (text = 'Done.', id = 'msg_fixture') => ({
  type: 'message', id, role: 'assistant', status: 'completed',
  content: [{ type: 'output_text', text, annotations: [], logprobs: [] }],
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
const tools = toResponsesTools(['read_file', 'write_file'].map((name) => ({
  type: 'function', function: { name, parameters: { type: 'object', properties: {}, required: [] } },
})));
const safeError = (code: ResponsesErrorCode) => (error: unknown) => {
  assert.ok(error instanceof ArcGISResponsesError);
  assert.equal(error.code, code);
  assert.ok(!String(error).includes(TOKEN));
  assert.ok(!JSON.stringify(error).includes(TOKEN));
  assert.equal(error.cause, undefined);
  return true;
};
const parse = (output: unknown[]) => parseResponsesResponse(completed(output), tools);
function assistant(parsed: ParsedResponsesOutput): ResponsesHistoryMessage {
  return { role: 'assistant', content: parsed.text, toolCalls: parsed.toolCalls, replay: parsed.output };
}

test('extract every output_text block and copy exact replay without exposing reasoning as text', () => {
  const first = textItem('One', 'msg_one');
  first.content.push({ type: 'output_text', text: ' two', annotations: [], logprobs: [] });
  const reasoning = reasoningItem();
  const response = completed([reasoning, first, textItem(' three.', 'msg_two')]);
  assert.equal(Object.hasOwn(response, 'output_text'), false);
  const parsed = parseResponsesResponse(response, tools);
  assert.equal(parsed.text, 'One two three.');
  assert.deepEqual(parsed.output, response.output);
  assert.notEqual(parsed.output, response.output);
  assert.ok(!parsed.text.includes('Synthetic replay metadata'));
  (parsed.output[0].summary as JSONObject[])[0].text = 'changed';
  assert.equal(reasoning.summary[0].text, 'Synthetic replay metadata; never user-visible.');
});

test('function call_id, not item id, matches exact ordered stateless replay over tool turns', () => {
  const firstOutput = [reasoningItem('rs_write'), textItem('Writing.', 'msg_write'), functionCallItem({
    name: 'write_file', args: { file_path: '/fixture.txt', content: 'Synthetic text' }, callId: 'call_write', itemId: 'fc_write',
  })];
  const secondOutput = [reasoningItem('rs_read'), textItem('Reading.', 'msg_read'), functionCallItem()];
  const first = parse(firstOutput);
  const second = parse(secondOutput);
  assert.equal(first.toolCalls[0].id, 'call_write');
  assert.notEqual(first.toolCalls[0].id, firstOutput[2].id);
  const history: ResponsesHistoryMessage[] = [
    { role: 'system', content: 'Use the tools.' }, { role: 'user', content: [{ type: 'text', text: 'Write and read.' }] },
    assistant(first), { role: 'tool', content: 'Successfully wrote', toolCallId: 'call_write' },
    assistant(second), { role: 'tool', content: [{ type: 'text', text: 'Synthetic text' }], toolCallId: 'call_read' },
  ];
  const { input, callIds } = toResponsesInput(history, tools);
  assert.deepEqual(input, [
    { role: 'system', content: 'Use the tools.' }, { role: 'user', content: 'Write and read.' },
    ...firstOutput, { type: 'function_call_output', call_id: 'call_write', output: 'Successfully wrote' },
    ...secondOutput, { type: 'function_call_output', call_id: 'call_read', output: 'Synthetic text' },
  ]);
  assert.deepEqual(callIds, ['call_write', 'call_read']);
  assert.equal(input.filter((item) => item.id === 'msg_write').length, 1);
  assert.equal(input.filter((item) => item.role === 'assistant').length, 2);
  assert.throws(() => parseResponsesResponse(completed(firstOutput), tools, callIds), safeError('invalid_call_id'));
});

test('normal text-only history remains supported without replay metadata', () => {
  assert.deepEqual(toResponsesInput([
    { role: 'system', content: 'system' }, { role: 'user', content: 'user' },
    { role: 'assistant', content: [{ type: 'text', text: 'assistant' }] },
  ], []).input, [
    { role: 'system', content: 'system' }, { role: 'user', content: 'user' }, { role: 'assistant', content: 'assistant' },
  ]);
});

test('tool normalization is flat, strict:false and copies schemas without mutation', () => {
  const schema = { type: 'object', properties: { file_path: { type: 'string' }, offset: { type: 'integer', default: 0 }, limit: { type: 'integer' } }, required: ['file_path'] };
  const original = { type: 'function', function: { name: 'read_file', description: 'Read', parameters: schema, strict: true } };
  const before = structuredClone(original);
  const [tool] = toResponsesTools([original]);
  assert.deepEqual(original, before);
  assert.equal(tool.strict, false);
  assert.equal(Object.hasOwn(tool, 'function'), false);
  assert.deepEqual(tool.parameters.required, ['file_path']);
  ((tool.parameters.properties as JSONObject).offset as JSONObject).default = 99;
  assert.equal(schema.properties.offset.default, 0);
  assert.throws(() => toResponsesTools([original, original]), safeError('invalid_tools'));
  for (const invalid of [{ type: 'web_search' }, { type: 'function', function: { name: 'x', parameters: [] } }, { type: 'function', function: { name: 'bad name', parameters: {} } }]) {
    assert.throws(() => toResponsesTools([invalid]), safeError('invalid_tools'));
  }
});

test('optional output item fields are not made mandatory; message completion is mandatory', () => {
  const call = functionCallItem();
  Reflect.deleteProperty(call, 'status');
  const reason = { type: 'reasoning', id: 'rs_minimal', encrypted_content: 'fixture-encrypted' };
  assert.equal(parse([reason, call]).toolCalls[0].id, 'call_read');
  const message = { type: 'message', id: 'msg_minimal', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'Minimal.' }] };
  assert.equal(parse([message]).text, 'Minimal.');
  Reflect.deleteProperty(message, 'status');
  assert.throws(() => parse([message]), safeError('incomplete_response'));
});

test('completion, refusal and supported output are enforced before any tool can execute', async (t) => {
  const cases: [string, unknown, ResponsesErrorCode][] = [
    ['absent status', { output: [textItem()] }, 'incomplete_response'],
    ['failed', completed([textItem()], { status: 'failed' }), 'incomplete_response'],
    ['incomplete', completed([textItem()], { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), 'incomplete_response'],
    ['inconsistent incomplete_details', completed([textItem()], { incomplete_details: { reason: 'max_output_tokens' } }), 'incomplete_response'],
    ['empty output', completed([]), 'invalid_response'],
    ['reasoning only', completed([reasoningItem()]), 'invalid_response'],
    ['text missing', completed([{ ...textItem(), content: [{ type: 'output_text' }] }]), 'invalid_response'],
    ['wrong role', completed([{ ...textItem(), role: 'user' }]), 'invalid_response'],
    ['in-progress message', completed([{ ...textItem(), status: 'in_progress' }]), 'incomplete_response'],
    ['incomplete call', completed([functionCallItem({ status: 'incomplete' })]), 'incomplete_response'],
    ['refusal plus executable call', completed([functionCallItem(), { ...textItem(), content: [{ type: 'refusal', refusal: TOKEN }] }]), 'refusal'],
    ['built-in tool', completed([{ type: 'web_search_call', status: 'completed' }]), 'unsupported_content'],
    ['multimodal', completed([{ ...textItem(), content: [{ type: 'output_audio', audio: 'fixture' }] }]), 'unsupported_content'],
    ['item_reference', completed([{ type: 'item_reference', id: 'remote' }]), 'unsupported_content'],
    ['reasoning missing ciphertext', completed([{ type: 'reasoning', summary: [] }, textItem()]), 'missing_reasoning_replay'],
    ['reasoning empty ciphertext', completed([{ ...reasoningItem(), encrypted_content: ' ' }, textItem()]), 'missing_reasoning_replay'],
    ['invalid reasoning summary', completed([{ ...reasoningItem(), summary: [{ type: 'summary_text', text: 12 }] }, textItem()]), 'invalid_response'],
    ['invalid reasoning content', completed([{ ...reasoningItem(), content: [{ type: 'image', text: 'no' }] }, textItem()]), 'unsupported_content'],
  ];
  for (const [name, response, code] of cases) await t.test(name, () => assert.throws(() => parseResponsesResponse(response, tools), safeError(code)));
});

test('function arguments must be JSON objects and tool/call IDs must be valid', async (t) => {
  for (const argumentsValue of ['{bad', '[]', 'null', '42', '"string"', 'true', {}, '']) {
    await t.test(`arguments ${JSON.stringify(argumentsValue)}`, () => assert.throws(() => parse([functionCallItem({ arguments: argumentsValue })]), safeError('invalid_arguments')));
  }
  assert.throws(() => parse([functionCallItem({ name: 'execute' })]), safeError('unknown_tool'));
  for (const callId of [undefined, '', ' ', 7]) {
    const call = functionCallItem();
    if (callId === undefined) Reflect.deleteProperty(call, 'call_id');
    else Reflect.set(call, 'call_id', callId);
    assert.throws(() => parse([call]), safeError('invalid_call_id'));
  }
  assert.throws(() => parse([functionCallItem(), functionCallItem()]), safeError('invalid_call_id'));
  assert.throws(() => parse([functionCallItem(), functionCallItem({ callId: 'call_another' })]), safeError('parallel_tool_calls'));
});

test('tool history fails closed on missing, orphaned, duplicated and inconsistent replay', () => {
  const parsed = parse([functionCallItem()]);
  const ai = assistant(parsed);
  const result: ResponsesHistoryMessage = { role: 'tool', content: 'result', toolCallId: 'call_read' };
  const cases: ResponsesHistoryMessage[][] = [
    [result], [ai], [ai, { ...result, toolCallId: 'fc_read' }], [ai, result, result],
    [{ ...ai, replay: undefined }, result], [{ ...ai, toolCalls: [] }, result],
    [{ ...ai, content: 'changed' }, result],
    [{ ...ai, toolCalls: [{ ...parsed.toolCalls[0], args: { file_path: '/other' } }] }, result],
    [{ ...ai, toolCalls: [{ ...parsed.toolCalls[0], type: 'function_call' }] }, result],
    [ai, { role: 'user', content: 'interrupt' }, result],
  ];
  for (const history of cases) assert.throws(() => toResponsesInput(history, tools), safeError('invalid_history'));
  assert.throws(() => toResponsesInput([ai, result, ai, result], tools), safeError('invalid_call_id'));
  assert.throws(() => toResponsesInput([{ role: 'user', content: [{ type: 'image_url', image_url: 'fixture' }] }], tools), safeError('unsupported_content'));
  const reordered = { ...ai, toolCalls: [{ ...parsed.toolCalls[0], args: { file_path: '/fixture.txt' } }] };
  assert.doesNotThrow(() => toResponsesInput([reordered, result], tools));
});

test('HTTP 200 error envelopes and arbitrary error codes use only controlled summaries', () => {
  for (const code of [401, 498, 499, '498', 'invalid_token', 'token_expired', 'invalid_api_key', 'authentication_error']) {
    assert.throws(() => parseResponsesResponse({ error: { code, message: TOKEN, details: [TOKEN] } }, tools), safeError('authentication'));
  }
  for (const code of [403, '403', 'permission_denied', 'insufficient_permissions', 'insufficient_scope']) {
    assert.throws(() => parseResponsesResponse({ error: { code, message: TOKEN } }, tools), safeError('permission'));
  }
  assert.throws(() => parseResponsesResponse({ error: { code: 403, status: 401 } }, tools), safeError('permission'));
  assert.throws(() => parseResponsesResponse({ error: { code: 500, message: 'invalid_token 401 token_expired' } }, tools), safeError('service_error'));
  assert.throws(() => parseResponsesResponse({ error: { code: 500, message: TOKEN } }, tools), safeError('service_error'));
  assert.throws(() => parseResponsesResponse({ error: TOKEN }, tools), safeError('service_error'));
  safeError('invalid_response')(new ArcGISResponsesError(TOKEN as ResponsesErrorCode));
  const controller = new AbortController();
  controller.abort(new Error(TOKEN));
  assert.throws(() => assertNotAborted(controller.signal), safeError('aborted'));
});

test('JSON copying rejects getters, executable, circular and non-JSON data without evaluation', () => {
  const circle: Record<string, unknown> = {}; circle.self = circle;
  let evaluations = 0;
  const serializable = { toJSON() { evaluations++; throw new Error(TOKEN); } };
  const getter = Object.defineProperty({}, 'secret', { enumerable: true, get() { evaluations++; throw new Error(TOKEN); } });
  const hidden = Object.defineProperty({}, 'secret', { value: TOKEN });
  for (const value of [circle, serializable, getter, hidden, undefined, { bad: () => 1 }, { bad: NaN }, new Date(),
    { bad: Infinity }, Object.assign({}, { [Symbol('key')]: 1 }), new Array(1), Object.assign(['x'], { extra: 1 })]) {
    assert.throws(() => copyJSON(value, 'invalid_response'), safeError('invalid_response'));
  }
  assert.equal(evaluations, 0);
  const data = JSON.parse('{"__proto__":{"polluted":true},"code":"throw new Error(1)"}');
  assert.deepEqual(copyJSON(data, 'invalid_response'), data);
  assert.equal(Reflect.get({}, 'polluted'), undefined);
  assert.deepEqual(copyJSON(Object.assign(Object.create(null), { value: 1 }), 'invalid_response'), { value: 1 });
  const response = Object.defineProperty(completed([textItem()]), 'metadata', { enumerable: true, get() { evaluations++; return TOKEN; } });
  assert.throws(() => parseResponsesResponse(response, tools), safeError('invalid_response'));
  assert.equal(evaluations, 0);
});

test('exact-token guard checks values, keys and decoded tool arguments without changing JSON', () => {
  const escaped = [...TOKEN].map((letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
  const cases = [
    `prefix ${TOKEN} suffix`, { metadata: [TOKEN] }, { [TOKEN]: 'value' },
    functionCallItem({ arguments: `{"definition":{"label":"${escaped}"}}` }),
  ];
  for (const value of cases) {
    const before = structuredClone(value);
    assert.throws(() => assertNoCredential(value, TOKEN), safeError('credential_echo'));
    assert.deepEqual(value, before);
  }
  // This is deliberately not a detector for arbitrary encoding or split secrets.
  assert.doesNotThrow(() => assertNoCredential({ encoded: Buffer.from(TOKEN).toString('base64') }, TOKEN));
  assert.doesNotThrow(() => assertNoCredential({ a: TOKEN.slice(0, 10), b: TOKEN.slice(10) }, TOKEN));
});

test('JSON depth/nodes, replay items, history and request UTF-8 bytes have explicit bounds', () => {
  let deep: unknown = 'leaf';
  for (let i = 0; i <= RESPONSES_LIMITS.jsonDepth; i++) deep = { nested: deep };
  assert.throws(() => copyJSON(deep, 'invalid_response'), safeError('invalid_response'));
  assert.throws(() => copyJSON(Array(RESPONSES_LIMITS.jsonNodes).fill(null), 'invalid_response'), safeError('invalid_response'));
  const excessiveOutput = Array.from({ length: RESPONSES_LIMITS.outputItems + 1 }, () => textItem());
  assert.throws(() => parse(excessiveOutput), safeError('response_limit'));
  const history = Array.from({ length: RESPONSES_LIMITS.historyMessages + 1 }, (): ResponsesHistoryMessage => ({ role: 'user', content: 'x' }));
  assert.throws(() => toResponsesInput(history, []), safeError('request_limit'));
  const replay = parse(Array.from({ length: RESPONSES_LIMITS.outputItems }, () => textItem('x')));
  assert.throws(() => toResponsesInput([{ role: 'user', content: 'x' }, assistant(replay)], []), safeError('request_limit'));
  assert.throws(() => toResponsesInput([{ role: 'user', content: '界'.repeat(Math.ceil(RESPONSES_LIMITS.requestBytes / 3)) }], []), safeError('request_limit'));
});
