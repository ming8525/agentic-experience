/**
 * One turn of the builder's conversation: the model reads the map and the
 * definition so far, and writes the definition with its tools.
 *
 * The harness is the app's (LangChain's agent loop, the ArcGIS transport), not
 * a hand-written loop. Two tools would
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
 * its parts are written first, so the Design view shows it at once, and its widgets
 * are made as `draftWidget` makes them, each written as it lands. Every write
 * is a change with an Undo (`builder-changes.ts`); Save is the author's one
 * confirmation.
 *
 * Widgets are made by the app's own assistant, not by this one: `draftWidget`
 * runs the app's widget-authoring agent, once per widget asked and all at once, (`app-agent/author-agent.ts`) on a session
 * of the open map that leaves it still, given the definition and the
 * instructions only, never this conversation. What it accepts is held to what
 * a widget must be — nothing true only today — and is written to the draft at
 * once, like any part, with an Undo; the Design view then opens it as the app will.
 * A new one opens with the app where the builder asked (`at`), or where a new
 * panel goes; `arrangeWidgets` moves, resizes, takes out of the opening layout
 * or puts back the app's widgets, held to the layout Save checks (`checkLayout`)
 * and written with the turn's change, like the author's own hand in Design.
 * Widgets all written end the turn with the app's assistant's sentences: the
 * change's card shows what was written, so the builder has nothing to add. One
 * still flagged once made, after the app's assistant's advice, gives the builder
 * one more round, once a turn, told its measure and what was tried (`stillFlagged`);
 * what is still flagged when the turn ends is the author's, on the build card.
 *
 * A turn ends in words, in a card the Host draws (the author's questions,
 * `askAuthor`, or a plan), or in the app written whole with every widget made,
 * which its sentence came with (`endWhen`). The model writes no surface here.
 */

