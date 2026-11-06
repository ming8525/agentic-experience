/**
 * The gate every capability call goes through.
 *
 * This is the boundary `AGENTS.md` rule 1 is about, and it is deliberately the
 * only copy. A second example app re-implementing the confirmation gate and
 * the nonce replay would mean two chances to get the one thing that matters
 * wrong, and a provider-shaped bug would read as a business-logic bug. So an
 * app's Host is this plus a table of implementations.
 *
 * What is checked here, in order, and why each is before the next:
 *
 *   1. *Declared by this app's scope.* Narrowing is enforced, not advisory: a
 *      generated surface can emit any action name it likes, and a capability
 *      the scope left out must not be reachable just because the registry has
 *      it.
 *   2. *Implemented.* With declarations in data, a contract can name something
 *      the build does not implement. Refused, rather than mis-routed.
 *   3. *Confirmed.* A capability declaring `confirm` may only run from a user
 *      action. An agent can never self-confirm.
 *   4. *Preconditions.* Client-side capabilities are conditional — there is no
 *      `describeSelection` until the user has selected something — and the
 *      provider is the only thing that knows. Before argument validation, so
 *      "nothing is selected yet" does not surface as an argument complaint.
 *   5. *Arguments.* Against the declared `input`, with unexpected keys refused.
 *   6. *Replay.* A repeated nonce re-sends the first result instead of running
 *      the write again.
 *
 * Results are recomputed by the implementation from its own records; a
 * submitted name or price is a display copy. That part cannot be factored out
 * and lives with each provider.
 */

import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { A2UI_PROTOCOL_VERSION } from "@agentic-ui-experience/ui-core";

import type { MethodSpec } from "./contract.js";
import type { CapabilityRegistry } from "./registry.js";

/** Where a call came from. A write rejects anything the user did not trigger. */
export type CallOrigin = "user-action" | "agent";

export interface InvokeRequest {
  readonly method: string;
  readonly args: Record<string, unknown>;
  readonly origin: CallOrigin;
  /** Required for write methods; a repeat of a seen nonce replays the result. */
  readonly nonce?: string;
}

export type InvokeFailure =
  | "unknown_method"
  | "invalid_args"
  | "confirmation_required"
  | "precondition_failed"
  | "not_found";

export type InvokeResult =
  | {
    readonly ok: true;
    /**
     * Provider-authored data-model writes, ready to ingest.
     *
     * Also what the model is told: a capability tool returns these values
     * with the paths they landed at. There used to be an `agentSummary`
     * beside them — a hand-written projection whose job was to keep the
     * context small. It was removed with the dispatcher: every implementation
     * had to author one, nothing could derive or check it, and the problem it
     * solved is the harness's, which evicts an oversized tool result to a
     * file and leaves the path behind.
     */
    readonly messages: readonly SpecA2UIMessage[];
    readonly replayed: boolean;
  }
  | {
    readonly ok: false;
    readonly code: InvokeFailure;
    readonly message: string;
  };

/** One capability's implementation. Recomputes from its own records. */
export type Implementation = (surfaceId: string, args: Record<string, unknown>) => InvokeResult;

export interface HostOptions {
  /** The scope's resolved methods: what this app, not the build, may do. */
  readonly methods: readonly MethodSpec[];
  /** Where `requires` comes from, since a resolved method drops it. */
  readonly registry: CapabilityRegistry;
  readonly implementations: Readonly<Record<string, Implementation>>;
  /**
   * Whether a declared precondition currently holds. Omit when nothing this
   * provider offers is conditional.
   */
  readonly available?: (requirement: string) => boolean;
}

export interface Host {
  readonly methods: readonly MethodSpec[];
  invoke(surfaceId: string, request: InvokeRequest): InvokeResult;
}

/** The one place a data-model write is built, so the region rules hold. */
export function dataModelWrite(surfaceId: string, path: string, value: unknown): SpecA2UIMessage {
  return { version: A2UI_PROTOCOL_VERSION, updateDataModel: { surfaceId, path, value } };
}

