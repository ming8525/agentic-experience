/**
 * The component half of a scope, turned into something enforceable.
 *
 * A component profile is just a list of names until it is narrowed into a
 * `Catalog` the renderer validates against, rendered into the prompt the model
 * reads, and turned into the tool the model generates through. Doing only the
 * first lets a model emit components the surface then rejects; doing only the
 * rest makes the subset a suggestion. All three come from the same array here,
 * so they cannot disagree.
 */

import {
  A2UI_PROTOCOL_VERSION,
  buildUIInstructions,
  defineCatalogPromptDescriptor,
  normalizeUIResponse,
  type CatalogPromptDescriptor,
  type SpecA2UIMessage,
} from "@agentic-ui-experience/ui-core";
import {
  createUISendNormalizer,
  createUISendToolSpec,
  createUIToolCatalog,
  type UIToolSpec,
} from "@agentic-ui-experience/ui-core/tool-mode";
import {
  basicCatalog,
  Catalog,
  createCatalogComponentValidator,
  type ComponentApi,
} from "@agentic-ui-experience/ui-runtime";

import type { A2UI_BASIC_COMPONENTS } from "@agentic-ui-experience/ui-core";

export type BasicComponentName = (typeof A2UI_BASIC_COMPONENTS)[number];

export interface ScopedCatalog<TComponent extends ComponentApi = ComponentApi> {
  /** Narrowed catalog; its id differs from the basic one, so surfaces must opt in. */
  readonly catalog: Catalog<TComponent>;
  readonly componentNames: readonly BasicComponentName[];
  /** Components this host adds to the basic ones, by name. */
  readonly customComponentNames: readonly string[];
  readonly functionNames: readonly string[];
  /**
   * The prompt fragment describing exactly this subset.
   *
   * No longer injected into the system prompt — `sendTool` carries the same
   * ground in a form the model generates against rather than reads. Kept as
   * the prompt-mode projection of the subset, and cross-checked against
   * `sendTool` so a future divergence between the two shows up as a test
   * failure rather than as a surface the renderer refuses.
   */
  readonly instructions: string;
  /**
   * The `send_ui_to_client` tool for exactly this subset: the name to force
   * with `tool_choice`, the description, and the JSON Schema the model
   * generates against.
   */
  readonly sendTool: UIToolSpec;
  /**
   * Parses a model response into A2UI messages against the renderer's own
   * catalog, rejecting any component outside the subset. Throws on anything
   * it cannot accept. Prompt-mode path; a tool call goes through
   * `parseToolArguments`, which is the stricter of the two.
   */
  parse(payload: unknown): SpecA2UIMessage[];
  /**
   * Validates one `send_ui_to_client` call. `surfaceId` is the id the Host
   * asked for, not the one the model claims. Throws with a message that names
   * the component id or path at fault, so the caller can hand the model
   * something it can act on.
   */
  parseToolArguments(args: unknown, surfaceId: string): SpecA2UIMessage[];
  /**
   * Component properties whose value is another component's id — `child`,
   * `children`, and whatever else a future catalog adds.
   *
   * Derived from `sendTool`'s own schema, so this is the installed catalog's
   * answer rather than a list maintained here. It exists because nothing
   * upstream checks that such an id resolves; see
   * `assertReferencedComponentsExist`.
   */
  readonly referenceProperties: readonly string[];
}

export interface ScopedCatalogOptions<TComponent extends ComponentApi = ComponentApi> {
  readonly id: string;
  /**
   * Catalog to narrow. Defaults to the schema-only basic catalog, which is
   * what headless code and validation need; the browser passes the React one
   * so the same subset also carries the implementations that render it.
   */
  readonly source?: Catalog<TComponent>;
  readonly componentNames: readonly BasicComponentName[];
  /**
   * Components the host adds, each with its props schema — the same objects
   * the renderer registers, so what is described, validated and drawn cannot
   * differ. Headless code passes the schema alone.
   */
  readonly customComponents?: readonly TComponent[];
  /** What each custom component is for, said to the model. */
  readonly customDescriptions?: Readonly<Record<string, string>>;
  /** Omit to allow every catalog function. */
  readonly functionNames?: readonly string[];
  readonly additionalInstructions?: readonly string[];
}

