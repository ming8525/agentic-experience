/**
 * The catalog an app's answers are drawn from: a subset of the official basic
 * catalog (v1.0), plus components of our own.
 *
 * One profile, two uses: the agent reads it as signatures (`createSendUi`),
 * the renderer as implementations. Headless code passes a component's schema
 * alone; the browser passes the React implementation of the same schema, so
 * what the model is told, what is checked and what is drawn cannot differ.
 */

import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import type { Catalog, ComponentApi } from "@a2ui/web_core/v1_0";

export { basicCatalog };
export { CommonSchemas, type ComponentApi, type Catalog } from "@a2ui/web_core/v1_0";
export { z } from "zod";

export interface CatalogProfile {
  readonly id: string;
  /** Basic components, by name. */
  readonly components: readonly string[];
  /** Basic functions, by name. */
  readonly functions: readonly string[];
  /** Said to the model with the catalog's signatures. */
  readonly instructions?: string;
}

export function profileCatalog<T extends ComponentApi>(profile: CatalogProfile, custom: readonly T[] = []): Catalog<T> {
  const source = basicCatalog as unknown as Catalog<T>;
  const missing = profile.components.filter((name) => !source.components.has(name));
  if (missing.length > 0) throw new Error(`the basic catalog has no ${missing.join(", ")}`);
  const shadowed = custom.filter((component) => source.components.has(component.name)).map((component) => component.name);
  if (shadowed.length > 0) throw new Error(`custom components shadow basic ones: ${shadowed.join(", ")}`);
  return source.derive({
    catalogId: profile.id,
    components: [...profile.components, ...custom],
    functions: [...profile.functions],
    ...(profile.instructions ? { instructions: profile.instructions } : {}),
  });
}
