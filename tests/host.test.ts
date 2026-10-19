import assert from 'node:assert/strict';
import test from 'node:test';
import { compileRecordValidator, validateDataSchema, type DataSchema } from '../src/data-schema.js';
import { createHost, type DemoHost, type HostDefinition, type SubmitResult } from '../src/host.js';

function schema(): DataSchema {
  return {
    type: 'object',
    properties: { name: { type: 'string' }, status: { type: 'string', enum: ['open', 'closed'] } },
    required: ['name'],
    additionalProperties: false,
  };
}

function definition(dataSchema = schema()): HostDefinition {
  return { id: 'contact-intake', version: '1.0.0', dataSchema };
}

function action(host: DemoHost, data: unknown, submissionId = host.getSnapshot().submissionId) {
  return { name: 'record.create', context: { submissionId, data } };
}

function success(result: SubmitResult) {
  assert.ok(result.ok, JSON.stringify(result));
  return result;
}

function failure(result: SubmitResult, code: string) {
  assert.ok(!result.ok);
  assert.equal(result.code, code);
  assert.ok(result.issues.length > 0);
}

test('accepted schemas are independent, deeply frozen standard JSON Schema objects', () => {
  const input = schema();
  const validated = validateDataSchema(input);
  assert.deepEqual(validated, input);
  assert.notEqual(validated, input);
  assert.notEqual(validated.properties.name, input.properties.name);
  for (const value of [validated, validated.properties, validated.properties.name,
    validated.properties.status, validated.properties.status.enum, validated.required]) {
    assert.ok(Object.isFrozen(value));
  }
  Reflect.set(input.properties.name, 'minLength', 3);
  Reflect.set(input.properties.status.enum!, 0, 'tampered');
  Reflect.set(input.required!, 0, 'status');
  assert.equal(validated.properties.name.minLength, undefined);
  assert.deepEqual(validated.properties.status.enum, ['open', 'closed']);
  assert.deepEqual(validated.required, ['name']);
  assert.equal(Reflect.set(validated.properties.name, 'type', 'number'), false);
});

const base = schema();
const badSchemas: [string, unknown][] = [
  ['null', null],
  ['array root', []],
  ['non-object root type', { ...base, type: 'array' }],
  ['missing root type', { properties: base.properties, additionalProperties: false }],
  ['missing properties', { type: 'object', additionalProperties: false }],
  ['missing additionalProperties', { type: 'object', properties: base.properties }],
  ['additionalProperties true', { ...base, additionalProperties: true }],
  ['empty properties', { ...base, properties: {} }],
  ['array properties', { ...base, properties: [] }],
  ['13 fields', { ...base, properties: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`f${i}`, { type: 'string' }])) }],
  ['unknown required reference', { ...base, required: ['missing'] }],
  ['duplicate required references', { ...base, required: ['name', 'name'] }],
  ['required is not a list', { ...base, required: 'name' }],
  ['non-string required entry', { ...base, required: [1] }],
  ['undefined keyword', { ...base, required: undefined }],
  ['missing property type', { ...base, properties: { name: {} } }],
  ['number property type', { ...base, properties: { name: { type: 'number' } } }],
  ['array property type', { ...base, properties: { name: { type: 'array', items: { type: 'string' } } } }],
  ['nested object', { ...base, properties: { name: { type: 'object', properties: {} } } }],
  ['empty enum', { ...base, properties: { name: { type: 'string', enum: [] } } }],
  ['duplicate enum', { ...base, properties: { name: { type: 'string', enum: ['a', 'a'] } } }],
  ['non-string enum', { ...base, properties: { name: { type: 'string', enum: [1] } } }],
  ['enum not an array', { ...base, properties: { name: { type: 'string', enum: 'a' } } }],
  ['13 enum items', { ...base, properties: { name: { type: 'string', enum: Array.from({ length: 13 }, (_, i) => String(i)) } } }],
  ['long enum string', { ...base, properties: { name: { type: 'string', enum: ['x'.repeat(161)] } } }],
  ['negative minLength', { ...base, properties: { name: { type: 'string', minLength: -1 } } }],
  ['fractional minLength', { ...base, properties: { name: { type: 'string', minLength: 0.5 } } }],
  ['too large minLength', { ...base, properties: { name: { type: 'string', minLength: 2001 } } }],
  ['string minLength', { ...base, properties: { name: { type: 'string', minLength: '1' } } }],
  ['non-finite minLength', { ...base, properties: { name: { type: 'string', minLength: NaN } } }],
];
for (const name of ['constructor', 'prototype', '__proto__', '_name', '1name', 'a-b', 'x'.repeat(41)]) {
  badSchemas.push([`unsafe field ${name}`, { ...base, required: [], properties: { [name]: { type: 'string' } } }]);
}
for (const keyword of ['$ref', '$id', '$schema', 'title', 'description', 'if', 'then', 'else', 'allOf', 'oneOf', 'anyOf', 'unevaluatedProperties']) {
  badSchemas.push([`root keyword ${keyword}`, { ...base, [keyword]: {} }]);
}
for (const keyword of ['$ref', 'default', 'maxLength', 'pattern', 'format', 'properties', 'items', 'additionalProperties', 'if']) {
  badSchemas.push([`field keyword ${keyword}`, { ...base, properties: { name: { type: 'string', [keyword]: {} } } }]);
}
for (const [name, input] of badSchemas) {
  test(`reject schema: ${name}`, () => {
    assert.throws(() => validateDataSchema(input), { name: 'Error', message: /^Invalid data schema\./ });
  });
}