import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { sentenceOf, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { ANY_ARGUMENTS, ContractTool, lastText, type TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import { reportRefusal } from "@agentic-workspace/core/model/refusals.js";
import type { SourceFlag, SourceMeasure } from "@agentic-workspace/core/model/surface-measures.js";
import { Attempts, createTurnAgent, modelFor, turnModel } from "@agentic-workspace/core/model/turn-agent.js";
import { answerCatalog, catalogsDrawn, drawsTable } from "@agentic-workspace/app-agent/answer-catalog.js";
import { createWidgetAgent, measureLines } from "@agentic-workspace/app-agent/author-agent.js";
import {
  APP_CATALOGS, EDGE_SIDES, MAP_CORNERS, checkCatalogs, checkGuidance, checkIntent, checkLayout, checkStarters, checkTitle,
  MAX_INTENT_CHARACTERS, MAX_STARTER_CHARACTERS, MAX_STARTERS, MIN_STARTERS, MAX_TITLE_CHARACTERS, MAX_OPEN_WIDGETS, MAX_WIDGETS, tooManyOpen, type AppCatalogName, type LayoutNode, type Widget,
} from "@agentic-workspace/definition/app-definition.js";
import type { MapPort } from "@agentic-workspace/map/port.js";
import {
  checkPanelAt, checkPanelSize, checkSides, describeLayout, gridKeys as gridKeysOf, layoutKeys, usableAt, MAX_SHARE, MIN_SHARE, movedPanel, resizedPanel, widgetAdded, widgetPutBack, widgetReplaced, widgetsKept, withPlaced,
  NEW_PANE, sharedPaneAt, withoutPanel, type PanelAt,
} from "@agentic-workspace/definition/layout.js";
import { createSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession, type MapSession, type ValuesRead } from "@agentic-workspace/map/session.js";
import { builderCatalog } from "./builder-opening.js";
import { ASK_AUTHOR_SCHEMA, ASK_AUTHOR_TOOL, checkQuestions, questionsCard, type AuthorQuestions } from "./builder-ask.js";
import { ideaChoices, offerAppIdeas, OFFER_IDEAS, type AppIdea } from "./builder-ideas.js";
import { BUILD_PLAN_LABEL, checkAgainstPlan, checkPlan, MAX_PLAN_INTENT, MAX_PLAN_SHOWS, MAX_WIDGET_BASIS, MAX_WIDGET_NAME, planCard, PROPOSE_PLAN_TOOL, type Plan } from "./builder-plan.js";
import {
  ARRANGE_WIDGETS_TOOL, buildBuilderSystemPrompt, buildBuilderTurnMessage, DRAFT_WIDGET_TOOL, mapSchema, REMOVE_WIDGET_TOOL, VALUES_TOOL, WRITE_APP_TOOL,
  type BuilderMapContext, type BuilderTurnContext,
} from "./builder-prompt.js";
import type { BuildRow, ChangeTarget, DraftParts } from "./builder-changes.js";


/** Each part of an app as the tools that write it take it. */
const PART_SCHEMAS = {
  title: { type: "string", maxLength: MAX_TITLE_CHARACTERS },
  intent: { type: "string", maxLength: MAX_INTENT_CHARACTERS },
  guidance: { type: "string", maxLength: MAX_INTENT_CHARACTERS },
  catalogs: { type: "array", items: { type: "string", enum: [...APP_CATALOGS] } },
  starters: { type: "array", minItems: MIN_STARTERS, maxItems: MAX_STARTERS, items: { type: "string", maxLength: MAX_STARTER_CHARACTERS } },
} as const;
type Part = keyof typeof PART_SCHEMAS;


/** A widget as the builder asks for it: what it shows, in words, or the one to keep (or change) by key. */
const WIDGET_ENTRY = {
  type: "object",
  properties: {
    instructions: { type: "string", maxLength: MAX_INTENT_CHARACTERS, description: "What the widget shows and for whom, in the author's language and in words: what it counts, ranks or lists, of which layer, and what it keeps up with. Not how to draw it." },
    key: { type: "string" },
    name: { type: "string", maxLength: MAX_WIDGET_NAME, description: "For a new widget: a short name, unique in this call, by which a later entry's at names it before its key is known." },
  },
  additionalProperties: false,
} as const;

/** Where a widget goes around the map, as `draftWidget` and `arrangeWidgets` take it. */
const AT_SCHEMA = {
  type: "object",
  description: "{side, of, share?, pane?} splits the map or a widget that opens with the app (of: \"map\" or its key) and puts this one on that side,"
    + ` taking share percent of it (${MIN_SHARE}–${MAX_SHARE}), in a new dock with pane: true; {tabWith} adds it as a tab beside one, in its dock`
    + " when it is in one; {edge} puts it in the sidebar on that side of the app, full height, made if there is none, and"
    + " shows it there, the sidebar opening collapsed to its rail with collapsed: true, expanded with false, else as it was (expanded"
    + ` when new); {controller} puts it in the launcher at that place on the map, made if there is none. With pane: ${NEW_PANE.replaceAll("panel", "widget")}`
    + " Widgets given the same new-dock at in one call share that one dock. A dock and a sidebar never share a side of the map.",
  properties: {
    side: { type: "string", enum: ["left", "right", "top", "bottom"] },
    of: { type: "string" },
    share: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE },
    pane: { type: "boolean", enum: [true] },
    tabWith: { type: "string", description: "A widget, never \"map\": a tab beside it, in its dock when it is in one. To sit beside the map, give {side, of: \"map\"}." },
    edge: { type: "string", enum: [...EDGE_SIDES] },
    collapsed: { type: "boolean", description: "With edge: whether the sidebar opens collapsed to its icon rail." },
    controller: { type: "string", enum: [...MAP_CORNERS] },
  },
  additionalProperties: false,
} as const;

/** How an entry's at names a widget, said once beside each tool's at. */
const AT_NAMES = "A widget at names (of or tabWith) is one that opens with the app, by its key, or one asked earlier in this same call, by its"
  + " name or key: placed once that one is written. Never this widget itself or one asked after it.";

/** A widget is wide when it draws a table: a new one goes below the map. */
const PLACING = { wide: (widget: Widget) => drawsTable(widget.ui) };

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

/** A widget asked for: what it shows, the one to keep or change, and where it goes as given (checked when written). */
interface WidgetEntry { readonly instructions: string; readonly key?: string; readonly name?: string; readonly at?: unknown }

/**
 * The builder's one round for widgets still flagged once made: each one's measure, what the app's assistant did with
 * its advice, and what the builder may do. A preference, not a rule: whatever it does, the next widgets written end the
 * turn, and what is still flagged then is the author's, on its row.
 */
function stillFlagged(widgets: readonly {
  readonly key: string; readonly title: string; readonly measure: SourceMeasure; readonly advised: readonly SourceFlag[] | undefined;
  readonly kept: string | undefined; readonly shows: string | undefined;
}[]): string {
  return [
    `${widgets.length === 1 ? "A widget" : "Widgets"} may show the app's users little, measured on the results ${widgets.length === 1 ? "it" : "each"} opened with:`,
    ...widgets.map(({ key, title, measure, advised, kept, shows }) => [
      `"${key}" (${title}):`,
      ...measureLines(measure).map((line) => `- ${line}`),
      advised ? "The app's assistant was advised and sent it again; this is as it was sent again." : `The app's assistant was advised and kept it${kept ? `, answering: ${kept}` : "."}`,
      ...(shows ? [`The plan the author built says it shows: ${shows}`] : []),
    ].join("\n")),
    `You have one round for ${widgets.length === 1 ? "it" : "them"}: change one with ${DRAFT_WIDGET_TOOL}, by its key, with instructions for a query that shows more`
      + " and still shows what it was asked to; or, when the only fix changes what it shows or puts another widget in its place, ask the author with"
      + ` ${ASK_AUTHOR_TOOL}; or keep it, when a thin result is right, and say why in a sentence. A thin result may be true only today. The next widgets`
      + " written end your turn; whatever is still flagged then is left to the author, with Try again and Remove on its row.",
  ].join("\n\n");
}

/** A widget not yet made, named by its instructions' first words. */
function shortName(instructions: string): string {
  const words = instructions.split(/\s+/);
  return words.length > 8 ? `${words.slice(0, 8).join(" ")}…` : instructions;
}

/** The widget entries a tool was given, trimmed. */
function widgetEntries(args: unknown): WidgetEntry[] {
  const entries = (args as { widgets?: unknown } | null)?.widgets;
  return Array.isArray(entries) ? entries.map((entry) => {
    const { instructions, key, name, at } = (entry ?? {}) as Record<string, unknown>;
    return {
      instructions: typeof instructions === "string" ? instructions.trim() : "", ...(typeof key === "string" && key.trim() ? { key: key.trim() } : {}),
      ...(typeof name === "string" && name.trim() ? { name: name.trim().slice(0, MAX_WIDGET_NAME) } : {}),
      ...(at !== undefined && at !== null ? { at } : {}),
    };
  }) : [];
}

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
  /** A surface to draw — the author's questions, a plan, or the ideas — or empty when the turn answered in words. */
  readonly surface: readonly AgentToRendererMessage[];
  readonly called: readonly string[];
  readonly ideas?: readonly AppIdea[];
  /** A new app's plan, drawn as the turn's surface. */
  readonly plan?: Plan;
  /** The author's questions, drawn as the turn's surface. */
  readonly questions?: AuthorQuestions;
  /** The fields' values the turn read on the open map, in order. */
  readonly reads?: readonly ValuesRead[];
}

/** One turn as the builder's runner gives it: what the author said, and the surface a drawn answer goes on. */
export type BuilderTurn = Omit<BuilderTurnContext, "map" | "title" | "intent" | "guidance" | "elsewhere" | "catalogs" | "starters" | "widgets" | "layout"> & {
  readonly surfaceId: string;
  readonly exploreIdeas?: boolean;
  /** Every widget the turn makes, as its making stands, each time one starts or ends: the Host's build card. */
  onBuild?(rows: readonly BuildRow[]): void;
};

export interface BuilderAgent {
  readonly systemPrompt: string;
  generate(turn: BuilderTurn, signal?: AbortSignal): Promise<BuilderTurnOutcome>;
}

