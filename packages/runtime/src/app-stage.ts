/**
 * What a map app's page runs on its map, one stage at a time: the app's
 * conversation, or in the builder the map browsed, the Design view, or a
 * preview. Each stage has a workspace of its own and starts once the one before
 * is let go and idle: let go at once, a turn it was running is abandoned and
 * what that turn would still do to the map is dropped, so nothing it left can
 * answer into the next.
 *
 * A stage that runs the app (`fresh`) starts on the map as it opened, and so
 * does whatever comes after one (`MapPort.reset`): a preview never starts where
 * the author left the map, and leaves nothing on it. The first stage on a map
 * keeps it as it is; a new map starts clean.
 */

import { useEffect, useMemo, useRef, useState } from "react";

import type { OpenedMap } from "@agentic-workspace/map/arcgis/arcgis-port.js";
import { createWorkspace, type Workspace } from "./ui/workspace.js";

export interface StageRun {
  /** Lets go of the map at once: what it is running stops, and nothing it would still do reaches the map. */
  dispose(): void;
  /** Settles once nothing it started still changes the map; asked once it is let go. */
  idle(): Promise<void>;
}

export interface Stage<S, R> {
  readonly workspace: Workspace<S>;
  readonly state: "waiting" | "ready" | "failed";
  /** What the stage runs, once it is ready; none for the map browsed. */
  readonly run?: R;
  readonly error?: string;
}

/** Settles once `busy` says false. */
export function untilIdle(busy: () => boolean, subscribe: (listener: () => void) => () => void): Promise<void> {
  return new Promise((resolve) => {
    if (!busy()) { resolve(); return; }
    const stop = subscribe(() => {
      if (!busy()) { stop(); resolve(); }
    });
  });
}

/**
 * The stage `name` on `opened`, started by `start` with its workspace once the one before is let go. A new name is a
 * new stage.
 */
export function useStage<S extends { dispose(): void }, R extends StageRun>(
  opened: OpenedMap | null, name: string, fresh: boolean, start: (workspace: Workspace<S>) => R | null,
): Stage<S, R> {
  const none = useMemo(() => ({ workspace: createWorkspace<S>(), state: "waiting" as const }), []);
  const [stage, setStage] = useState<Stage<S, R> & { readonly opened?: OpenedMap; readonly name?: string }>(none);
  const begin = useRef(start);
  begin.current = start;
  /** The map's stages so far: the last one's run, once started; whether the map may hold what a run left. */
  const map = useRef<{ readonly opened: OpenedMap; chain: Promise<R | null>; started: boolean; dirty: boolean; shown?: Workspace<S> } | null>(null);

  useEffect(() => {
    if (!opened) return;
    if (map.current?.opened !== opened) {
      const left = map.current;
      void left?.chain.then((run) => { run?.dispose(); left.shown?.clear(); });
      map.current = { opened, chain: Promise.resolve(null), started: false, dirty: false };
    }
    const record = map.current;
    const workspace = createWorkspace<S>();
    let current = true;
    setStage({ opened, name, workspace, state: "waiting" });
    record.chain = record.chain.then(async (previous) => {
      if (previous) {
        previous.dispose();
        await previous.idle();
      }
      // Its panels' surfaces go with it; the page shows this stage's workspace by now.
      record.shown?.clear();
      record.shown = workspace;
      if (!current) return null;
      if (record.started && (record.dirty || fresh)) await opened.port.reset();
      record.started = true;
      record.dirty = fresh;
      if (!current) return null;
      const run = begin.current(workspace);
      setStage({ opened, name, workspace, state: "ready", ...(run ? { run } : {}) });
      return run;
    }).catch((error: unknown) => {
      if (current) setStage({ opened, name, workspace, state: "failed", error: error instanceof Error ? error.message : String(error) });
      return null;
    });
    return () => { current = false; };
  }, [opened, name]);

  useEffect(() => () => {
    const left = map.current;
    void left?.chain.then((run) => { run?.dispose(); left.shown?.clear(); });
  }, []);

  // Until the stage asked for is the one shown, nothing of another is.
  return stage.opened === opened && stage.name === name ? stage : none;
}
