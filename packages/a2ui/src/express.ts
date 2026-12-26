/**
 * The send tool: a surface written in A2UI Express, checked in code.
 *
 * Express is the official compact syntax (`root = Column([Text($/x)])`), which
 * `@a2ui/agent` compiles into v1.0 messages and refuses with errors addressed
 * to a model. Its rules and the catalog's signatures go in the system prompt
 * (`prompt`), once per conversation; the tool itself takes one string, so a
 * refusal comes back as a tool result and the model repairs it inside the
 * turn. What the string loses against a JSON schema is constrained decoding;
 * what it gains is a prompt about half the size and a surface about a fifth.
 *
 * The surface is the Host's: whatever `surface(...)` the model writes is
 * replaced by the one this turn draws on.
 */

import { A2uiGenerator, CatalogConfig, ExpressFormatFactory, type AgentToRendererMessage } from "@a2ui/agent";
import type { Catalog, ComponentApi } from "@a2ui/web_core/v1_0";

import type { SurfaceCheck } from "./catalog.js";
import { expandMacros, type Macro } from "./macro.js";
import { componentsOf, functionsCalled, literalTemplates, withoutLeadingRule } from "./tree.js";

export type { AgentToRendererMessage };

export const SEND_UI_TOOL = "send_ui";

export interface SendUi {
  readonly name: string;
  readonly description: string;
  /** JSON Schema of the tool's one argument. */
  readonly parameters: Record<string, unknown>;
  /** The Express contract and this catalog's signatures, for the system prompt. */
  readonly prompt: string;
  /**
   * Compiles one call's argument into the messages for `surfaceId`, with what
   * the app puts in (`SendUiOptions.complete`). Throws an error whose message a
   * model can act on: a `SurfaceRefusal` when a check refused it, with what to do.
   */
  parse(args: unknown, surfaceId: string): AgentToRendererMessage[];
  /**
   * Readies what `parse`'s checks need and cannot have at once (an Arcade
   * expression compiled); called before it with the same argument. One that
   * does not compile is left to `parse` to refuse.
   */
  prepare(args: unknown): Promise<void>;
}

const SURFACE_LINE = /^\s*surface\s*\([^)]*\)\s*$/gm;
const BLOCK_TAGS = /<\/?a2ui>/g;

/** The sentence a call says under its surface, if it says one. */
export function sentenceOf(args: unknown): string | undefined {
  const say = (args as { say?: unknown } | null)?.say;
  return typeof say === "string" && say.trim() ? say.trim() : undefined;
}

/** The Express text of a call, whether it came as `{ ui }` or as the string itself. */
/** The Express a call gives, as a string or under `ui`. */
export function expressOf(args: unknown): unknown {
  return typeof args === "string" ? args : (args as { ui?: unknown } | null)?.ui;
}

function readExpress(args: unknown): string {
  const raw = expressOf(args);
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error('the call has no "ui" argument; send { ui: "<the surface in A2UI Express>" }');
  }
  return raw;
}

/**
 * A syntax error names a line and column, which a model cannot see in a long
 * line — found live as a brace short at the end of a chart's nested spec, the
 * same miss three times. Quote where it is. The parser counts lines from
 * after the opening tag, and the Host's surface line is one of them.
 */
function withPlace(error: unknown, text: string): unknown {
  const message = error instanceof Error ? error.message : String(error);
  const [, line, column] = /line (\d+):(\d+)/.exec(message) ?? [];
  const source = line === undefined ? undefined : text.split("\n")[Number(line)];
  if (source === undefined) return error;
  const at = Number(column);
  // The surface line is the Host's, so the model's own text starts a line later.
  return new Error(`${message} That is line ${Number(line) - 1} of your ui, marked ⟨here⟩: …${source.slice(Math.max(0, at - 60), at)}⟨here⟩${source.slice(at, at + 20)}…`
    + " Check that every { [ ( opened before it is closed, in order.");
}

/** A surface that compiled but broke a rule (`SurfaceCheck`). */
export class SurfaceRefusal extends Error {
  constructor(reason: string, readonly advice?: string) {
    super(reason);
  }
}

/**
 * Only formatString interpolates: a `${path}` in any other string is drawn as
 * written, which the renderer does not report. Found live as a total shown as
 * its path. Every surface is held to it, whatever its catalog.
 */
const interpolatedLiterals: SurfaceCheck = (messages) => {
  const literals = literalTemplates(componentsOf(messages));
  return literals.length > 0
    ? {
      reason: literals.map(({ componentId, text }) => `component "${componentId}" has ${JSON.stringify(text)} as plain text, which is drawn as written`).join("; "),
      advice: 'Only formatString fills in ${...}: write formatString("... ${/path} ..."), or bind a lone value as $/path.',
    }
    : undefined;
};

/**
 * The compiler refuses a function the catalog lacks only where it is a value;
 * one called inside a formatString template it passes, and the renderer draws
 * it blank. Held to the same catalog here.
 */
