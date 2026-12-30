/**
 * What each model request cost, for whoever is watching in development.
 *
 * The transport reports one entry per request (`arcgis-responses-model.ts`),
 * and only while someone listens: the app installs a listener in development
 * alone, so the production build reports to no one. An entry is numbers and
 * names only — never a header, a token, a cookie, or anything asked or
 * answered, the tools a response called named but never their arguments — so
 * it can be kept and read in the console. It says when a round
 * failed, and with which code, so a later evaluation of replayed reasoning can
 * count failures per round.
 */

import type { ResponsesErrorCode } from "./responses-protocol.js";

/** Which conversation, and which of its agents, a model request is for. */
export interface UsageLabel {
  readonly conversation: "app" | "builder";
  /** "app", "surface", "texts", "builder", "ideas". */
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
  /** The model that answered, as the response names it, when it is an identifier: what a live result records. */
  readonly model?: string;
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly outputTokens?: number;
  readonly reasoningTokens?: number;
  /** The tools the response called, by name, from those the request offered; never what it called them with. */
  readonly calls?: readonly string[];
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

/**
 * Characters past which a tool's reply is reported as long: replies are
 * bounded where they are written (the map session's sample rows and values), so
 * one past this is a bound missed, not a size to expect.
 */
export const LONG_REPLY_CHARACTERS = 16_000;

/** A tool reply longer than `LONG_REPLY_CHARACTERS`: whose turn, which tool, how long. Never the reply. */
export interface LongReply extends Partial<UsageLabel> {
  readonly tool: string;
  readonly characters: number;
}

const longReplyListeners = new Set<(reply: LongReply) => void>();

/** Calls `listener` with each long tool reply until the returned function is called. */
export function watchLongReplies(listener: (reply: LongReply) => void): () => void {
  longReplyListeners.add(listener);
  return () => { longReplyListeners.delete(listener); };
}

/** Whether anyone listens for long replies: a reply is measured only then. */
export function longRepliesWatched(): boolean {
  return longReplyListeners.size > 0;
}

export function reportLongReply(reply: LongReply): void {
  for (const listener of longReplyListeners) {
    try { listener(reply); } catch { /* A listener never fails a turn. */ }
  }
}

/** A count the service reported, or nothing: never anything but a whole number. */
export function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** A service error code, or a model's name, worth keeping: an identifier, never text, and never the credential. */
export function serviceCodeOf(value: unknown, token: string): string | undefined {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value) && !value.includes(token) && !token.includes(value) ? value : undefined;
}
