/**
 * Plays one turn of a conversation about a map: the model calls map tools,
 * then answers in a sentence, a surface, or both.
 *
 * The surface goes through one tool, `send_ui`, which takes A2UI Express and
 * refuses with what to fix, so the model repairs it inside the same turn.
 * Compiling and the catalog's own checks are `@a2ui/agent`'s; the checks of
 * each catalog part come with it (`ComposedCatalog.checks`); what is checked
 * for a map app is listed here, each where it lives, as it stands today and
 * open to change with live runs:
 *
 * - the surface binds the results the session holds, by paths and columns
 *   they have, and writes no data (`result-bindings.ts`);
 * - a button names an action something answers (`actions.ts`);
 * - a filter control's options are a breakdown's rows (`filter-control.ts`), which also gives it its actions.
 *
 * Where an accepted surface is shown is the Host's: the model may ask for a
 * workspace panel (`place`), and gets one only while the page has a workspace
 * and the surface binds a result — words and choices stay in the chat. The
 * app's widgets are offered by key: one the model opens is made again as the
 * app opens it, with no ui written, and goes under its own key.
 *
 * In author mode the same agent makes one widget for the app's author, from
 * their instructions (`MapAgentOptions.mode`): the surface names its widget
 * instead of a place and comes with the queries it binds, which are asked as
 * the model's own calls would be, in the one call; it is refused unless it makes
 * a widget that holds on any day (`captureWidget`). Its session is still, so the
 * tools that change the map are not offered.
 */

