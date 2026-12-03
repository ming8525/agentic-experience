/**
 * The app's answer agent: plays one turn of a conversation about a map. The
 * model calls map tools, then answers in a sentence, a surface, or both, on the
 * harness it shares with the widget-authoring agent (`surface-turn.ts`).
 *
 * Where an accepted surface is shown is the Host's: the model may ask for a
 * workspace panel (`place`), and gets one only while the page has a workspace
 * and the surface binds a result — words and choices stay in the chat. It may
 * say where the panel goes (`place.at`) and move open ones (`arrangePanels`),
 * each checked against the arrangement as the Host keeps it (`TurnLayout`);
 * the next turn is told the arrangement that follows. The
 * app's widgets are offered by key: one the model opens is made again from its
 * source as the app opens it (`source.ts`), with no ui written, and goes under
 * its own key.
 *
 * A panel the workspace shows may be changed rather than drawn again
 * (`send_ui`'s `change`): new arguments for some of the queries behind it, new
 * Express keeping them, or both, written in the handles the turn sees for its
 * results. The kernel derives the new source from the panel's (`deriveSource`),
 * asking each changed query as the model's own call; the outcome is a new
 * answer, set out on the panel's key, and the panel's earlier answer is left as
 * it was.
 */

import type { AgentToRendererMessage, SendUi } from "@agentic-workspace/a2ui/express.js";
import { replyScope, type KeptCondition, type MapResult } from "@agentic-workspace/map/results.js";
import {
  EDGE_SIDES, MAP_CORNERS, MAX_PANEL_TITLE, REFRESH_ON, checkPanelKey, checkPanelTitle, checkRefreshOn, type RefreshOn, type Widget,
} from "@agentic-workspace/definition/app-definition.js";
import { checkPanelAt, checkSides, describeLayout, LEAST_MAP, LEAST_PANEL, layoutKeys, MAX_SHARE, MIN_SHARE, NEW_PANE, withPlaced, type PanelAt } from "@agentic-workspace/definition/layout.js";
import { ANY_ARGUMENTS, ContractTool } from "@agentic-workspace/core/model/tool-loop.js";
import { refreshProblem } from "./answer-checks.js";
import { buildMapSystemPrompt, buildMapTurnMessage, type MapTurnContext, type PanelSource, type TurnLayout } from "./map-prompt.js";
import { boundResults, surfaceTargets } from "./result-bindings.js";
import { deriveSource, openSource } from "./surface-kernel.js";
import { createSurfaceAgent, type Ask, type SurfaceAgentOptions } from "./surface-turn.js";
import { TurnError } from "@agentic-workspace/core/model/turn-error.js";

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
  /** The panel whose source the surface is a change of, by key, and whether the change kept its Express; `place` is that panel's. */
  readonly changed?: { readonly key: string; readonly keptUi: boolean };
}

/** A workspace panel, as the model names it. */
export interface Placement {
  readonly key: string;
  readonly title: string;
  /** Ask its results again when their layer's filter changes, or the view. */
  readonly refreshOn?: readonly RefreshOn[];
  /** Where it goes; where the Host puts a panel when absent. */
  readonly at?: PanelAt;
}

/** Where a panel goes, as `place.at` and `arrangePanels` take it. */
const AT_PARAMETER = {
  type: "object",
  description: "Where the panel goes: {side, of, share?, pane?} splits the map or an open panel (of: \"map\" or its key) and puts the panel"
    + ` on that side of it, taking share percent of it (${MIN_SHARE}–${MAX_SHARE}), in a new dock with pane: true; {tabWith} adds it`
    + " as a tab beside an open panel, in its dock when it is in one; {edge} puts it in the sidebar on that side of the app, full"
    + " height, made if there is none, and shows it there, the sidebar collapsed to its rail with collapsed: true, expanded with false,"
    + ` else as it is; {controller} puts it in the launcher at that place on the map. With pane: ${NEW_PANE}`
    + " place puts one panel, so it starts a dock only with tabWith; arrangePanels moves several in one call. A dock and a sidebar"
    + " never share a side of the map.",
  properties: {
    side: { type: "string", enum: ["left", "right", "top", "bottom"] },
    of: { type: "string", description: "\"map\", or the key of an open panel." },
    share: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE },
    pane: { type: "boolean", enum: [true], description: "With side and of: start a dock there, which the others given the same at in this call join; with tabWith: make that panel's group a dock." },
    tabWith: { type: "string", description: "The key of an open panel, never \"map\": a tab beside it, in its dock when it is in one. To sit beside the map, give {side, of: \"map\"}." },
    edge: { type: "string", enum: [...EDGE_SIDES], description: "A side of the app: in the sidebar there, made if there is none." },
    collapsed: { type: "boolean", description: "With edge: collapse the sidebar to its icon rail (true) or expand it (false); an open panel given its own edge again stays there." },
    controller: { type: "string", enum: [...MAP_CORNERS], description: "A place on the map: in the launcher there, made if there is none." },
  },
  additionalProperties: false,
};

