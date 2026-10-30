/**
 * A third provider, for tests only: a desk badge scanner.
 *
 * It exists to keep the capability interface honest. The food provider is a
 * backend and the place provider is a map, and two cases are enough to write
 * an abstraction that quietly fits exactly those two. This one is neither: no
 * records to search, no view to move, just a device that is unavailable until
 * someone connects it.
 *
 * It also carries a shape the first two do not — **a precondition another
 * capability establishes.** `scanBadge` requires `scanner`, and the only way
 * to get it is `connectScanner`, which is a write and so needs a user action.
 * The map's preconditions arrived as side effects of reads; here the ordering
 * is part of the contract, which is something a builder composing a scope will
 * have to reason about.
 *
 * Deliberately a test fixture rather than a third example app: it proves the
 * mechanism is general without shipping a demo nobody asked for.
 */

import type { MethodSpec } from "../../src/capability/contract.js";
import { createCapabilityRegistry } from "../../src/capability/registry.js";
import {
  createHost,
  dataModelWrite as write,
  type Host,
  type Implementation,
  type InvokeResult,
} from "../../src/capability/host.js";

export const SCANNER_CAPABILITIES_RAW = {
  provider: "badge-scanner",
  capabilities: [
    {
      name: "listBadgeTypes",
      description: "List the badge types this desk can issue.",
      effect: "read",
      confirm: false,
      idempotent: true,
      input: [],
      output: {
        path: "/result/badgeTypes",
        kind: "object[]",
        fields: [
          { name: "id", type: "string", identity: true },
          { name: "label", type: "string" },
        ],
      },
    },
    {
      name: "connectScanner",
      description: "Connect the scanner on this desk. The user has to do this; nothing else can.",
      effect: "write",
      confirm: true,
      idempotent: true,
      provides: ["scanner"],
      input: [{ name: "deskId", type: "string", required: true }],
      output: {
        path: "/result/scanner",
        kind: "object",
        note: "What happened is that a device is now connected. This is the summary of it.",
        fields: [
          { name: "deskId", type: "string", identity: true },
          { name: "model", type: "string" },
          { name: "connected", type: "boolean" },
        ],
      },
    },
    {
      name: "scanBadge",
      description: "Read the next badge presented to the scanner.",
      effect: "read",
      confirm: false,
      idempotent: false,
      requires: ["scanner"],
      input: [],
      output: {
        path: "/result/badge",
        kind: "object",
        fields: [
          { name: "code", type: "string", identity: true },
          { name: "holder", type: "string" },
          { name: "typeId", type: "string", identity: true },
        ],
      },
    },
  ],
};

export const SCANNER_CAPABILITIES = createCapabilityRegistry([SCANNER_CAPABILITIES_RAW]);

const BADGE_TYPES = [
  { id: "bt-staff", label: "Staff" },
  { id: "bt-visitor", label: "Visitor" },
];

/** A fixed queue, so a test never depends on a clock or a random source. */
const PRESENTED = [
  { code: "b-1181", holder: "Mei Lin", typeId: "bt-staff" },
  { code: "b-2042", holder: "Tomás Vidal", typeId: "bt-visitor" },
];

export interface ScannerHost extends Host {
  connected(): boolean;
}

export function createScannerHost(methods: readonly MethodSpec[]): ScannerHost {
  const specs = new Map(methods.map((spec) => [spec.name, spec]));
  const pathOf = (method: string) => {
    const shape = specs.get(method)?.output;
    if (!shape) throw new Error(`method ${method} declares no output`);
    return shape.path;
  };

  let deskId: string | undefined;
  let next = 0;

  const implementations: Readonly<Record<string, Implementation>> = {
    listBadgeTypes: (surfaceId): InvokeResult => ({
      ok: true,
      replayed: false,
      messages: [write(surfaceId, pathOf("listBadgeTypes"), BADGE_TYPES)],
      agentSummary: { count: BADGE_TYPES.length },
    }),
    connectScanner: (surfaceId, args): InvokeResult => {
      const desk = args["deskId"] as string;
      if (!/^desk-\d+$/.test(desk)) {
        return { ok: false, code: "not_found", message: `no desk ${desk}` };
      }
      deskId = desk;
      return {
        ok: true,
        replayed: false,
        messages: [write(surfaceId, pathOf("connectScanner"), {
          deskId: desk,
          model: "Reader 2",
          connected: true,
        })],
        agentSummary: { connected: true },
      };
    },
    scanBadge: (surfaceId): InvokeResult => {
      const badge = PRESENTED[next % PRESENTED.length]!;
      next += 1;
      return {
        ok: true,
        replayed: false,
        messages: [write(surfaceId, pathOf("scanBadge"), badge)],
        // The holder's name is on the screen; the model is told a type only.
        agentSummary: { typeId: badge.typeId },
      };
    },
  };

  const host = createHost({
    methods,
    registry: SCANNER_CAPABILITIES,
    implementations,
    available: (requirement) => requirement === "scanner" && deskId !== undefined,
  });

  return { methods, invoke: host.invoke, connected: () => deskId !== undefined };
}

