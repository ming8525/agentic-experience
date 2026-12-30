/**
 * The surface agent: makes one saved surface for the app's author, from
 * the builder's instructions and the Host's brief (`surface-prompt.ts`), on the harness it shares with the app agent
 * (`surface-turn.ts`). The builder drafts every surface with it.
 *
 * Its `send_ui` names the surface and comes with the data the surface binds,
 * whose queries are asked as the model's own calls would be, in the one call:
 * one model request per surface, and a system prompt that is the same for
 * every surface of an app, so it is cached. The call is refused unless the
 * surface kernel captures a saved surface from it that holds on any day
 * (`surface-kernel.ts`). Its session is still, so the tools that change the map
 * are not offered.
 *
 * Each surface accepted is measured on the results it opened with (`measureSurface`).
 * A flag is advice, never a refusal, given once (`SurfaceRun.advise`): the model
 * may send the surface again, or answer in a sentence to keep it, as a thin
 * surface may be true only today. The surface made comes back with its measure and
 * the flags it was advised on, and is reported only while someone listens
 * (`core/model/surface-measures.ts`).
 */

import { expressOf, SEND_UI_TOOL, SurfaceRefusal, type SendUi } from "@agentic-workspace/a2ui/express.js";
import {
  MAX_PANEL_TITLE, MAX_SURFACE_PURPOSE, MAX_SURFACE_DATA, WATCH, SURFACE_ICONS, checkIcon, checkPanelKey, checkPanelTitle, checkPurpose, checkWatch, type SavedSurface,
} from "@agentic-workspace/definition/app-definition.js";
import { bindsLayers } from "@agentic-workspace/map/data-model.js";
import { dataId } from "@agentic-workspace/map/handles.js";
import type { ReadingQuestion } from "@agentic-workspace/map/results.js";
import type { UsageLabel } from "@agentic-workspace/core/model/model-usage.js";
import { reportSurfaceMeasure, surfaceMeasuresWatched, type SurfaceFlag, type SurfaceMeasure } from "@agentic-workspace/core/model/surface-measures.js";
import { buttonProblems, drawProblems, newQuestions, numbersOf, queryProblems, stillSaid, writtenWhole } from "./surface-change.js";
import { captureSavedSurface, daysHeld, measureDrawn, measureProse, MOSTLY_NULL_SHARE, openSurface, PROSE_WORDS, withProse } from "./surface-kernel.js";
import { createSurfaceTurn, type SurfaceTurnOptions } from "./surface-turn.js";
import { buildSurfaceSystemPrompt, buildSurfaceTurnMessage, type SurfaceRequest } from "./surface-prompt.js";

export type { SurfaceRequest };

/** What names a saved surface, beside its ui and data. */
const NAMED_PARAMETERS = {
  key: { type: "string", description: "What the surface shows, as a short lowercase slug: letters, digits and hyphens." },
  title: { type: "string", description: `Its tab, in the language of the instructions; at most ${MAX_PANEL_TITLE} characters.` },
  purpose: { type: "string", description: `What it answers, in one sentence; at most ${MAX_SURFACE_PURPOSE} characters.` },
  watch: {
    type: "array",
    items: { type: "string", enum: [...WATCH] },
    description: "layerFilter: it is asked again whenever its layer's filter changes — only for results queried inside the layer's filter"
      + " (no ignoreFilter). view: again whenever the view comes to rest somewhere new — only for results queried with spatial view."
      + " selection: again whenever the map's selection changes — only for results queried with selection or spatial selection.",
  },
  icon: { type: "string", enum: [...SURFACE_ICONS], description: "What it is drawn as where it shows as an icon, by what it shows; left out, the app picks one from what it draws." },
};

/** The data a saved surface binds, asked with it, as the stored surface will be. */
const DATA_PARAMETER = {
  type: "array",
  maxItems: MAX_SURFACE_DATA,
  items: {
    type: "object",
    properties: {
      id: { type: "string", description: "d1, d2… in order; may be left out." },
      query: { type: "object", description: "queryFeatures' arguments, as you would call it.", additionalProperties: true },
    },
    required: ["query"],
    additionalProperties: false,
  },
  description: "The surface's data, in order: their results are d1, d2… in the ui. Each query stands alone, naming no other:"
    + " one about another's features copies its conditions. Each is asked as a queryFeatures call would be, before the surface is checked. Empty only for a surface"
    + " that binds nothing but the map's layers.",
};

