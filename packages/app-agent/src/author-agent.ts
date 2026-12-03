/**
 * The app's widget-authoring agent: makes one widget for the app's author,
 * from their instructions, on the harness it shares with the answer agent
 * (`surface-turn.ts`). The builder drafts every widget with it.
 *
 * Its `send_ui` names the widget and comes with the queries the surface binds,
 * which are asked as the model's own calls would be, in the one call: one model
 * request per widget, and a system prompt that is the same for every widget of
 * an app, so it is cached. The call is refused unless the source kernel
 * captures a widget from it that holds on any day (`source.ts`). Its session is
 * still, so the tools that change the map are not offered.
 *
 * Each widget accepted is measured on the results it opened with (`measureSource`).
 * A flag is advice, never a refusal, given once (`SurfaceRun.advise`): the model
 * may send the widget again, or answer in a sentence to keep it, as a thin
 * widget may be true only today. The widget made comes back with its measure and
 * the flags it was advised on, and is reported only while someone listens
 * (`core/model/surface-measures.ts`).
 */

import type { SendUi } from "@agentic-workspace/a2ui/express.js";
import {
  MAX_PANEL_TITLE, MAX_WIDGET_PURPOSE, MAX_WIDGET_QUERIES, REFRESH_ON, WIDGET_ICONS, checkIcon, checkPanelKey, checkPanelTitle, checkPurpose, checkRefreshOn, type Widget,
} from "@agentic-workspace/definition/app-definition.js";
import { resultId } from "@agentic-workspace/map/results.js";
import { reportWidgetMeasure, widgetMeasuresWatched, type SourceFlag, type SourceMeasure } from "@agentic-workspace/core/model/surface-measures.js";
import { captureWidget, measureOpened, MOSTLY_NULL_SHARE, openSource } from "./surface-kernel.js";
import { createSurfaceAgent, type SurfaceAgentOptions } from "./surface-turn.js";
import { buildWidgetSystemPrompt, buildWidgetTurnMessage, type WidgetRequest } from "./author-prompt.js";

export type { WidgetRequest };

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
    icon: { type: "string", enum: [...WIDGET_ICONS], description: "What it is drawn as where it shows as an icon, by what it shows; left out, the app picks one from what it draws." },
  },
  required: ["key", "title", "purpose"],
  additionalProperties: false,
};

/** The queries a widget's surface binds, asked with it, as the stored widget will be. */
const QUERIES_PARAMETER = {
  type: "array",
  minItems: 1,
  maxItems: MAX_WIDGET_QUERIES,
  items: { type: "object", description: "queryFeatures' arguments, as you would call it.", additionalProperties: true },
  description: "The widget's queries, in order: their results are r1, r2… in the ui, and a later one may name an earlier one"
    + " (base). Each is asked as a queryFeatures call would be, before the surface is checked.",
};

/** `send_ui`'s parameters for a widget: the surface, its queries and its name. */
export function widgetSendParameters(sendUi: SendUi): object {
  const base = sendUi.parameters as { properties: Record<string, unknown>; required?: string[] };
  return { ...base, properties: { ...base.properties, queries: QUERIES_PARAMETER, widget: WIDGET_PARAMETER }, required: [...base.required ?? [], "queries", "widget"] };
}

/** The queries a call gives, as a widget keeps them; throws what to fix when they are missing or malformed. */
function queriesOf(args: unknown): Widget["queries"] {
  const queries = (args as { queries?: unknown } | null)?.queries;
  if (!Array.isArray(queries) || queries.length === 0 || queries.length > MAX_WIDGET_QUERIES) {
    throw new Error(`queries is missing: give the widget's 1 to ${MAX_WIDGET_QUERIES} queries, queryFeatures' arguments in order, with the ui binding them as r1, r2…`);
  }
  const bad = queries.findIndex((query) => !query || typeof query !== "object" || Array.isArray(query));
  if (bad >= 0) throw new Error(`queries[${bad}] is not queryFeatures' arguments`);
  return queries.map((args: Record<string, unknown>, index) => ({ id: resultId(index + 1), args }));
}

/** The widget a call names; throws what to fix when it is missing or malformed. */
function namedOf(args: unknown): Pick<Widget, "key" | "title" | "purpose" | "follows" | "icon"> {
  const widget = (args as { widget?: unknown } | null)?.widget;
  if (!widget || typeof widget !== "object") throw new Error("widget is missing: give widget {key, title, purpose} with the surface");
  const { key, title, purpose, follows, icon } = widget as Record<string, unknown>;
  const on = checkRefreshOn(follows, "widget.follows");
  const drawn = checkIcon(icon, "widget.icon");
  return { key: checkPanelKey(key, "widget"), title: checkPanelTitle(title, "widget"), purpose: checkPurpose(purpose, "widget"), ...(on ? { follows: on } : {}), ...(drawn ? { icon: drawn } : {}) };
}

/** The Express a call gives, as a string or under `ui`. */
const uiOf = (args: unknown): unknown => typeof args === "string" ? args : (args as { ui?: unknown } | null)?.ui;

export type WidgetAgentOptions = SurfaceAgentOptions;