const PLACE_PARAMETER = {
  type: "object",
  description: "Show the surface in a workspace panel instead of the chat: key and title, and at to choose where. A key already in the"
    + " workspace is replaced where it is, or moved with at. With widget, give only at.",
  properties: {
    at: AT_PARAMETER,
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
  additionalProperties: false,
};

/** `arrangePanels`: open panels moved or resized, as the model asks. */
const ARRANGE_PARAMETERS = {
  type: "object",
  properties: {
    moves: {
      type: "array",
      minItems: 1,
      description: "In order: {panel, at} moves an open panel; {panel, width} gives its part that percent of the nearest row holding it"
        + " beside something else, {panel, height} that percent of the nearest column.",
      items: {
        type: "object",
        properties: {
          panel: { type: "string", description: "The key of an open panel." },
          at: AT_PARAMETER,
          width: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE },
          height: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE },
        },
        required: ["panel"],
        additionalProperties: false,
      },
    },
  },
  required: ["moves"],
  additionalProperties: false,
};

/** For a conversation's `send_ui`, when the app has widgets: one to open instead of writing ui. */
const openParameter = (widgets: readonly Widget[]) => ({
  type: "string",
  enum: widgets.map((widget) => widget.key),
  description: "One of the app's widgets, by key, to show as its author made it instead of writing ui: it is made again from the"
    + " map's data and goes under its own key; place {at} chooses where.",
});

/**
 * For a conversation's `send_ui` while the page has a workspace: a panel to change instead of drawing anew. The same
 * whichever panels are open, so opening or closing one leaves the cached tools as they were; the turn message lists the
 * panels, and a key that is none of them is refused.
 */
const CHANGE_PARAMETER = {
  type: "object",
  description: "Change a workspace panel instead of drawing it anew: new arguments for some of the queries behind it, new ui"
    + " keeping them (give ui with change), or both. It stays on its key and keeps what it follows; the chat keeps this answer"
    + " and the panel's earlier one apart.",
  properties: {
    panel: { type: "string", description: "The key of a panel the turn lists as one you can change." },
    queries: {
      type: "object",
      additionalProperties: { type: "object" },
      description: "By the handle the panel shows a result under: queryFeatures' arguments for it, whole, as you would call it."
        + " Its base may name only the panel's own results before it.",
    },
    title: { type: "string", description: `A new title for its tab, when what it shows changed; at most ${MAX_PANEL_TITLE} characters.` },
  },
  required: ["panel"],
  additionalProperties: false,
};

/** A conversation's `send_ui` parameters: the surface and where it goes, with the app's widgets to open, when it has some, and a panel to change, while there is a workspace. */
export function answerSendParameters(sendUi: SendUi, widgets: readonly Widget[], workspace: boolean): object {
  const base = sendUi.parameters as { properties: Record<string, unknown>; required?: string[] };
  // The app's widgets open by key, with no ui; a change may keep the panel's.
  return widgets.length > 0 || workspace
    ? {
      ...base, required: [],
      properties: {
        ...base.properties, place: PLACE_PARAMETER,
        ...(widgets.length > 0 ? { widget: openParameter(widgets) } : {}), ...(workspace ? { change: CHANGE_PARAMETER } : {}),
      },
    }
    : { ...base, properties: { ...base.properties, place: PLACE_PARAMETER } };
}

