/**
 * The builder's preview as the author writes the app: widgets written before
 * anyone asks revise the conversation there is (`ChatRunner.revise`), and a
 * changed app is a new conversation, the one before kept above it to read and
 * the map reset under it. An app opened by itself never changes, and none of
 * this runs.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { ChatEntry } from "@agentic-workspace/chat/transcript.js";
import type { LayoutNode, Widget } from "@agentic-workspace/definition/app-definition.js";
import type { OpenedMap } from "@agentic-workspace/map/arcgis/arcgis-port.js";
import type { ChatRunner, TurnSurface } from "./agent/chat-runner.js";
import type { Workspace } from "./ui/workspace.js";

/**
 * Each write of the widgets after the conversation started, in turn; one it
 * cannot take starts a new one (`restart`). Widgets are by value: `chat.widgets`
 * what the runner was made with, `widgets` what is written now.
 */
export function useWidgetRevisions<S extends TurnSurface>(
  chat: { readonly runner: ChatRunner<S> | null; readonly widgets?: string },
  widgets: string,
  layout: () => LayoutNode | undefined,
  restart: () => void,
): void {
  const revised = useRef<{ runner: ChatRunner<S> | null; widgets: string | undefined }>({ runner: null, widgets: undefined });
  useEffect(() => {
    const { runner } = chat;
    if (!runner) return;
    if (revised.current.runner !== runner) revised.current = { runner, widgets: chat.widgets };
    if (revised.current.widgets === widgets) return;
    revised.current.widgets = widgets;
    const written = layout();
    void runner.revise({ widgets: JSON.parse(widgets) as Widget[], ...(written ? { layout: written } : {}) }).then((taken) => {
      if (!taken && revised.current.runner === runner) {
        revised.current.runner = null;
        restart();
      }
    });
  }, [chat, widgets]);
}

/**
 * A changed app is a new conversation (the builder's preview, once the app is
 * edited): the one before stays above it to read (`earlier`), and is never
 * carried to the model; what it left on the map goes, so the new one starts as
 * the app opens. A new map opens clean.
 */
export function usePreviewReset<S extends TurnSurface>(opened: OpenedMap, workspace: Workspace<S>, runner: ChatRunner<S> | null) {
  const [earlier, setEarlier] = useState<readonly (readonly ChatEntry<S>[])[]>([]);
  const shown = useRef<{ readonly opened: OpenedMap; readonly runner: ChatRunner<S> | null } | null>(null);
  const resetting = useRef<Promise<void> | null>(null);
  const [resetState, setResetState] = useState<"ready" | "waiting" | "failed">("ready");
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = { opened, runner };
    if (!before || before.runner === runner) return;
    // Panels belong to the conversation that set them out; their buttons would answer to one that is gone.
    workspace.clear();
    const entries = before.runner?.getState().entries ?? [];
    if (!runner) setEarlier([]); // Undoing the first draft ends the preview entirely.
    else if (entries.some((entry) => entry.kind === "user")) setEarlier((list) => [...list, entries]);
    if (before.opened !== opened) { setResetState("ready"); return; }
    if (!before.runner && !resetting.current) return; // The first draft keeps the map the author was browsing.
    // A previous turn can still be applying a filter. Let it finish before resetting the shared map.
    const previous = before.runner;
    const idle = previous?.getState().busy ? new Promise<void>(resolve => {
      const unsubscribe = previous.subscribe(() => {
        if (!previous.getState().busy) { unsubscribe(); resolve(); }
      });
    }) : Promise.resolve();
    let current = true;
    setResetState("waiting");
    resetting.current = Promise.all([resetting.current, idle]).then(async () => {
      if (current) await opened.port.reset();
    }).then(() => { if (current) { resetting.current = null; setResetState("ready"); } }, () => { if (current) setResetState("failed"); });
    return () => { current = false; };
  }, [opened, workspace, runner]);
  return { earlier, resetState };
}
