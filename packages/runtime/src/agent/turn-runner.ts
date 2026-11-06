/**
 * One app's conversation, turn by turn, with no React in it.
 *
 * The rules that make a running app correct are about order, not about
 * rendering: the Host's writes reach the surface before the components that
 * bind to them; a turn that fails still lands the writes that happened; a click
 * runs its capability before the model is asked anything; an app introduces
 * itself once per opening. They used to live inside `useAppRunner`, where the
 * only way to exercise them was a browser and a live model, and the turn tests
 * re-implemented the ordering by hand — so a regression in the hook would have
 * left every test green.
 *
 * So this is an external store: `useAppRunner` subscribes to it and adds what
 * is genuinely React's (the catalog memo, the renderer's runtime, the panels),
 * and `tests/turn-runner.test.ts` drives it against a scripted model and a
 * headless surface. Every verb returns the turn's promise, which the hook
 * discards and a test awaits.
 */

import { A2UI_PROTOCOL_VERSION, type SpecA2UIMessage } from "@agentic-ui-experience/ui-core";

import type { MethodSpec } from "@agentic-workspace/core/capability/contract.js";
import type { InvokeResult } from "@agentic-workspace/core/capability/host.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { AppScope } from "@agentic-workspace/core/scope/contract.js";
import type { ScopedApp } from "@agentic-workspace/web/capability/provider-set.js";
import { SurfaceGenerationError, type SurfaceAgent } from "./surface-agent.js";
import type { DialogueMessage } from "./surface-prompt.js";
import { describeWorkspace, readWorkspace, workspacePathsOf } from "./workspace.js";

export interface LogEntry {
  readonly kind: "host" | "user" | "error" | "agent";
  readonly text: string;
}

export interface RunOptions {
  /** Defaults to `user-action`: `run` is the path a click and a pin take. */
  readonly origin?: "agent" | "user-action";
  readonly nonce?: string;
  /** What the user did, for the generating model. Defaults to the description. */
  readonly userIntent?: string;
}

/**
 * The renderer's runtime, as far as a turn needs it.
 *
 * Structural, so the React renderer's runtime and a headless one in a test
 * both satisfy it without this file importing either.
 */
export interface TurnSurface {
  ingest(messages: readonly SpecA2UIMessage[]): void;
  reset(): void;
  getState(): { readonly surfaces: readonly { readonly id: string; readonly dataModel: { get(path: string): unknown } }[] };
}

/** What the agent is handed for its capability tools. */
export interface AgentHooks {
  /** Routed to the Host with `origin: "agent"`. */
  invoke(name: string, args: Record<string, unknown>): InvokeResult;
  /** Every accepted call, so its writes are held for this turn's ingestion. */
  onCalled(method: MethodSpec, messages: readonly SpecA2UIMessage[]): void;
}

export interface TurnRunnerOptions {
  readonly scope: AppScope;
  readonly surfaceId: string;
  /** Built fresh on every restart, so no provider state survives one. */
  createApp(): ScopedApp;
  /**
   * Builds the agent, once, the first time a turn has a connection.
   *
   * The runner supplies the hooks so the model's calls reach the same Host a
   * click does; the caller supplies everything else — in the app that is
   * `createSurfaceAgent` over the live transport, in a test a scripted model.
   */
  createAgent(connection: ConnectionSettings, hooks: AgentHooks): SurfaceAgent;
  readConnection(): ConnectionSettings | null;
  readonly surface: TurnSurface;
}

export interface TurnRunnerState {
  readonly log: readonly LogEntry[];
  /**
   * The conversation, as sentences.
   *
   * Tool results are deliberately absent: they are large, they go stale the
   * moment the user edits a draft, and resending them would grow a context
   * without bound. What the model gets instead is this plus a snapshot of the
   * data model — see `workspace.ts`.
   */
  readonly dialogue: readonly DialogueMessage[];
  readonly busy: boolean;
  /**
   * Whether any components have been drawn into the surface yet.
   *
   * The renderer's own empty state answers a different question — it fires
   * only when there is no *surface*, and the surface is created the moment the
   * app opens — so the empty app needs its own flag to say what is the case.
   */
  readonly drawn: boolean;
  /**
   * Bumped after every turn, including a refused one.
   *
   * A provider panel draws from the provider's own state, which is not React
   * state and cannot be depended on; this is what tells it to read again.
   */
  readonly tick: number;
  /** Bumped by every restart, so whoever opens the app knows to open it again. */
  readonly generation: number;
}