/**
 * Reads the two arguments `send_ui_to_client` declares.
 *
 * A JSON string in `messages` is accepted even though the tool description
 * forbids it: it is a shape a model reaches for, it costs nothing to absorb,
 * and spending one of a small number of repair attempts on it would push a
 * genuinely broken surface past the cap.
 */
function readSendArguments(args: unknown): { messages: unknown; surfaceId?: string } {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("the tool call carried no arguments; send { messages: [ ... ] }");
  }
  const record = args as Record<string, unknown>;
  const raw = record["messages"];
  if (raw === undefined || raw === null) {
    throw new Error('the tool call has no "messages" argument; the whole surface goes in { messages: [ ... ] }');
  }
  let messages = raw;
  if (typeof raw === "string") {
    try {
      messages = JSON.parse(raw);
    } catch {
      throw new Error('"messages" is a string that is not valid JSON; send the messages as an array, not as text');
    }
  }
  const surfaceId = record["surfaceId"];
  return { messages, ...(typeof surfaceId === "string" ? { surfaceId } : {}) };
}

/**
 * Finds the component properties that hold another component's id.
 *
 * Both reference shapes are named in the schema by `$ref` — `ComponentId` for
 * a single child, `ChildList` for an array or a `{ componentId, path }`
 * template — so the set is readable off the tool schema instead of being a
 * list of property names kept in sync by hand. A catalog that adds a third
 * id-valued property is then covered the day it ships.
 *
 * The walk is structural because the schema's shape is not part of any
 * package's public API: each component is an `allOf` of shared fragments plus
 * its own block, and a property may be a bare `$ref` or one nested under
 * `items` or `oneOf`. Searching a serialised property for the two definition
 * names is less precise than resolving the refs and considerably harder to
 * break.
 *
 * What the walk must not do is collect a property that holds an id without
 * *referring* to one, and there are two:
 *
 *   - `id`, where a component declares its own identity. Harmless to check by
 *     luck — every component's id is in the set, so it always resolves — but
 *     it would make the advice given to a model say that `id` names another
 *     component, which is false.
 *   - `componentId`, which is real but lives *inside* `children`, in the
 *     `{ componentId, path }` template. `referencedIds` already reaches it
 *     through `children`.
 *
 * Both are excluded by one structural rule rather than by name: a property
 * counts only when it is declared on the same schema block that pins
 * `component` to a `const`. That block is a component's own contribution;
 * `id` comes from the shared `ComponentCommon` fragment and the template's
 * `componentId` from a `$defs` entry, and neither pins a component name.
 */
const REFERENCE_DEFS = ["/ComponentId", "/ChildList"];

export function componentReferenceProperties(schema: unknown): string[] {
  const found = new Set<string>();
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const record = node as Record<string, unknown>;
    const properties = record["properties"] as Record<string, unknown> | undefined;
    const declares = properties?.["component"] as { const?: unknown } | undefined;
    if (properties && typeof declares?.const === "string") {
      for (const [name, value] of Object.entries(properties)) {
        const refs = JSON.stringify(value).match(/"\$ref":"[^"]+"/g) ?? [];
        if (refs.some((ref) => REFERENCE_DEFS.some((def) => ref.includes(`${def}"`)))) found.add(name);
      }
    }
    for (const value of Object.values(record)) visit(value);
  };
  visit(schema);
  return [...found].sort();
}

/**
 * The one part of the tool's contract that is this app's rather than A2UI's:
 * the turn writes to the surface the Host named, not to the one the model
 * claims. Everything else `createUISendNormalizer` already refuses — a missing
 * or misplaced `createSurface`, a foreign catalogId, components and functions
 * outside the subset, and a surface left without a `root` to render from.
 *
 * The target is a required argument rather than one defaulting to the model's
 * own `createSurface.surfaceId`, because that default would make the check
 * agree with whatever it was meant to catch.
 */
