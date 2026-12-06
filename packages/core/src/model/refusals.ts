/**
 * What a turn's checks refused, for whoever is watching in development.
 *
 * Each submission a tool refuses (`Attempts.refuse`, `turn-agent.ts`) is
 * reported with its reason, and only while someone listens: the app installs a
 * listener in development alone (`apps/app/src/dev/model-usage-log.ts`), so the
 * production build reports to no one. Unlike model usage, a reason is text: the
 * Host's own words, which may name the map's layers, fields and values, never
 * the credential or what the model wrote. It is how an evaluation counts which
 * checks a run had to repair.
 *
 * A surface the builder asked for and the surface agent made none of is reported
 * the same way, as `notMade`: not a refusal the model could repair in its turn,
 * but what the run ended without.
 *
 * A query the service itself rejected is reported too, as `rejected`: what it
 * was sent, as JSON, the model's where clause included (never the credential,
 * which travels in a header), so a query the service will not take can be found.
 * It is not a check of ours the model could repair, and is counted apart.
 */

import type { UsageLabel } from "./model-usage.js";

export interface Refusal extends Partial<UsageLabel> {
  readonly tool: string;
  /** What is wrong, its lines joined, at most `REASON_CHARACTERS` long. */
  readonly reason: string;
  /** Not a submission refused: a surface asked for that was not made, and why. */
  readonly notMade?: true;
  /** Not a submission refused: what the service was sent when it rejected a query, as JSON, at most `SENT_CHARACTERS` long. */
  readonly rejected?: string;
}

/** Enough for a where clause and its other parameters; a long geometry is cut. */
export const SENT_CHARACTERS = 2_000;

/** Enough for a list of problems; a refusal that names many values is cut. */
export const REASON_CHARACTERS = 400;

const listeners = new Set<(refusal: Refusal) => void>();

/** Calls `listener` with each refusal until the returned function is called. */
export function watchRefusals(listener: (refusal: Refusal) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function reportRefusal({ reason, rejected, ...rest }: Refusal): void {
  if (listeners.size === 0) return;
  const joined = reason.split("\n").map((line) => line.trim()).filter(Boolean).join(" | ");
  const refusal = {
    ...rest,
    reason: joined.length > REASON_CHARACTERS ? `${joined.slice(0, REASON_CHARACTERS - 1)}…` : joined,
    ...(rejected !== undefined ? { rejected: rejected.length > SENT_CHARACTERS ? `${rejected.slice(0, SENT_CHARACTERS - 1)}…` : rejected } : {}),
  };
  for (const listener of listeners) {
    try { listener(refusal); } catch { /* A listener never fails a turn. */ }
  }
}