test('schema bounds accept their edges and measure Unicode enum lengths as JSON Schema does', () => {
  const fields = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}`, { type: 'string' as const, minLength: 2000 }]));
  assert.equal(Object.keys(validateDataSchema({ type: 'object', properties: fields, required: [], additionalProperties: false }).properties).length, 12);
  const unicodeEnum = Array.from({ length: 12 }, (_, i) => '😀'.repeat(159) + String.fromCharCode(65 + i));
  const wideSchema = (count: number) => ({
    type: 'object', additionalProperties: false,
    properties: Object.fromEntries(Array.from({ length: count }, (_, i) => [`f${i}`, { type: 'string', enum: unicodeEnum }])),
  });
  assert.doesNotThrow(() => validateDataSchema(wideSchema(4)));
  assert.throws(() => validateDataSchema(wideSchema(5)), /Invalid data schema/);
});

test('reject non-JSON schema properties without invoking getters or leaking exceptions', () => {
  let getterCalls = 0;
  const getter = { ...schema() };
  Object.defineProperty(getter, 'properties', { enumerable: true, get() { getterCalls++; throw new Error('private detail'); } });
  const sparse = new Array(1);
  const decorated = Object.assign(['open'], { extra: 'not JSON array data' });
  const hidden = Object.defineProperty({ ...schema() }, 'secret', { value: true });
  for (const input of [getter, hidden, Object.assign({ ...schema() }, { [Symbol('secret')]: true }),
    Object.assign({ ...schema() }, { toJSON() { return schema(); } }),
    Object.assign(Object.create({ inherited: true }), schema()),
    { ...schema(), properties: { name: { type: 'string', enum: sparse } } },
    { ...schema(), properties: { name: { type: 'string', enum: decorated } } }]) {
    assert.throws(() => validateDataSchema(input), { message: /^Invalid data schema\./ });
  }
  assert.equal(getterCalls, 0);
  const cyclic: Record<string, unknown> = { ...schema() };
  cyclic.properties = { name: cyclic };
  assert.throws(() => validateDataSchema(cyclic), /Invalid data schema/);
  assert.doesNotThrow(() => validateDataSchema(Object.assign(Object.create(null), schema())));
});

test('required is presence only; minLength and enum alone decide whether empty strings are valid', () => {
  const validate = compileRecordValidator(schema());
  assert.equal(validate({ name: '' }).ok, true);
  assert.equal(validate({}).ok, false);
  assert.equal(validate({ name: '', status: '' }).ok, false);
  assert.equal(validate({ name: '   ' }).ok, true);
  const zero = compileRecordValidator({ ...schema(), properties: { name: { type: 'string', minLength: 0 } } });
  assert.equal(zero({ name: '' }).ok, true);
  const nonempty = compileRecordValidator({ ...schema(), properties: { name: { type: 'string', minLength: 1 } } });
  assert.equal(nonempty({ name: '' }).ok, false);
  assert.equal(nonempty({ name: ' ' }).ok, true);
  assert.equal(nonempty({ name: '😀' }).ok, true);
  const emptyEnum = compileRecordValidator({ ...schema(), properties: { name: { type: 'string', enum: ['', 'yes'] } } });
  assert.equal(emptyEnum({ name: '' }).ok, true);
  const optional = compileRecordValidator({ type: 'object', properties: { note: { type: 'string' } }, additionalProperties: false });
  assert.deepEqual(optional({}), { ok: true, data: {} });
});

test('record validation rejects wrong types, enums, missing and extra fields without coercion or removal', () => {
  const validate = compileRecordValidator(schema());
  for (const data of [null, [], new Date(), { name: 42 }, { name: true }, { name: null }, { name: [] },
    { name: {} }, { name: undefined }, { status: 'open' }, { name: 'A', status: 'other' },
    { name: 'A', extra: 'not allowed' }, Object.assign(Object.create({ inherited: 'value' }), { name: 'A' })]) {
    assert.equal(validate(data).ok, false);
  }
  const data = { name: 42, extra: 'retained in input' };
  assert.equal(validate(data).ok, false);
  assert.deepEqual(data, { name: 42, extra: 'retained in input' });
  const input = { name: 'A' };
  const valid = validate(input);
  assert.ok(valid.ok);
  input.name = 'changed';
  assert.deepEqual(valid.data, { name: 'A' });
  assert.equal(validate(Object.assign(Object.create(null), { name: 'A' })).ok, true);
});

test('record bounds constrain resources, not schema-defined string meaning', () => {
  const properties = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`f${i}`, { type: 'string' as const }]));
  const validate = compileRecordValidator({ type: 'object', properties, additionalProperties: false });
  assert.equal(validate({ f0: 'x'.repeat(8000) }).ok, true);
  assert.equal(validate({ f0: 'x'.repeat(8001) }).ok, false);
  const data = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`f${i}`, 'x'.repeat(8000)]));
  assert.equal(validate(data).ok, true);
  assert.equal(validate({ ...data, f4: 'x'.repeat(8000) }).ok, false);
});

test('Host independently validates definitions and snapshots their frozen authority', () => {
  const input = definition();
  const host = createHost(input);
  Reflect.set(input, 'id', 'forged');
  Reflect.set(input, 'version', '9');
  Reflect.set(input.dataSchema.properties.name, 'minLength', 2);
  assert.equal(host.definition.id, 'contact-intake');
  assert.equal(host.definition.version, '1.0.0');
  assert.ok(Object.isFrozen(host.definition));
  assert.ok(Object.isFrozen(host.definition.dataSchema.properties.name));
  assert.equal(Reflect.set(host.definition, 'id', 'forged'), false);
  assert.equal(Reflect.set(host, 'instanceId', 'forged'), false);
  const record = success(host.submit(host.instanceId, action(host, { name: '' }))).record;
  assert.equal(record.definitionId, 'contact-intake');
  assert.equal(record.definitionVersion, '1.0.0');
  for (const value of ['', 'x'.repeat(65), '../other', 'bad token', '<script>', 'a\n']) {
    assert.throws(() => createHost({ ...definition(), id: value }), /Invalid Host definition/);
    assert.throws(() => createHost({ ...definition(), version: value }), /Invalid Host definition/);
  }
  assert.throws(() => createHost({ ...definition(), dataSchema: {} as DataSchema }), /Invalid Host definition/);
});

test('legitimate submit appends once with Host-generated identity, time and a rotated nonce', () => {
  const host = createHost(definition());
  const initial = host.getSnapshot();
  assert.deepEqual(initial.records, []);
  assert.equal(initial.lastReceipt, null);
  const result = success(host.submit(host.instanceId, {
    ...action(host, { name: 'Ada', status: 'open' }),
    surfaceId: 'form', sourceComponentId: 'submit', timestamp: 0,
  }));
  assert.equal(result.duplicate, false);
  assert.equal(result.record.instanceId, host.instanceId);
  assert.equal(result.record.definitionId, host.definition.id);
  assert.equal(result.record.definitionVersion, host.definition.version);
  assert.deepEqual(result.record.data, { name: 'Ada', status: 'open' });
  assert.ok(Number.isFinite(Date.parse(result.record.createdAt)));
  assert.notEqual(result.record.createdAt, new Date(0).toISOString());
  assert.deepEqual(result.receipt, {
    recordId: result.record.recordId, instanceId: host.instanceId,
    definitionId: host.definition.id, definitionVersion: host.definition.version, createdAt: result.record.createdAt,
  });
  const snapshot = host.getSnapshot();
  assert.notEqual(snapshot.submissionId, initial.submissionId);
  assert.deepEqual(snapshot.records, [result.record]);
  assert.deepEqual(snapshot.lastReceipt, result.receipt);
  const ids = [host.instanceId, initial.submissionId, snapshot.submissionId, result.record.recordId];
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
});

test('input, submit-result and snapshot mutations cannot change records, receipts or issued nonce', () => {
  const host = createHost(definition());
  const input = { name: 'Ada', status: 'open' };
  const firstAction = action(host, input);
  const result = success(host.submit(host.instanceId, firstAction));
  const original = host.getSnapshot();
  const snapshot = host.getSnapshot();
  input.name = 'input mutation';
  result.record.data.name = 'result mutation';
  result.record.definitionId = 'forged';
  result.receipt.recordId = 'forged';
  snapshot.records[0].data.name = 'snapshot mutation';
  snapshot.records[0].createdAt = 'forged';
  snapshot.records.length = 0;
  snapshot.lastReceipt!.definitionVersion = 'forged';
  snapshot.submissionId = 'forged';
  snapshot.instanceId = 'forged';
  assert.deepEqual(host.getSnapshot(), original);
  const retry = success(host.submit(host.instanceId, action(host, { name: 'Ada', status: 'open' }, firstAction.context.submissionId)));
  assert.equal(retry.duplicate, true);
  assert.deepEqual(retry.record, original.records[0]);
  assert.deepEqual(retry.receipt, original.lastReceipt);
});

test('canonical retries return their original receipt; changed data conflicts without appending', () => {
  const host = createHost(definition());
  const nonce = host.getSnapshot().submissionId;
  const first = success(host.submit(host.instanceId, action(host, { name: 'Ada', status: 'open' }, nonce)));
  const second = success(host.submit(host.instanceId, action(host, { name: 'Grace' })));
  assert.notEqual(first.record.recordId, second.record.recordId);
  const before = host.getSnapshot();
  const retry = success(host.submit(host.instanceId, action(host, { status: 'open', name: 'Ada' }, nonce)));
  assert.equal(retry.duplicate, true);
  assert.deepEqual(retry.receipt, first.receipt);
  assert.deepEqual(retry.record, first.record);
  failure(host.submit(host.instanceId, action(host, { name: 'Ada ', status: 'open' }, nonce)), 'submission_conflict');
  failure(host.submit(host.instanceId, action(host, { name: 'Ada', status: 'invalid' }, nonce)), 'invalid_data');
  assert.deepEqual(host.getSnapshot(), before);
});

test('invalid data never appends or consumes the current nonce', () => {
  const host = createHost(definition());
  const before = host.getSnapshot();
  for (const data of [{}, { name: 12 }, { name: 'Ada', status: 'invalid' }, { name: 'Ada', extra: 'no' }]) {
    failure(host.submit(host.instanceId, action(host, data)), 'invalid_data');
    assert.deepEqual(host.getSnapshot(), before);
  }
  assert.equal(success(host.submit(host.instanceId, action(host, { name: '' }, before.submissionId))).duplicate, false);
});

test('only the exact action/context contract is accepted; forged metadata cannot change authority', () => {
  const host = createHost(definition());
  const valid = action(host, { name: 'Ada' });
  const before = host.getSnapshot();
  const invalid: unknown[] = [null, [], {}, { ...valid, name: 'record.delete' }, { ...valid, name: 'record.update' },
    { ...valid, context: [] }, { ...valid, context: { data: {} } }, { ...valid, context: { submissionId: 1, data: {} } },
    { ...valid, context: { submissionId: before.submissionId } },
    { ...valid, context: { ...valid.context, extra: true } }];
  for (const key of ['instanceId', 'definitionId', 'definitionVersion', 'recordId', 'permissions']) {
    invalid.push({ ...valid, [key]: 'forged' });
    invalid.push({ ...valid, context: { ...valid.context, [key]: 'forged' } });
  }
  for (const input of invalid) {
    failure(host.submit(host.instanceId, input), 'invalid_action');
    assert.deepEqual(host.getSnapshot(), before);
  }
  failure(host.submit(host.instanceId, action(host, { name: 'Ada', definitionId: 'forged' })), 'invalid_data');
  const record = success(host.submit(host.instanceId, valid)).record;
  assert.equal(record.definitionId, 'contact-intake');
  assert.equal(record.definitionVersion, '1.0.0');
});

test('schema-approved metadata-looking data fields remain data, never Host authority', () => {
  const host = createHost(definition({
    type: 'object',
    properties: {
      definitionId: { type: 'string' }, definitionVersion: { type: 'string' },
      instanceId: { type: 'string' }, recordId: { type: 'string' }, createdAt: { type: 'string' },
    },
    additionalProperties: false,
  }));
  const data = { definitionId: 'forged', definitionVersion: 'forged', instanceId: 'forged', recordId: 'forged', createdAt: 'forged' };
  const { record, receipt } = success(host.submit(host.instanceId, action(host, data)));
  assert.deepEqual(record.data, data);
  assert.equal(record.definitionId, host.definition.id);
  assert.equal(record.definitionVersion, host.definition.version);
  assert.equal(record.instanceId, host.instanceId);
  assert.notEqual(record.recordId, 'forged');
  assert.notEqual(record.createdAt, 'forged');
  assert.equal(receipt.definitionId, host.definition.id);
});

test('unissued/foreign nonces, mismatched instances and disposed Hosts cannot write', () => {
  const host = createHost(definition());
  const other = createHost(definition());
  assert.notEqual(host.instanceId, other.instanceId);
  assert.notEqual(host.getSnapshot().submissionId, other.getSnapshot().submissionId);
  const before = host.getSnapshot();
  for (const nonce of ['', 'stale-unissued-nonce', other.getSnapshot().submissionId]) {
    failure(host.submit(host.instanceId, action(host, { name: 'Ada' }, nonce)), 'unissued_submission');
  }
  failure(host.submit(other.instanceId, action(host, { name: 'Ada' })), 'instance_mismatch');
  assert.deepEqual(host.getSnapshot(), before);
  const acceptedAction = action(host, { name: 'Ada' });
  success(host.submit(host.instanceId, acceptedAction));
  const after = host.getSnapshot();
  host.dispose();
  host.dispose();
  failure(host.submit(host.instanceId, acceptedAction), 'disposed');
  failure(host.submit(host.instanceId, action(host, { name: 'Grace' })), 'disposed');
  assert.deepEqual(host.getSnapshot(), after);
  assert.deepEqual(other.getSnapshot().records, []);
  success(other.submit(other.instanceId, action(other, { name: 'Still active' })));
});

test('two different schemas use the same Host without business-name branches', () => {
  const contacts = createHost(definition());
  const requests = createHost({
    id: 'request-log', version: '2',
    dataSchema: {
      type: 'object',
      properties: { topic: { type: 'string', minLength: 1 }, priority: { type: 'string', enum: ['low', 'high'] } },
      required: ['topic', 'priority'], additionalProperties: false,
    },
  });
  success(contacts.submit(contacts.instanceId, action(contacts, { name: 'Ada' })));
  failure(requests.submit(requests.instanceId, action(requests, { name: 'Ada' })), 'invalid_data');
  failure(requests.submit(requests.instanceId, action(requests, { topic: '', priority: 'low' })), 'invalid_data');
  const result = success(requests.submit(requests.instanceId, action(requests, { topic: 'Access', priority: 'high' })));
  assert.equal(result.record.definitionId, 'request-log');
  assert.equal(result.record.definitionVersion, '2');
  assert.deepEqual(requests.getSnapshot().records[0].data, { topic: 'Access', priority: 'high' });
  assert.deepEqual(contacts.getSnapshot().records[0].data, { name: 'Ada' });
});