function assertHostSurface(messages: readonly SpecA2UIMessage[], target: string): void {
  for (const [index, message] of messages.entries()) {
    // Every message body but the shared `version` discriminator carries the
    // surface it targets; which key holds it depends on the message type.
    const body = Object.values(message).find((value) => value && typeof value === "object") as
      { surfaceId?: unknown } | undefined;
    if (body && typeof body.surfaceId === "string" && body.surfaceId !== target) {
      throw new Error(`message ${index} targets surface "${body.surfaceId}"; this turn's surface is "${target}"`);
    }
  }
}

export function createScopedCatalog<TComponent extends ComponentApi = ComponentApi>(
  options: ScopedCatalogOptions<TComponent>,
): ScopedCatalog<TComponent> {
  const source = options.source ?? (basicCatalog as unknown as Catalog<TComponent>);
  const unknown = options.componentNames.filter((name) => !source.components.has(name));
  if (unknown.length > 0) {
    throw new Error(`component profile names nothing in the basic catalog: ${unknown.join(", ")}`);
  }

  const custom = options.customComponents ?? [];
  const clash = custom.filter((component) => source.components.has(component.name)).map((component) => component.name);
  if (clash.length > 0) throw new Error(`custom components shadow basic ones: ${clash.join(", ")}`);
  const components = [...options.componentNames.map((name) => source.components.get(name)!), ...custom];
  const functions = [...source.functions.values()]
    .filter((fn) => !options.functionNames || options.functionNames.includes(fn.name));
  const catalog = new Catalog(options.id, components, functions, source.themeSchema);
  const validateComponent = createCatalogComponentValidator(catalog);

  const allowed = new Set(functions.map((fn) => fn.name));
  // One descriptor behind all three projections. `baseFunctionNames` is the
  // same array the catalog above was narrowed from, so the renderer, the
  // prompt fragment and the tool schema cannot name different function sets.
  // Omitting it means every catalog function, which is what the runtime
  // catalog above also falls back to.
  const descriptor: CatalogPromptDescriptor = defineCatalogPromptDescriptor({
    id: options.id,
    baseComponentNames: options.componentNames,
    components: custom as unknown as Parameters<typeof defineCatalogPromptDescriptor>[0]["components"] & object,
    ...(options.customDescriptions ? { descriptions: options.customDescriptions } : {}),
    ...(options.functionNames ? { baseFunctionNames: options.functionNames } : {}),
  });

  const instructions = buildUIInstructions({
    customCatalog: descriptor,
    ...(options.additionalInstructions ? { additionalInstructions: options.additionalInstructions } : {}),
  });

  const toolCatalog = createUIToolCatalog(descriptor, A2UI_PROTOCOL_VERSION);
  const sendTool = createUISendToolSpec(toolCatalog);
  const normalizeSend = createUISendNormalizer({ mode: "strict", catalog: toolCatalog });

  const parse = (payload: unknown): SpecA2UIMessage[] => {
    const { uiMessages } = normalizeUIResponse(payload, { mode: "strict", validateComponent });
    return uiMessages;
  };

  return {
    catalog,
    componentNames: options.componentNames,
    customComponentNames: custom.map((component) => component.name),
    functionNames: [...allowed],
    instructions,
    sendTool,
    referenceProperties: componentReferenceProperties(sendTool.parameters),
    parse,
    // `createUISendNormalizer` validates against the descriptor above, so it
    // is the closed world: components outside the subset, functions outside
    // the subset, invented function names, and a surface left without a root
    // are all refused here. `parse` stays the renderer-catalog projection of
    // the same subset, used where there is no tool call to read.
    parseToolArguments(args, surfaceId) {
      const { messages } = readSendArguments(args);
      const { uiMessages } = normalizeSend({ messages });
      assertHostSurface(uiMessages, surfaceId);
      return uiMessages;
    },
  };
}