/** `send_ui`'s parameters for a saved surface: its ui, its data and what names it. */
export function surfaceSendParameters(sendUi: SendUi): object {
  const base = sendUi.parameters as { properties: Record<string, unknown>; required?: string[] };
  return {
    ...base, properties: { ...base.properties, data: DATA_PARAMETER, ...NAMED_PARAMETERS },
    required: [...base.required ?? [], "data", "key", "title", "purpose"],
  };
}

/** The data a call gives, as a saved surface keeps it; throws what to fix when it is missing or malformed. Its ui decides whether none will do. */
function dataOf(args: unknown): SavedSurface["data"] {
  const { data, ui } = (args ?? {}) as { data?: unknown; ui?: unknown };
  const least = typeof ui === "string" && bindsLayers(ui) ? 0 : 1;
  if (!Array.isArray(data) || data.length < least || data.length > MAX_SURFACE_DATA) {
    throw new Error(`data is missing: give the surface's 1 to ${MAX_SURFACE_DATA} queries, each {query: queryFeatures' arguments}, in order, with the ui binding them as d1, d2…`
      + " (none only for a surface that binds nothing but the map's layers)");
  }
  return data.map((entry: unknown, index) => {
    const id = dataId(index + 1);
    const { id: given, query } = (entry && typeof entry === "object" && !Array.isArray(entry) ? entry : {}) as { id?: unknown; query?: unknown };
    if (!query || typeof query !== "object" || Array.isArray(query)) throw new Error(`data[${index}].query is not queryFeatures' arguments`);
    if (given !== undefined && given !== id) throw new Error(`data[${index}].id must be "${id}": data is numbered in order`);
    return { id, query: query as Record<string, unknown> };
  });
}

/** What a call names the surface; throws what to fix when it is missing or malformed. */
function namedOf(args: unknown): Pick<SavedSurface, "key" | "title" | "purpose" | "watch" | "icon"> {
  const { key, title, purpose, watch, icon } = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const on = checkWatch(watch, "watch");
  const drawn = checkIcon(icon, "icon");
  return {
    key: checkPanelKey(key, SEND_UI_TOOL), title: checkPanelTitle(title, SEND_UI_TOOL), purpose: checkPurpose(purpose, SEND_UI_TOOL),
    ...(on ? { watch: on } : {}), ...(drawn ? { icon: drawn } : {}),
  };
}

export interface SurfaceAgentOptions extends SurfaceTurnOptions {
  /** Whose requests its turns are, for the usage record: the builder's unless said. */
  readonly usage?: UsageLabel;
}

/** A surface made, with what the model said of it; or only what it said, when it made none. */
export interface SurfaceOutcome {
  readonly text: string;
  readonly saved?: SavedSurface;
  /** What its results held when it was made. */
  readonly measure?: SurfaceMeasure;
  /** The flags it was advised on and sent again for; the measure says whether it still has them. */
  readonly advised?: readonly SurfaceFlag[];
  /** Advised and kept as it was sent: what the model answered the advice. */
  readonly kept?: string;
  /**
   * What its queries' comparisons would have its users asked (`MapResult.unasked`), which a still session asks no one: its
   * author is asked instead, and the surface is held until they answer. No model is told it.
   */
  readonly unasked?: readonly ReadingQuestion[];
}

const FLAG_WORDS: Readonly<Record<"empty" | "single" | "mostlyNull", string>> = {
  empty: "matched nothing",
  single: "holds a single value",
  mostlyNull: "is empty in most rows",
};

/**
 * Advice on a surface accepted with flags: what each result showed, by handle and column, never a value, and what it says
 * in words bound to no data. None when it has none.
 */
