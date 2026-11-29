/**
 * What each model request cost, for whoever is watching in development.
 *
 * The transport reports one entry per request (`arcgis-responses-model.ts`),
 * and only while someone listens: the app installs a listener in development
 * alone, so the production build reports to no one. An entry is numbers and
 * names only — never a header, a token, a cookie, or anything asked or
 * answered — so it can be kept and read in the console. It says when a round
 * failed, and with which code, so a later evaluation of replayed reasoning can
 * count failures per round.
 */

import type { ResponsesErrorCode } from "./responses-protocol.js";

/** Which conversation, and which of its agents, a model request is for. */
export interface UsageLabel {
  readonly conversation: "app" | "builder";
  /** "answer", "widget", "builder", "ideas". */
  readonly agent: string;
}

export interface ModelUsage extends UsageLabel {
  /** The request's round within its turn, from 1. */
  readonly round: number;
  readonly ok: boolean;
  /** The transport's own code, when the round failed. */
  readonly code?: ResponsesErrorCode;
  /** The last HTTP status the service answered with. */
  readonly status?: number;
  /** The service's own error code (`invalid_encrypted_content`), when it named one that is an identifier. */
  readonly serviceCode?: string;
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly outputTokens?: number;
  readonly reasoningTokens?: number;
  /** Requests asked again after a busy service or a refused token. */
  readonly retries: number;
  /** From the request's start to its answer or failure, waits included. */
  readonly ms: number;
}

const listeners = new Set<(usage: ModelUsage) => void>();

/** Calls `listener` with each model request's usage until the returned function is called. */
export function watchModelUsage(listener: (usage: ModelUsage) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Whether anyone listens: what only a listener needs (an error body's code) is not read otherwise. */
export function usageWatched(): boolean {
  return listeners.size > 0;
}

export function reportModelUsage(usage: ModelUsage): void {
  for (const listener of listeners) {
    try { listener(usage); } catch { /* A listener never fails a turn. */ }
  }
}

/** A count the service reported, or nothing: never anything but a whole number. */
export function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** A service error code worth keeping: an identifier, never text, and never the credential. */
export function serviceCodeOf(value: unknown, token: string): string | undefined {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value) && !value.includes(token) && !token.includes(value) ? value : undefined;
}