export interface TurnRunner {
  getState(): TurnRunnerState;
  subscribe(listener: () => void): () => void;
  /** The current app. Replaced by `restart`. */
  readonly app: ScopedApp;
  note(entry: LogEntry): void;
  methodNamed(name: string): MethodSpec | undefined;
  /**
   * Says something to the app.
   *
   * The model decides which capabilities answer it, calls them through the
   * Host, and draws the result.
   */
  ask(text: string): Promise<void>;
  /**
   * Runs a capability the user already chose, then plays the turn.
   *
   * A click and a pin take this path: the action name and its context came
   * from something the user touched, so routing them back through the model
   * to be re-decided would be slower and would lose the gating.
   */
  run(name: string, args: Record<string, unknown>, options?: RunOptions): Promise<void>;
  /**
   * The opening turn: the app introducing itself, generated from its scope.
   *
   * At most once per `restart`, and only with a connection — a preview frame's
   * authorization arrives a tick after the page does, and a standalone app has
   * none until the user signs in, so the caller retries when one arrives.
   * Without it a freshly opened app was a blank page with a text box, and
   * nothing obliged the first turn to draw.
   */
  open(): Promise<void>;
  /**
   * Throws away the app and its surface and opens a fresh one.
   *
   * Synchronous, so a caller's first `run` right after it reaches the new app.
   * The opening turn is owed again; `generation` says so.
   */
  restart(): void;
}

/** The data-model paths a set of Host messages wrote. */
function writtenPathsOf(messages: readonly SpecA2UIMessage[]): readonly string[] {
  return messages.flatMap((message) =>
    ("updateDataModel" in message ? [message.updateDataModel.path ?? "/"] : []));
}

