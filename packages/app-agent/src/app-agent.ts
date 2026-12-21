/**
 * The app agent: plays one turn of a conversation about a map. The
 * model calls map tools, then answers in a sentence, a surface, or both, on the
 * harness it shares with the surface agent (`surface-turn.ts`).
 *
 * Where an accepted surface is shown is the Host's: the model may ask for a
 * workspace panel (`place`), and gets one only while the page has a workspace
 * and the surface binds a result — words and choices stay in the chat. It may
 * say where the panel goes (`place.at`) and move open ones (`arrangePanels`),
 * each checked against the arrangement as the Host keeps it (`TurnLayout`);
 * the next turn is told the arrangement that follows. The
 * app's saved surfaces are offered by key: one the model opens is made again
 * from its data as the app opens it (`surface-kernel.ts`), with no ui written,
 * and goes under its own key.
 *
 * A panel the workspace shows may be changed rather than drawn again
 * (`send_ui`'s `change`): new queries for some of its data, new Express keeping
 * them, or both, written in the handles the turn sees for its results. The
 * kernel derives the new surface from the panel's (`deriveSurface`),
 * asking each changed query as the model's own call; the outcome is a new
 * answer, set out on the panel's key, and the panel's earlier answer is left as
 * it was.
 */

import type { AgentToRendererMessage, SendUi } from "@agentic-workspace/a2ui/express.js";
import { replyScope, type KeptCondition, type MapResult, type ReadingQuestion } from "@agentic-workspace/map/results.js";
import {
  EDGE_SIDES, MAP_CORNERS, MAX_PANEL_TITLE, WATCH, checkPanelKey, checkPanelTitle, checkWatch, type Watch, type SavedSurface, type SurfaceData,
} from "@agentic-workspace/definition/app-definition.js";
import { checkPanelAt, describeLayout, LEAST_MAP, LEAST_PANEL, layoutKeys, MAX_SHARE, MIN_SHARE, NEW_PANE, type PanelAt } from "@agentic-workspace/definition/layout.js";
import { ANY_ARGUMENTS, ContractTool } from "@agentic-workspace/core/model/tool-loop.js";
import { watchProblem } from "./answer-checks.js";
import {
  buildAppSystemPrompt, buildAppTurnMessage, changeablePanels, closedKeys, type AppTurnContext, type PanelSurface, type TurnLayout, type TurnSurface,
} from "./app-prompt.js";
import { bindsLayerRows, boundResults, surfaceTargets } from "./result-bindings.js";
import { drawsCheck } from "./row-check.js";
import { drawsInputs } from "./surface-inputs.js";
import { deriveSurface, openSurface, panelProblems, staleWords } from "./surface-kernel.js";
import { createSurfaceTurn, type Ask, type SurfaceTurnOptions } from "./surface-turn.js";
import { TurnError } from "@agentic-workspace/core/model/turn-error.js";

export { TurnError };

export type AppAgentOptions = SurfaceTurnOptions;

export interface AppTurnOutcome {
  readonly text: string;
  /** The surface to draw — a `createSurface` with its components — or empty when the turn answered in words. */
  readonly surface: readonly AgentToRendererMessage[];
  /** The surface in Express, as the model sent it, before the Host added to it. */
  readonly ui?: string;
  /** What the surface's data model holds: this turn's results, in order, then any earlier one it binds. */
  readonly results: readonly MapResult[];
  /** What this answer presents, or the successful operations behind a text answer. Never what "these" happens to refer to on the map. */
  readonly targets: readonly string[];
  readonly called: readonly string[];
  /** Conditions of earlier questions that what this answer presents keeps (`MapResult.kept`). */
  readonly kept: readonly KeptCondition[];
  /** The workspace panel the surface goes to, when the model asked for one and the Host gave it. */
  readonly place?: Placement;
  /** The app's saved surface it is, opened by its key with no ui written. */
  readonly opened?: string;
  /** The panel whose surface this one is a change of, by key, and whether the change kept its Express; `place` is that panel's. */
  readonly changed?: { readonly key: string; readonly keptUi: boolean };
  /**
   * Not answered yet: what the user is asked first, which values they mean by what a query or filter compared. The turn
   * drew nothing else and wrote no words; what it moved on the map before stays.
   */
  readonly question?: readonly ReadingQuestion[];
}

