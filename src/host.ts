import { compileRecordValidator, copyPlainObject, validateDataSchema, type DataSchema } from './data-schema.js';

export interface HostDefinition {
  readonly id: string;
  readonly version: string;
  readonly dataSchema: DataSchema;
}

export interface Receipt {
  recordId: string;
  instanceId: string;
  definitionId: string;
  definitionVersion: string;
  createdAt: string;
}

export interface RecordEnvelope extends Receipt {
  data: Record<string, string>;
}

export interface HostSnapshot {
  instanceId: string;
  definitionId: string;
  definitionVersion: string;
  submissionId: string;
  records: RecordEnvelope[];
  lastReceipt: Receipt | null;
}

export type SubmitResult =
  | { ok: true; duplicate: boolean; record: RecordEnvelope; receipt: Receipt }
  | { ok: false; code: string; issues: string[] };

export interface DemoHost {
  readonly instanceId: string;
  readonly definition: HostDefinition;
  getSnapshot(): HostSnapshot;
  submit(instanceId: string, action: unknown): SubmitResult;
  dispose(): void;
}

const token = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const actionKeys = new Set(['name', 'context', 'surfaceId', 'sourceComponentId', 'timestamp']);
const copyRecord = (record: RecordEnvelope): RecordEnvelope => ({ ...record, data: { ...record.data } });
const failure = (code: string, issue: string): SubmitResult => ({ ok: false, code, issues: [issue] });

function validateDefinition(input: HostDefinition): HostDefinition {
  try {
    const definition = copyPlainObject(input);
    if (typeof definition.id !== 'string' || !token.test(definition.id)
      || typeof definition.version !== 'string' || !token.test(definition.version)) throw new Error('Invalid token.');
    return Object.freeze({
      id: definition.id,
      version: definition.version,
      dataSchema: validateDataSchema(definition.dataSchema),
    });
  } catch {
    throw new Error('Invalid Host definition. Use short id/version tokens and a supported data schema.');
  }
}

export function createHost(input: HostDefinition): DemoHost {
  const definition = validateDefinition(input);
  const validateRecord = compileRecordValidator(definition.dataSchema);
  const instanceId = globalThis.crypto.randomUUID();
  let submissionId = globalThis.crypto.randomUUID();
  let disposed = false;
  const records: RecordEnvelope[] = [];
  const accepted = new Map<string, { canonicalData: string; record: RecordEnvelope; receipt: Receipt }>();
  let lastReceipt: Receipt | null = null;

  return Object.freeze({
    get instanceId() { return instanceId; },
    get definition() { return definition; },
    getSnapshot(): HostSnapshot {
      return {
        instanceId,
        definitionId: definition.id,
        definitionVersion: definition.version,
        submissionId,
        records: records.map(copyRecord),
        lastReceipt: lastReceipt ? { ...lastReceipt } : null,
      };
    },
    submit(boundInstanceId: string, inputAction: unknown): SubmitResult {
      if (disposed) return failure('disposed', 'This Host has been disposed.');
      if (boundInstanceId !== instanceId) return failure('instance_mismatch', 'The action belongs to another Host instance.');
      let nonce: string;
      let data: unknown;
      try {
        const action = copyPlainObject(inputAction);
        if (action.name !== 'record.create' || Object.keys(action).some((key) => !actionKeys.has(key))) {
          return failure('invalid_action', 'Only record.create with submissionId and data is allowed.');
        }
        const context = copyPlainObject(action.context);
        if (Object.keys(context).length !== 2 || !Object.hasOwn(context, 'submissionId')
          || typeof context.submissionId !== 'string' || !Object.hasOwn(context, 'data')) {
          return failure('invalid_action', 'Context must contain only submissionId and data.');
        }
        nonce = context.submissionId;
        data = context.data;
      } catch {
        return failure('invalid_action', 'Action and context must be plain JSON objects.');
      }
      const validated = validateRecord(data);
      if (!validated.ok) return { ok: false, code: 'invalid_data', issues: validated.issues };
      // Sorted keys make retries independent of object insertion order; values are never normalized.
      const canonicalData = JSON.stringify(Object.keys(validated.data).sort().map((key) => [key, validated.data[key]]));
      const previous = accepted.get(nonce);
      if (previous) {
        if (previous.canonicalData !== canonicalData) return failure('submission_conflict', 'This submissionId already accepted different data.');
        return { ok: true, duplicate: true, record: copyRecord(previous.record), receipt: { ...previous.receipt } };
      }
      if (nonce !== submissionId) return failure('unissued_submission', 'This submissionId was not issued by this Host.');

      const receipt: Receipt = {
        recordId: globalThis.crypto.randomUUID(),
        instanceId,
        definitionId: definition.id,
        definitionVersion: definition.version,
        createdAt: new Date().toISOString(),
      };
      const record: RecordEnvelope = { ...receipt, data: validated.data };
      // Prepare the next nonce before the synchronous append, leaving no partially accepted write.
      const nextSubmissionId = globalThis.crypto.randomUUID();
      records.push(record);
      accepted.set(submissionId, { canonicalData, record, receipt });
      lastReceipt = receipt;
      submissionId = nextSubmissionId;
      return { ok: true, duplicate: false, record: copyRecord(record), receipt: { ...receipt } };
    },
    dispose() { disposed = true; },
  });
}