export function createTurnRunner(options: TurnRunnerOptions): TurnRunner {
  const { scope, surfaceId, surface } = options;
  let app = options.createApp();
  let agent: SurfaceAgent | undefined;
  let opened = false;
  let state: TurnRunnerState = { log: [], dialogue: [], busy: false, drawn: false, tick: 0, generation: 0 };
  const listeners = new Set<() => void>();

  /**
   * The Host writes this turn produced, awaiting ingestion.
   *
   * A capability the model calls runs *during* the agent loop, so its writes
   * arrive before the components that will bind to them. They are held rather
   * than ingested on arrival for the ordering rule: the Host's data first, then
   * the components, in one transaction, so a surface is never briefly visible
   * as an empty shape.
   */
  let pendingWrites: SpecA2UIMessage[] = [];

  function update(patch: Partial<TurnRunnerState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function note(entry: LogEntry): void {
    update({ log: [...state.log, entry] });
  }

  function say(message: DialogueMessage): void {
    update({ dialogue: [...state.dialogue, message] });
  }

  function methodNamed(name: string): MethodSpec | undefined {
    return app.host.methods.find((method) => method.name === name);
  }

  /** Reads this surface's data model, for the between-turns snapshot. */
  function readDataModel(path: string): unknown {
    const current = surface.getState().surfaces.find((entry) => entry.id === surfaceId);
    try {
      return current?.dataModel.get(path);
    } catch {
      // An unpopulated path is not an error here; it is the common case.
      return undefined;
    }
  }

  function agentFor(connection: ConnectionSettings): SurfaceAgent {
    agent ??= options.createAgent(connection, {
      /**
       * The model's own calls go through the same Host, at the same door, as
       * a click. `origin: "agent"` is the truth about where this one came
       * from, and the gate is what decides what that permits.
       */
      invoke: (name, args) => app.host.invoke(surfaceId, { method: name, args, origin: "agent" }),
      onCalled: (method, messages) => {
        pendingWrites.push(...messages);
        note({ kind: "host", text: `${method.name} ran (the model asked for it)` });
        update({ tick: state.tick + 1 });
      },
    });
    return agent;
  }

  /**
   * One turn, whether it started as a sentence, a click or the app opening.
   *
   * `ran` is the click case: the button already names the method and the
   * arguments and it is a user action, so the app ran it before asking the
   * model anything.
   */
  async function playTurn(
    userIntent: string,
    turn: {
      readonly ran?: { readonly method: MethodSpec; readonly messages: readonly SpecA2UIMessage[] };
      /** The app opening. Nothing is recorded as said, because nobody said it. */
      readonly opening?: boolean;
    } = {},
  ): Promise<void> {
    const { ran, opening } = turn;
    ensureSurface();
    const connection = options.readConnection();
    if (!connection) {
      // The click's writes happened; a screen that denies them is worse.
      if (ran) surface.ingest(ran.messages);
      note({ kind: "error", text: "There is no model connection, and this app has no interface except the one a model writes." });
      return;
    }
    const snapshot = readWorkspace({ get: readDataModel }, workspacePathsOf(app.host.methods));
    const history = state.dialogue;
    pendingWrites = [...(ran?.messages ?? [])];
    if (!opening) say({ role: "user", text: userIntent });
    update({ busy: true });
    try {
      const outcome = await agentFor(connection).generate({
        userIntent,
        history,
        workspace: describeWorkspace(snapshot),
        ...(ran ? { ran: { method: ran.method, written: writtenPathsOf(ran.messages) } } : {}),
        ...(opening ? { opening: true } : {}),
        surfaceId,
      });
      const components = outcome.messages.filter((message) => !("createSurface" in message));
      // One transaction: every Host write this turn made, then the surface.
      surface.ingest([...pendingWrites, ...components]);
      if (components.length > 0) update({ drawn: true });
      if (outcome.text) say({ role: "assistant", text: outcome.text });
      // Three outcomes, and they are the first thing to look at when a turn
      // does not do what was expected, so each is said in its own words
      // rather than one of them standing in for the others.
      note({
        kind: "agent",
        text: outcome.called.length > 0
          ? `Ran ${outcome.called.join(" → ")}, then drew ${components.length} message(s).`
          : components.length > 0
            ? `Drew ${components.length} message(s) without running anything.`
            : "Answered in words; nothing ran and nothing was redrawn.",
      });
    } catch (error) {
      const detail = error instanceof SurfaceGenerationError && error.detail ? ` (${error.detail})` : "";
      // There is nothing to fall back to and there should not be. Every app
      // here came out of a builder conversation, so a hidden hand-written turn
      // would be the one thing that could make a broken generation look like
      // a working app. The Host's writes are still ingested: they happened,
      // and a screen that denies them is worse.
      surface.ingest(pendingWrites);
      note({ kind: "error", text: `The turn failed: ${(error as Error).message}${detail}` });
    } finally {
      pendingWrites = [];
      update({ busy: false, tick: state.tick + 1 });
    }
  }

  /**
   * The surface, created on first use rather than with the runner.
   *
   * The hook creates a runner during a render, and the renderer's runtime is
   * another component's store, so creating one must write nothing to it. Nor
   * may the caller be asked to `restart` first: whoever opens the app also has
   * to, and two effects racing on mount played the opening turn twice.
   */
  let surfaceOpen = false;
  function openSurface(): void {
    surface.reset();
    surface.ingest([{ version: A2UI_PROTOCOL_VERSION, createSurface: { surfaceId, catalogId: scope.catalogId } }]);
    surfaceOpen = true;
  }
  function ensureSurface(): void {
    if (!surfaceOpen) openSurface();
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get app() {
      return app;
    },
    note,
    methodNamed,
    ask: (text) => playTurn(text),
    async run(name, args, runOptions = {}) {
      const method = methodNamed(name);
      if (!method) {
        note({ kind: "error", text: `${name} was triggered, but this app has no such capability.` });
        return;
      }
      const result = app.host.invoke(surfaceId, {
        method: name,
        args,
        origin: runOptions.origin ?? "user-action",
        ...(runOptions.nonce ? { nonce: runOptions.nonce } : {}),
      });
      if (!result.ok) {
        note({ kind: "error", text: `The Host refused ${method.name}: ${result.code} — ${result.message}` });
        update({ tick: state.tick + 1 });
        return;
      }
      await playTurn(runOptions.userIntent ?? method.description, { ran: { method, messages: result.messages } });
    },
    async open() {
      if (opened || !options.readConnection()) return;
      opened = true;
      await playTurn("the app opening", { opening: true });
    },
    restart() {
      app = options.createApp();
      pendingWrites = [];
      opened = false;
      openSurface();
      update({ log: [], dialogue: [], drawn: false, tick: state.tick + 1, generation: state.generation + 1 });
    },
  };
}