function knownFunctions(catalog: Catalog<ComponentApi>, writes: readonly string[]): SurfaceCheck {
  const told = [...catalog.functions.keys()].filter((name) => !writes.includes(name));
  return (messages) => {
    const missing = functionsCalled(componentsOf(messages)).filter((name) => !told.includes(name));
    return missing.length > 0
      ? {
        reason: `formatString calls ${missing.join(", ")}, which this catalog does not have`,
        advice: `Its functions are: ${told.join(", ")}.`,
      }
      : undefined;
  };
}

/** A composed catalog (`composeCatalog`) is one: its macros and its parts' checks. */
export interface SendUiOptions {
  readonly name?: string;
  /** Components of the catalog that are macros, expanded once compiled (`macro.ts`). */
  readonly macros?: readonly Macro[];
  /** Components and functions of the catalog only the Host writes, in `complete`: not told to the model (`CatalogPart.writes`). */
  readonly writes?: readonly string[];
  /** Rules on the expanded surface, in order; the first that fails refuses it. */
  readonly checks?: readonly SurfaceCheck[];
  /** What the checks need readied first, from the expanded surface (`SendUi.prepare`). */
  readonly prepare?: (messages: readonly AgentToRendererMessage[]) => Promise<void>;
  /**
   * What the app puts in once a surface passes the checks: what is the app's and never the model's, such as what a
   * control's click does. `parse` returns the surface with it.
   */
  readonly complete?: (messages: readonly AgentToRendererMessage[]) => AgentToRendererMessage[];
}

/** The catalog as the model is told it: without what only a macro or the Host writes. */
function toldCatalog(catalog: Catalog<ComponentApi>, macros: readonly Macro[], writes: readonly string[]): Catalog<ComponentApi> {
  const hidden = new Set([...macros.flatMap((macro) => macro.writes ?? []), ...writes]);
  if (hidden.size === 0) return catalog;
  return catalog.derive({
    catalogId: catalog.id,
    components: [...catalog.components.values()].filter((component) => !hidden.has(component.name)),
    functions: [...catalog.functions.values()].filter((implementation) => !hidden.has(implementation.name)),
    ...(catalog.instructions ? { instructions: catalog.instructions } : {}),
  });
}

/**
 * What a model may write: components alone. The data model is the Host's and the surface the turn's, so the contract
 * leaves out its rules for writing data (`$/path = …`) and for deleting a surface; it changes only what the model is told.
 */
const MODEL_MESSAGES = ["createSurface", "updateComponents"];

export function createSendUi(catalog: Catalog<ComponentApi>, options: SendUiOptions = {}): SendUi {
  const name = options.name ?? SEND_UI_TOOL;
  const processor = new A2uiGenerator([new CatalogConfig(toldCatalog(catalog, options.macros ?? [], options.writes ?? []))], undefined,
    new ExpressFormatFactory({ allowedMessages: MODEL_MESSAGES }))
    .createProcessor({ supportedCatalogIds: [catalog.id] });

  return {
    name,
    description: "Shows the user a surface, written in A2UI Express as the system prompt describes. "
      + "Send the statements only: no <a2ui> tags and no surface(...) line; this turn's surface is chosen for you.",
    parameters: {
      type: "object",
      properties: {
        ui: { type: "string", description: "A2UI Express statements, ending with root = ..." },
        say: { type: "string", description: "One short sentence shown under the surface, in plain text: what it is, not what it shows." },
      },
      required: ["ui"],
      additionalProperties: false,
    },
    prompt: processor.promptSnippet,
    parse(args, surfaceId) {
      const expanded = compile(args, surfaceId);
      for (const check of [interpolatedLiterals, knownFunctions(catalog, options.writes ?? []), ...(options.checks ?? [])]) {
        const problem = check(expanded);
        if (problem) throw new SurfaceRefusal(problem.reason, problem.advice);
      }
      return options.complete ? options.complete(expanded) : expanded;
    },
    async prepare(args) {
      if (!options.prepare) return;
      let expanded: AgentToRendererMessage[];
      try {
        expanded = compile(args, "prepare");
      } catch {
        return;
      }
      await options.prepare(expanded);
    },
  };

  /** The call's Express as messages for `surfaceId`, macros expanded, less a rule drawn first; throws what a model can act on. */
  function compile(args: unknown, surfaceId: string): AgentToRendererMessage[] {
    const body = readExpress(args).replace(BLOCK_TAGS, "").replace(SURFACE_LINE, "").trim();
    if (!/^\s*root\s*=/m.test(body)) {
      throw new Error("nothing is assigned to root; the surface starts from root = <component>");
    }
    // A fresh state per call: each answer is a new surface, so a call may
    // not refer to anything an earlier one drew.
    const text = `<a2ui>\nsurface(${JSON.stringify(surfaceId)})\n${body}\n</a2ui>`;
    let parts: ReturnType<typeof processor.parseResponse>;
    try {
      parts = processor.parseResponse(text);
    } catch (error) {
      throw withPlace(error, text);
    }
    const messages = parts.flatMap((part) => (part.type === "a2ui" ? part.a2ui : []));
    if (messages.length === 0) throw new Error("the ui argument compiled to no surface");
    // A Section leads with a rule, which sets it apart from what is above it: where nothing is, it goes.
    return withoutLeadingRule(expandMacros(messages, options.macros ?? []));
  }
}
