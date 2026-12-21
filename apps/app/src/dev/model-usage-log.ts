/**
 * Dev only: each model request's usage, readable in the browser console.
 *
 * One line per request as it ends, and every entry kept on
 * `window.modelUsage`: `.entries`, `.table()` (one row per request),
 * `.summary()` (per conversation and agent: requests, failures, input, cached
 * input and output tokens, the cached share), `.clear()`. Entries are the
 * transport's numbers and names (`core/model/model-usage.ts`), nothing asked or
 * answered and no credential. `main.tsx` imports this only in development.
 *
 * Beside them, what the turns' checks refused and the queries the service
 * rejected, with what each was sent (`core/model/refusals.ts`), on
 * `.refusals`: the Host's reasons, which may name the map's fields and values,
 * one console line each. And on `.longReplies`, each tool reply longer than
 * `LONG_REPLY_CHARACTERS` (its tool and length only), a console warning each:
 * a bound the map session missed. And on `.measures`, each surface the surface
 * agent made, measured on the results it opened with
 * (`core/model/surface-measures.ts`): rows, distinct values, nulls and flags, a
 * console line each when flagged. And on `.trials`, each such surface's inputs the Host tried once it was made
 * (`app-agent/surface-trial.ts`), a console line each for a problem. And on `.questions`, each question the Host asked
 * before an answer and how it was answered: the option chosen, or typed (`ReadingAsked`). `.clear()` empties all six.
 */

import { LONG_REPLY_CHARACTERS, watchLongReplies, watchModelUsage, type LongReply, type ModelUsage } from "@agentic-workspace/core/model/model-usage.js";
import { watchRefusals, type Refusal } from "@agentic-workspace/core/model/refusals.js";
import { watchReadingQuestions, watchSurfaceMeasures, watchSurfaceTrials, type ReadingAsked, type SurfaceMeasured, type SurfaceTried } from "@agentic-workspace/core/model/surface-measures.js";

/** Entries kept: enough for a long session, bounded so it never grows without end. */
const KEPT = 2_000;

export function installModelUsageLog(): void {
  const entries: (ModelUsage & { readonly at: string })[] = [];
  const refusals: (Refusal & { readonly at: string })[] = [];
  const longReplies: (LongReply & { readonly at: string })[] = [];
  const measures: (SurfaceMeasured & { readonly at: string })[] = [];
  const trials: (SurfaceTried & { readonly at: string })[] = [];
  const questions: (ReadingAsked & { readonly at: string })[] = [];
  const log = {
    entries,
    refusals,
    longReplies,
    measures,
    trials,
    questions,
    table: () => console.table(entries),
    summary: () => {
      const by = new Map<string, { requests: number; failed: number; input: number; cached: number; output: number }>();
      for (const entry of entries) {
        const key = `${entry.conversation}/${entry.agent}`;
        const row = by.get(key) ?? { requests: 0, failed: 0, input: 0, cached: 0, output: 0 };
        row.requests += 1;
        row.failed += entry.ok ? 0 : 1;
        row.input += entry.inputTokens ?? 0;
        row.cached += entry.cachedInputTokens ?? 0;
        row.output += entry.outputTokens ?? 0;
        by.set(key, row);
      }
      console.table(Object.fromEntries([...by].map(([key, row]) => [key, { ...row, cachedShare: row.input ? Math.round((100 * row.cached) / row.input) / 100 : 0 }])));
    },
    clear: () => { entries.length = 0; refusals.length = 0; longReplies.length = 0; measures.length = 0; trials.length = 0; questions.length = 0; },
  };
  (window as unknown as { modelUsage: typeof log }).modelUsage = log;
  watchModelUsage((usage) => {
    entries.push({ ...usage, at: new Date().toISOString() });
    if (entries.length > KEPT) entries.shift();
    const what = usage.ok
      ? `${usage.inputTokens ?? "?"} in (${usage.cachedInputTokens ?? 0} cached), ${usage.outputTokens ?? "?"} out`
      : `failed: ${usage.code}${usage.status ? ` ${usage.status}` : ""}${usage.serviceCode ? ` ${usage.serviceCode}` : ""}`;
    const called = usage.calls?.length ? `, called ${usage.calls.join(", ")}` : "";
    console.debug(`[model] ${usage.conversation}/${usage.agent} round ${usage.round}: ${what}${called}, ${(usage.ms / 1000).toFixed(1)} s`);
  });
  watchRefusals((refusal) => {
    refusals.push({ ...refusal, at: new Date().toISOString() });
    if (refusals.length > KEPT) refusals.shift();
    console.debug(`[refused] ${refusal.conversation ?? "?"}/${refusal.agent ?? "?"} ${refusal.tool}: ${refusal.reason}${refusal.rejected ? ` — sent ${refusal.rejected}` : ""}`);
  });
  watchLongReplies((reply) => {
    longReplies.push({ ...reply, at: new Date().toISOString() });
    if (longReplies.length > KEPT) longReplies.shift();
    console.warn(`[long reply] ${reply.conversation ?? "?"}/${reply.agent ?? "?"} ${reply.tool}: ${reply.characters} characters (over ${LONG_REPLY_CHARACTERS})`);
  });
  watchSurfaceMeasures((measured) => {
    measures.push({ ...measured, at: new Date().toISOString() });
    if (measures.length > KEPT) measures.shift();
    if (measured.flags.length > 0) console.debug(`[measured] surface ${measured.key}: ${measured.flags.join(", ")}`);
  });
  watchReadingQuestions((asked) => {
    questions.push({ ...asked, at: new Date().toISOString() });
    if (questions.length > KEPT) questions.shift();
    // A line each, which outlives the page for a run that watches the console across apps.
    console.debug(`[question] ${JSON.stringify(asked)}`);
  });
  watchSurfaceTrials((tried) => {
    trials.push({ ...tried, at: new Date().toISOString() });
    if (trials.length > KEPT) trials.shift();
    for (const each of tried.tried.filter((one) => one.problem)) console.debug(`[tried] surface ${tried.key} ${each.input} ${each.data ?? ""}: ${each.outcome}${each.reason ? ` (${each.reason})` : ""}`);
  });
}