/** A workspace panel, as the model names it. */
export interface Placement {
  readonly key: string;
  readonly title: string;
  /** Ask its results again when their layer's filter changes, or the view. */
  readonly watch?: readonly Watch[];
  /** Where it goes; where the Host puts a panel when absent. */
  readonly at?: PanelAt;
}

/** Where a panel goes, as `place.at` and `arrangePanels` take it. */
const AT_PARAMETER = {
  type: "object",
  description: "Where the panel goes: {side, of, share?, pane?, collapsed?} splits the map or an open panel (of: \"map\" or its key) and puts the panel"
    + ` on that side of it, taking share percent of it (${MIN_SHARE}–${MAX_SHARE}), in a new dock with pane: true; {tabWith} adds it`
    + " as a tab beside an open panel, in its dock when it is in one; {edge} puts it in the dock at that edge of the app, full"
    + ` height, made if there is none, and shows it there; {controller} puts it in the launcher at that place on the map. ${NEW_PANE}`
    + " A panel already in a dock given that dock again (its edge, or tabWith one beside it) stays there, shown, the dock opening as"
    + " collapsed says. arrangePanels moves several in one call.",
  properties: {
    side: { type: "string", enum: ["left", "right", "top", "bottom"] },
    of: { type: "string", description: "\"map\", or the key of an open panel." },
    share: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE },
    pane: { type: "boolean", enum: [true], description: "With side and of: start a dock there, which the others given the same at in this call join; with tabWith: make that panel's group a dock." },
    tabWith: { type: "string", description: "The key of an open panel, never \"map\": a tab beside it, in its dock when it is in one. To sit beside the map, give {side, of: \"map\"}." },
    edge: { type: "string", enum: [...EDGE_SIDES], description: "A side of the app: in the dock there, full height, made if there is none." },
    collapsed: { type: "boolean", description: "Into a dock (pane: true, edge, or tabWith a panel in one): fold the dock to its icon rail (true) or expand it (false)." },
    controller: { type: "string", enum: [...MAP_CORNERS], description: "A place on the map: in the launcher there, made if there is none." },
  },
  additionalProperties: false,
};

const PLACE_PARAMETER = {
  type: "object",
  description: "Show the surface in a workspace panel instead of the chat: key and title, and at to choose where. A key already in the"
    + " workspace is replaced where it is, or moved with at. With saved or reopen, give only at.",
  properties: {
    at: AT_PARAMETER,
    key: { type: "string", description: "What the panel is for, as a short lowercase slug: letters, digits and hyphens." },
    title: { type: "string", description: `The panel's title, in the user's language; at most ${MAX_PANEL_TITLE} characters.` },
    watch: {
      type: "array",
      items: { type: "string", enum: [...WATCH] },
      description: "layerFilter: the panel asks its results again whenever their layer's filter changes, by you or the user,"
        + " so it shows what the map draws — only for results queried inside the layer's filter (no base, no ignoreFilter)."
        + " view: again whenever the view comes to rest somewhere new — only for results queried with spatial view."
        + " selection: again whenever the map's selection changes, whoever changed it — only for results queried with selection"
        + " or spatial selection."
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

/** For a conversation's `send_ui`, when the app has saved surfaces: one to open instead of writing ui. */
const openParameter = (surfaces: readonly SavedSurface[]) => ({
  type: "string",
  enum: surfaces.map((surface) => surface.key),
  description: "One of the app's saved surfaces, by key, to show as its author made it instead of writing ui: it is made again from the"
    + " map's data and goes under its own key; place {at} chooses where.",
});

/**
 * For a conversation's `send_ui` while the page has a workspace: a panel the user closed to open again instead of writing
 * ui. The same whichever are closed, as `change` is; a key the turn does not list as closed is refused.
 */
const REOPEN_PARAMETER = {
  type: "string",
  description: "The key of a panel the turn lists as closed by the user, to show it again as it was made instead of writing ui: its data"
    + " is asked again on the map as it is now, and it goes under its key where a new panel would; place {at} chooses where.",
};

/**
 * For a conversation's `send_ui` while the page has a workspace: a panel to change instead of drawing anew. The same
 * whichever panels are open, so opening or closing one leaves the cached tools as they were; the turn message lists the
 * panels, and a key that is none of them is refused.
 */
const CHANGE_PARAMETER = {
  type: "object",
  description: "Change a workspace panel instead of drawing it anew: new queries for some of its data, new ui"
    + " keeping them (give ui with change), or both. It stays on its key and keeps what it watches; the chat keeps this answer"
    + " and the panel's earlier one apart.",
  properties: {
    panel: { type: "string", description: "The key of a panel the turn lists as one you can change." },
    data: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "The handle the panel shows a result under." },
          query: { type: "object", description: "queryFeatures' arguments for it, whole, as you would call it." },
        },
        required: ["id", "query"],
        additionalProperties: false,
      },
      description: "The data to ask anew, each by its handle. A query's base may name only the panel's own results before it.",
    },
    title: { type: "string", description: `A new title for its tab, when what it shows changed; at most ${MAX_PANEL_TITLE} characters.` },
  },
  required: ["panel"],
  additionalProperties: false,
};

