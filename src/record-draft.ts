import { compileRecordValidator, copyPlainObject, validateDataSchema, type DataSchema } from "./data-schema.js";
import { SUPPORTED_COMPONENTS, validateDraft, type compileDefinition, type FieldBinding } from "./definition.js";

export interface RecordContract {
  readonly definition: { readonly id: string; readonly version: string };
  readonly dataSchema: DataSchema;
  readonly componentRefs: readonly string[];
  readonly fields: Readonly<Record<string, {
    readonly label: string;
    readonly choice: boolean;
    readonly options?: readonly { readonly label: string; readonly value: string }[];
  }>>;
}

export interface PreparedRecordDraft {
  /** Exactly the scalar payload that the original form action will submit. */
  readonly values: Readonly<Record<string, string>>;
  readonly draft: Readonly<Record<string, string | readonly string[]>>;
}

export type RecordDraftRejection = "invalid_envelope" | "invalid_values" | "unknown_fields" | "missing_fields" | "resource_limit" | "invalid_record" | "invalid_contract";
export type RecordDraftPreparation =
  | { readonly ok: true; readonly candidate: PreparedRecordDraft }
  | { readonly ok: false; readonly code: RecordDraftRejection; readonly fields: readonly string[] };

const encoder = new TextEncoder();
const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const validators = new WeakMap<RecordContract, ReturnType<typeof compileRecordValidator>>();

function exactKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []) {
  if (required.some((key) => !Object.hasOwn(value, key))
    || Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))) throw new Error();
}

function list(input: unknown, max: number): unknown[] {
  if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype || input.length > max
    || Reflect.ownKeys(input).length !== input.length + 1) throw new Error();
  return Array.from({ length: input.length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    if (!descriptor?.enumerable || !("value" in descriptor)) throw new Error();
    return descriptor.value;
  });
}

/** A bounded, allowlisted copy; no UI messages, paths, draft seeds or Host state. */
export function snapshotRecordContract(input: unknown): RecordContract {
  try {
    const raw = copyPlainObject(input);
    exactKeys(raw, ["definition", "dataSchema", "componentRefs", "fields"]);
    const identity = copyPlainObject(raw.definition);
    exactKeys(identity, ["id", "version"]);
    if (typeof identity.id !== "string" || !identifier.test(identity.id)
      || typeof identity.version !== "string" || !identifier.test(identity.version)) throw new Error();
    const dataSchema = validateDataSchema(raw.dataSchema);
    const refs = list(raw.componentRefs, SUPPORTED_COMPONENTS.length);
    if (!refs.length || new Set(refs).size !== refs.length
      || refs.some((name) => typeof name !== "string" || !(SUPPORTED_COMPONENTS as readonly string[]).includes(name))) throw new Error();
    const rawFields = copyPlainObject(raw.fields);
    exactKeys(rawFields, Object.keys(dataSchema.properties));
    const fields = Object.fromEntries(Object.entries(rawFields).map(([name, inputField]) => {
      const field = copyPlainObject(inputField);
      exactKeys(field, ["label", "choice"], ["options"]);
      if (typeof field.label !== "string" || field.label.length > 8000 || typeof field.choice !== "boolean"
        || !refs.includes(field.choice ? "ChoicePicker" : "TextField")) throw new Error();
      if (!field.choice) {
        if (Object.hasOwn(field, "options")) throw new Error();
        return [name, Object.freeze({ label: field.label, choice: false })];
      }
      const choices = dataSchema.properties[name].enum;
      if (!choices) throw new Error();
      const options = list(field.options, 12).map((inputOption) => {
        const option = copyPlainObject(inputOption);
        exactKeys(option, ["label", "value"]);
        if (typeof option.label !== "string" || option.label.length > 8000
          || typeof option.value !== "string" || !choices.includes(option.value)) throw new Error();
        return Object.freeze({ label: option.label, value: option.value });
      });
      if (options.length !== choices.length || new Set(options.map((option) => option.value)).size !== choices.length) throw new Error();
      return [name, Object.freeze({ label: field.label, choice: true, options: Object.freeze(options) })];
    }));
    const contract: RecordContract = Object.freeze({
      definition: Object.freeze({ id: identity.id, version: identity.version }),
      dataSchema, componentRefs: Object.freeze(refs as string[]), fields: Object.freeze(fields),
    });
    if (encoder.encode(JSON.stringify(contract)).byteLength > 64 * 1024) throw new Error();
    validators.set(contract, compileRecordValidator(dataSchema));
    return contract;
  } catch {
    throw new Error("Invalid record contract.");
  }
}

