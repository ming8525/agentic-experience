/**
 * The catalog an app's answers are drawn from, composed of parts: entries of
 * the official basic catalog (v1.0) by name, and entries of any other catalog
 * — another official one, or our own — as they are.
 *
 * A surface names one catalog, so the parts are merged into one, derived from
 * the basic catalog (`derive`, which also drops the basic examples). One
 * composition, two uses: the agent reads it as signatures (`createSendUi`),
 * the renderer as implementations. Headless code passes a component's schema
 * alone; the browser passes the React implementation of the same schema, so
 * what the model is told, what is checked and what is drawn cannot differ.
 */

import { basicCatalog, createBasicCatalogFunctions } from "@a2ui/web_core/catalogs/basic/v1";
import type { AgentToRendererMessage } from "@a2ui/agent";
import type { Catalog, ComponentApi, FunctionImplementation } from "@a2ui/web_core/v1_0";

import type { Macro } from "./macro.js";
import type { ItemReads, SurfaceComponent } from "./tree.js";

export { basicCatalog };
export { CommonSchemas, type ComponentApi, type Catalog } from "@a2ui/web_core/v1_0";
export { z } from "zod";

/** What is wrong with a surface, said to the model that wrote it. */
export interface SurfaceProblem {
  readonly reason: string;
  /** What to do about it, when the reason alone does not say. */
  readonly advice?: string;
}

/** A rule a surface must keep, checked once it compiled and its macros expanded. */
export type SurfaceCheck = (messages: readonly AgentToRendererMessage[]) => SurfaceProblem | undefined;

/** An answer shape that reads well, in Express: a preference to start from, not a template. */
export interface CatalogExample {
  readonly when: string;
  readonly express: string;
}

/**
 * A part of a composed catalog. A name is a basic entry; anything else is an
 * entry of its own. A part carries what goes with its components, so whoever
 * composes it never needs to know them by name.
 */
export interface CatalogPart {
  readonly components?: readonly (string | ComponentApi)[];
  readonly functions?: readonly (string | FunctionImplementation)[];
  /** Said to the model with the catalog's signatures. */
  readonly instructions?: string;
  /** Components the model writes and `send_ui` expands (`macro.ts`); their schemas join the components. */
  readonly macros?: readonly Macro[];
  /**
   * Of its components and functions, those only the Host writes, into a surface once accepted (`SendUiOptions.complete`):
   * drawn, but not told to the model or compiled from its text, as a macro's `writes`.
   */
  readonly writes?: readonly string[];
  /** Rules on what this part's components carry, beyond their schemas. */
  readonly checks?: readonly SurfaceCheck[];
  /**
   * What one of this part's components reads from the items of an array it
   * binds, when the bindings alone do not say — a chart names columns inside
   * its spec. Templates are read from the tree (`templateScopes`).
   */
  readonly reads?: (component: SurfaceComponent) => readonly ItemReads[];
  /** Shapes that read well with this part, each compiled in tests. */
  readonly examples?: readonly CatalogExample[];
}

/** A catalog with what its parts carry besides entries. */
export interface ComposedCatalog<T extends ComponentApi = ComponentApi> {
  readonly catalog: Catalog<T>;
  readonly macros: readonly Macro[];
  /** Components and functions only the Host writes (`CatalogPart.writes`). */
  readonly writes: readonly string[];
  readonly checks: readonly SurfaceCheck[];
  /** What the surface's components read from the items of arrays they bind, as their parts say. */
  reads(components: readonly SurfaceComponent[]): ItemReads[];
  readonly examples: readonly CatalogExample[];
}

const nameOf = (entry: string | { readonly name: string }) => (typeof entry === "string" ? entry : entry.name);

/** Entries by name, each once; refuses a basic name that is missing, and an entry that shadows a basic one. */
function entries<E extends { readonly name: string }>(kind: string, wanted: readonly (string | E)[], basic: ReadonlyMap<string, unknown>): (string | E)[] {
  const missing = wanted.filter((entry) => typeof entry === "string" && !basic.has(entry));
  if (missing.length > 0) throw new Error(`the basic catalog has no ${kind} ${missing.join(", ")}`);
  const shadowed = wanted.filter((entry) => typeof entry !== "string" && basic.has(entry.name)).map(nameOf);
  if (shadowed.length > 0) throw new Error(`${kind}s shadow basic ones: ${shadowed.join(", ")}`);
  const seen = new Map<string, string | E>();
  for (const entry of wanted) {
    const earlier = seen.get(nameOf(entry));
    if (earlier !== undefined && earlier !== entry) throw new Error(`two ${kind}s are named ${nameOf(entry)}`);
    seen.set(nameOf(entry), entry);
  }
  return [...seen.values()];
}

/** A part drawn with `implementations`: each replaces the component of its name; basic names stay. */
export function drawnWith(implementations: readonly ComponentApi[]): (part: CatalogPart) => CatalogPart {
  return (part) => ({
    ...part,
    components: part.components?.map((entry) => (typeof entry === "string" ? entry : implementations.find(({ name }) => name === entry.name) ?? entry)),
  });
}

/** `T` is what the parts' own components are: schemas headless, React implementations in the page. */
export function composeCatalog<T extends ComponentApi = ComponentApi>(id: string, parts: readonly CatalogPart[]): ComposedCatalog<T> {
  const source = basicCatalog as unknown as Catalog<ComponentApi>;
  const instructions = parts.flatMap((part) => part.instructions ?? []).join("\n");
  const readers = parts.flatMap((part) => (part.reads ? [part.reads] : []));
  return {
    catalog: source.derive({
      catalogId: id,
      components: entries("component", parts.flatMap((part) => [...part.components ?? [], ...(part.macros ?? []).map((macro) => macro.api)]), source.components),
      functions: entries("function", parts.flatMap((part) => part.functions ?? []), source.functions),
      ...(instructions ? { instructions } : {}),
    }) as unknown as Catalog<T>,
    macros: parts.flatMap((part) => part.macros ?? []),
    writes: parts.flatMap((part) => part.writes ?? []),
    checks: parts.flatMap((part) => part.checks ?? []),
    reads: (components) => components.flatMap((component) => readers.flatMap((read) => read(component))),
    examples: parts.flatMap((part) => part.examples ?? []),
  };
}

/**
 * The same catalog, its basic formatting functions writing for `locale`: the
 * basic ones write en-US whatever the page's language. The renderer's locale
 * is the page's, as A2UI leaves it; an answer written in another language than
 * the page's still names its months in the page's. Rendering only — the id, the
 * entries and what the model was told are unchanged.
 */
export function inLocale<T extends ComponentApi>(catalog: Catalog<T>, locale: string): Catalog<T> {
  const basic = (basicCatalog as unknown as Catalog<ComponentApi>).functions;
  const localized = new Map(createBasicCatalogFunctions({ locale }).map((implementation) => [implementation.name, implementation]));
  const functions = [...catalog.functions.values()].map((own) => (basic.get(own.name) === own ? localized.get(own.name) ?? own : own));
  return catalog.derive({ catalogId: catalog.id, functions, ...(catalog.instructions ? { instructions: catalog.instructions } : {}) });
}
