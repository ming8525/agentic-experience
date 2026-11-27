/**
 * The app's widgets in one conversation (`app-agent/widgets.ts`), with no model.
 *
 * The widgets its layout names are made again from their queries as the
 * conversation starts, set out together as the layout says, and then the
 * conversation's like any other panel. Any of its widgets opens again the same
 * way when the user asks for it (`open`). An answer set out on a widget's key
 * is what that widget shows for the rest of the conversation, the Widgets menu
 * included, until the widget itself is opened there again. Written again
 * before anyone asks — the builder's preview, as the author drafts — the
 * widgets are revised in place (`revise`): what is open and unchanged stays,
 * and only the rest is made.
 */

import type { SendUi } from "@agentic-workspace/a2ui/express.js";
import type { ChatEntry, Transcript } from "@agentic-workspace/chat/transcript.js";
import type { LayoutNode, Widget } from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys } from "@agentic-workspace/definition/layout.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { withResults } from "@agentic-workspace/app-agent/result-bindings.js";
import { openWidget } from "@agentic-workspace/app-agent/widgets.js";
import type { Workspace } from "../ui/workspace.js";
import type { Answer, AnswerPanels, TurnSurface } from "./answer-panels.js";

export interface AppWidgets {
  readonly widgets: readonly Widget[];
  readonly layout?: LayoutNode;
  /** What their surfaces are compiled and checked by, as a turn's are. */
  readonly sendUi: SendUi;
}

interface Failed {
  readonly key: string;
  readonly title: string;
  readonly reason: string;
}

export interface ConversationWidgets {
  /** Settles once the widgets the conversation opened with, and any revision since, are set out. */
  ready(): Promise<void>;
  /** The app's widgets as they are now. */
  list(): readonly Widget[];
  widgetOf(key: string): Widget | undefined;
  /** What a turn is told of the widgets, by key: one that did not open, one that shows an answer drawn on its key. */
  notes(): Record<string, string>;
  /** Sets an answer out under its key; one on a widget's key is what that widget shows from now on. */
  setOut(surfaceId: string): void;
  /** Opens a widget again, as the Host places a panel; not while a turn runs. */
  open(key: string): Promise<void>;
  revise(next: { readonly widgets: readonly Widget[]; readonly layout?: LayoutNode }): Promise<boolean>;
}