import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { sentenceOf, SurfaceRefusal, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ContractTool, ANY_ARGUMENTS, lastText, type TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import { Attempts, createTurnAgent, MAX_ATTEMPTS, modelFor } from "@agentic-workspace/core/model/turn-agent.js";
import { TurnError } from "./turn-error.js";

export { TurnError };
import { replyScope, resultId, type KeptCondition, type MapResult } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import {
  MAX_PANEL_TITLE, MAX_WIDGET_PURPOSE, MAX_WIDGET_QUERIES, REFRESH_ON, checkPanelKey, checkPanelTitle, checkPurpose, checkRefreshOn, type RefreshOn, type Widget,
} from "@agentic-workspace/definition/app-definition.js";
import { answerSendUi, refreshProblem } from "./answer-checks.js";
import { withFilterActions } from "./filter-control.js";
import { buildMapSystemPrompt, buildMapTurnMessage, type MapAgentMode, type MapTurnContext } from "./map-prompt.js";
import { boundResults, surfaceTargets } from "./result-bindings.js";
import { captureWidget, openWidget } from "./widgets.js";

export interface MapAgentOptions {
  /**
   * "answer" (the default): a conversation with the app's user. "author": a run
   * that makes one widget for the app's author, from their instructions; it
   * neither filters nor zooms the map, and its surface must make a widget
   * (`captureWidget`) or it is refused.
   */
  readonly mode?: MapAgentMode;
  /** What answers are drawn with; the agent needs its schemas, not its implementations. */
  readonly catalog: ComposedCatalog<ComponentApi>;
  readonly session: MapSession;
  /** What the app is for: the binding's intent, written by the builder. */
  readonly intent: string;
  readonly guidance?: string;
  readonly connection?: ConnectionSettings;
  /** Overrides the transport. Tests pass a scripted model. */
  readonly model?: BaseLanguageModel;
  /** Every tool call, with the first line of what the model was told. */
  onCalled?(name: string, summary: string): void;
  /** Each model call and tool call as it starts. */
  onActivity?(activity: TurnActivity): void;
}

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
  /** In author mode, the widget the accepted surface makes. */
  readonly widget?: Widget;
  /** In a conversation, the app's widget the surface is, opened by its key with no ui written. */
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

const WIDGET_PARAMETER = {
  type: "object",
  description: "The widget this surface makes: required.",
  properties: {
    key: { type: "string", description: "What the widget shows, as a short lowercase slug: letters, digits and hyphens." },
    title: { type: "string", description: `Its tab, in the language of the author's instructions; at most ${MAX_PANEL_TITLE} characters.` },
    purpose: { type: "string", description: `What it answers, in one sentence; at most ${MAX_WIDGET_PURPOSE} characters.` },
    follows: {
      type: "array",
      items: { type: "string", enum: [...REFRESH_ON] },
      description: "filter: it is asked again whenever its layer's filter changes — only for results queried inside the layer's filter"
        + " (no base, no ignoreFilter). view: again whenever the view comes to rest somewhere new — only for results queried with spatial view.",
    },
  },
  required: ["key", "title", "purpose"],
  additionalProperties: false,
};

/** In author mode: the queries a widget's surface binds, asked with it, as the stored widget will be. */
const QUERIES_PARAMETER = {
  type: "array",
  minItems: 1,
  maxItems: MAX_WIDGET_QUERIES,
  items: { type: "object", description: "queryFeatures' arguments, as you would call it.", additionalProperties: true },
  description: "The widget's queries, in order: their results are r1, r2… in the ui, and a later one may name an earlier one"
    + " (base). Each is asked as a queryFeatures call would be, before the surface is checked.",
};

/** The queries a call in author mode gives, as a widget keeps them; throws what to fix when they are missing or malformed. */
function queriesOf(args: unknown): Widget["queries"] {
  const queries = (args as { queries?: unknown } | null)?.queries;
  if (!Array.isArray(queries) || queries.length === 0 || queries.length > MAX_WIDGET_QUERIES) {
    throw new Error(`queries is missing: give the widget's 1 to ${MAX_WIDGET_QUERIES} queries, queryFeatures' arguments in order, with the ui binding them as r1, r2…`);
  }
  const bad = queries.findIndex((query) => !query || typeof query !== "object" || Array.isArray(query));
  if (bad >= 0) throw new Error(`queries[${bad}] is not queryFeatures' arguments`);
  return queries.map((args: Record<string, unknown>, index) => ({ id: resultId(index + 1), args }));
}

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

/** The widget a call names; throws what to fix when it is missing or malformed. */
function widgetOf(args: unknown): Pick<Widget, "key" | "title" | "purpose" | "follows"> {
  const widget = (args as { widget?: unknown } | null)?.widget;
  if (!widget || typeof widget !== "object") throw new Error("widget is missing: give widget {key, title, purpose} with the surface");
  const { key, title, purpose, follows } = widget as Record<string, unknown>;
  const on = checkRefreshOn(follows, "widget.follows");
  return { key: checkPanelKey(key, "widget"), title: checkPanelTitle(title, "widget"), purpose: checkPurpose(purpose, "widget"), ...(on ? { follows: on } : {}) };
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

/** What one accepted `send_ui` call made, whichever mode made it. */
interface Made {
  readonly messages: AgentToRendererMessage[];
  readonly ui?: string;
  readonly place?: Placement;
  /** Author mode: the widget it makes. */
  readonly widget?: Widget;
  /** The key of the app's widget it opened. */
  readonly opened?: string;
}

/** The Express a call gives, as a string or under `ui`. */
const uiOf = (args: unknown): unknown => typeof args === "string" ? args : (args as { ui?: unknown } | null)?.ui;

interface Submission {
  accepted: AgentToRendererMessage[] | null;
  ui?: string;
  /** The sentence the accepted call said under its surface. */
  said?: string;
  readonly attempts: Attempts;
  readonly results: MapResult[];
  readonly targets: Set<string>;
  readonly called: string[];
  /** What the filters the model set kept of earlier questions. */
  readonly kept: KeptCondition[];
  place?: Placement;
  widget?: Widget;
  opened?: string;
}

export function createMapAgent(options: MapAgentOptions): MapAgent {
  const { catalog, session, intent, connection, mode = "answer" } = options;
  const author = mode === "author";
  // The map is the app's users': a still session offers nothing that moves it, nor a place it alone found.
  if (author && !session.still) throw new Error("A map agent in author mode needs a still session (createMapSession's `still`).");
  const sendUi = answerSendUi(catalog, session.results);
  const base = sendUi.parameters as { properties: Record<string, unknown>; required?: string[] };
  // In a conversation, the app's widgets open by key, with no ui.
  const parametersFor = (widgets: readonly Widget[]) => author
    ? { ...base, properties: { ...base.properties, queries: QUERIES_PARAMETER, widget: WIDGET_PARAMETER }, required: [...base.required ?? [], "queries", "widget"] }
    : widgets.length > 0
      ? { ...base, properties: { ...base.properties, place: PLACE_PARAMETER, widget: openParameter(widgets) }, required: [] }
      : { ...base, properties: { ...base.properties, place: PLACE_PARAMETER } };
  const systemPrompt = buildMapSystemPrompt({
    mode, intent, ...(options.guidance ? { guidance: options.guidance } : {}), sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: catalog.examples,
  });

  const model = modelFor(options.model, connection, "a map agent");

  function buildAgent(turn: MapTurnContext, submission: Submission) {
    const scope = turn.reply && replyScope(session.results, turn.reply.targets);
    const widgets = author ? [] : turn.widgets?.have ?? [];
    const send = new ContractTool({
      name: sendUi.name,
      description: sendUi.description,
      schema: parametersFor(widgets) as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        let made: Made;
        try {
          const opened = author || typeof args === "string" ? undefined : openedOf(args, widgets);
          made = author ? await authored(args) : opened ? await reopened(opened) : answered(args);
          if (scope) {
            const outside = surfaceTargets(made.messages, session.results).find(handle => !scope.allows(handle));
            if (outside) throw new Error(scope.refusal(outside));
          }
        } catch (error) {
          return submission.attempts.refuse(sendUi.name, error, error instanceof SurfaceRefusal ? error.advice : undefined);
        }
        submission.accepted = withFilterActions(made.messages, session.results);
        if (made.ui !== undefined) submission.ui = made.ui;
        if (made.widget) submission.widget = made.widget;
        if (made.opened) submission.opened = made.opened;
        submission.said = sentenceOf(args);
        // Words and choices stay in the chat, and so does everything while the page has no workspace.
        if (made.place && turn.workspace !== undefined && boundResults(made.messages).length > 0) submission.place = made.place;
        // The turn ends here (`endWhen`): the sentence came with the surface.
        return made.widget ? `Widget "${made.widget.key}" accepted.` : "Surface accepted and shown.";
      },
    });

    /** An answer: the surface the call writes, and the panel it asks for. */
    function answered(args: unknown): Made {
      const place = placementOf(args);
      const messages = sendUi.parse(args, turn.surfaceId);
      // A panel asked again on a change shows nothing that the change would not change.
      const unrefreshable = refreshProblem(place?.refreshOn, messages, session.results);
      if (unrefreshable) throw new Error(unrefreshable);
      const ui = uiOf(args);
      return { messages, ...(typeof ui === "string" ? { ui } : {}), ...(place ? { place } : {}) };
    }

    /** One of the app's widgets, by key: made again as the app opens it, under its own key, wherever the model asked for it. */
    async function reopened(widget: Widget): Promise<Made> {
      const made = await openWidget(widget, session, sendUi, turn.surfaceId).catch((error: unknown) => {
        throw new Error(`the widget "${widget.key}" could not be made: ${error instanceof Error ? error.message : String(error)}`);
      });
      return {
        messages: [...made.messages], ui: made.ui, opened: widget.key,
        place: { key: widget.key, title: widget.title, ...(widget.follows ? { refreshOn: widget.follows } : {}) },
      };
    }

    /** Author mode: the widget the call makes, made as the app will open it, its queries asked as the model's own calls would be: in one call. */
    async function authored(args: unknown): Promise<Made> {
      const { follows, ...meta } = widgetOf(args);
      const ui = uiOf(args);
      const made = await openWidget({ queries: queriesOf(args), ui: typeof ui === "string" ? ui : "", ...(follows ? { follows } : {}) },
        session, sendUi, turn.surfaceId, ask);
      const messages = [...made.messages];
      // A new widget takes a key of its own; a changed one keeps its own.
      const revised = turn.widgets?.revise?.key;
      const key = revised ?? meta.key;
      if (!revised && turn.widgets?.have.some((other) => other.key === key)) {
        throw new Error(`widget.key "${key}" is another widget's: choose one of its own`);
      }
      const taken = captureWidget({ ui: made.ui, messages, shows: boundResults(messages), ...(follows ? { follows } : {}) }, { ...meta, key }, session);
      if ("problems" in taken) throw new Error(`it would not hold as a widget:\n${taken.problems.map((problem) => `- ${problem}`).join("\n")}`);
      return { messages, ui: made.ui, widget: taken.widget };
    }

    const tools = session.tools({
      onResult: (result) => submission.results.push(result),
      onTarget: handle => submission.targets.add(handle),
      onKept: kept => submission.kept.push(...kept),
      onCalled: (name, text) => {
        submission.called.push(name);
        options.onCalled?.(name, text.split("\n")[0] ?? "");
      },
    }, scope);

    /** A widget's query, asked as the model's own queryFeatures call would be: its result, or why not. */
    async function ask(query: Readonly<Record<string, unknown>>): Promise<MapResult> {
      const before = submission.results.length;
      const reply = String(await tools.find((tool) => tool.name === "queryFeatures")!.invoke({ ...query }));
      const result = submission.results[before];
      if (!result) throw new Error(reply);
      if (result.unheld) throw new Error(`it matched nothing. ${result.unheld.join(" ")}`);
      return result;
    }

    return createTurnAgent({
      model, systemPrompt, tools: [send, ...tools],
      done: () => submission.accepted !== null,
      onActivity: (activity) => options.onActivity?.(activity),
    });
  }

  return {
    systemPrompt,
    async generate(turn, signal) {
      const submission: Submission = { accepted: null, attempts: new Attempts(), results: [], targets: new Set(), called: [], kept: [] };
      const result = await buildAgent(turn, submission).invoke(
        { messages: [new HumanMessage(buildMapTurnMessage(turn, mode))] },
        signal ? { signal } : undefined,
      );
      const text = submission.accepted ? submission.said ?? "" : lastText(result.messages as BaseMessage[]).trim();
      if (submission.accepted === null && submission.attempts.exhausted) {
        throw new TurnError(`The model could not produce a surface this app accepts within ${MAX_ATTEMPTS} attempts.`, submission.attempts.reasons.at(-1));
      }
      if (!text && submission.accepted === null) {
        throw new TurnError("The turn ended with neither an answer nor a surface.");
      }
      const bound = submission.accepted ? boundResults(submission.accepted) : [];
      const displayed = submission.accepted ? surfaceTargets(submission.accepted, session.results) : [];
      const earlier = bound.filter((id) => !submission.results.some((result) => result.id === id))
        .map((id) => session.results.get(id)).filter((result): result is MapResult => result !== undefined);
      return {
        text,
        surface: submission.accepted ?? [],
        ...(submission.accepted && submission.ui ? { ui: submission.ui } : {}),
        results: [...submission.results, ...earlier],
        targets: displayed.length ? displayed : [...submission.targets],
        called: submission.called,
        // What a surface presents is what it binds, and the map it filtered; a sentence rests on every query of the turn.
        kept: [...submission.results.filter((result) => !submission.accepted || bound.includes(result.id)).flatMap((result) => result.kept ?? []), ...submission.kept]
          .filter((entry, index, all) => all.findIndex((other) => other.from === entry.from && other.where === entry.where) === index),
        ...(submission.accepted && submission.place ? { place: submission.place } : {}),
        ...(submission.accepted && submission.widget ? { widget: submission.widget } : {}),
        ...(submission.accepted && submission.opened ? { opened: submission.opened } : {}),
      };
    },
  };
}