export function measureAdvice(measure: SurfaceMeasure): string | undefined {
  if (measure.flags.length === 0) return undefined;
  const results = measureLines({ ...measure, prose: undefined });
  const words = measureLines({ results: [], flags: [], ...(measure.prose ? { prose: measure.prose } : {}) });
  return [
    ...(results.length > 0 ? ["The surface would hold, but it may show its users little:", ...results.map((line) => `- ${line}`)] : []),
    ...(words.length > 0 ? ["The surface would hold, but it says more in words than a panel needs:", ...words.map((line) => `- ${line}`)] : []),
    "Send it again, changed, if"
      + (results.length > 0 ? " a different query shows more (another field, a wider condition, a column left out)" : "")
      + (results.length > 0 && words.length > 0 ? ", or" : "")
      + (words.length > 0 ? " fewer words say what is needed: its header shows its title, which with its labels says what"
        + " it shows, and a label says what an input is for, so keep one short line or none" : "")
      + "; this is the only advice you get."
      + " If it is right as it is — a thin result may be true only today — answer in one sentence and it is kept as you sent it.",
  ].join("\n");
}

/** Each flag of a surface's results, a line each, naming the result, its columns and how much they hold; then its words'. */
export function measureLines({ results, prose }: SurfaceMeasure): string[] {
  return [...results.flatMap((result) => result.flags.map((flag) => {
    if (flag === "empty") return `${result.id} ${FLAG_WORDS.empty}.`;
    if (flag === "single") {
      const one = result.columns.filter((column) => column.distinct === 1 && column.nullShare === 0).map((column) => `"${column.name}"`);
      return result.grouped && result.total === 1 ? `${result.id} is a breakdown of one group.` : `${result.id}'s ${one.join(", ")} ${FLAG_WORDS.single} in all ${result.rows} rows.`;
    }
    const empty = result.columns.filter((column) => column.nullShare > MOSTLY_NULL_SHARE).map((column) => `"${column.name}" (${Math.round(column.nullShare * 100)}%)`);
    return `${result.id}'s ${empty.join(", ")} ${FLAG_WORDS.mostlyNull}.`;
  })),
  ...(prose && prose.words > PROSE_WORDS ? [`Its words bound to no data come to ${prose.words}, more than ${PROSE_WORDS}: ${prose.said.map((text) => JSON.stringify(text)).join(", ")}.`] : []),
  ...(prose?.repeated ?? []).map(({ words, in: other }) => `It says "${words}…" as "${other}" does: say it in one surface, or none.`)];
}

export interface SurfaceAgent {
  readonly systemPrompt: string;
  generate(request: SurfaceRequest, signal?: AbortSignal): Promise<SurfaceOutcome>;
}