function validate(spec: MethodSpec, args: Record<string, unknown>): string | undefined {
  for (const param of spec.input) {
    const value = args[param.name];
    if (value === undefined || value === null) {
      if (param.required) return `missing required argument "${param.name}"`;
      continue;
    }
    const ok = param.type === "string"
      ? typeof value === "string"
      : Array.isArray(value)
        && value.every((entry) => (param.type === "string[]"
          ? typeof entry === "string"
          : !!entry && typeof entry === "object" && !Array.isArray(entry)));
    if (!ok) return `argument "${param.name}" is not ${param.type}`;
  }
  const unknown = Object.keys(args).find((key) => !spec.input.some((p) => p.name === key));
  return unknown ? `unexpected argument "${unknown}"` : undefined;
}

export function createHost(options: HostOptions): Host {
  const { methods, registry, implementations, available } = options;
  const specs = new Map(methods.map((spec) => [spec.name, spec]));
  const replays = new Map<string, InvokeResult & { ok: true }>();

  return {
    methods,
    invoke(surfaceId, request) {
      const spec = specs.get(request.method);
      if (!spec) {
        return { ok: false, code: "unknown_method", message: `no method ${request.method}` };
      }
      const run = implementations[spec.name];
      if (!run) {
        return {
          ok: false,
          code: "unknown_method",
          message: `${spec.name} is declared, but this Host implements no such method`,
        };
      }
      if (spec.confirm && request.origin !== "user-action") {
        return {
          ok: false,
          code: "confirmation_required",
          message: `${spec.name} is a write and may only run from a user action`,
        };
      }
      if (spec.effect === "write" && !request.nonce) {
        return { ok: false, code: "invalid_args", message: `${spec.name} requires a nonce` };
      }
      const unmet = (registry.get(spec.name)?.requires ?? [])
        .filter((requirement) => !(available?.(requirement) ?? false));
      if (unmet.length > 0) {
        return {
          ok: false,
          code: "precondition_failed",
          message: `${spec.name} needs ${unmet.join(" and ")}, which this session does not have yet`,
        };
      }
      const invalid = validate(spec, request.args);
      if (invalid) return { ok: false, code: "invalid_args", message: invalid };

      const replayKey = request.nonce ? `${spec.name}:${request.nonce}` : undefined;
      if (replayKey && spec.idempotent) {
        const previous = replays.get(replayKey);
        // The replay re-sends the original messages so a reconnecting surface
        // converges, but does not execute the write a second time.
        if (previous) return { ...previous, replayed: true };
      }

      const result = run(surfaceId, request.args);
      if (result.ok && replayKey && spec.idempotent) replays.set(replayKey, result);
      return result;
    },
  };
}

/**
 * One Host over several providers, for an app whose scope spans more than one.
 *
 * A router rather than a merged implementation table, and the reason is that
 * each provider owns state the others cannot see: the map answers its own
 * `available` from pins only it knows about, and each sub-host keeps its own
 * nonce replay map. Flattening them would put one provider's preconditions in
 * front of another's calls.
 *
 * A name collision is refused here as well as in the registry, because the
 * methods arriving here are a scope's and nothing guarantees they came from one
 * registry. An action name resolving to two providers would make a click
 * ambiguous.
 */
export function createCompositeHost(hosts: readonly Host[]): Host {
  const owner = new Map<string, Host>();
  for (const host of hosts) {
    for (const spec of host.methods) {
      if (owner.has(spec.name)) {
        throw new Error(`two providers in this app both serve ${spec.name}; a click could not be routed`);
      }
      owner.set(spec.name, host);
    }
  }
  const methods = hosts.flatMap((host) => [...host.methods]);
  return {
    methods,
    invoke(surfaceId, request) {
      const host = owner.get(request.method);
      if (!host) return { ok: false, code: "unknown_method", message: `no method ${request.method}` };
      return host.invoke(surfaceId, request);
    },
  };
}