/** A widget made, with what the model said of it; or only what it said, when it made none. */
export interface WidgetOutcome {
  readonly text: string;
  readonly widget?: Widget;
  /** What its results held when it was made. */
  readonly measure?: SourceMeasure;
  /** The flags it was advised on and sent again for; the measure says whether it still has them. */
  readonly advised?: readonly SourceFlag[];
  /** Advised and kept as it was sent: what the model answered the advice. */
  readonly kept?: string;
}

const FLAG_WORDS: Readonly<Record<SourceFlag, string>> = {
  empty: "matched nothing",
  single: "holds a single value",
  mostlyNull: "is empty in most rows",
};

/**
 * Advice on a widget accepted with flags: what each result showed, by handle and column, never a value. None when
 * it has none.
 */
export function measureAdvice(measure: SourceMeasure): string | undefined {
  if (measure.flags.length === 0) return undefined;
  return [
    "The widget would hold, but it may show its users little:",
    ...measureLines(measure).map((line) => `- ${line}`),
    "Send it again, changed, if a different query shows more (another field, a wider condition, a column left out); this is the only advice you get."
      + " If it is right as it is — a thin result may be true only today — answer in one sentence and it is kept as you sent it.",
  ].join("\n");
}

/** Each flag of a widget's results, a line each, naming the result, its columns and how much they hold. */
export function measureLines({ results }: SourceMeasure): string[] {
  return results.flatMap((result) => result.flags.map((flag) => {
    if (flag === "empty") return `${result.id} ${FLAG_WORDS.empty}.`;
    if (flag === "single") {
      const one = result.columns.filter((column) => column.distinct === 1 && column.nullShare === 0).map((column) => `"${column.name}"`);
      return result.grouped && result.total === 1 ? `${result.id} is a breakdown of one group.` : `${result.id}'s ${one.join(", ")} ${FLAG_WORDS.single} in all ${result.rows} rows.`;
    }
    const empty = result.columns.filter((column) => column.nullShare > MOSTLY_NULL_SHARE).map((column) => `"${column.name}" (${Math.round(column.nullShare * 100)}%)`);
    return `${result.id}'s ${empty.join(", ")} ${FLAG_WORDS.mostlyNull}.`;
  }));
}

export interface WidgetAgent {
  readonly systemPrompt: string;
  generate(request: WidgetRequest, signal?: AbortSignal): Promise<WidgetOutcome>;
}

export function createWidgetAgent(options: WidgetAgentOptions): WidgetAgent {
  const { session } = options;
  // The map is the app's users': a still session offers nothing that moves it, nor a place it alone found.
  if (!session.still) throw new Error("A widget agent needs a still session (createMapSession's `still`).");
  const agent = createSurfaceAgent(options, "a widget agent", { conversation: "builder", agent: "widget" });
  const { sendUi } = agent;
  const parameters = widgetSendParameters(sendUi);
  const systemPrompt = buildWidgetSystemPrompt({
    intent: options.intent, ...(options.guidance ? { guidance: options.guidance } : {}), sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: options.catalog.examples,
  });

  return {
    systemPrompt,
    async generate(request, signal) {
      // What the widget advice was given on held, before it was sent again.
      let firstFlags: readonly SourceFlag[] = [];
      const played = await agent.play<{ readonly widget: Widget; readonly measure: SourceMeasure }>({
        message: buildWidgetTurnMessage(request),
        parameters,
        /** The widget the call makes, opened as the app will open it, its queries asked as the model's own calls would be: in one call. */
        accept: async (args, ask) => {
          const { follows, ...meta } = namedOf(args);
          const ui = uiOf(args);
          const made = await openSource({ queries: queriesOf(args), ui: typeof ui === "string" ? ui : "", ...(follows ? { follows } : {}) },
            { session, sendUi, surfaceId: request.surfaceId, ask });
          // A new widget takes a key of its own; a changed one keeps its own.
          const key = request.revise?.key ?? meta.key;
          if (!request.revise && request.have.some((other) => other.key === key)) {
            throw new Error(`widget.key "${key}" is another widget's: choose one of its own`);
          }
          // A changed one keeps its icon unless it was given another.
          const icon = meta.icon ?? request.revise?.icon;
          const taken = captureWidget(made, { ...meta, key, ...(follows ? { follows } : {}), ...(icon ? { icon } : {}) }, session);
          if ("problems" in taken) throw new Error(`it would not hold as a widget:\n${taken.problems.map((problem) => `- ${problem}`).join("\n")}`);
          return { messages: made.messages, ui: made.ui, widget: taken.widget, measure: measureOpened(made, session) };
        },
        acceptedReply: (made) => `Widget "${made.widget.key}" accepted.`,
        advise: (made) => {
          const advice = measureAdvice(made.measure);
          if (advice) firstFlags = made.measure.flags;
          return advice;
        },
      }, systemPrompt, signal);
      if (!played.made) return { text: played.text };
      const { widget, measure } = played.made;
      const advised = played.advised?.sentAgain ? firstFlags : undefined;
      if (widgetMeasuresWatched()) reportWidgetMeasure({ key: widget.key, title: widget.title, ...measure, ...(advised ? { advised } : {}) });
      const kept = played.advised?.reply;
      return { text: played.text, widget, measure, ...(advised ? { advised } : {}), ...(kept ? { kept } : {}) };
    },
  };
}