export function createConversationWidgets<S extends TurnSurface>(options: {
  readonly session: MapSession;
  readonly workspace: Workspace<S> | undefined;
  canPlace(): boolean;
  readonly answers: Map<string, Answer>;
  readonly panels: AnswerPanels<S>;
  readonly transcript: Pick<Transcript<S>, "append" | "getState" | "setBusy">;
  createSurface(): S;
  readonly widgets?: AppWidgets;
}): ConversationWidgets {
  const { session, workspace, canPlace, answers, panels, transcript } = options;
  let widgets = options.widgets;
  const widgetOf = (key: string) => widgets?.widgets.find((widget) => widget.key === key);
  /** Widgets of the layout that did not open, as each turn is told. */
  let failed: readonly Failed[] = [];
  /**
   * The answer an app's widget shows in this conversation instead of its own, by key: the last drawn by a turn and set out
   * on that key, until the widget itself is opened there again. Never kept with the app.
   */
  const variants = new Map<string, string>();
  const note = (entry: ChatEntry<S> & { readonly kind: "note" }) => transcript.append(entry);

  let opened = 0;
  /** Each widget made again as an answer, under the next widget surface, in order; why not, for each that no longer holds. */
  async function makeEach(list: readonly Widget[], sendUi: SendUi): Promise<{ readonly made: string[]; readonly failed: Failed[] }> {
    const made: string[] = [];
    const failed: Failed[] = [];
    for (const widget of list) {
      const surfaceId = `widget-${++opened}`;
      try {
        const widgetMade = await openWidget(widget, session, sendUi, surfaceId);
        const results = widgetMade.shows.flatMap((id) => session.results.get(id) ?? []);
        answers.set(surfaceId, {
          messages: withResults(widgetMade.messages, results), title: widget.title, key: widget.key, shows: widgetMade.shows, ui: widgetMade.ui, widget: widget.key,
          ...(widget.follows ? { refreshOn: widget.follows } : {}),
        });
        made.push(surfaceId);
      } catch (error) {
        failed.push({ key: widget.key, title: widget.title, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    return { made, failed };
  }

  const said = (list: readonly Failed[]) => list.forEach(({ title, reason }) => note({ kind: "note", text: `The widget "${title}" did not open: ${reason}` }));

  async function whileBusy<T>(run: () => Promise<T>): Promise<T> {
    transcript.setBusy(true);
    try {
      return await run();
    } finally {
      transcript.setBusy(false);
    }
  }

  /** Without room for a workspace, a widget is an answer in the chat. */
  function inChat(surfaceId: string): void {
    const view = options.createSurface();
    view.ingest(answers.get(surfaceId)!.messages);
    transcript.append({ kind: "assistant", text: "", surface: { id: surfaceId, view } });
  }

  /** Answers made for a layout, set out together as it says. */
  function setOutAll(made: readonly string[], layout: LayoutNode): void {
    const set = made.flatMap((surfaceId) => panels.panelOf(surfaceId) ?? []);
    workspace!.open(set, layout);
    set.forEach(panels.settle);
  }

  /** The widgets the app opens with, made again before anyone asks and set out together as its layout says. */
  async function openLayout({ widgets: list, layout, sendUi }: AppWidgets): Promise<void> {
    await whileBusy(async () => {
      const outcome = await makeEach(layoutKeys(layout).flatMap((key) => list.find((each) => each.key === key) ?? []), sendUi);
      failed = outcome.failed;
      if (workspace && layout && canPlace()) setOutAll(outcome.made, layout);
      else outcome.made.forEach(inChat);
      said(outcome.failed);
    });
  }

  async function reviseWidgets(next: Parameters<ConversationWidgets["revise"]>[0]): Promise<boolean> {
    const state = transcript.getState();
    if (!widgets || !workspace || !canPlace() || state.busy || state.entries.some((entry) => entry.kind === "user")
      || session.port.layers.some((layer) => session.port.filterOf(layer.id) !== null)) return false;
    const before = widgets.widgets;
    widgets = { sendUi: widgets.sendUi, widgets: next.widgets, ...(next.layout ? { layout: next.layout } : {}) };
    const keys = layoutKeys(next.layout);
    const unchanged = (key: string) => {
      const was = before.find((widget) => widget.key === key), now = widgetOf(key);
      return !!was && !!now && JSON.stringify(was) === JSON.stringify(now);
    };
    const kept = workspace.getState().panels.filter((panel) => keys.includes(panel.key) && unchanged(panel.key)).map((panel) => panel.key);
    // One that did not open, unchanged, would not open now either.
    const stillFailed = failed.filter(({ key }) => keys.includes(key) && unchanged(key));
    const making = keys.flatMap((key) => {
      const widget = widgetOf(key);
      return widget && !kept.includes(key) && !stillFailed.some((each) => each.key === key) ? [widget] : [];
    });
    const sendUi = widgets.sendUi;
    await whileBusy(async () => {
      const outcome = await makeEach(making, sendUi);
      failed = [...stillFailed, ...outcome.failed];
      const remade = new Set(outcome.made.map((surfaceId) => answers.get(surfaceId)!.key));
      workspace.drop(workspace.getState().panels.filter((panel) => !kept.includes(panel.key) && !remade.has(panel.key)).map((panel) => panel.key));
      if (outcome.made.length > 0 && next.layout) setOutAll(outcome.made, next.layout);
      said(outcome.failed);
    });
    return true;
  }

  function setOut(surfaceId: string): void {
    const panel = panels.place(surfaceId);
    if (!panel || !widgetOf(panel.key)) return;
    if (answers.get(surfaceId)!.widget === panel.key) variants.delete(panel.key);
    else variants.set(panel.key, surfaceId);
  }

  /** What a turn waits for: the widgets the conversation opened with, and any revision since. */
  let started = options.widgets && layoutKeys(options.widgets.layout).length > 0 ? openLayout(options.widgets) : Promise.resolve();

  return {
    ready: () => started,
    list: () => widgets?.widgets ?? [],
    widgetOf,
    notes: () => Object.fromEntries([
      // Until it opens after all.
      ...failed.filter(({ key }) => ![...answers.values()].some((answer) => answer.widget === key))
        .map(({ key, reason }) => [key, `it did not open with the app: ${reason}`]),
      ...[...variants].map(([key, from]) => [key, `in this conversation it shows one you drew: ${JSON.stringify(answers.get(from)!.title)}`]),
    ]),
    setOut,
    async open(key) {
      await started;
      const widget = widgetOf(key);
      if (!widget || transcript.getState().busy) return;
      // What this conversation drew on its key is what it shows, until a turn opens the widget itself.
      const variant = variants.get(key);
      if (variant && canPlace()) {
        setOut(variant);
        return;
      }
      await whileBusy(async () => {
        const { made: [surfaceId], failed: [failure] } = await makeEach([widget], widgets!.sendUi);
        if (failure) said([failure]);
        else if (canPlace()) setOut(surfaceId!);
        else inChat(surfaceId!);
      });
    },
    revise(next) {
      // In turn, after the widgets the conversation opened with.
      const revised = started.then(() => reviseWidgets(next));
      started = revised.then(() => undefined);
      return revised;
    },
  };
}
