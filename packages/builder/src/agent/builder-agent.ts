/**
 * One turn of the builder's conversation: the model reads the map and the
 * definition so far, and writes the definition with its tools.
 *
 * The harness is the app's (deepagents, the filesystem middleware narrowed to
 * `read_file`, the ArcGIS transport), not a hand-written loop. Two tools would
 * fit in twenty lines of loop, but the transport's quirks — no reasoning
 * replayed between rounds, the tool-call shapes it accepts — are handled and
 * tested once, there, and the builder is meant to grow into the same kind of
 * agent the app has.
 *
 * The tools are where the rules are kept: the limits are the ones a saved
 * definition is checked against (`checkIntent`, `checkTitle`, `checkCatalogs`, `checkStarters`), so nothing the
 * conversation writes can fail at save; with no map open there is nothing
 * to write an intent about, so every write refuses; and an app is first
 * written whole (`writeApp`), so the tools that write one part refuse until
 * the draft has an intent written for the open map — none yet, or one for the
 * map it was on before. Whole, it comes with the widgets the app opens with:
 * its parts are written first, so the preview opens at once, and its widgets
 * are made as `draftWidget` makes them, each written as it lands. Every write
 * is a change with an Undo (`builder-changes.ts`); Save is the author's one
 * confirmation.
 *
 * Widgets are made by the app's own assistant, not by this one: `draftWidget`
 * runs the app's agent in author mode, once per widget asked and all at once, (`app-agent/map-agent.ts`) on a session
 * of the open map that leaves it still, given the definition and the
 * instructions only, never this conversation. What it accepts is held to what
 * a widget must be — nothing true only today — and is written to the draft at
 * once, like any part, with an Undo; the preview then opens it as the app will.
 * Widgets all written end the turn with the app's assistant's sentences: the
 * change's card shows what was written, so the builder has nothing to add.
 *
 * A turn ends in words, in a surface the model writes (`send_ui`, for a
 * question with choices; its buttons only ask), or in the app written whole
 * with every widget made, which its sentence came with (`endWhen`).
 */

import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";

