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
 * and the surface binds a result — words and choices stay in the chat.
 */

import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, sentenceOf, SurfaceRefusal, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { filterApi } from "@agentic-workspace/a2ui/filter.js";
import { componentsOf, eventNames } from "@agentic-workspace/a2ui/tree.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ContractTool, ANY_ARGUMENTS, lastText, type TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import { Attempts, createTurnAgent, MAX_ATTEMPTS, modelFor } from "@agentic-workspace/core/model/turn-agent.js";
import { TurnError } from "./turn-error.js";

export { TurnError };
import { replyScope, type KeptCondition, type MapResult } from "@agentic-workspace/map/results.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { REFRESH_ON, type RefreshOn } from "../ui/workspace.js";
import { knownActions } from "./actions.js";
import { filterOptionChecks, withFilterActions } from "./filter-control.js";
import { buildMapSystemPrompt, buildMapTurnMessage, type MapTurnContext } from "./map-prompt.js";
import { boundResults, resultBindingChecks, surfaceTargets } from "./result-bindings.js";

export interface MapAgentOptions {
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
  /** What the surface's data model holds: this turn's results, in order, then any earlier one it binds. */
  readonly results: readonly MapResult[];
  /** What this answer presents, or the successful operations behind a text answer. Never the incidental map focus. */
  readonly targets: readonly string[];
  readonly called: readonly string[];
  /** Conditions of earlier questions that what this answer presents keeps (`MapResult.kept`). */
  readonly kept: readonly KeptCondition[];
  /** The workspace panel the surface goes to, when the model asked for one and the Host gave it. */
  readonly place?: Placement;
}

/** A workspace panel, as the model names it. */
export interface Placement {
  readonly key: string;
  readonly title: string;
  /** Ask its results again when their layer's filter changes, or the view. */
  readonly refreshOn?: readonly RefreshOn[];
}

const PLACE_KEY = /^[a-z][a-z0-9-]{0,31}$/;
const PLACE_TITLE_LIMIT = 60;

