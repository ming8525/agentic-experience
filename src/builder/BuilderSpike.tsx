/**
 * The builder, and the app it just produced, on one page.
 *
 * This is the first place both halves of the thesis are visible at once:
 *
 *   builder  → conversation → a scoped service contract  =  an app
 *   end-user → conversation with that app → generated UI
 *
 * Which is why "Run this app" matters more than anything else on the page. A
 * builder that only prints JSON proves that a model can fill in a schema. A
 * builder whose output is immediately mounted in the same runner the two
 * hand-written example apps use proves the claim being made — that a scope *is*
 * an app, with no build step, no code generation and nothing written by hand in
 * between.
 *
 * The app it produces has no hand-written turns, so a failed generation is
 * shown as an error rather than quietly replaced. That is deliberate: the
 * fallback in the two example apps exists because a reference turn exists, and
 * borrowing one here would hide the only thing this page is for.
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { AppRunnerView, EntryCalls, useAppRunner } from "../AppRunner.js";
import type { ConnectionSettings } from "../agent/dialogue-safety.js";
import { ALL_CAPABILITIES, createHostForScope } from "../providers.js";
import type { AppScope } from "../scope/contract.js";
import { ALL_SKILLS } from "../skills/sources.js";
import { createScopeBuilderAgent, type BuilderMessage, type ScopeBuilderAgent } from "./scope-agent.js";
import { scopeToJson } from "./scope-tool.js";

export interface BuilderSpikeProps {
  readonly readConnection: () => ConnectionSettings | null;
  readonly connectionReady: boolean;
}

/** The produced app, running in the same runner the example apps use. */
function GeneratedApp({ scope, readConnection, connectionReady }: {
  readonly scope: AppScope;
  readonly readConnection: () => ConnectionSettings | null;
  readonly connectionReady: boolean;
}) {
  const runner = useAppRunner({
    scope,
    surfaceId: `built-${scope.id}`,
    // No fallback turns: nothing hand-written exists for an app that did not
    // exist a minute ago.
    createApp: useCallback(() => createHostForScope(scope), [scope]),
    readConnection,
    connectionReady,
  });

  // Opens the surface. Unlike the example apps there is no first capability to
  // run — which one starts the conversation is not something a scope says — so
  // the first turn waits for an entry call.
  useEffect(() => {
    runner.restart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <AppRunnerView
      runner={runner}
      title={`Running "${scope.id}"`}
      onRestart={runner.restart}
      surfaceTestId="built-surface"
      logTestId="built-log"
      controls={<EntryCalls runner={runner} />}
    />
  );
}

export function BuilderSpike({ readConnection, connectionReady }: BuilderSpikeProps) {
  const [history, setHistory] = useState<readonly BuilderMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [scope, setScope] = useState<AppScope>();
  const [rejections, setRejections] = useState<readonly string[]>([]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);

  const agentRef = useMemo(() => ({ current: undefined as ScopeBuilderAgent | undefined }), []);
  const agentFor = useCallback((connection: ConnectionSettings) => {
    // The builder can see every provider, so it is offered every provider's
    // own guidance — as a name and a description it may choose to read.
    agentRef.current ??= createScopeBuilderAgent({
      registry: ALL_CAPABILITIES,
      connection,
      skills: ALL_SKILLS,
    });
    return agentRef.current;
  }, [agentRef]);

  /**
   * One turn. `force` is the user deciding to stop being interviewed — it makes
   * the submission happen, and cannot make a bad app acceptable.
   */
  const converse = useCallback(async (text: string, force = false) => {
    const connection = readConnection();
    if (!connection) {
      setError("The builder is a conversation, so it needs a model. Sign in below first.");
      return;
    }
    const next: readonly BuilderMessage[] = text
      ? [...history, { role: "user" as const, text }]
      : history;
    setHistory(next);
    setDraft("");
    setError(undefined);
    setBusy(true);
    try {
      const turn = await agentFor(connection).converse(next, { force });
      setHistory([...next, { role: "assistant", text: turn.text }]);
      setRejections(turn.rejections);
      if (turn.scope) {
        setScope(turn.scope);
        // A replacement app is a different app; whatever was running is not it.
        setRunning(false);
      }
    } catch (failure) {
      setError(`The builder turn failed: ${(failure as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [agentFor, history, readConnection]);

  return (
    <>
      <section className="spike">
        <header className="spike-head">
          <h2>Builder</h2>
          <div className="spike-controls">
            <button
              type="button"
              onClick={() => void converse("", true)}
              disabled={busy || !connectionReady || history.length === 0}
            >
              Build it now
            </button>
            <button
              type="button"
              onClick={() => { setHistory([]); setScope(undefined); setRejections([]); setRunning(false); }}
              disabled={busy}
            >
              Start over
            </button>
          </div>
        </header>
        <div className="spike-body spike-body-builder">
          <div className="builder-chat">
            <ol className="builder-transcript" data-testid="builder-transcript">
              {history.length === 0 && (
                <li className="builder-hint">
                  Say what the app is for — “an app that finds cafes nearby and lets me save a walk”. The
                  builder may ask before it builds, and it can only choose from the
                  {" "}{ALL_CAPABILITIES.names.length} capabilities this build provides.
                </li>
              )}
              {history.map((entry, index) => (
                <li key={index} className={`builder-${entry.role}`}>{entry.text}</li>
              ))}
              {busy && <li className="builder-assistant builder-pending">…</li>}
            </ol>
            <form
              className="builder-compose"
              onSubmit={(event) => {
                event.preventDefault();
                if (draft.trim()) void converse(draft.trim());
              }}
            >
              <input
                type="text"
                aria-label="Message the builder"
                placeholder={connectionReady ? "What is the app for?" : "Sign in below to use the builder"}
                value={draft}
                disabled={busy || !connectionReady}
                onChange={(event) => setDraft(event.target.value)}
              />
              <button type="submit" disabled={busy || !connectionReady || !draft.trim()}>Send</button>
            </form>
            {error && <p className="builder-error" data-testid="builder-error">{error}</p>}
            {rejections.length > 0 && (
              <ol className="builder-rejections" data-testid="builder-rejections">
                {rejections.map((rejection, index) => (
                  <li key={index}>Refused: {rejection}</li>
                ))}
              </ol>
            )}
          </div>
          <div className="builder-scope">
            <h3>The app</h3>
            {scope
              ? (
                <>
                  <pre data-testid="builder-scope">{scopeToJson(scope)}</pre>
                  <button type="button" onClick={() => setRunning(true)} disabled={running}>
                    {running ? "Running below" : "Run this app"}
                  </button>
                </>
              )
              : <p>No app yet. The scope appears here the moment one is accepted — it is the whole app.</p>}
          </div>
        </div>
      </section>
      {/* Keyed by the scope, so a replacement app is a fresh runner with no
          provider state and no surface carried over from the last one. */}
      {running && scope && (
        <GeneratedApp
          key={`${scope.id}:${scope.methods.length}`}
          scope={scope}
          readConnection={readConnection}
          connectionReady={connectionReady}
        />
      )}
    </>
  );
}