/**
 * A conversation's `send_ui` parameters: the surface and where it goes, with the app's saved surfaces to open, when it has
 * some, and a panel to change or one the user closed to open again, while there is a workspace.
 */
export function answerSendParameters(sendUi: SendUi, surfaces: readonly SavedSurface[], workspace: boolean): object {
  const base = sendUi.parameters as { properties: Record<string, unknown>; required?: string[] };
  // The app's saved surfaces open by key, with no ui; a change may keep the panel's.
  return surfaces.length > 0 || workspace
    ? {
      ...base, required: [],
      properties: {
        ...base.properties, place: PLACE_PARAMETER,
        ...(surfaces.length > 0 ? { saved: openParameter(surfaces) } : {}), ...(workspace ? { change: CHANGE_PARAMETER, reopen: REOPEN_PARAMETER } : {}),
      },
    }
    : { ...base, properties: { ...base.properties, place: PLACE_PARAMETER } };
}

/** The change a call asks for, if any, with the panel it changes; throws what to fix when it is malformed or names no panel the turn was told. */
function changeOf(args: unknown, panels: readonly PanelSurface[]): {
  readonly panel: PanelSurface; readonly data?: readonly SurfaceData[]; readonly ui?: string; readonly title?: string;
} | undefined {
  const { change, saved, reopen, place, ui } = (args as { change?: unknown; saved?: unknown; reopen?: unknown; place?: unknown; ui?: unknown } | null) ?? {};
  if (change === undefined || change === null) return undefined;
  if (typeof change !== "object") throw new Error("change is not an object: give change {panel, data?, title?}");
  if (saved !== undefined) throw new Error("give either change, to change a panel, or saved, to show one of the app's saved surfaces, not both");
  if (reopen !== undefined) throw new Error("give either change, to change an open panel, or reopen, to open a closed one again, not both");
  if (place !== undefined) throw new Error("a change stays on its panel's key: give place only to draw a new surface");
  const { panel: key, data, title } = change as { panel?: unknown; data?: unknown; title?: unknown };
  const panel = panels.find((each) => each.key === key);
  if (!panel) {
    throw new Error(`change.panel ${JSON.stringify(key)} is not a panel you can change: ${panels.map((each) => `"${each.key}"`).join(", ") || "there is none"}`);
  }
  const isQuery = (query: unknown) => !!query && typeof query === "object" && !Array.isArray(query);
  if (data !== undefined && (!Array.isArray(data)
    || data.some((each) => !isQuery(each) || typeof (each as { id?: unknown }).id !== "string" || !isQuery((each as { query?: unknown }).query)))) {
    throw new Error("change.data is not queryFeatures' arguments by handle: give [{\"id\": \"<handle>\", \"query\": {…}}]");
  }
  return {
    panel, ...(data ? { data: data as SurfaceData[] } : {}), ...(typeof ui === "string" ? { ui } : {}),
    ...(title !== undefined ? { title: checkPanelTitle(title, "change") } : {}),
  };
}