const PLACE_PARAMETER = {
  type: "object",
  description: "Show the surface in a workspace panel beside the map instead of the chat. A key already in the workspace is replaced.",
  properties: {
    key: { type: "string", description: "What the panel is for, as a short lowercase slug: letters, digits and hyphens." },
    title: { type: "string", description: `The panel's title, in the user's language; at most ${PLACE_TITLE_LIMIT} characters.` },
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

/** The placement a call asks for; throws what to fix when it is malformed. */
function placementOf(args: unknown): Placement | undefined {
  const place = (args as { place?: unknown } | null)?.place;
  if (place === undefined || place === null) return undefined;
  const { key, title, refreshOn } = place as { key?: unknown; title?: unknown; refreshOn?: unknown };
  if (typeof key !== "string" || !PLACE_KEY.test(key)) {
    throw new Error(`place.key ${JSON.stringify(key)} is not a short lowercase slug of letters, digits and hyphens starting with a letter`);
  }
  if (typeof title !== "string" || !title.trim() || title.trim().length > PLACE_TITLE_LIMIT) {
    throw new Error(`place.title must be a title of 1 to ${PLACE_TITLE_LIMIT} characters`);
  }
  if (refreshOn !== undefined && !(Array.isArray(refreshOn) && refreshOn.every((each) => (REFRESH_ON as readonly unknown[]).includes(each)))) {
    throw new Error(`place.refreshOn takes some of ${JSON.stringify(REFRESH_ON)}, or is left out`);
  }
  const on = REFRESH_ON.filter((each) => Array.isArray(refreshOn) && refreshOn.includes(each));
  return { key, title: title.trim(), ...(on.length > 0 ? { refreshOn: on } : {}) };
}

export interface MapAgent {
  readonly systemPrompt: string;
  generate(turn: MapTurnContext, signal?: AbortSignal): Promise<MapTurnOutcome>;
}

interface Submission {
  accepted: AgentToRendererMessage[] | null;
  /** The sentence the accepted call said under its surface. */
  said?: string;
  readonly attempts: Attempts;
  readonly results: MapResult[];
  readonly targets: Set<string>;
  readonly called: string[];
  /** What the filters the model set kept of earlier questions. */
  readonly kept: KeptCondition[];
  place?: Placement;
}

export function createMapAgent(options: MapAgentOptions): MapAgent {
  const { catalog, session, intent, connection } = options;
  const sendUi = createSendUi(catalog.catalog, {
    macros: catalog.macros,
    checks: [...resultBindingChecks(session.results, catalog), ...catalog.checks, filterOptionChecks(session.results), knownActions],
  });
  const base = sendUi.parameters as { properties: Record<string, unknown> };
  const parameters = { ...base, properties: { ...base.properties, place: PLACE_PARAMETER } };
  const systemPrompt = buildMapSystemPrompt({ intent, ...(options.guidance ? { guidance: options.guidance } : {}), sendTool: sendUi.name, uiContract: sendUi.prompt, shapes: catalog.examples });

  const model = modelFor(options.model, connection, "a map agent");

  function buildAgent(turn: MapTurnContext, submission: Submission) {
    const scope = turn.reply && replyScope(session.results, turn.reply.targets);
    const send = new ContractTool({
      name: sendUi.name,
      description: sendUi.description,
      schema: parameters as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        let messages: AgentToRendererMessage[];
        let place: Placement | undefined;
        try {
          place = placementOf(args);
          messages = sendUi.parse(args, turn.surfaceId);
          // A panel asked again on a change shows nothing that the change would not change.
          const bound = boundResults(messages).map((id) => session.results.get(id));
          const fixed = place?.refreshOn?.includes("filter") ? bound.filter((result) => result && result.layerFilter === undefined) : [];
          if (fixed.length > 0) {
            throw new Error(`place.refreshOn: ${fixed.map((result) => result!.id).join(", ")} ran within a base or ignoring the layer's filter, so a new filter cannot`
              + " ask it again. Bind results queried inside the layer's filter, or leave refreshOn out.");
          }
          // Its own click would ask it again, and it would show only what was chosen.
          const components = componentsOf(messages);
          if (place?.refreshOn?.includes("filter")
            && (eventNames(components).includes("setLayerFilter") || components.some((component) => component.component === filterApi.name))) {
            throw new Error("place.refreshOn: the surface sets a layer's filter, so a panel asked again on the filter would be asked again"
              + ' on its own click and show only what was chosen. Leave "filter" out: the panel marks what the filter is set to.');
          }
          const still = place?.refreshOn?.includes("view") ? bound.filter((result) => result && !result.view) : [];
          if (still.length > 0) {
            throw new Error(`place.refreshOn: ${still.map((result) => result!.id).join(", ")} did not run inside the view (spatial view), so moving the view`
              + ' cannot change it. Query with spatial {"view": true} for a panel that follows the view, or leave "view" out.');
          }
          if (scope) {
            const outside = surfaceTargets(messages, session.results).find(handle => !scope.allows(handle));
            if (outside) throw new Error(scope.refusal(outside));
          }
        } catch (error) {
          return submission.attempts.refuse(sendUi.name, error, error instanceof SurfaceRefusal ? error.advice : undefined);
        }
        submission.accepted = withFilterActions(messages, session.results);
        submission.said = sentenceOf(args);
        // Words and choices stay in the chat, and so does everything while the page has no workspace.
        if (place && turn.workspace !== undefined && boundResults(messages).length > 0) submission.place = place;
        // The turn ends here (`endWhen`): the sentence came with the surface.
        return "Surface accepted and shown.";
      },
    });

    const tools = session.tools({
      onResult: (result) => submission.results.push(result),
      onTarget: handle => submission.targets.add(handle),
      onKept: kept => submission.kept.push(...kept),
      onCalled: (name, text) => {
        submission.called.push(name);
        options.onCalled?.(name, text.split("\n")[0] ?? "");
      },
    }, scope);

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
        { messages: [new HumanMessage(buildMapTurnMessage(turn))] },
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
        results: [...submission.results, ...earlier],
        targets: displayed.length ? displayed : [...submission.targets],
        called: submission.called,
        // What a surface presents is what it binds, and the map it filtered; a sentence rests on every query of the turn.
        kept: [...submission.results.filter((result) => !submission.accepted || bound.includes(result.id)).flatMap((result) => result.kept ?? []), ...submission.kept]
          .filter((entry, index, all) => all.findIndex((other) => other.from === entry.from && other.where === entry.where) === index),
        ...(submission.accepted && submission.place ? { place: submission.place } : {}),
      };
    },
  };
}
