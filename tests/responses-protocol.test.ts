import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ArcGISResponsesError, assertNoCredential, assertNotAborted, assertValidResponsePayload, copyJSON, RESPONSES_LIMITS,
  type ResponsesErrorCode,
} from '@agentic-workspace/core/model/responses-protocol.js';

// Migrated protocol fixtures are synthetic JSON only, not a service integration.
const TOKEN = 'synthetic-token-DO-NOT-USE-AS-A-CREDENTIAL';
const textItem = (text = 'Done.', id = 'msg_fixture') => ({
  type: 'message', id, role: 'assistant', status: 'completed',
  content: [{ type: 'output_text', text, annotations: [], logprobs: [] }],
});
// No `encrypted_content`: the adapter no longer asks for it, so this is the
// shape the service now returns.
const reasoningItem = (id = 'rs_fixture') => ({
  type: 'reasoning', id, summary: [{ type: 'summary_text', text: 'Synthetic reasoning metadata; never user-visible.' }],
});
function functionCallItem({ name = 'read_file', args = { file_path: '/fixture.txt' }, callId = 'call_read', itemId = 'fc_read', ...overrides }: Record<string, unknown> = {}) {
  return { type: 'function_call', id: itemId, call_id: callId, name, arguments: JSON.stringify(args), status: 'completed', ...overrides };
}
const completed = (output: unknown[], overrides: Record<string, unknown> = {}) => ({
  object: 'response', id: 'resp_fixture', status: 'completed', error: null, incomplete_details: null, output, ...overrides,
});
const tools = new Set(['read_file', 'write_file']);
const safeError = (code: ResponsesErrorCode) => (error: unknown) => {
  assert.ok(error instanceof ArcGISResponsesError);
  assert.equal(error.code, code);
  assert.ok(!String(error).includes(TOKEN));
  assert.ok(!JSON.stringify(error).includes(TOKEN));
  assert.equal(error.cause, undefined);
  return true;
};
const validate = (output: unknown[]) => assertValidResponsePayload(completed(output), tools);

test('a validated payload is a detached copy, not the object the service handed us', () => {
  const reasoning = reasoningItem();
  const response = completed([reasoning, textItem('One', 'msg_one')]);
  const { payload, text } = assertValidResponsePayload(response, tools);
  assert.deepEqual(payload.output, response.output);
  assert.notEqual(payload.output, response.output);
  // The joined assistant text is what a split-credential scan has to look at.
  assert.equal(text, 'One');
});

test('optional output item fields are not made mandatory; message completion is mandatory', () => {
  const call = functionCallItem();
  Reflect.deleteProperty(call, 'status');
  // A reasoning item with neither ciphertext nor summary is accepted: replay is
  // no longer the policy, so there is nothing left to require of it.
  assert.doesNotThrow(() => validate([{ type: 'reasoning', id: 'rs_minimal' }, call]));
  assert.doesNotThrow(() => validate([reasoningItem(), call]));
  const message = { type: 'message', id: 'msg_minimal', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'Minimal.' }] };
  assert.doesNotThrow(() => validate([message]));
  Reflect.deleteProperty(message, 'status');
  assert.throws(() => validate([message]), safeError('incomplete_response'));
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
    ['refusal', completed([{ ...textItem(), content: [{ type: 'refusal', refusal: TOKEN }] }]), 'refusal'],
    ['refusal plus executable call', completed([functionCallItem(), { ...textItem(), content: [{ type: 'refusal', refusal: TOKEN }] }]), 'refusal'],
    ['built-in tool', completed([{ type: 'web_search_call', status: 'completed' }]), 'unsupported_content'],
    ['multimodal', completed([{ ...textItem(), content: [{ type: 'output_audio', audio: 'fixture' }] }]), 'unsupported_content'],
    ['item_reference', completed([{ type: 'item_reference', id: 'remote' }]), 'unsupported_content'],
    ['invalid reasoning summary', completed([{ ...reasoningItem(), summary: [{ type: 'summary_text', text: 12 }] }, textItem()]), 'invalid_response'],
    ['invalid reasoning content', completed([{ ...reasoningItem(), content: [{ type: 'image', text: 'no' }] }, textItem()]), 'unsupported_content'],
  ];
  for (const [name, response, code] of cases) await t.test(name, () => assert.throws(() => assertValidResponsePayload(response, tools), safeError(code)));
});

test('function arguments must be JSON objects and tool/call IDs must be valid', async (t) => {
  for (const argumentsValue of ['{bad', '[]', 'null', '42', '"string"', 'true', {}, '']) {
    await t.test(`arguments ${JSON.stringify(argumentsValue)}`, () => assert.throws(() => validate([functionCallItem({ arguments: argumentsValue })]), safeError('invalid_arguments')));
  }
  assert.throws(() => validate([functionCallItem({ name: 'execute' })]), safeError('unknown_tool'));
  for (const callId of [undefined, '', ' ', 7]) {
    const call = functionCallItem();
    if (callId === undefined) Reflect.deleteProperty(call, 'call_id');
    else Reflect.set(call, 'call_id', callId);
    assert.throws(() => validate([call]), safeError('invalid_call_id'));
  }
  assert.throws(() => validate([functionCallItem(), functionCallItem()]), safeError('invalid_call_id'));
  assert.throws(() => validate([functionCallItem(), functionCallItem({ callId: 'call_another' })]), safeError('parallel_tool_calls'));
});

test('HTTP 200 error envelopes and arbitrary error codes use only controlled summaries', () => {
  for (const code of [401, 498, 499, '498', 'invalid_token', 'token_expired', 'invalid_api_key', 'authentication_error']) {
    assert.throws(() => assertValidResponsePayload({ error: { code, message: TOKEN, details: [TOKEN] } }, tools), safeError('authentication'));
  }
  for (const code of [403, '403', 'permission_denied', 'insufficient_permissions', 'insufficient_scope']) {
    assert.throws(() => assertValidResponsePayload({ error: { code, message: TOKEN } }, tools), safeError('permission'));
  }
  assert.throws(() => assertValidResponsePayload({ error: { code: 403, status: 401 } }, tools), safeError('permission'));
  assert.throws(() => assertValidResponsePayload({ error: { code: 500, message: 'invalid_token 401 token_expired' } }, tools), safeError('service_error'));
  assert.throws(() => assertValidResponsePayload({ error: { code: 500, message: TOKEN } }, tools), safeError('service_error'));
  assert.throws(() => assertValidResponsePayload({ error: TOKEN }, tools), safeError('service_error'));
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
  assert.throws(() => assertValidResponsePayload(response, tools), safeError('invalid_response'));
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

test('JSON depth/nodes and replay item counts have explicit bounds', () => {
  let deep: unknown = 'leaf';
  for (let i = 0; i <= RESPONSES_LIMITS.jsonDepth; i++) deep = { nested: deep };
  assert.throws(() => copyJSON(deep, 'invalid_response'), safeError('invalid_response'));
  assert.throws(() => copyJSON(Array(RESPONSES_LIMITS.jsonNodes).fill(null), 'invalid_response'), safeError('invalid_response'));
  const excessiveOutput = Array.from({ length: RESPONSES_LIMITS.outputItems + 1 }, () => textItem());
  assert.throws(() => validate(excessiveOutput), safeError('response_limit'));
});