const NO_MAP = "No web map is open, so there is nothing to describe yet. Tell the author to choose a web map with the Map button in the header; do not call this tool again until they have.";
const NO_DRAFT = `The app has no intent yet, so it is written whole first: call ${WRITE_APP_TOOL} with its parts and the widgets it opens with.`;
/** The Host's last line when a turn ends with the intent or starters still held back. */
export const SAVE_WAITS = "Save waits until the app's intent and starters are given again.";
const UNREAD = `a plan is made from the map's data, and this conversation has not read it yet: call ${VALUES_TOOL} on the fields the app's widgets would count, rank, chart or list, to see what they hold and how their values spread, then propose the plan.`;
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
  plan?: Plan;
  questions?: AuthorQuestions;
  /** The fields' values the turn read, in order: a plan's basis names them. */
  readonly reads: ValuesRead[];
  /** The parts a widget not made held back this turn and not yet given again: until they are, Save waits. */
  readonly held: Set<"intent" | "starters">;
  /** A plan's widgets that were not made, and why: the Host tells the author. */
  readonly dropped: { readonly name: string; readonly problem: string }[];
  /** Every widget asked this turn, as its making stands. */
  readonly rows: BuildRow[];
  onBuild?(rows: readonly BuildRow[]): void;
  /** The builder was given its one round for the widgets still flagged once made: the next widgets written end the turn. */
  reviewed: boolean;
  /** The plan the author built, which a new app's widgets were written from. */
  readonly built?: Plan;
}