/** The change a call asks for, if any, with the panel it changes; throws what to fix when it is malformed or names no panel the turn was told. */
function changeOf(args: unknown, panels: readonly PanelSource[]): {
  readonly panel: PanelSource; readonly queries?: Record<string, Record<string, unknown>>; readonly ui?: string; readonly title?: string;
} | undefined {
  const { change, widget, place, ui } = (args as { change?: unknown; widget?: unknown; place?: unknown; ui?: unknown } | null) ?? {};
  if (change === undefined || change === null) return undefined;
  if (typeof change !== "object") throw new Error("change is not an object: give change {panel, queries?, title?}");
  if (widget !== undefined) throw new Error("give either change, to change a panel, or widget, to show one of the app's widgets, not both");
  if (place !== undefined) throw new Error("a change stays on its panel's key: give place only to draw a new surface");
  const { panel: key, queries, title } = change as { panel?: unknown; queries?: unknown; title?: unknown };
  const panel = panels.find((each) => each.key === key);
  if (!panel) {
    throw new Error(`change.panel ${JSON.stringify(key)} is not a panel you can change: ${panels.map((each) => `"${each.key}"`).join(", ") || "there is none"}`);
  }
  if (queries !== undefined && (!queries || typeof queries !== "object" || Array.isArray(queries)
    || Object.values(queries).some((each) => !each || typeof each !== "object" || Array.isArray(each)))) {
    throw new Error("change.queries is not queryFeatures' arguments by handle: give {\"<handle>\": {…}}");
  }
  return {
    panel, ...(queries ? { queries: queries as Record<string, Record<string, unknown>> } : {}), ...(typeof ui === "string" ? { ui } : {}),
    ...(title !== undefined ? { title: checkPanelTitle(title, "change") } : {}),
  };
}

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

/** Where a call asks the panel on `key` to go, checked against the arrangement now; throws what to fix. */
function atOf(args: unknown, key: string, layout: TurnLayout | undefined): { readonly at?: PanelAt } {
  const at = ((args as { place?: unknown } | null)?.place as { at?: unknown } | null | undefined)?.at;
  if (at === undefined || at === null || !layout) return {};
  const checked = checkPanelAt(at, layout.current(), key, "place.at");
  if ("side" in checked && checked.pane) {
    throw new Error("place.at: this one would be alone in a new dock, and a dock holds two panels or more. Give {tabWith: <an open panel>, pane: true}"
      + " to make that panel's group a dock with this one; or place it without pane, then give it and another the same {side, of, pane: true}"
      + " at in one arrangePanels call; or leave pane out.");
  }
  checkSides(withPlaced(layout.current(), key, checked), "place.at");
  return { at: checked };
}

/** The placement a call asks for; throws what to fix when it is malformed. */
function placementOf(args: unknown, layout: TurnLayout | undefined): Placement | undefined {
  const place = (args as { place?: unknown } | null)?.place;
  if (place === undefined || place === null) return undefined;
  const { key, title, refreshOn } = place as { key?: unknown; title?: unknown; refreshOn?: unknown };
  const on = checkRefreshOn(refreshOn, "place.refreshOn");
  const checked = checkPanelKey(key, "place");
  return { key: checked, title: checkPanelTitle(title, "place"), ...(on ? { refreshOn: on } : {}), ...atOf(args, checked, layout) };
}

/** `arrangePanels`: moves the open panels at once, and says the arrangement that follows, or what to fix. */
function arrangeTool(layout: TurnLayout): ContractTool {
  return new ContractTool({
    name: "arrangePanels",
    description: "Move or resize open workspace panels: a side of the map or of another panel, a new dock, a tab beside one or in its dock,"
      + " a sidebar of the app (or collapse or expand one, giving a panel in it its own edge), a launcher on the map, or a width or height."
      + " All moves are made or none; the reply is the arrangement that follows.",
    schema: ARRANGE_PARAMETERS as unknown as typeof ANY_ARGUMENTS,
    func: async (args: unknown) => {
      const moves = (args as { moves?: unknown } | null)?.moves;
      try {
        if (!Array.isArray(moves) || moves.length === 0) throw new Error("give moves: [{panel, at}, {panel, width} or {panel, height}, …]");
        // The shares asked, not yet what is drawn: the page holds each part to its least size, and the next turn is told that.
        return `Arranged: ${describeLayout(layout.arrange(moves))}. These are the shares asked; a panel is drawn at least`
          + ` ${LEAST_PANEL.width}×${LEAST_PANEL.height} px and the map ${LEAST_MAP.width}×${LEAST_MAP.height}, so on a small screen a small`
          + " share is drawn larger, and panels with no room side by side are drawn as tabs of one group until there is; the next turn"
          + " tells the arrangement as drawn.";
      } catch (error) {
        return `Nothing was moved: ${error instanceof Error ? error.message : String(error)}`;
      }
    },
  });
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
  /** The panel it changed. */
  readonly changed?: NonNullable<MapTurnOutcome["changed"]>;
}

/** The Express a call gives, as a string or under `ui`. */
const uiOf = (args: unknown): unknown => typeof args === "string" ? args : (args as { ui?: unknown } | null)?.ui;

