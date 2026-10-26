/**
 * The component half of a scope, turned into something enforceable.
 *
 * A component profile is just a list of names until it is both narrowed into
 * a `Catalog` the renderer validates against and rendered into the prompt the
 * model reads. Doing only the first lets a model emit components the surface
 * then rejects; doing only the second makes the subset a suggestion. Both come
 * from the same array here, so they cannot disagree.
 */

import {
  A2UI_BASIC_COMPONENTS,
  A2UI_BASIC_FUNCTIONS,
  buildUIInstructions,
  normalizeUIResponse,
  type SpecA2UIMessage,
} from "@agentic-ui-experience/ui-core";
import {
  basicCatalog,
  Catalog,
  createCatalogComponentValidator,
  type ComponentApi,
} from "@agentic-ui-experience/ui-runtime";

export type BasicComponentName = (typeof A2UI_BASIC_COMPONENTS)[number];

export interface ScopedCatalog<TComponent extends ComponentApi = ComponentApi> {
  /** Narrowed catalog; its id differs from the basic one, so surfaces must opt in. */
  readonly catalog: Catalog<TComponent>;
  readonly componentNames: readonly BasicComponentName[];
  readonly functionNames: readonly string[];
  /** The prompt fragment describing exactly this subset. */
  readonly instructions: string;
  /**
   * Parses a model response into A2UI messages, rejecting any component
   * outside the subset. Throws on anything it cannot accept.
   */
  parse(payload: unknown): SpecA2UIMessage[];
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
  /** Omit to allow every catalog function. */
  readonly functionNames?: readonly string[];
  readonly additionalInstructions?: readonly string[];
}

/**
 * Rejects `{ call: "..." }` naming a function the catalog does not have.
 *
 * The catalog validator does not do this: `FunctionCallSchema.call` is a plain
 * `z.string()`, so an invented function name passes validation and then
 * resolves to `undefined` at render — a silently blank label instead of an
 * error. Checked here because a scoped catalog knows its own function set.
 */
function assertKnownFunctions(messages: readonly SpecA2UIMessage[], known: ReadonlySet<string>): void {
  const visit = (value: unknown, where: string): void => {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => visit(entry, `${where}[${index}]`));
      return;
    }
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (typeof record["call"] === "string" && !known.has(record["call"])) {
      throw new Error(`${where} calls "${record["call"]}", which this catalog does not define`);
    }
    for (const [key, entry] of Object.entries(record)) visit(entry, `${where}.${key}`);
  };
  for (const message of messages) {
    if (!("updateComponents" in message)) continue;
    for (const component of message.updateComponents.components) {
      visit(component, `component "${component.id}"`);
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

  const components = options.componentNames.map((name) => source.components.get(name)!);
  const functions = [...source.functions.values()]
    .filter((fn) => !options.functionNames || options.functionNames.includes(fn.name));
  const catalog = new Catalog(options.id, components, functions, source.themeSchema);
  const validateComponent = createCatalogComponentValidator(catalog);

  const allowed = new Set(functions.map((fn) => fn.name));
  // `buildUIInstructions` can only name functions the published catalog JSON
  // declares. The runtime implements eleven more (arithmetic and comparison),
  // so any of those we allow have to be described by hand or the model will
  // never know they exist.
  const documented = options.functionNames?.filter((name) => DOCUMENTED_FUNCTIONS.has(name));
  const undocumented = [...allowed].filter((name) => !DOCUMENTED_FUNCTIONS.has(name));

  const instructions = buildUIInstructions({
    basicComponentNames: options.componentNames,
    ...(documented ? { basicFunctionNames: documented } : {}),
    additionalInstructions: [
      ...(undocumented.length > 0
        ? [`Additional catalog functions, not listed above but available: ${undocumented
          .map((name) => `${name}(a, b)`).join(", ")}. Each takes numeric args and returns a number.`]
        : []),
      ...(options.additionalInstructions ?? []),
    ],
  });

  return {
    catalog,
    componentNames: options.componentNames,
    functionNames: [...allowed],
    instructions,
    parse(payload) {
      const { uiMessages } = normalizeUIResponse(payload, { mode: "strict", validateComponent });
      assertKnownFunctions(uiMessages, allowed);
      return uiMessages;
    },
  };
}

/** Functions the published basic-catalog JSON declares, and only those. */
const DOCUMENTED_FUNCTIONS = new Set<string>(A2UI_BASIC_FUNCTIONS as readonly string[]);