export function createBuilderAgent(options: BuilderAgentOptions): BuilderAgent {
  const { draft } = options;
  const catalog = options.catalog ?? builderCatalog();
  const systemPrompt = buildBuilderSystemPrompt();
  const model = modelFor(options.model, options.connection, "a builder agent");

  /** What the author's activity line shows of a tool's reply: its first line. */
  function report(name: string, text: string): void {
    options.onCalled?.(name, text.split("\n")[0] ?? "");
  }

  /** Why a tool that writes one part cannot yet, or undefined: there is an app, written for the map open. */
  /** The app has been written: it has an intent, or widgets whose intent and starters were held back (`writeWhole`). */
  const written = () => !!draft.get().intent || draft.get().widgets.length > 0;

  function notYet(name: string): string | undefined {
    const map = draft.map();
    if (!map) return `${name} was refused: ${NO_MAP}`;
    const { writtenFor } = draft.get();
    if (!written()) return `${name} was refused: ${NO_DRAFT}`;
    if (writtenFor !== map.itemId) return `${name} was refused: ${OTHER_MAP}`;
    return undefined;
  }

  function tool(name: string, description: string, property: Part, write: (value: unknown) => string, { called, held }: Submission) {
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
            if (property === "intent" || property === "starters") held.delete(property);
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
  const widgetKeys = () => draft.get().widgets.map((widget) => `"${widget.key}" (${widget.title})`).join(", ") || "none";

  /**
   * The app's widget-authoring agent making one widget from `instructions` — or changing `revise` — for the app
   * `app` says, told its widgets `have`: the widget, and what it said; or why it made none.
   */
  async function makeWidget(
    map: BuilderMapContext & { readonly port: MapPort }, app: Pick<DraftParts, "intent" | "guidance" | "catalogs">,
    instructions: string, revise: Widget | undefined, have: readonly Widget[],
  ): Promise<{ readonly widget: Widget; readonly said: string; readonly measure?: SourceMeasure; readonly advised?: readonly SourceFlag[]; readonly kept?: string } | { readonly problem: string }> {
    const schema = createSchemaIndex(map.layers);
    // Its own session, so nothing it asks is this conversation's, another run's, or moves the preview's map; let go once
    // the widget is made.
    const session = createMapSession(map.port, { describeFirst: schema.describeFirst, still: true });
    const agent = createWidgetAgent({
      catalog: answerCatalog(app.catalogs), session, intent: app.intent,
      ...(app.guidance ? { guidance: app.guidance } : {}),
      ...(options.connection ? { connection: options.connection } : {}), ...(options.model ? { model: options.model } : {}),
      onCalled: report, ...(options.onActivity ? { onActivity: options.onActivity } : {}),
    });
    try {
      const outcome = await agent.generate({
        instructions, schema: await schema.describe(instructions), mapState: await session.describeState(),
        surfaceId: "builder-widget", have, ...(revise ? { revise } : {}),
      });
      if (!outcome.widget) return { problem: `The app's assistant said: ${outcome.text || "nothing"}` };
      return { widget: outcome.widget, said: outcome.text, ...(outcome.measure ? { measure: outcome.measure } : {}), ...(outcome.advised ? { advised: outcome.advised } : {}), ...(outcome.kept ? { kept: outcome.kept } : {}) };
    } catch (error) {
      const detail = error instanceof Error && "detail" in error && error.detail ? ` (${String(error.detail)})` : "";
      return { problem: `${error instanceof Error ? error.message : String(error)}${detail}` };
    } finally {
      session.dispose();
    }
  }

  /**
   * Asks the app's assistant for each widget asked — new, or one to change by key — all at once, and writes each to
   * the draft as it is made. Every one written ends the turn (`Submission.drafted`).
   */
  async function draftWidgets(asked: readonly WidgetEntry[], submission: Submission, tool = DRAFT_WIDGET_TOOL, dropped?: Submission["dropped"]): Promise<string> {
    const map = draft.map()!;
    const port = map.port;
    if (!port) return `${tool} was refused: the map is still opening. Try again once it has.`;
    const have = draft.get().widgets;
    const unknown = asked.find(({ key }) => key !== undefined && !have.some((widget) => widget.key === key));
    if (unknown) return `${tool} was refused: the app has no widget "${unknown.key}". Its widgets: ${widgetKeys()}.`;
    const keys = asked.flatMap(({ key }) => key ?? []);
    if (new Set(keys).size < keys.length) return `${tool} was refused: a widget is changed once per call; give all its changes in one instructions.`;
    if (have.length + asked.length - keys.length > MAX_WIDGETS) {
      return `${tool} was refused: the app would have more than ${MAX_WIDGETS} widgets, the most it may. Ask for fewer, or remove one first.`;
    }
    // A new one opens with the app: refused before any is made, rather than made and then refused by the layout's check.
    const opening = layoutKeys(draft.get().layout).length + asked.length - keys.length;
    if (opening > MAX_OPEN_WIDGETS) {
      const reason = tooManyOpen(opening);
      reportRefusal({ conversation: "builder", agent: "builder", tool, reason });
      return `${tool} was refused: ${reason}`;
    }
    // Where each goes is checked against what opens with the app now, before any is made.
    let places: (PanelAt | undefined)[];
    // One placed by a new one named earlier in the call (its tabWith or of): which, and the at asked, the name in it.
    const byName: ({ readonly index: number; readonly field: "tabWith" | "of"; readonly at: Record<string, unknown> } | undefined)[] = [];
    const paneStarted = new Map<string, string>();
    const at0 = (at: PanelAt | Record<string, unknown> | undefined) => (at && "side" in at && at["pane"] ? JSON.stringify(at) : undefined);
    const newPane = (index: number) => at0(places[index] ?? byName[index]?.at);
    try {
      const named = new Map<string, number>();
      asked.forEach(({ name, key }, index) => {
        if (name === undefined) return;
        if (key !== undefined) throw new Error(`widgets[${index}] has a key and a name: a name is for a new widget; one being changed is named by its key.`);
        if (named.has(name) || layoutKeys(draft.get().layout).includes(name)) throw new Error(`widgets[${index}].name "${name}" is already a widget's name or key; give each new one its own.`);
        named.set(name, index);
      });
      places = asked.map(({ at, key }, index) => {
        if (at === undefined) return undefined;
        const where = `widgets[${index}].at`;
        const given = (at && typeof at === "object" && !Array.isArray(at) ? at : {}) as Record<string, unknown>;
        const field = (["tabWith", "of"] as const).find((each) => typeof given[each] === "string" && named.has(given[each] as string));
        if (!field) return checkPanelAt(at, draft.get().layout, key, where);
        const target = named.get(given[field] as string)!;
        if (target >= index) throw new Error(`${where}.${field} "${given[field]}" is ${target === index ? "this widget" : "asked after this one"}: name one asked before it in this call.`);
        // Its shape is checked now, as if by the map; where it goes, once the named one is written.
        if (field === "of") checkPanelAt({ ...given, of: "map" }, draft.get().layout, key, where);
        else if (given["pane"] !== undefined && given["pane"] !== true) throw new Error(`${where}.pane must be true, to make the group a dock, or left out.`);
        else if (Object.keys(given).some((name) => name !== "tabWith" && name !== "pane")) throw new Error(`${where}: give one of {side, of, share?, pane?}, {tabWith, pane?}, {edge, collapsed?} or {controller}.`);
        byName[index] = { index: target, field, at: given };
        return undefined;
      });
      // A new pane holds two widgets or more: one asked into a new pane needs another asked with the same at, or placed by its name.
      const alone = asked.findIndex((_, index) => newPane(index) !== undefined
        && asked.filter((__, other) => newPane(other) === newPane(index)).length < 2 && !byName.some((each) => each?.index === index));
      if (alone >= 0) {
        throw new Error(`widgets[${alone}].at starts a dock no other widget in this call joins: ${NEW_PANE.replaceAll("panel", "widget")}`
          + " Or leave pane out.");
      }
      // Where the places asked put them, before any is made: a dock and a sidebar never share a side.
      let placed = draft.get().layout;
      const joined = new Map<string, string>();
      asked.forEach(({ key, name }, index) => {
        const at = places[index];
        const own = key ?? name ?? `widgets[${index}]`;
        if (at) placed = withPlaced(placed, own, sharedPaneAt(joined, at, own, placed));
      });
      checkSides(placed, "The layout these places make");
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      reportRefusal({ conversation: "builder", agent: "builder", tool, reason });
      return `${tool} was refused: ${reason}`;
    }
    // Each is written as soon as it is made, so the Design view opens it while the others are still being made; the runner
    // reads the turn's writes as one change. Each one's key once written, or none when it was not made, is for the ones
    // asked beside it by name.
    const writtenKeys = asked.map(() => {
      let resolve!: (key: string | undefined) => void;
      return { promise: new Promise<string | undefined>((done) => (resolve = done)), resolve: (key: string | undefined) => resolve(key) };
    });
    // A row each, in the order asked, after the turn's earlier ones; each set as its widget's making ends. One this turn
    // made already, changed again, keeps its row.
    const slots = asked.map(({ name, key, instructions }) => {
      const row: BuildRow = { state: "making", name: name ?? have.find((widget) => widget.key === key)?.title ?? shortName(instructions) };
      const earlier = key === undefined ? -1 : submission.rows.findIndex((each) => "key" in each && each.key === key);
      if (earlier >= 0) {
        submission.rows[earlier] = row;
        return earlier;
      }
      return submission.rows.push(row) - 1;
    });
    const setRow = (index: number, row: BuildRow) => {
      submission.rows[slots[index]!] = row;
      submission.onBuild?.([...submission.rows]);
    };
    submission.onBuild?.([...submission.rows]);
    const made = await Promise.all(asked.map(async ({ instructions, key: revised }, index) => {
      try {
        return await makeOne(instructions, revised, index, (key) => writtenKeys[index]!.resolve(key));
      } finally {
        writtenKeys[index]!.resolve(undefined);
      }
    }));
    async function makeOne(instructions: string, revised: string | undefined, index: number, wrote: (key: string) => void) {
      const outcome = await makeWidget({ ...map!, port: port! }, draft.get(), instructions, have.find((widget) => widget.key === revised), have);
      if ("problem" in outcome) {
        setRow(index, { state: "notMade", name: submission.rows[slots[index]!]!.name, problem: outcome.problem });
        reportRefusal({ conversation: "builder", agent: "builder", tool, reason: `"${instructions}": ${outcome.problem}`, notMade: true });
        dropped?.push({ name: asked[index]!.name ?? instructions, problem: outcome.problem });
        return { ...outcome, line: `For "${instructions}", ${tool} made no widget: ${outcome.problem}` };
      }
      // Made side by side, two new ones may choose one key; a new one opens with the app where it was asked to go, or
      // where a new panel goes, until it is moved; a changed one stays where it is, unless it was asked to go elsewhere.
      // A part the place names that went meanwhile places it as if none was named.
      // Ones asked together with the same new pane share it: the first written starts it, the rest join it.
      // One placed by a new one's name is written once that one is, by its key; as if no place was named when it was not made.
      const by = byName[index];
      const target = by ? await writtenKeys[by.index]!.promise : undefined;
      const resolved = (() => {
        if (!by || !target) return places[index];
        try { return checkPanelAt({ ...by.at, [by.field]: target }, draft.get().layout, revised, `widgets[${index}].at`); } catch { return undefined; }
      })();
      const shared = newPane(index);
      const starter = shared ? paneStarted.get(shared) : undefined;
      const at = starter && gridKeysOf(draft.get().layout).includes(starter) ? { tabWith: starter } : resolved;
      const usable = usableAt(draft.get().layout, at, outcome.widget.key);
      const written = revised
        ? (() => {
          const replaced = widgetReplaced(draft.get(), outcome.widget);
          const layout = usable ? movedPanel(replaced.layout, revised, usable) ?? replaced.layout : replaced.layout;
          return { widgets: replaced.widgets, layout, widget: outcome.widget };
        })()
        : widgetAdded(draft.get(), outcome.widget, { ...PLACING, ...(usable ? { at: usable } : {}) });
      const { widget } = written;
      draft.update({ widgets: written.widgets, layout: written.layout });
      wrote(widget.key);
      if (shared && !paneStarted.has(shared)) paneStarted.set(shared, widget.key);
      const opens = layoutKeys(written.layout).includes(widget.key);
      const flags = outcome.measure?.flags ?? [];
      const fixed = (outcome.advised ?? []).filter((flag) => !flags.includes(flag));
      setRow(index, flags.length > 0 || fixed.length > 0
        ? { state: flags.length > 0 ? "flagged" : "fixed", name: widget.title, key: widget.key, opens, fixed, flags }
        : { state: "made", name: widget.title, key: widget.key, opens });
      return {
        ...outcome, key: widget.key, title: widget.title, flags,
        line: [
          `${revised ? "Changed" : "Drafted"} widget "${widget.key}": ${JSON.stringify(widget.title)} — ${widget.purpose}`,
          `It asks: ${widget.queries.map((query) => String(query.args["description"] ?? query.id)).join("; ")}.`,
          opens ? `It opens with the app, arranged ${describeLayout(written.layout)}; the Design view shows it.` : "It does not open with the app: it is on demand, opened when the app's assistant finds it answers what a user asks.",
          ...(outcome.said ? [`The app's assistant said: ${outcome.said}`] : []),
        ].join("\n"),
      };
    }
    // Ones still flagged once made, after the app's assistant's advice, give the builder one more round, once a turn.
    const flagged = submission.reviewed ? [] : made.flatMap((outcome, index) => ("flags" in outcome && outcome.flags.length > 0 ? [{ outcome, index }] : []));
    const lines = made.map((outcome) => outcome.line);
    if (flagged.length > 0) {
      submission.reviewed = true;
      lines.push(stillFlagged(flagged.map(({ outcome, index }) => ({
        key: outcome.key, title: outcome.title, measure: outcome.measure!, advised: outcome.advised, kept: outcome.kept,
        shows: submission.built?.widgets.find((planned) => planned.name === asked[index]!.name)?.shows,
      }))));
    } else if (made.every((outcome) => "widget" in outcome)) {
      // All written, the turn ends on what the app's assistant said; one that was not is for the builder to explain.
      // One kept after the advice, with why.
      submission.drafted.push(...made.map((outcome) => ("said" in outcome ? [outcome.said, outcome.kept].filter(Boolean).join(" ") : "")));
      submission.ended = true;
    }
    return lines.join("\n\n");
  }

  /**
   * Writes the app whole for the open map, `sourceMap` when the turn began: its parts, then the app's widgets it keeps,
   * at once, so the Design view opens it; then each new or changed widget as it is made. Says what was written, and why
   * one was not made; refused, writes nothing.
   */
  async function writeWhole(args: unknown, sourceMap: string | undefined, submission: Submission, plan: BuilderTurn["plan"]): Promise<string> {
    const map = draft.map();
    if (!map) return `${WRITE_APP_TOOL} was refused: ${NO_MAP}`;
    const now = draft.get();
    const own = written() && now.writtenFor === map.itemId ? now.widgets : [];
    let entries = widgetEntries(args);
    const planned = !written();
    // A new app is written only from the plan the author built: its widgets, by name, in its order, where it put them.
    if (planned) {
      try {
        if (!plan) throw new Error(`a new app is written only from a plan the author built: propose one with ${PROPOSE_PLAN_TOOL}, and write it once they click ${BUILD_PLAN_LABEL}.`);
        if (!plan.built) throw new Error(`the author has not built the latest plan (${plan.plan.id}): wait for them to click ${BUILD_PLAN_LABEL} on its card, or propose a changed plan with ${PROPOSE_PLAN_TOOL}.`);
        if (plan.plan.mapId !== map.itemId) throw new Error(`the plan built (${plan.plan.id}) was made for another web map; propose one for this map with ${PROPOSE_PLAN_TOOL}.`);
        if (entries.some(({ key }) => key !== undefined)) throw new Error("a new app has no widgets to keep by key: give each of the plan's widgets its name and instructions.");
        checkAgainstPlan(plan.plan, entries.map(({ name }) => name));
      } catch (error) {
        return submission.attempts.refuse(WRITE_APP_TOOL, error);
      }
      const order = plan.plan.widgets.map((widget) => widget.name);
      entries = [...entries].sort((one, other) => order.indexOf(one.name!) - order.indexOf(other.name!)).map((entry) => {
        const planned = plan.plan.widgets.find((widget) => widget.name === entry.name)!;
        return entry.at === undefined && planned.at ? { ...entry, at: planned.at } : entry;
      });
    }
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
      const opening = entries.filter(({ instructions, key }) => instructions && !key).length
        + layoutKeys(now.layout).filter((key) => entries.some((entry) => entry.key === key)).length;
      if (opening > MAX_OPEN_WIDGETS) throw new Error(tooManyOpen(opening));
      if (!map.port && entries.some(({ instructions }) => instructions)) throw new Error("the map is still opening, so no widget can be made yet. Try again once it has.");
      checkDrawnWith(parts.catalogs, own.filter((widget) => entries.some(({ instructions, key }) => !instructions && key === widget.key)),
        "Keep those catalogs, or give the widget instructions so it is made again, or leave it out.");
    } catch (error) {
      return submission.attempts.refuse(WRITE_APP_TOOL, error);
    }
    const kept = new Set(entries.flatMap(({ key }) => key ?? []));
    // The app's widgets it keeps stay where the author arranged them; the others go with the app they were made for.
    draft.update({ ...parts, ...widgetsKept({ widgets: own, layout: now.layout }, (key) => kept.has(key)), writtenFor: map.itemId });
    const asked = entries.filter(({ instructions }) => instructions);
    const lines = [
      `Wrote the app "${parts.title}" for this map; the Design view shows it.`,
      ...(kept.size > asked.filter(({ key }) => key).length ? [`It keeps: ${widgetKeys()}.`] : []),
      ...(asked.length > 0 ? [await draftWidgets(asked, submission, WRITE_APP_TOOL, planned ? submission.dropped : undefined)] : []),
    ];
    // The intent and starters were written for the plan's widgets: one not made, they would promise what it showed. They
    // are held back, so the app has no intent, and Save waits, until they are given again knowing it.
    submission.held.clear();
    if (submission.dropped.length > 0) {
      draft.update({ intent: "", starters: [] });
      submission.held.add("intent").add("starters");
      const names = submission.dropped.map(({ name }) => `“${name}”`).join(", ");
      lines.push(`Not made: ${names}, so the intent and starters you gave, written for the plan, are held back: the app has no intent until`
        + ` you give them again with setIntent and setStarters, promising nothing ${names} would have shown. The author is told which was not made and why.`);
    }
    if (asked.length === 0) submission.ended = true;
    if (submission.ended) submission.said = sentenceOf(args) ?? "";
    return lines.join("\n\n");
  }

  function buildAgent(turn: BuilderTurn, submission: Submission, reads: MapSession | undefined) {
    const { called } = submission;
    const askAuthor = new ContractTool({
      name: ASK_AUTHOR_TOOL,
      description: "Asks the author the decisions you cannot reasonably make yourself, together, as a card: each question with the choice you recommend, shown first, and the others,"
        + " and an Other… row for their own words. Writes nothing; ends your turn.",
      schema: ASK_AUTHOR_SCHEMA as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(ASK_AUTHOR_TOOL);
        let text: string;
        if (submission.surface) text = `${ASK_AUTHOR_TOOL} was refused: this turn has already shown the author a card; your turn is over.`;
        else {
          try {
            const asked = checkQuestions(args, turn.surfaceId.replace(/^builder-/, "q"));
            submission.questions = asked;
            submission.surface = questionsCard(catalog, asked, turn.surfaceId);
            submission.said = sentenceOf(args) ?? "";
            text = `The ${asked.questions.length === 1 ? "question is" : `${asked.questions.length} questions are`} shown to the author. Nothing is written; your turn is over.`;
          } catch (error) {
            text = submission.attempts.refuse(ASK_AUTHOR_TOOL, error);
          }
        }
        report(ASK_AUTHOR_TOOL, text);
        return text;
      },
    });
    const proposePlan = new ContractTool({
      name: PROPOSE_PLAN_TOOL,
      description: `Shows the author a new app's plan as a card with a ${BUILD_PLAN_LABEL} button, before anything is written: a short intent, the starters, and the widgets it opens with. Writes nothing; ends your turn. Only for an app not yet written.`,
      schema: {
        type: "object",
        properties: {
          intent: { type: "string", maxLength: MAX_PLAN_INTENT, description: "What the app is for and for whom, in a sentence or two, in the author's language." },
          starters: { type: "array", minItems: MIN_STARTERS, maxItems: MAX_STARTERS, items: { type: "string", maxLength: MAX_STARTER_CHARACTERS }, description: "The questions the app opens with." },
          widgets: {
            type: "array", minItems: 1, maxItems: MAX_OPEN_WIDGETS,
            description: "The widgets the app opens with, in order.",
            items: {
              type: "object",
              properties: {
                name: { type: "string", maxLength: MAX_WIDGET_NAME, description: "A short name, unique in the plan, in the author's language: writeApp gives each widget its plan name." },
                shows: { type: "string", maxLength: MAX_PLAN_SHOWS, description: "What it shows, in a few words: what it counts, ranks, charts or lists." },
                at: { ...AT_SCHEMA, description: `Where it sits; leave it out for where a new panel goes. ${AT_SCHEMA.description} A widget at names is one before it in the plan, by name.` },
                basis: {
                  type: "array", minItems: 1, maxItems: MAX_WIDGET_BASIS,
                  description: `The fields read with ${VALUES_TOOL} in this conversation that it counts, ranks, charts or lists; the card draws what was read under it.`,
                  items: {
                    type: "object",
                    properties: { layer: { type: "string" }, field: { type: "string" } },
                    required: ["layer", "field"],
                    additionalProperties: false,
                  },
                },
              },
              required: ["name", "shows", "basis"],
              additionalProperties: false,
            },
          },
          say: { type: "string", description: "A sentence to the author: what you chose that they may want to change, in their language." },
        },
        required: ["intent", "starters", "widgets", "say"],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(PROPOSE_PLAN_TOOL);
        const map = draft.map();
        let text: string;
        if (!map) text = `${PROPOSE_PLAN_TOOL} was refused: ${NO_MAP}`;
        else if (written()) {
          text = `${PROPOSE_PLAN_TOOL} was refused: the app is written; change its parts with their tools, or write it whole again with ${WRITE_APP_TOOL}.`;
        } else if ((turn.reads?.length ?? 0) === 0 && submission.reads.length === 0) {
          text = submission.attempts.refuse(PROPOSE_PLAN_TOOL, new Error(UNREAD));
        } else {
          try {
            const plan = checkPlan(args, turn.surfaceId.replace(/^builder-/, "p"), map.itemId, [...(turn.reads ?? []), ...submission.reads]);
            submission.plan = plan;
            submission.surface = planCard(catalog, plan, turn.surfaceId);
            submission.said = sentenceOf(args) ?? "";
            text = `The plan is shown to the author with a ${BUILD_PLAN_LABEL} button. Nothing is written; your turn is over.`;
          } catch (error) {
            text = submission.attempts.refuse(PROPOSE_PLAN_TOOL, error);
          }
        }
        report(PROPOSE_PLAN_TOOL, text);
        return text;
      },
    });
    const sourceMap = draft.map()?.itemId;
    const writeApp = new ContractTool({
      name: WRITE_APP_TOOL,
      description: "Writes the whole app at once, and the Design view shows it: each part as setIntent, setGuidance, setTitle, setCatalogs and setStarters take it,"
        + " and the widgets it opens with, which the app's assistant makes from your instructions, each written as it is made (as long as an answer in the app)."
        + " The author can undo it. Every widget made ends your turn, unless one may show its users little: the reply says what then.",
      schema: {
        type: "object",
        properties: {
          ...PART_SCHEMAS,
          widgets: {
            type: "array", minItems: 1, maxItems: MAX_WIDGETS,
            items: { ...WIDGET_ENTRY, properties: {
              ...WIDGET_ENTRY.properties,
              key: { type: "string", description: "One of the app's widgets: alone, to keep it; with instructions, to change it." },
              at: { ...AT_SCHEMA, description: `Where a new one opens around the map; leave it out for where a new panel goes. ${AT_SCHEMA.description} ${AT_NAMES}` },
            } },
            description: "The widgets the app opens with: instructions for a new one, or the key of one the app has to keep.",
          },
          say: { type: "string", description: "One short sentence shown when the app is written, in the author's language." },
        },
        required: ["title", "intent", "catalogs", "starters", "widgets"],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(WRITE_APP_TOOL);
        const text = await writeWhole(args, sourceMap, submission, turn.plan);
        report(WRITE_APP_TOOL, text);
        return text;
      },
    });
    const arrangeWidgets = new ContractTool({
      name: ARRANGE_WIDGETS_TOOL,
      description: "Arranges the widgets the app opens with around its map, at once, as the author's hand does in the Design view: moves or resizes one,"
        + " takes one out of the opening layout (on demand), or puts one on demand back. All moves are made or none; the author can undo them.",
      schema: {
        type: "object",
        properties: {
          moves: {
            type: "array", minItems: 1,
            description: "In order: {widget, at} moves it, or puts it back when on demand; {widget, width} gives its part that percent of the"
              + " nearest row holding it beside something else, {widget, height} that percent of the nearest column; {widget, onDemand: true}"
              + " takes it out of the opening layout.",
            items: {
              type: "object",
              properties: {
                widget: { type: "string" }, at: AT_SCHEMA, width: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE },
                height: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE }, onDemand: { type: "boolean", enum: [true] },
              },
              required: ["widget"],
              additionalProperties: false,
            },
          },
        },
        required: ["moves"],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(ARRANGE_WIDGETS_TOOL);
        let text = notYet(ARRANGE_WIDGETS_TOOL);
        if (text === undefined) {
          try {
            const layout = arranged((args as { moves?: unknown } | null)?.moves);
            draft.update({ widgets: draft.get().widgets, layout });
            const onDemand = draft.get().widgets.filter((widget) => !layoutKeys(layout).includes(widget.key));
            text = `Arranged: ${describeLayout(layout)}.${onDemand.length ? ` On demand: ${onDemand.map((widget) => `"${widget.key}"`).join(", ")}.` : ""}`;
          } catch (error) {
            text = `${ARRANGE_WIDGETS_TOOL} was refused, and nothing was moved: ${error instanceof Error ? error.message : String(error)}`;
          }
        }
        report(ARRANGE_WIDGETS_TOOL, text);
        return text;
      },
    });
    const tools = [
      askAuthor,
      proposePlan,
      writeApp,
      arrangeWidgets,
      tool("setIntent", `Writes the app's intent: what the app is for, addressed to the app's assistant. At most ${MAX_INTENT_CHARACTERS} characters.`, "intent", (value) => {
        const intent = checkIntent(value);
        draft.update({ intent });
        return `The intent is now (${intent.length} characters): ${intent}`;
      }, submission),
      tool("setGuidance", "Replaces the app’s guidance — lasting preferences for how to answer, and what words mean in this app — leaving the purpose unchanged. The whole text each time; \"\" to remove it.", "guidance", (value) => {
        if (value === undefined) throw new Error("guidance is missing; pass an empty string to remove it.");
        const guidance = checkGuidance(value);
        draft.update({ guidance });
        return guidance ? `The guidance is now: ${guidance}` : "The guidance is now empty.";
      }, submission),
      tool("setTitle", `Writes the app's title. At most ${MAX_TITLE_CHARACTERS} characters.`, "title", (value) => {
        const title = checkTitle(value);
        if (!title) throw new Error("title is empty; give the app a few words.");
        draft.update({ title });
        return `The title is now: ${title}`;
      }, submission),
      tool("setCatalogs", "Writes which catalogs the app's answers may draw with, beyond layout and the map's buttons, which every app has. The whole list each time; [] for none.", "catalogs", (value) => {
          const catalogs = checkCatalogs(value);
          checkDrawnWith(catalogs, draft.get().widgets, `Keep those catalogs, or first change the widget with ${DRAFT_WIDGET_TOOL} or remove it with ${REMOVE_WIDGET_TOOL}.`);
          draft.update({ catalogs });
          return `The catalogs are now: ${catalogs.join(", ") || "none"}`;
        }, submission),
      tool("setStarters", `Writes the questions the app opens with, shown to its users as buttons. The whole list each time; ${MIN_STARTERS} to ${MAX_STARTERS}, each at most ${MAX_STARTER_CHARACTERS} characters.`, "starters", (value) => {
          const starters = checkStarters(value);
          draft.update({ starters });
          return `The starters are now: ${starters.map((text) => JSON.stringify(text)).join(", ") || "none"}`;
        }, submission),
      new ContractTool({
        name: DRAFT_WIDGET_TOOL,
        description: "Asks the app's assistant to make widgets from your instructions, or to change ones by key, all at once, and writes them to the app;"
          + " the Design view shows them. Takes as long as an answer in the app. Widgets written end your turn, unless one may show its users little: the reply says what then.",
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
                properties: {
                  ...WIDGET_ENTRY.properties, key: { type: "string", description: "The widget to change; leave it out for a new one." },
                  at: { ...AT_SCHEMA, description: `Where it opens around the map; leave it out for where a new panel goes. ${AT_SCHEMA.description} ${AT_NAMES}` },
                },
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
            const gone = draft.get().widgets.find((widget) => widget.key === key);
            if (!gone) {
              text = `${REMOVE_WIDGET_TOOL} was refused: the app has no widget ${JSON.stringify(key)}. Its widgets: ${widgetKeys()}.`;
            } else {
              draft.update(widgetsKept(draft.get(), (each) => each !== gone.key));
              text = `Removed widget "${gone.key}" (${gone.title}). The app's widgets: ${widgetKeys()}.`;
            }
          }
          report(REMOVE_WIDGET_TOOL, text);
          return text;
        },
      }),
    ];
    // Values are read, not guessed, and a catalog's fields described: the map package's own tools, over the turn's
    // still session of this map, which nothing else uses.
    const readTools = reads?.tools({
      onCalled: (name, text, ok) => {
        called.push(name);
        report(name, text);
      },
      onValues: (read) => submission.reads.push(read),
    }).filter((each) => each.name === VALUES_TOOL || each.name === "describeLayer") ?? [];
    return createTurnAgent({
      model, systemPrompt, tools: [...tools, ...readTools], usage: { conversation: "builder", agent: "builder" },
      done: () => submission.surface !== null || submission.ended,
      onActivity: (activity) => options.onActivity?.(activity),
    });
  }

  /** The draft's layout with `moves` made, in order, held to what Save checks; throws what to fix, naming the widgets. */
  function arranged(moves: unknown): LayoutNode | undefined {
    if (!Array.isArray(moves) || moves.length === 0) throw new Error("give moves: [{widget, at}, {widget, width}, {widget, height} or {widget, onDemand: true}, …].");
    const { widgets } = draft.get();
    let layout = draft.get().layout;
    const panes = new Map<string, string>();
    moves.forEach((move, index) => {
      const where = `moves[${index}]`;
      const { widget: key, at, width, height, onDemand, ...rest } = (move && typeof move === "object" ? move : {}) as Record<string, unknown>;
      const open = layoutKeys(layout);
      if (typeof key !== "string" || !widgets.some((widget) => widget.key === key)) throw new Error(`${where}.widget ${JSON.stringify(key)} is not one of the app's widgets: ${widgetKeys()}.`);
      if (Object.keys(rest).length > 0 || [at, width ?? height, onDemand].filter((each) => each !== undefined).length !== 1) {
        throw new Error(`${where}: give one of at, width, height or onDemand: true.`);
      }
      if (onDemand !== undefined) {
        if (onDemand !== true) throw new Error(`${where}.onDemand must be true.`);
        layout = withoutPanel(layout, key);
      } else if (at === undefined) {
        const size = checkPanelSize(width, height, where);
        if (!open.includes(key)) throw new Error(`${where}: "${key}" is on demand, so it has no size; put it back with at first.`);
        layout = resizedPanel(layout, key, size);
      } else {
        const place = sharedPaneAt(panes, checkPanelAt(at, layout, key, `${where}.at`), key, layout);
        layout = open.includes(key) ? movedPanel(layout, key, place) : widgetPutBack({ widgets, layout }, key, { ...PLACING, at: place });
      }
    });
    checkSides(layout, "The arrangement");
    return layout && checkLayout(layout, widgets);
  }

  return {
    systemPrompt,
    async generate(turn, signal) {
      const map = draft.map();
      if (turn.exploreIdeas) {
        if (!map) throw new Error("Choose a web map to explore app ideas.");
        options.onActivity?.({ kind: "model" });
        const { ideas, question } = await offerAppIdeas(turnModel(model, { conversation: "builder", agent: "ideas" }), map, options.ideasLanguage, signal);
        const surface = ideas.length ? ideaChoices(catalog, ideas, turn.surfaceId) : [];
        options.onCalled?.(OFFER_IDEAS, ideas.length ? `Offered ${ideas.length} app direction(s).` : "Asked for more context.");
        return { text: question, surface, ideas, called: [OFFER_IDEAS] };
      }
      const submission: Submission = {
        surface: null, attempts: new Attempts({ conversation: "builder", agent: "builder" }), called: [], drafted: [], dropped: [], held: new Set(), ended: false, rows: [], reads: [],
        reviewed: false, ...(turn.onBuild ? { onBuild: turn.onBuild } : {}), ...(turn.plan?.built ? { built: turn.plan.plan } : {}),
      };
      const { writtenFor, ...parts } = draft.get();
      const message = buildBuilderTurnMessage({
        ...turn, map, ...parts, elsewhere: map !== null && parts.intent !== "" && writtenFor !== map.itemId,
      });
      const reads = map?.port ? createMapSession(map.port, { describeFirst: mapSchema(map.layers).describeFirst, still: true }) : undefined;
      let result;
      try {
        result = await buildAgent(turn, submission, reads).invoke({ messages: [new HumanMessage(message)] }, signal ? { signal } : undefined);
      } finally {
        reads?.dispose();
      }
      // A surface, or the app written whole, came with its sentence; widgets drafted alone, with the app's assistant's.
      const said = submission.said !== undefined ? submission.said
        : submission.drafted.length > 0 ? submission.drafted.filter(Boolean).join(" ") : lastText(result.messages as BaseMessage[]).trim();
      // A plan's widget not made is told to the author by the Host, whatever the builder says of it.
      const text = [
        said, ...submission.dropped.map(({ name, problem }) => `“${name}” was not made: ${problem}`),
        // Held this turn, or still without the intent a widget not made took away (only that leaves widgets without one).
        ...(submission.held.size > 0 || (!draft.get().intent && draft.get().widgets.length > 0) ? [SAVE_WAITS] : []),
      ].filter(Boolean).join("\n\n");
      if (!text && !submission.surface && submission.called.length === 0) throw new Error("The turn ended with neither an answer nor a change.");
      return {
        text, surface: submission.surface ?? [], called: submission.called,
        ...(submission.plan ? { plan: submission.plan } : {}), ...(submission.questions ? { questions: submission.questions } : {}), ...(submission.reads.length > 0 ? { reads: submission.reads } : {}),
      };
    },
  };
}