/** What a refusal of `saved` or `reopen` says of the other, which a key named in the wrong one may be meant for. */
const otherOpening = {
  saved: (told: readonly TurnSurface[]) => closedKeys(told).length > 0
    ? `; a panel the user closed opens again with reopen: ${closedKeys(told).map((key) => `"${key}"`).join(", ")}` : "",
  reopen: (surfaces: readonly SavedSurface[]) => surfaces.length > 0
    ? `; the app's saved surfaces open with saved: ${surfaces.map((each) => `"${each.key}"`).join(", ")}` : "",
};

/** The app's saved surface a call opens, if it names one; throws what to fix when it names none of them, or writes ui too. */
function openedOf(args: unknown, surfaces: readonly SavedSurface[], told: readonly TurnSurface[]): SavedSurface | undefined {
  const { saved: key, reopen, ui } = (args as { saved?: unknown; reopen?: unknown; ui?: unknown } | null) ?? {};
  if (key === undefined || key === null) return undefined;
  if (reopen !== undefined) throw new Error("give either saved, to show one of the app's saved surfaces, or reopen, to open a closed panel again, not both");
  const surface = surfaces.find((each) => each.key === key);
  if (!surface) {
    throw new Error(`saved ${JSON.stringify(key)} is not one of the app's saved surfaces: ${surfaces.map((each) => `"${each.key}"`).join(", ") || "it has none"}`
      + otherOpening.saved(told));
  }
  if (ui !== undefined) {
    throw new Error("give either ui, to draw a surface, or saved, to show one of the app's saved surfaces as its author made it, not both."
      + " To show it differently, draw it and place it on its key.");
  }
  return surface;
}

/**
 * The closed panel a call opens again, if it names one: its key, and what its slot holds; throws what to fix when it names
 * no panel the turn was told is closed, or writes ui too.
 */
function reopenOf(args: unknown, told: readonly TurnSurface[], surfaces: readonly SavedSurface[]): TurnSurface | undefined {
  const { reopen: key, ui } = (args as { reopen?: unknown; ui?: unknown } | null) ?? {};
  if (key === undefined || key === null) return undefined;
  const closed = told.find((each) => each.key === key && each.slot && !each.slot.open);
  if (!closed) {
    const keys = closedKeys(told);
    throw new Error(`reopen ${JSON.stringify(key)} is not a panel the user closed: ${keys.map((each) => `"${each}"`).join(", ") || "none is"}`
      + otherOpening.reopen(surfaces));
  }
  if (ui !== undefined) {
    throw new Error("give either ui, to draw a surface, or reopen, to open a closed panel again as it was made, not both."
      + " To show it differently, draw it and place it on its key.");
  }
  return closed;
}

/** Where a call asks the panel on `key` to go, checked against the arrangement now; throws what to fix. */
function atOf(args: unknown, key: string, layout: TurnLayout | undefined): { readonly at?: PanelAt } {
  const at = ((args as { place?: unknown } | null)?.place as { at?: unknown } | null | undefined)?.at;
  if (at === undefined || at === null || !layout) return {};
  return { at: checkPanelAt(at, layout.current(), key, "place.at") };
}

/** The placement a call asks for; throws what to fix when it is malformed. */
function placementOf(args: unknown, layout: TurnLayout | undefined): Placement | undefined {
  const place = (args as { place?: unknown } | null)?.place;
  if (place === undefined || place === null) return undefined;
  const { key, title, watch } = place as { key?: unknown; title?: unknown; watch?: unknown };
  const on = checkWatch(watch, "place.watch");
  const checked = checkPanelKey(key, "place");
  return { key: checked, title: checkPanelTitle(title, "place"), ...(on ? { watch: on } : {}), ...atOf(args, checked, layout) };
}