export function createRecordContract(compiled: ReturnType<typeof compileDefinition>): RecordContract {
  const components = compiled.definition.uiMessages.flatMap((message) => "updateComponents" in message ? message.updateComponents.components : []);
  return snapshotRecordContract({
    definition: { id: compiled.definition.id, version: compiled.definition.version },
    dataSchema: compiled.definition.dataSchema,
    componentRefs: compiled.definition.componentRefs,
    fields: Object.fromEntries(Object.entries(compiled.fields).map(([name, field]) => {
      if (!field.choice) return [name, { label: field.label, choice: false }];
      const component = components.find((item) => item.component === "ChoicePicker"
        && (item.value as { path?: string })?.path === `/draft/${name}`);
      return [name, { label: field.label, choice: true, options: component?.options }];
    })),
  });
}

function rejected(code: RecordDraftRejection, fields: readonly string[] = []): RecordDraftPreparation {
  return Object.freeze({ ok: false, code, fields: Object.freeze([...fields]) });
}

/** Validate the RAW tool envelope before a tool schema can strip keys or invoke getters. */
export function prepareRecordDraft(input: unknown, inputContract: RecordContract): RecordDraftPreparation {
  let contract: RecordContract;
  try {
    contract = validators.has(inputContract) ? inputContract : snapshotRecordContract(inputContract);
  } catch {
    return rejected("invalid_contract");
  }
  let envelope: Record<string, unknown>;
  try {
    envelope = copyPlainObject(input);
    exactKeys(envelope, ["values"]);
  } catch {
    return rejected("invalid_envelope");
  }
  let values: Record<string, unknown>;
  try {
    values = copyPlainObject(envelope.values);
  } catch {
    return rejected("invalid_values");
  }
  const names = Object.keys(contract.fields);
  if (Object.keys(values).some((name) => !Object.hasOwn(contract.fields, name))) return rejected("unknown_fields");
  const invalid = names.filter((name) => Object.hasOwn(values, name) && typeof values[name] !== "string");
  if (invalid.length) return rejected("invalid_values", invalid);
  const oversized = names.filter((name) => typeof values[name] === "string" && values[name].length > 8000);
  if (oversized.length || encoder.encode(JSON.stringify(values)).byteLength > 32 * 1024) return rejected("resource_limit", oversized);
  const missing = names.filter((name) => !Object.hasOwn(values, name)
    && (!contract.fields[name].choice || contract.dataSchema.required?.includes(name)));
  if (missing.length) return rejected("missing_fields", missing);

  // Build a complete replacement, then project through the original action's
  // scalar semantics. An enum-backed TextField remains text; [] is not [""].
  const draft = Object.fromEntries(names.map((name) => [name, contract.fields[name].choice
    ? Object.freeze(Object.hasOwn(values, name) ? [values[name] as string] : [])
    : values[name] as string]));
  const bindings: Record<string, FieldBinding> = Object.fromEntries(names.map((name) => [name, {
    label: contract.fields[name].label, choice: contract.fields[name].choice,
    path: `/draft/${name}${contract.fields[name].choice ? "/0" : ""}`,
  }]));
  try {
    validateDraft(draft, bindings, contract.dataSchema);
  } catch {
    return rejected("invalid_record", names);
  }
  const effective = Object.fromEntries(names.flatMap((name) => {
    const value = draft[name];
    return typeof value === "string" ? [[name, value]] : value.length ? [[name, value[0]]] : [];
  }));
  const validated = validators.get(contract)!(effective);
  if (!validated.ok) return rejected("invalid_record", names);
  return Object.freeze({ ok: true, candidate: Object.freeze({
    values: Object.freeze(validated.data), draft: Object.freeze(draft),
  }) });
}
