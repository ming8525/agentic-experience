/**
 * What every feature layer of a map must support for the tools to work at all.
 * Checked once, when the map opens: a map that lacks it stops there, naming
 * what is missing, rather than failing later in a conversation. SQL
 * expressions (in statistics, orderBy, groupBy) are part of it: services lack
 * them only before Enterprise 10.5 (non-hosted) or 10.9 (hosted). Calculated
 * columns are not — map services do not return them — and are refused per call.
 */

export const BASELINE = ["query", "statistics", "orderBy", "sqlExpressions"] as const;
export type BaselineCapability = (typeof BASELINE)[number];

export interface LayerSupport {
  readonly title: string;
  readonly supports: Readonly<Record<BaselineCapability, boolean>>;
}

/** Null when the map can be used; otherwise why not. */
export function baselineProblem(layers: readonly LayerSupport[]): string | null {
  if (layers.length === 0) return "this map has no feature layer to ask about";
  const lacking = layers
    .map((layer) => ({ title: layer.title, missing: BASELINE.filter((name) => !layer.supports[name]) }))
    .filter((layer) => layer.missing.length > 0);
  if (lacking.length === 0) return null;
  return `this map cannot be used: ${lacking.map((layer) => `"${layer.title}" does not support ${layer.missing.join(", ")}`).join("; ")}.`
    + ` Every feature layer needs ${BASELINE.join(", ")}.`;
}