/** `arrangePanels`: moves the open panels at once, and says the arrangement that follows, or what to fix. */
function arrangeTool(layout: TurnLayout): ContractTool {
  return new ContractTool({
    name: "arrangePanels",
    description: "Move or resize open workspace panels: a side of the map or of another panel, a new dock, a tab beside one or in its dock,"
      + " the dock at an edge of the app (or fold or expand a dock, giving a panel in it its own dock again), a launcher on the map, or a width or height."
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

export interface AppAgent {
  readonly systemPrompt: string;
  generate(turn: AppTurnContext, signal?: AbortSignal): Promise<AppTurnOutcome>;
}

/** What an accepted call made, beyond its surface. */
interface Answered {
  readonly place?: Placement;
  /** The key of the app's saved surface it opened. */
  readonly opened?: string;
  /** The panel it changed. */
  readonly changed?: NonNullable<AppTurnOutcome["changed"]>;
}

/** The Express a call gives, as a string or under `ui`. */
const uiOf = (args: unknown): unknown => typeof args === "string" ? args : (args as { ui?: unknown } | null)?.ui;

export function createAppAgent(options: AppAgentOptions): AppAgent {
  const { session } = options;
  const agent = createSurfaceTurn(options, "an app agent", { conversation: "app", agent: "app" });
  const { sendUi } = agent;
  const systemPrompt = buildAppSystemPrompt({
    intent: options.intent, ...(options.guidance ? { guidance: options.guidance } : {}), sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: options.catalog.examples,
  });

  return {
    systemPrompt,
    async generate(turn, signal) {
      const surfaces = turn.saved ?? [];
      // Only while the page has a workspace to show the change, or a panel opened again, in.
      const told = turn.workspace !== undefined ? turn.surfaces ?? [] : [];
      const panels = changeablePanels(told);
      // Words and choices stay in the chat, and so does everything while the page has no workspace.
      const placed = (place: Placement | undefined, messages: readonly AgentToRendererMessage[]) => {
        if (place && turn.workspace !== undefined && (boundResults(messages).length > 0 || bindsLayerRows(messages))) return { place };
        // A row's checkbox shows the map's selection or its layers, which only a panel follows: an answer in the chat never changes.
        if (drawsCheck(messages)) {
          throw new Error(turn.workspace === undefined ? "Check() shows the map's selection or its layers, which only a workspace panel follows, and this page has none: leave Check out"
            : "Check() shows the map's selection or its layers, which only a workspace panel follows: give place {key, title} to set the surface out as a panel, or leave Check out");
        }
        // What the user chooses is asked with in a panel, which keeps it: an answer in the chat never changes.
        if (drawsInputs(messages)) {
          throw new Error(turn.workspace === undefined ? "Choice, Draw, TextBox and Run ask the surface again with what the user chooses, draws or types, which only a workspace"
            + " panel does, and this page has none: leave them out, and ask without a choice, a shape or a text"
            : "Choice, Draw, TextBox and Run ask the surface again with what the user chooses, draws or types, which only a workspace panel"
              + " does: give place {key, title}"
              + " to set the surface out as a panel");
        }
        return {};
      };

      /** Throws what a panel asked again with no model would get wrong. */
      const stillHolds = (problems: readonly string[]) => {
        if (problems.length > 0) throw new Error(`asked again, this panel would be wrong: ${problems.join("; ")}`);
      };

      /** An answer: the surface the call writes, and the panel it asks for. */
      async function answered(args: unknown) {
        const place = placementOf(args, turn.layout);
        await sendUi.prepare(args);
        const messages = sendUi.parse(args, turn.surfaceId);
        // A panel asked again on a change shows nothing that the change would not change.
        const unrefreshable = watchProblem(place?.watch, messages, session.results);
        if (unrefreshable) throw new Error(unrefreshable);
        const ui = uiOf(args);
        const set = placed(place, messages);
        if (set.place && (set.place.watch !== undefined || drawsInputs(messages))) {
          stillHolds(panelProblems({ messages, shows: boundResults(messages) }, set.place.title, session));
        }
        return { messages, ...(typeof ui === "string" ? { ui } : {}), ...set };
      }

      /** One of the app's saved surfaces, by key: made again from its data as the app opens it, under its own key, wherever the model asked for it. */
      async function reopened(saved: SavedSurface, args: unknown) {
        const at = atOf(args, saved.key, turn.layout);
        const drawn = await openSurface(saved, { session, sendUi, surfaceId: turn.surfaceId }).catch((error: unknown) => {
          throw new Error(`the surface "${saved.key}" could not be made: ${error instanceof Error ? error.message : String(error)}`);
        });
        const place = { key: saved.key, title: saved.title, ...(saved.watch ? { watch: saved.watch } : {}), ...at };
        return { messages: drawn.messages, ui: drawn.ui, opened: saved.key, ...placed(place, drawn.messages) };
      }

      /**
       * A panel the user closed, opened again with no ui written: from the app's definition when it drew a saved surface,
       * else made anew from its own surface, its data asked again on the map as it is now, under its key.
       */
      async function reopenedClosed({ key, slot }: TurnSurface, args: unknown) {
        const saved = slot!.drawsSaved ? surfaces.find((each) => each.key === key) : undefined;
        if (saved) return await reopened(saved, args);
        const made = slot!.made;
        if (!made) {
          throw new Error(`the panel "${key}" cannot be made again: ${slot!.drawsSaved ? "the app no longer has its saved surface" : "what it showed was not all asked by queries"}.`
            + " Draw it anew and place it on its key");
        }
        const at = atOf(args, key, turn.layout);
        const drawn = await openSurface(made.surface, { session, sendUi, surfaceId: turn.surfaceId }).catch((error: unknown) => {
          throw new Error(`the panel "${key}" could not be made again: ${error instanceof Error ? error.message : String(error)}`);
        });
        // Placed with nothing to ask it again, its words were never held to the map as it is now.
        const stale = staleWords(drawn, slot!.title, session);
        if (stale) throw new Error(`the panel "${key}" cannot be opened again as it was made: ${stale}, so asked again on the map as it is now they would be wrong. Draw it anew and place it on its key`);
        const place = { key, title: slot!.title, ...(made.surface.watch ? { watch: made.surface.watch } : {}), ...at };
        return { messages: drawn.messages, ui: drawn.ui, ...placed(place, drawn.messages) };
      }

      /**
       * A panel's surface changed: the queries the change names asked as the model's own calls (`ask`), the others kept
       * or asked again by the kernel, the Express through every check; a new answer on the panel's key.
       */
      async function changed({ panel, data, ui, title }: NonNullable<ReturnType<typeof changeOf>>, ask: Ask) {
        const derived = await deriveSurface(panel.surface, { ...(data ? { data } : {}), ...(ui !== undefined ? { ui } : {}) }, {
          session, sendUi, surfaceId: turn.surfaceId, held: panel.held, ask,
        });
        if ("problems" in derived) throw new Error(`panel "${panel.key}" was not changed: ${derived.problems.join("; ")}`);
        const place = { key: panel.key, title: title ?? panel.title, ...(panel.surface.watch ? { watch: panel.surface.watch } : {}) };
        const set = placed(place, derived.drawn.messages);
        // Kept Express was written for the results it replaced: its words are checked as a panel asked again.
        const again = panel.surface.watch !== undefined || drawsInputs(derived.drawn.messages);
        if (set.place && (again || (ui === undefined && data))) {
          stillHolds(panelProblems(derived.drawn, set.place.title, session, { wordsOnly: !again }));
        }
        return { messages: derived.drawn.messages, ui: derived.drawn.ui, changed: { key: panel.key, keptUi: ui === undefined }, ...set };
      }

      const played = await agent.play<Answered>({
        message: buildAppTurnMessage(turn),
        parameters: answerSendParameters(sendUi, surfaces, turn.workspace !== undefined),
        scope: turn.reply && replyScope(session.results, turn.reply.targets),
        accept: async (args, ask) => {
          const change = typeof args === "string" ? undefined : changeOf(args, panels);
          if (change) return await changed(change, ask);
          const closed = typeof args === "string" ? undefined : reopenOf(args, told, surfaces);
          if (closed) return await reopenedClosed(closed, args);
          const opened = typeof args === "string" ? undefined : openedOf(args, surfaces, told);
          return opened ? await reopened(opened, args) : await answered(args);
        },
        acceptedReply: (made) => made.changed ? `Panel "${made.changed.key}" changed and shown.` : "Surface accepted and shown.",
        ...(turn.layout ? { tools: [arrangeTool(turn.layout)] } : {}),
      }, systemPrompt, signal);

      if (played.question) return { text: "", surface: [], results: [], targets: [], called: played.called, kept: [], question: played.question };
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
