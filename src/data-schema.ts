import Ajv from 'ajv';

export interface DataSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, {
    readonly type: 'string';
    readonly enum?: readonly string[];
    readonly minLength?: number;
  }>>;
  readonly required?: readonly string[];
  readonly additionalProperties: false;
}

const MAX_BYTES = 32 * 1024;
const MAX_FIELDS = 12;
const encoder = new TextEncoder();
const ajv = new Ajv({
  strict: true,
  allErrors: true,
  ownProperties: true,
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
});

const fieldName = {
  type: 'string',
  pattern: '^[A-Za-z][A-Za-z0-9_]{0,39}$',
  not: { enum: ['constructor', 'prototype', '__proto__'] },
};

function freezeSchema<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freezeSchema);
    Object.freeze(value);
  }
  return value;
}

// The consumer and generation prompt share this immutable standard JSON meta-schema.
export const DATA_SCHEMA_META_SCHEMA = freezeSchema({
  type: 'object',
  required: ['type', 'properties', 'additionalProperties'],
  additionalProperties: false,
  properties: {
    type: { const: 'object' },
    properties: {
      type: 'object',
      minProperties: 1,
      maxProperties: MAX_FIELDS,
      propertyNames: fieldName,
      additionalProperties: {
        type: 'object',
        required: ['type'],
        additionalProperties: false,
        properties: {
          type: { const: 'string' },
          enum: {
            type: 'array', minItems: 1, maxItems: MAX_FIELDS, uniqueItems: true,
            items: { type: 'string', maxLength: 160 },
          },
          minLength: { type: 'integer', minimum: 0, maximum: 2000 },
        },
      },
    },
    required: {
      type: 'array', maxItems: MAX_FIELDS, uniqueItems: true, items: fieldName,
    },
    additionalProperties: { const: false },
  },
});
const validateSchemaShape = ajv.compile<DataSchema>(DATA_SCHEMA_META_SCHEMA);

/** Internal boundary helper: copy only own, enumerable data properties of a plain object. */
export function copyPlainObject(input: unknown): Record<string, unknown> {
  if (input === null || typeof input !== 'object') throw new Error('Expected a plain object.');
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) throw new Error('Expected a plain object.');
  const keys = Reflect.ownKeys(input);
  if (keys.length > MAX_FIELDS) throw new Error('Too many properties.');
  return Object.fromEntries(keys.map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (typeof key !== 'string' || !descriptor?.enumerable || !('value' in descriptor)
      || descriptor.value === undefined || typeof descriptor.value === 'function'
      || typeof descriptor.value === 'symbol') throw new Error('Expected JSON properties.');
    return [key, descriptor.value];
  }));
}

function copyStringList(input: unknown): readonly string[] {
  if (!Array.isArray(input) || input.length > MAX_FIELDS
    || Reflect.ownKeys(input).length !== input.length + 1) throw new Error('Expected a string list.');
  const list = Array.from({ length: input.length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    if (!descriptor?.enumerable || !('value' in descriptor) || typeof descriptor.value !== 'string'
      || descriptor.value.length > 320) throw new Error('Expected a bounded string list.');
    return descriptor.value as string;
  });
  return Object.freeze(list);
}

export function validateDataSchema(input: unknown): DataSchema {
  try {
    const schema = copyPlainObject(input);
    const properties = copyPlainObject(schema.properties);
    schema.properties = Object.freeze(Object.fromEntries(Object.entries(properties).map(([name, value]) => {
      const field = copyPlainObject(value);
      if (Object.hasOwn(field, 'enum')) field.enum = copyStringList(field.enum);
      return [name, Object.freeze(field)];
    })));
    if (Object.hasOwn(schema, 'required')) schema.required = copyStringList(schema.required);
    if (!validateSchemaShape(schema)
      || schema.required?.some((name) => !Object.hasOwn(schema.properties, name))
      || encoder.encode(JSON.stringify(schema)).byteLength > MAX_BYTES) throw new Error('Invalid schema.');
    return Object.freeze(schema);
  } catch {
    // Never echo an imported schema, getter exception, or Ajv internals to the UI.
    throw new Error('Invalid data schema. Use the supported flat object/string JSON Schema subset.');
  }
}

export type RecordValidationResult =
  | { ok: true; data: Record<string, string> }
  | { ok: false; issues: string[] };

/** Validate without coercion; success contains a fresh data copy, failure contains safe messages. */
export function compileRecordValidator(schema: DataSchema): (input: unknown) => RecordValidationResult {
  const validate = ajv.compile<Record<string, string>>(validateDataSchema(schema));
  return (input) => {
    let data: Record<string, unknown>;
    try {
      data = copyPlainObject(input);
      // Outer demo resource bounds only; required/minLength/enum remain schema-defined.
      if (Object.values(data).some((value) => typeof value !== 'string' || value.length > 8000)
        || encoder.encode(JSON.stringify(data)).byteLength > MAX_BYTES) throw new Error('Data bounds.');
    } catch {
      return { ok: false, issues: ['Data must be a plain object of strings, within 12 fields, 8,000 code units per value and 32 KB total.'] };
    }
    if (!validate(data)) {
      return { ok: false, issues: (validate.errors ?? []).map((error) => `${error.instancePath || '/'} ${error.message ?? 'is invalid'}`) };
    }
    return { ok: true, data };
  };
}
