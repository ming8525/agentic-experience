/**
 * The app's answer agent: plays one turn of a conversation about a map. The
 * model calls map tools, then answers in a sentence, a surface, or both, on the
 * harness it shares with the widget-authoring agent (`surface-turn.ts`).
 *
 * Where an accepted surface is shown is the Host's: the model may ask for a
 * workspace panel (`place`), and gets one only while the page has a workspace
 * and the surface binds a result — words and choices stay in the chat. The
 * app's widgets are offered by key: one the model opens is made again from its
 * source as the app opens it (`source.ts`), with no ui written, and goes under
 * its own key.
 */

import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { replyScope, type KeptCondition, type MapResult } from "@agentic-workspace/map/results.js";
import {
  MAX_PANEL_TITLE, REFRESH_ON, checkPanelKey, checkPanelTitle, checkRefreshOn, type RefreshOn, type Widget,
} from "@agentic-workspace/definition/app-definition.js";
import { refreshProblem } from "./answer-checks.js";
import { buildMapSystemPrompt, buildMapTurnMessage, type MapTurnContext } from "./map-prompt.js";
import { boundResults, surfaceTargets } from "./result-bindings.js";
import { openSource } from "./source.js";
import { createSurfaceAgent, type SurfaceAgentOptions } from "./surface-turn.js";
import { TurnError } from "./turn-error.js";

export { TurnError };

export type MapAgentOptions = SurfaceAgentOptions;

export interface MapTurnOutcome {
  readonly text: string;
  /** The surface to draw — a `createSurface` with its components — or empty when the turn answered in words. */
  readonly surface: readonly AgentToRendererMessage[];
  /** The surface in Express, as the model sent it, before the Host added to it. */
  readonly ui?: string;
  /** What the surface's data model holds: this turn's results, in order, then any earlier one it binds. */
  readonly results: readonly MapResult[];
  /** What this answer presents, or the successful operations behind a text answer. Never the incidental map focus. */
  readonly targets: readonly string[];
  readonly called: readonly string[];
  /** Conditions of earlier questions that what this answer presents keeps (`MapResult.kept`). */
  readonly kept: readonly KeptCondition[];
  /** The workspace panel the surface goes to, when the model asked for one and the Host gave it. */
  readonly place?: Placement;
  /** The app's widget the surface is, opened by its key with no ui written. */
  readonly opened?: string;
}

/** A workspace panel, as the model names it. */
export interface Placement {
  readonly key: string;
  readonly title: string;
  /** Ask its results again when their layer's filter changes, or the view. */
  readonly refreshOn?: readonly RefreshOn[];
}

const PLACE_PARAMETER = {
  type: "object",
  description: "Show the surface in a workspace panel beside the map instead of the chat. A key already in the workspace is replaced.",
  properties: {
    key: { type: "string", description: "What the panel is for, as a short lowercase slug: letters, digits and hyphens." },
    title: { type: "string", description: `The panel's title, in the user's language; at most ${MAX_PANEL_TITLE} characters.` },
    refreshOn: {
      type: "array",
      items: { type: "string", enum: [...REFRESH_ON] },
      description: "filter: the panel asks its results again whenever their layer's filter changes, by you or the user,"
        + " so it shows what the map draws — only for results queried inside the layer's filter (no base, no ignoreFilter)."
        + " view: again whenever the view comes to rest somewhere new — only for results queried with spatial view."
        + " The chat's answer keeps what it showed.",
    },
  },
  required: ["key", "title"],
  additionalProperties: false,
};

/** For a conversation's `send_ui`, when the app has widgets: one to open instead of writing ui. */
const openParameter = (widgets: readonly Widget[]) => ({
  type: "string",
  enum: widgets.map((widget) => widget.key),
  description: "One of the app's widgets, by key, to show as its author made it instead of writing ui: it is made again from the"
    + " map's data and goes where the app puts its widgets, so place is not needed.",
});

/** The app's widget a call opens, if it names one; throws what to fix when it names none of them, or writes ui too. */
function openedOf(args: unknown, widgets: readonly Widget[]): Widget | undefined {
  const { widget: key, ui } = (args as { widget?: unknown; ui?: unknown } | null) ?? {};
  if (key === undefined || key === null) return undefined;
  const widget = widgets.find((each) => each.key === key);
  if (!widget) {
    throw new Error(`widget ${JSON.stringify(key)} is not one of the app's widgets: ${widgets.map((each) => `"${each.key}"`).join(", ") || "it has none"}`);
  }
  if (ui !== undefined) {
    throw new Error("give either ui, to draw a surface, or widget, to show one of the app's widgets as its author made it, not both."
      + " To show a widget differently, draw it and place it on the widget's key.");
  }
  return widget;
}