export function createMapAgent(options: MapAgentOptions): MapAgent {
  const { session } = options;
  const agent = createSurfaceAgent(options, "a map agent", { conversation: "app", agent: "answer" });
  const { sendUi } = agent;
  const systemPrompt = buildMapSystemPrompt({
    intent: options.intent, ...(options.guidance ? { guidance: options.guidance } : {}), sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: options.catalog.examples,
  });

  return {
    systemPrompt,
    async generate(turn, signal) {
      const widgets = turn.widgets?.have ?? [];
      // Only while the page has a workspace to show the change in.
      const panels = turn.workspace !== undefined ? turn.panels ?? [] : [];
      // Words and choices stay in the chat, and so does everything while the page has no workspace.
      const placed = (place: Placement | undefined, messages: readonly AgentToRendererMessage[]) =>
        place && turn.workspace !== undefined && boundResults(messages).length > 0 ? { place } : {};

      /** An answer: the surface the call writes, and the panel it asks for. */
      function answered(args: unknown) {
        const place = placementOf(args, turn.layout);
        const messages = sendUi.parse(args, turn.surfaceId);
        // A panel asked again on a change shows nothing that the change would not change.
        const unrefreshable = refreshProblem(place?.refreshOn, messages, session.results);
        if (unrefreshable) throw new Error(unrefreshable);
        const ui = uiOf(args);
        return { messages, ...(typeof ui === "string" ? { ui } : {}), ...placed(place, messages) };
      }

      /** One of the app's widgets, by key: made again from its source as the app opens it, under its own key, wherever the model asked for it. */
      async function reopened(widget: Widget, args: unknown) {
        const at = atOf(args, widget.key, turn.layout);
        const made = await openSource(widget, { session, sendUi, surfaceId: turn.surfaceId }).catch((error: unknown) => {
          throw new Error(`the widget "${widget.key}" could not be made: ${error instanceof Error ? error.message : String(error)}`);
        });
        const place = { key: widget.key, title: widget.title, ...(widget.follows ? { refreshOn: widget.follows } : {}), ...at };
        return { messages: made.messages, ui: made.ui, opened: widget.key, ...placed(place, made.messages) };
      }

      /**
       * A panel's source changed: the queries the change names asked as the model's own calls (`ask`), the others kept
       * or asked again by the kernel, the Express through every check; a new answer on the panel's key.
       */
      async function changed({ panel, queries, ui, title }: NonNullable<ReturnType<typeof changeOf>>, ask: Ask) {
        const derived = await deriveSource(panel.source, { ...(queries ? { queries } : {}), ...(ui !== undefined ? { ui } : {}) }, {
          session, sendUi, surfaceId: turn.surfaceId, held: panel.held, ask,
        });
        if ("problems" in derived) throw new Error(`panel "${panel.key}" was not changed: ${derived.problems.join("; ")}`);
        const place = { key: panel.key, title: title ?? panel.title, ...(panel.source.follows ? { refreshOn: panel.source.follows } : {}) };
        return {
          messages: derived.opened.messages, ui: derived.opened.ui, changed: { key: panel.key, keptUi: ui === undefined }, ...placed(place, derived.opened.messages),
        };
      }

      const played = await agent.play<Answered>({
        message: buildMapTurnMessage(turn),
        parameters: answerSendParameters(sendUi, widgets, turn.workspace !== undefined),
        scope: turn.reply && replyScope(session.results, turn.reply.targets),
        accept: async (args, ask) => {
          const change = typeof args === "string" ? undefined : changeOf(args, panels);
          if (change) return await changed(change, ask);
          const opened = typeof args === "string" ? undefined : openedOf(args, widgets);
          return opened ? await reopened(opened, args) : answered(args);
        },
        acceptedReply: (made) => made.changed ? `Panel "${made.changed.key}" changed and shown.` : "Surface accepted and shown.",
        ...(turn.layout ? { tools: [arrangeTool(turn.layout)] } : {}),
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
        // A change presents every result it binds, kept from the panel or asked again by the kernel as much as asked now;
        // one an earlier turn asked is itself kept from that question, and what the app opened is the panel's own.
        kept: [
          ...made?.changed
            ? bound.flatMap((id) => {
              const result = session.results.get(id);
              if (!result) return [];
              const asked = !result.opened && !played.results.some((each) => each.id === id);
              return [...asked ? [{ from: id, description: result.description }] : [], ...result.kept ?? []];
            })
            : played.results.filter((result) => !made || bound.includes(result.id)).flatMap((result) => result.kept ?? []),
          ...played.kept,
        ]
          .filter((entry, index, all) => all.findIndex((other) => other.from === entry.from && other.where === entry.where) === index),
        ...(made?.place ? { place: made.place } : {}),
        ...(made?.opened ? { opened: made.opened } : {}),
        ...(made?.changed ? { changed: made.changed } : {}),
      };
    },
  };
}