export function createSurfaceAgent(options: SurfaceAgentOptions): SurfaceAgent {
  const { session } = options;
  // The map is the app's users': a still session offers nothing that moves it, nor a place it alone found.
  if (!session.still) throw new Error("A surface agent needs a still session (createMapSession's `still`).");
  const agent = createSurfaceTurn(options, "a surface agent", options.usage ?? { conversation: "builder", agent: "surface" });
  const { sendUi } = agent;
  const parameters = surfaceSendParameters(sendUi);
  const systemPrompt = buildSurfaceSystemPrompt({
    intent: options.intent, ...(options.guidance ? { guidance: options.guidance } : {}), sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: options.catalog.examples,
  });

  return {
    systemPrompt,
    async generate(request, signal) {
      // What the surface advice was given on held, before it was sent again.
      let firstFlags: readonly SurfaceFlag[] = [];
      const { change, revise } = request;
      const { layers } = session.port;
      // A day the surface to change holds already stays; one its author's choice brings is theirs too.
      const days = change?.days ?? (revise ? daysHeld(revise, layers) : new Set<string>());
      const listed = (problems: readonly string[]) => problems.map((problem) => `- ${problem}`).join("\n");
      const asksNew = (questions: readonly ReadingQuestion[]) => (change ? newQuestions(change, questions) : questions);
      const played = await agent.play<{ readonly saved: SavedSurface; readonly measure: SurfaceMeasure; readonly unasked: readonly ReadingQuestion[] }>({
        message: buildSurfaceTurnMessage(!change && days.size > 0 ? { ...request, holdsDays: true } : request),
        parameters,
        /** The surface the call makes, opened as the app will open it, its queries asked as the model's own calls would be: in one call. */
        accept: async (args, ask) => {
          // The session's result each of its data was asked as: what is said of them names them as the model wrote them, d1, d2….
          const named = new Map<string, string>();
          const ours = (text: string) => text.replace(/\br\d+\b/g, (id) => named.get(id) ?? id);
          try {
            const { watch, ...meta } = namedOf(args);
            const ui = expressOf(args);
            const data = dataOf(args);
            const off = change ? queryProblems(change, data, layers) : [];
            if (off.length > 0) throw new Error(`its queries are not those given:\n${listed(off)}`);
            const drawn = await openSurface({ data, ui: typeof ui === "string" ? ui : "", ...(watch ? { watch } : {}), mode: "live" }, {
              session, sendUi, surfaceId: request.surfaceId,
              // One the Host wrote is asked as the app will: no model's question, nor its to repair.
              ask: (query, replacing) => (change && writtenWhole(change, named.size) ? undefined : ask(query, replacing)),
              onAsked: (result) => { named.set(result.id, dataId(named.size + 1)); },
            });
            // A new surface takes a key of its own; a changed one keeps its own.
            const key = request.revise?.key ?? meta.key;
            if (!request.revise && request.have.some((other) => other.key === key)) {
              throw new Error(`key "${key}" is another surface's: choose one of its own`);
            }
            // A changed one keeps its icon unless it was given another.
            const icon = (change && revise?.icon) ?? meta.icon ?? revise?.icon;
            const taken = captureSavedSurface(drawn, { ...meta, key, ...(watch ? { watch } : {}), ...(icon ? { icon } : {}) }, session, { days, ...(change ? { stated: numbersOf(change) } : {}) });
            if ("problems" in taken) throw new Error(`it would not hold as a saved surface:\n${listed(taken.problems)}`);
            // Data its ui binds nowhere is not saved: a query left out.
            const left = change ? [...queryProblems(change, taken.saved.data, layers), ...buttonProblems(change, drawn.messages, layers), ...drawProblems(change, drawn.messages),
              ...(change.open.size === 0 && JSON.stringify(watch ?? []) !== JSON.stringify(revise?.watch ?? []) ? [`watch is to stay ${JSON.stringify(revise?.watch ?? [])}`] : [])] : [];
            if (left.length > 0) throw new Error(`it is not the change asked:\n${listed(left)}`);
            const measure = withProse(measureDrawn(drawn, session), measureProse(taken.saved.ui));
            return {
              messages: drawn.messages, ui: drawn.ui, saved: taken.saved,
              measure: { ...measure, results: measure.results.map((result) => ({ ...result, id: ours(result.id) })) },
              unasked: asksNew([...new Map(drawn.shows.flatMap((id) => session.results.get(id)?.unasked ?? []).map((question) => [JSON.stringify(question), question])).values()]),
            };
          } catch (error) {
            const said = ours(error instanceof Error ? error.message : String(error));
            throw error instanceof SurfaceRefusal ? new SurfaceRefusal(said, error.advice && ours(error.advice)) : new Error(said);
          }
        },
        acceptedReply: (made) => `Surface "${made.saved.key}" accepted.`,
        advise: (made) => {
          // One asked to change nothing else is not advised to show more: only of words that still say what is no longer fixed.
          if (change) {
            const said = stillSaid(change.values, { title: made.saved.title, purpose: made.saved.purpose, messages: made.messages });
            return said.length === 0 ? undefined : `The surface would hold, but:\n${listed(said)}\nSend it again with those words changed. If one is right as it is, saying something else, answer in one sentence and it is kept as you sent it. This is the only advice you get.`;
          }
          const advice = measureAdvice(made.measure);
          if (advice) firstFlags = made.measure.flags;
          return advice;
        },
      }, systemPrompt, signal);
      if (!played.made) return { text: played.text };
      const { saved, measure, unasked } = played.made;
      const advised = played.advised?.sentAgain ? firstFlags : undefined;
      if (surfaceMeasuresWatched()) reportSurfaceMeasure({ key: saved.key, title: saved.title, ...measure, ...(advised ? { advised } : {}) });
      const kept = played.advised?.reply;
      return { text: played.text, saved, measure, ...(advised ? { advised } : {}), ...(kept ? { kept } : {}), ...(unasked.length > 0 ? { unasked } : {}) };

    },
  };
}
