/**
 * A map port with no map behind it.
 *
 * It does not evaluate SQL — that is the service's job, and pretending to
 * would test a toy parser. It records every call, answers a query with rows
 * the test chose, and answers a count from a table of where clauses, so a test
 * can assert both what the session asked for and what it did with the answer.
 */

import type { LayerInfo, MapPort, PortQuery, Row, ViewState } from "@agentic-workspace/map/port.js";

/** A layer shaped like the ChicagoCr sample: truncated names, a date, a string boolean. */
export const CRIMES: LayerInfo = {
  id: "crimes",
  title: "ChicagoCr",
  geometryType: "point",
  objectIdField: "FID",
  fields: [
    { name: "FID", type: "oid" },
    { name: "Date", type: "date" },
    { name: "Primary_Ty", type: "string" },
    { name: "Location_D", type: "string", alias: "Location description" },
    { name: "Arrest", type: "string" },
    { name: "Year", type: "integer" },
  ],
};

export const JUNE_6_2015 = Date.UTC(2015, 5, 6);

export interface FakeMap extends MapPort {
  readonly calls: { readonly method: string; readonly args: readonly unknown[] }[];
  /** Rows the next queries return, in order; the last one repeats. */
  rows: Row[][];
  /** Counts by exact where clause; anything else counts 0. */
  counts: Record<string, number>;
  /** Thrown by the next query, once. */
  failNext: Error | null;
  filters: Map<string, string>;
  queries(): PortQuery[];
}

export function createFakeMap(layers: readonly LayerInfo[] = [CRIMES]): FakeMap {
  const calls: { method: string; args: unknown[] }[] = [];
  const view: ViewState = { extent: [-87.94, 41.64, -87.52, 42.02], scale: 144_448 };
  const fake: FakeMap = {
    layers,
    calls,
    rows: [[]],
    counts: {},
    failNext: null,
    filters: new Map(),
    queries: () => calls.filter((call) => call.method === "query").map((call) => call.args[1] as PortQuery),
    async query(layerId, query) {
      calls.push({ method: "query", args: [layerId, query] });
      if (fake.failNext) {
        const error = fake.failNext;
        fake.failNext = null;
        throw error;
      }
      return fake.rows.length > 1 ? fake.rows.shift()! : fake.rows[0]!;
    },
    async count(layerId, where, inView) {
      calls.push({ method: "count", args: [layerId, where, inView] });
      return fake.counts[where] ?? 0;
    },
    async setFilter(layerId, where) {
      calls.push({ method: "setFilter", args: [layerId, where] });
      if (where) fake.filters.set(layerId, where);
      else fake.filters.delete(layerId);
    },
    filterOf: (layerId) => fake.filters.get(layerId) ?? null,
    async highlight(layerId, objectIds) {
      calls.push({ method: "highlight", args: [layerId, objectIds] });
    },
    async goTo(layerId, target) {
      calls.push({ method: "goTo", args: [layerId, target] });
    },
    viewState: () => view,
  };
  return fake;
}