/** The placement a call asks for; throws what to fix when it is malformed. */
function placementOf(args: unknown): Placement | undefined {
  const place = (args as { place?: unknown } | null)?.place;
  if (place === undefined || place === null) return undefined;
  const { key, title, refreshOn } = place as { key?: unknown; title?: unknown; refreshOn?: unknown };
  const on = checkRefreshOn(refreshOn, "place.refreshOn");
  return { key: checkPanelKey(key, "place"), title: checkPanelTitle(title, "place"), ...(on ? { refreshOn: on } : {}) };
}

export interface MapAgent {
  readonly systemPrompt: string;
  generate(turn: MapTurnContext, signal?: AbortSignal): Promise<MapTurnOutcome>;
}

/** What an accepted call made, beyond its surface. */
interface Answered {
  readonly place?: Placement;
  /** The key of the app's widget it opened. */
  readonly opened?: string;
}

/** The Express a call gives, as a string or under `ui`. */
const uiOf = (args: unknown): unknown => typeof args === "string" ? args : (args as { ui?: unknown } | null)?.ui;

export function createMapAgent(options: MapAgentOptions): MapAgent {
  const { session } = options;
  const agent = createSurfaceAgent(options, "a map agent");
  const { sendUi } = agent;
  const base = sendUi.parameters as { properties: Record<string, unknown>; required?: string[] };
  // The app's widgets open by key, with no ui.
  const parametersFor = (widgets: readonly Widget[]) => widgets.length > 0
    ? { ...base, properties: { ...base.properties, place: PLACE_PARAMETER, widget: openParameter(widgets) }, required: [] }
    : { ...base, properties: { ...base.properties, place: PLACE_PARAMETER } };
  const systemPrompt = buildMapSystemPrompt({
    intent: options.intent, ...(options.guidance ? { guidance: options.guidance } : {}), sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: options.catalog.examples,
  });

  return {
    systemPrompt,
    async generate(turn, signal) {
      const widgets = turn.widgets?.have ?? [];
      // Words and choices stay in the chat, and so does everything while the page has no workspace.
      const placed = (place: Placement | undefined, messages: readonly AgentToRendererMessage[]) =>
        place && turn.workspace !== undefined && boundResults(messages).length > 0 ? { place } : {};

      /** An answer: the surface the call writes, and the panel it asks for. */
      function answered(args: unknown) {
        const place = placementOf(args);
        const messages = sendUi.parse(args, turn.surfaceId);
        // A panel asked again on a change shows nothing that the change would not change.
        const unrefreshable = refreshProblem(place?.refreshOn, messages, session.results);
        if (unrefreshable) throw new Error(unrefreshable);
        const ui = uiOf(args);
        return { messages, ...(typeof ui === "string" ? { ui } : {}), ...placed(place, messages) };
      }

      /** One of the app's widgets, by key: made again from its source as the app opens it, under its own key, wherever the model asked for it. */
      async function reopened(widget: Widget) {
        const made = await openSource(widget, { session, sendUi, surfaceId: turn.surfaceId }).catch((error: unknown) => {
          throw new Error(`the widget "${widget.key}" could not be made: ${error instanceof Error ? error.message : String(error)}`);
        });
        const place = { key: widget.key, title: widget.title, ...(widget.follows ? { refreshOn: widget.follows } : {}) };
        return { messages: made.messages, ui: made.ui, opened: widget.key, ...placed(place, made.messages) };
      }

      const played = await agent.play<Answered>({
        message: buildMapTurnMessage(turn),
        parameters: parametersFor(widgets),
        scope: turn.reply && replyScope(session.results, turn.reply.targets),
        accept: async (args) => {
          const opened = typeof args === "string" ? undefined : openedOf(args, widgets);
          return opened ? await reopened(opened) : answered(args);
        },
        acceptedReply: () => "Surface accepted and shown.",
      }, systemPrompt, signal);

      const { made } = played;
      const bound = made ? boundResults(made.messages) : [];
      const displayed = made ? surfaceTargets(made.messages, session.results) : [];
      const earlier = bound.filter((id) => !played.results.some((result) => result.id === id))
        .map((id) => session.results.get(id)).filter((result): result is MapResult => result !== undefined);
      return {
        text: played.text,
        surface: made?.messages ?? [],
        ...(made?.ui ? { ui: made.ui } : {}),
        results: [...played.results, ...earlier],
        targets: displayed.length ? displayed : played.targets,
        called: played.called,
        // What a surface presents is what it binds, and the map it filtered; a sentence rests on every query of the turn.
        kept: [...played.results.filter((result) => !made || bound.includes(result.id)).flatMap((result) => result.kept ?? []), ...played.kept]
          .filter((entry, index, all) => all.findIndex((other) => other.from === entry.from && other.where === entry.where) === index),
        ...(made?.place ? { place: made.place } : {}),
        ...(made?.opened ? { opened: made.opened } : {}),
      };
    },
  };
}