import type { ComponentApi, ComposedCatalog, SurfaceCheck } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, sentenceOf, SurfaceRefusal, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { absolutePaths, componentsOf, eventNames } from "@agentic-workspace/a2ui/tree.js";
import { ASK_ACTION } from "@agentic-workspace/chat/transcript.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ANY_ARGUMENTS, ContractTool, lastText, type TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import { Attempts, createTurnAgent, modelFor } from "@agentic-workspace/core/model/turn-agent.js";
import { answerCatalog, catalogsDrawn } from "@agentic-workspace/app-agent/answer-catalog.js";
import { createMapAgent } from "@agentic-workspace/app-agent/map-agent.js";
import {
  APP_CATALOGS, checkCatalogs, checkGuidance, checkIntent, checkStarters, checkTitle,
  MAX_INTENT_CHARACTERS, MAX_STARTER_CHARACTERS, MAX_STARTERS, MAX_TITLE_CHARACTERS, MAX_WIDGETS, type AppCatalogName, type LayoutNode, type Widget,
} from "@agentic-workspace/definition/app-definition.js";
import type { MapPort } from "@agentic-workspace/map/port.js";
import { layoutKeys, normalLayout, withWidget } from "@agentic-workspace/definition/layout.js";
import { createSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { builderCatalog, builderQuestions } from "./builder-opening.js";
import { ideaChoices, offerAppIdeas, OFFER_IDEAS, type AppIdea } from "./builder-ideas.js";
import {
  buildBuilderSystemPrompt, buildBuilderTurnMessage, DRAFT_WIDGET_TOOL, mapSchema, REMOVE_WIDGET_TOOL, VALUES_TOOL, WRITE_APP_TOOL,
  type BuilderMapContext, type BuilderTurnContext,
} from "./builder-prompt.js";
import { readParts, type ChangeTarget, type DraftParts } from "./builder-changes.js";


/** Each part of an app as the tools that write it take it. */
const PART_SCHEMAS = {
  title: { type: "string", maxLength: MAX_TITLE_CHARACTERS },
  intent: { type: "string", maxLength: MAX_INTENT_CHARACTERS },
  guidance: { type: "string", maxLength: MAX_INTENT_CHARACTERS },
  catalogs: { type: "array", items: { type: "string", enum: [...APP_CATALOGS] } },
  starters: { type: "array", maxItems: MAX_STARTERS, items: { type: "string", maxLength: MAX_STARTER_CHARACTERS } },
} as const;
type Part = keyof typeof PART_SCHEMAS;


/** A widget as the builder asks for it: what it shows, in words, or the one to keep (or change) by key. */
const WIDGET_ENTRY = {
  type: "object",
  properties: {
    instructions: { type: "string", maxLength: MAX_INTENT_CHARACTERS, description: "What the widget shows and for whom, in the author's language and in words: what it counts, ranks or lists, of which layer, and what it keeps up with. Not how to draw it." },
    key: { type: "string" },
  },
  additionalProperties: false,
} as const;

/** The parts of an app written whole, each held to the saved definition's checks. */
function checkParts(value: unknown) {
  const args = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const title = checkTitle(args["title"]);
  if (!title) throw new Error("title is empty; give the app a few words.");
  return {
    title,
    intent: checkIntent(args["intent"]),
    guidance: checkGuidance(args["guidance"] ?? ""),
    catalogs: checkCatalogs(args["catalogs"] ?? []),
    starters: checkStarters(args["starters"] ?? []),
  };
}

/** A widget is made with the app's catalogs and opens only with them: one it draws with stays while it does. */
function checkDrawnWith(catalogs: readonly AppCatalogName[], widgets: readonly Widget[], advice: string): void {
  const leftOut = widgets.flatMap((widget) => {
    const missing = catalogsDrawn(widget.ui).filter((name) => !catalogs.includes(name));
    return missing.length > 0 ? [`widget "${widget.key}" draws with ${missing.join(", ")}`] : [];
  });
  if (leftOut.length > 0) throw new Error(`catalogs leaves out what the app's widgets draw with: ${leftOut.join("; ")}. ${advice}`);
}

/** The widget entries a tool was given, trimmed. */
function widgetEntries(args: unknown): { readonly instructions: string; readonly key?: string }[] {
  const entries = (args as { widgets?: unknown } | null)?.widgets;
  return Array.isArray(entries) ? entries.map((entry) => {
    const { instructions, key } = (entry ?? {}) as Record<string, unknown>;
    return { instructions: typeof instructions === "string" ? instructions.trim() : "", ...(typeof key === "string" && key.trim() ? { key: key.trim() } : {}) };
  }) : [];
}

/** A builder surface's buttons ask: there is nothing else in the builder for them to do. */
const onlyAsks: SurfaceCheck = (messages) => {
  const other = [...new Set(eventNames(componentsOf(messages)).filter((name) => name !== ASK_ACTION))];
  return other.length > 0
    ? { reason: `a button's event is ${other.map((name) => `"${name}"`).join(", ")}, which nothing in the builder answers`,
      advice: `A button here asks: Event("${ASK_ACTION}", {text: "<what the author would say>"}). To write the app, call ${WRITE_APP_TOOL}.` }
    : undefined;
};

/** The Host puts no data into a builder surface, so a binding would draw nothing. */
const noBindings: SurfaceCheck = (messages) => {
  const paths = absolutePaths(componentsOf(messages));
  return paths.length > 0
    ? { reason: `the surface binds ${paths.join(", ")}, and there is no data to bind here`, advice: "Write every value as literal text." }
    : undefined;
};

/** The definition being built, as the tools see it. */
export interface BuilderDraft extends ChangeTarget {
  map(): BuilderMapContext | null;
}

export interface BuilderAgentOptions {
  readonly draft: BuilderDraft;
  /** What the builder's surfaces draw with; schemas alone by default. */
  readonly catalog?: ComposedCatalog<ComponentApi>;
  readonly connection?: ConnectionSettings;
  /** The fixed ideas button has no author-written text from which to infer a language. */
  readonly ideasLanguage?: string;
  /** Overrides the transport. Tests pass a scripted model. */
  readonly model?: BaseChatModel;
  onCalled?(name: string, summary: string): void;
  /** Each model call and tool call as it starts. */
  onActivity?(activity: TurnActivity): void;
}

export interface BuilderTurnOutcome {
  readonly text: string;
  /** A surface to draw — the model's question, or the ideas — or empty when the turn answered in words. */
  readonly surface: readonly AgentToRendererMessage[];
  readonly called: readonly string[];
  readonly ideas?: readonly AppIdea[];
}

/** One turn as the builder's runner gives it: what the author said, and the surface a drawn answer goes on. */
export type BuilderTurn = Omit<BuilderTurnContext, "map" | "title" | "intent" | "guidance" | "elsewhere" | "catalogs" | "starters" | "widgets" | "layout"> & { readonly surfaceId: string; readonly exploreIdeas?: boolean };

export interface BuilderAgent {
  readonly systemPrompt: string;
  generate(turn: BuilderTurn, signal?: AbortSignal): Promise<BuilderTurnOutcome>;
}

const NO_MAP = "No web map is open, so there is nothing to describe yet. Tell the author to choose a web map with the Map button in the header; do not call this tool again until they have.";
const NO_DRAFT = `The app has no intent yet, so it is written whole first: call ${WRITE_APP_TOOL} with its parts and the widgets it opens with.`;
const OTHER_MAP = `The app was written for another web map. The author may keep it for this one, with the card the map change drew; otherwise it is written whole again: call ${WRITE_APP_TOOL} with its parts and the widgets it opens with, keeping what still fits.`;

interface Submission {
  surface: AgentToRendererMessage[] | null;
  said?: string;
  /** What the app's assistant said of each widget written this turn. */
  readonly drafted: string[];
  /** The turn's writes are done and every widget asked was made: nothing is left for the builder to say. */
  ended: boolean;
  readonly attempts: Attempts;
  readonly called: string[];
}

export function createBuilderAgent(options: BuilderAgentOptions): BuilderAgent {
  const { draft } = options;
  const catalog = options.catalog ?? builderCatalog();
  const sendUi = createSendUi(builderQuestions.catalog, { macros: builderQuestions.macros, checks: [...builderQuestions.checks, onlyAsks, noBindings] });
  const systemPrompt = buildBuilderSystemPrompt({ sendTool: sendUi.name, uiContract: sendUi.prompt });
  const model = modelFor(options.model, options.connection, "a builder agent");

  /** What the author's activity line shows of a tool's reply: its first line. */
  function report(name: string, text: string): void {
    options.onCalled?.(name, text.split("\n")[0] ?? "");
  }

  /** Why a tool that writes one part cannot yet, or undefined: there is an app, written for the map open. */
  function notYet(name: string): string | undefined {
    const map = draft.map();
    if (!map) return `${name} was refused: ${NO_MAP}`;
    if (!draft.intent()) return `${name} was refused: ${NO_DRAFT}`;
    if (draft.writtenFor() !== map.itemId) return `${name} was refused: ${OTHER_MAP}`;
    return undefined;
  }

  function tool(name: string, description: string, property: Part, write: (value: unknown) => string, { called }: Submission) {
    return new ContractTool({
      name,
      description,
      schema: {
        type: "object",
        properties: { [property]: PART_SCHEMAS[property] },
        required: [property],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(name);
        let text = notYet(name);
        if (text === undefined) {
          try {
            text = write((args as Record<string, unknown> | null)?.[property]);
          } catch (error) {
            text = `${name} was refused: ${error instanceof Error ? error.message : String(error)} Call ${name} again with a corrected ${property}.`;
          }
        }
        report(name, text);
        return text;
      },
    });
  }

  /** The app's widgets, as a refusal names them. */
  const widgetKeys = () => draft.widgets().map((widget) => `"${widget.key}" (${widget.title})`).join(", ") || "none";

  /**
   * The app's assistant, in author mode, making one widget from `instructions` — or changing `revise` — for the app
   * `app` says, told its widgets `have`: the widget, and what it said; or why it made none.
   */
  async function makeWidget(
    map: BuilderMapContext & { readonly port: MapPort }, app: Pick<DraftParts, "intent" | "guidance" | "catalogs">,
    instructions: string, revise: Widget | undefined, have: readonly Widget[],
  ): Promise<{ readonly widget: Widget; readonly said: string } | { readonly problem: string }> {
    const schema = createSchemaIndex(map.layers);
    // Its own session, so nothing it asks is this conversation's, another run's, or moves the preview's map.
    const session = createMapSession(map.port, { describeFirst: schema.describeFirst, still: true });
    const agent = createMapAgent({
      mode: "author", catalog: answerCatalog(app.catalogs), session, intent: app.intent,
      ...(app.guidance ? { guidance: app.guidance } : {}),
      ...(options.connection ? { connection: options.connection } : {}), ...(options.model ? { model: options.model } : {}),
      onCalled: report, ...(options.onActivity ? { onActivity: options.onActivity } : {}),
    });
    try {
      const outcome = await agent.generate({
        userText: instructions, history: [], schema: await schema.describe(instructions), mapState: await session.describeState(),
        surfaceId: "builder-widget", widgets: { have, ...(revise ? { revise } : {}) },
      });
      return outcome.widget ? { widget: outcome.widget, said: outcome.text } : { problem: `The app's assistant said: ${outcome.text || "nothing"}` };
    } catch (error) {
      const detail = error instanceof Error && "detail" in error && error.detail ? ` (${String(error.detail)})` : "";
      return { problem: `${error instanceof Error ? error.message : String(error)}${detail}` };
    }
  }

  /**
   * Asks the app's assistant for each widget asked — new, or one to change by key — all at once, and writes each to
   * the draft as it is made. Every one written ends the turn (`Submission.drafted`).
   */
  async function draftWidgets(
    asked: readonly { readonly instructions: string; readonly key?: string }[], submission: Submission, tool = DRAFT_WIDGET_TOOL,
  ): Promise<string> {
    const map = draft.map()!;
    const port = map.port;
    if (!port) return `${tool} was refused: the map is still opening. Try again once it has.`;
    const have = draft.widgets();
    const unknown = asked.find(({ key }) => key !== undefined && !have.some((widget) => widget.key === key));
    if (unknown) return `${tool} was refused: the app has no widget "${unknown.key}". Its widgets: ${widgetKeys()}.`;
    const keys = asked.flatMap(({ key }) => key ?? []);
    if (new Set(keys).size < keys.length) return `${tool} was refused: a widget is changed once per call; give all its changes in one instructions.`;
    if (have.length + asked.length - keys.length > MAX_WIDGETS) {
      return `${tool} was refused: the app would have more than ${MAX_WIDGETS} widgets, the most it may. Ask for fewer, or remove one first.`;
    }
    // Each is written as soon as it is made, so the preview opens it while the others are still being made; the runner
    // reads the turn's writes as one change.
    const made = await Promise.all(asked.map(async ({ instructions, key: revised }) => {
      const outcome = await makeWidget({ ...map, port }, readParts(draft), instructions, have.find((widget) => widget.key === revised), have);
      if ("problem" in outcome) return { ...outcome, line: `For "${instructions}", ${tool} made no widget: ${outcome.problem}` };
      const widgets = draft.widgets();
      let { widget } = outcome;
      let layout = draft.layout();
      if (revised) {
        draft.setWidgets(widgets.map((each) => (each.key === revised ? widget : each)), layout);
      } else {
        // Made side by side, two new ones may choose one key.
        for (let n = 2; widgets.some((each) => each.key === widget.key); n++) widget = { ...outcome.widget, key: `${outcome.widget.key}-${n}` };
        // A new one opens with the app, beside the map, until the author moves or closes it in the preview.
        layout = withWidget(layout, widget.key);
        draft.setWidgets([...widgets, widget], layout);
      }
      const opens = layoutKeys(layout).includes(widget.key);
      return {
        ...outcome,
        line: [
          `${revised ? "Changed" : "Drafted"} widget "${widget.key}": ${JSON.stringify(widget.title)} — ${widget.purpose}`,
          `It asks: ${widget.queries.map((query) => String(query.args["description"] ?? query.id)).join("; ")}.`,
          opens ? "It opens with the app; the preview shows it, and the author arranges it there." : "It does not open with the app: the author closed it in the preview. They can open it there from the Widgets menu.",
          ...(outcome.said ? [`The app's assistant said: ${outcome.said}`] : []),
        ].join("\n"),
      };
    }));
    // All written, the turn ends on what the app's assistant said; one that was not is for the builder to explain.
    if (made.every((outcome) => "widget" in outcome)) {
      submission.drafted.push(...made.map((outcome) => ("said" in outcome ? outcome.said : "")));
      submission.ended = true;
    }
    const lines = made.map((outcome) => outcome.line);
    return lines.join("\n\n");
  }

  /**
   * Writes the app whole for the open map, `sourceMap` when the turn began: its parts, then the app's widgets it keeps,
   * at once, so the preview opens it; then each new or changed widget as it is made. Says what was written, and why
   * one was not made; refused, writes nothing.
   */
  async function writeWhole(args: unknown, sourceMap: string | undefined, submission: Submission): Promise<string> {
    const map = draft.map();
    if (!map) return `${WRITE_APP_TOOL} was refused: ${NO_MAP}`;
    const own = draft.intent() && draft.writtenFor() === map.itemId ? draft.widgets() : [];
    const entries = widgetEntries(args);
    let parts: ReturnType<typeof checkParts>;
    try {
      if (sourceMap !== map.itemId) throw new Error("The open map changed while considering this request.");
      parts = checkParts(args);
      if (entries.length === 0 || entries.some(({ instructions, key }) => !instructions && !key)) {
        throw new Error("widgets is missing or has an empty entry; give the widgets the app opens with, each with instructions that say what it shows, or the key of one the app has.");
      }
      const unknown = entries.find(({ key }) => key && !own.some((widget) => widget.key === key));
      if (unknown) throw new Error(`the app has no widget "${unknown.key}" made for this map. Its widgets: ${own.map((widget) => `"${widget.key}" (${widget.title})`).join(", ") || "none"}.`);
      const keys = entries.flatMap(({ key }) => key ?? []);
      if (new Set(keys).size < keys.length) throw new Error("widgets names one widget more than once.");
      if (entries.length > MAX_WIDGETS) throw new Error(`widgets has ${entries.length} entries; an app has at most ${MAX_WIDGETS}.`);
      if (!map.port && entries.some(({ instructions }) => instructions)) throw new Error("the map is still opening, so no widget can be made yet. Try again once it has.");
      checkDrawnWith(parts.catalogs, own.filter((widget) => entries.some(({ instructions, key }) => !instructions && key === widget.key)),
        "Keep those catalogs, or give the widget instructions so it is made again, or leave it out.");
    } catch (error) {
      return submission.attempts.refuse(WRITE_APP_TOOL, error);
    }
    const kept = new Set(entries.flatMap(({ key }) => key ?? []));
    draft.setTitle(parts.title);
    draft.setIntent(parts.intent);
    draft.setGuidance(parts.guidance);
    draft.setCatalogs(parts.catalogs);
    draft.setStarters(parts.starters);
    // The app's widgets it keeps stay where the author arranged them; the others go with the app they were made for.
    draft.setWidgets(own.filter((widget) => kept.has(widget.key)), normalLayout(draft.layout(), (key) => kept.has(key)));
    draft.setWrittenFor(map.itemId);
    const asked = entries.filter(({ instructions }) => instructions);
    const lines = [
      `Wrote the app "${parts.title}" for this map; the preview opens it.`,
      ...(kept.size > asked.filter(({ key }) => key).length ? [`It keeps: ${widgetKeys()}.`] : []),
      ...(asked.length > 0 ? [await draftWidgets(asked, submission, WRITE_APP_TOOL)] : []),
    ];
    if (asked.length === 0) submission.ended = true;
    if (submission.ended) submission.said = sentenceOf(args) ?? "";
    return lines.join("\n\n");
  }

  function buildAgent(turn: BuilderTurn, submission: Submission) {
    const { called } = submission;
    const send = new ContractTool({
      name: sendUi.name,
      description: sendUi.description,
      schema: sendUi.parameters as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(sendUi.name);
        try {
          submission.surface = sendUi.parse(args, turn.surfaceId);
        } catch (error) {
          return submission.attempts.refuse(sendUi.name, error, error instanceof SurfaceRefusal ? error.advice : undefined);
        }
        submission.said = sentenceOf(args);
        return "Surface accepted and shown.";
      },
    });
    const sourceMap = draft.map()?.itemId;
    const writeApp = new ContractTool({
      name: WRITE_APP_TOOL,
      description: "Writes the whole app at once, and the preview opens it: each part as setIntent, setGuidance, setTitle, setCatalogs and setStarters take it,"
        + " and the widgets it opens with, which the app's assistant makes from your instructions, each written as it is made (as long as an answer in the app)."
        + " The author can undo it. Every widget made ends your turn.",
      schema: {
        type: "object",
        properties: {
          ...PART_SCHEMAS,
          widgets: {
            type: "array", minItems: 1, maxItems: MAX_WIDGETS,
            items: { ...WIDGET_ENTRY, properties: { ...WIDGET_ENTRY.properties, key: { type: "string", description: "One of the app's widgets: alone, to keep it; with instructions, to change it." } } },
            description: "The widgets the app opens with: instructions for a new one, or the key of one the app has to keep.",
          },
          say: { type: "string", description: "One short sentence shown when the app is written, in the author's language." },
        },
        required: ["title", "intent", "catalogs", "starters", "widgets"],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(WRITE_APP_TOOL);
        const text = await writeWhole(args, sourceMap, submission);
        report(WRITE_APP_TOOL, text);
        return text;
      },
    });
    const tools = [
      send,
      writeApp,
      tool("setIntent", `Writes the app's intent: what the app is for, addressed to the app's assistant. At most ${MAX_INTENT_CHARACTERS} characters.`, "intent", (value) => {
        const intent = checkIntent(value);
        draft.setIntent(intent);
        return `The intent is now (${intent.length} characters): ${intent}`;
      }, submission),
      tool("setGuidance", "Replaces the app’s guidance — lasting preferences for how to answer, and what words mean in this app — leaving the purpose unchanged. The whole text each time; \"\" to remove it.", "guidance", (value) => {
        if (value === undefined) throw new Error("guidance is missing; pass an empty string to remove it.");
        const guidance = checkGuidance(value);
        draft.setGuidance(guidance);
        return guidance ? `The guidance is now: ${guidance}` : "The guidance is now empty.";
      }, submission),
      tool("setTitle", `Writes the app's title. At most ${MAX_TITLE_CHARACTERS} characters.`, "title", (value) => {
        const title = checkTitle(value);
        if (!title) throw new Error("title is empty; give the app a few words.");
        draft.setTitle(title);
        return `The title is now: ${title}`;
      }, submission),
      tool("setCatalogs", "Writes which catalogs the app's answers may draw with, beyond layout and the map's buttons, which every app has. The whole list each time; [] for none.", "catalogs", (value) => {
          const catalogs = checkCatalogs(value);
          checkDrawnWith(catalogs, draft.widgets(), `Keep those catalogs, or first change the widget with ${DRAFT_WIDGET_TOOL} or remove it with ${REMOVE_WIDGET_TOOL}.`);
          draft.setCatalogs(catalogs);
          return `The catalogs are now: ${catalogs.join(", ") || "none"}`;
        }, submission),
      tool("setStarters", `Writes the questions the app opens with, shown to its users as buttons. The whole list each time; at most ${MAX_STARTERS}, each at most ${MAX_STARTER_CHARACTERS} characters.`, "starters", (value) => {
          const starters = checkStarters(value);
          draft.setStarters(starters);
          return `The starters are now: ${starters.map((text) => JSON.stringify(text)).join(", ") || "none"}`;
        }, submission),
      new ContractTool({
        name: DRAFT_WIDGET_TOOL,
        description: "Asks the app's assistant to make widgets from your instructions, or to change ones by key, all at once, and writes them to the app;"
          + " the preview shows them. Takes as long as an answer in the app. Widgets written end your turn.",
        schema: {
          type: "object",
          properties: {
            widgets: {
              type: "array",
              minItems: 1,
              maxItems: MAX_WIDGETS,
              description: "One entry per widget, everything the author asked for at once.",
              items: {
                ...WIDGET_ENTRY,
                properties: { ...WIDGET_ENTRY.properties, key: { type: "string", description: "The widget to change; leave it out for a new one." } },
                required: ["instructions"],
              },
            },
          },
          required: ["widgets"],
          additionalProperties: false,
        } as unknown as typeof ANY_ARGUMENTS,
        func: async (args: unknown) => {
          called.push(DRAFT_WIDGET_TOOL);
          const asked = widgetEntries(args);
          const text = notYet(DRAFT_WIDGET_TOOL)
            ?? (asked.length === 0 || asked.some(({ instructions }) => !instructions)
              ? `${DRAFT_WIDGET_TOOL} was refused: give widgets, each with instructions that say what it shows.`
              : await draftWidgets(asked, submission));
          report(DRAFT_WIDGET_TOOL, text);
          return text;
        },
      }),
      new ContractTool({
        name: REMOVE_WIDGET_TOOL,
        description: "Takes one widget away from the app, at once.",
        schema: { type: "object", properties: { key: { type: "string" } }, required: ["key"], additionalProperties: false } as unknown as typeof ANY_ARGUMENTS,
        func: async (args: unknown) => {
          called.push(REMOVE_WIDGET_TOOL);
          const key = (args as Record<string, unknown> | null)?.["key"];
          let text = notYet(REMOVE_WIDGET_TOOL);
          if (text === undefined) {
            const gone = draft.widgets().find((widget) => widget.key === key);
            if (!gone) {
              text = `${REMOVE_WIDGET_TOOL} was refused: the app has no widget ${JSON.stringify(key)}. Its widgets: ${widgetKeys()}.`;
            } else {
              draft.setWidgets(draft.widgets().filter((widget) => widget !== gone), normalLayout(draft.layout(), (each) => each !== gone.key));
              text = `Removed widget "${gone.key}" (${gone.title}). The app's widgets: ${widgetKeys()}.`;
            }
          }
          report(REMOVE_WIDGET_TOOL, text);
          return text;
        },
      }),
    ];
    // Values are read, not guessed, and a catalog's fields described: the map package's own tools, over a session
    // of this map that nothing else uses.
    const open = draft.map();
    const reads = open?.port ? createMapSession(open.port, { describeFirst: mapSchema(open.layers).describeFirst }).tools({
      onCalled: (name, text) => {
        called.push(name);
        report(name, text);
      },
    }).filter((each) => each.name === VALUES_TOOL || each.name === "describeLayer") : [];
    return createTurnAgent({
      model, systemPrompt, tools: [...tools, ...reads],
      done: () => submission.surface !== null || submission.ended,
      onActivity: (activity) => options.onActivity?.(activity),
    });
  }

  return {
    systemPrompt,
    async generate(turn, signal) {
      const map = draft.map();
      if (turn.exploreIdeas) {
        if (!map) throw new Error("Choose a web map to explore app ideas.");
        options.onActivity?.({ kind: "model" });
        const { ideas, question } = await offerAppIdeas(model, map, options.ideasLanguage, signal);
        const surface = ideas.length ? ideaChoices(catalog, ideas, turn.surfaceId) : [];
        options.onCalled?.(OFFER_IDEAS, ideas.length ? `Offered ${ideas.length} app direction(s).` : "Asked for more context.");
        return { text: question, surface, ideas, called: [OFFER_IDEAS] };
      }
      const submission: Submission = { surface: null, attempts: new Attempts(), called: [], drafted: [], ended: false };
      const message = buildBuilderTurnMessage({
        ...turn, map, title: draft.title(), intent: draft.intent(), guidance: draft.guidance(), catalogs: draft.catalogs(), starters: draft.starters(), widgets: draft.widgets(), layout: draft.layout(),
        elsewhere: map !== null && draft.intent() !== "" && draft.writtenFor() !== map.itemId,
      });
      const result = await buildAgent(turn, submission).invoke({ messages: [new HumanMessage(message)] }, signal ? { signal } : undefined);
      // A surface, or the app written whole, came with its sentence; widgets drafted alone, with the app's assistant's.
      const text = submission.said !== undefined ? submission.said
        : submission.drafted.length > 0 ? submission.drafted.filter(Boolean).join(" ") : lastText(result.messages as BaseMessage[]).trim();
      if (!text && !submission.surface && submission.called.length === 0) throw new Error("The turn ended with neither an answer nor a change.");
      return { text, surface: submission.surface ?? [], called: submission.called };
    },
  };
}
