/**
 * The builder's tools as the model is given them: each one's schema and description, its checks and its reply, and the
 * map's reading tools over the turn's still session. Making surfaces and writing the app whole are their modules'.
 */

import { sentenceOf } from "@agentic-workspace/a2ui/express.js";
import { ANY_ARGUMENTS, ContractTool } from "@agentic-workspace/core/model/tool-loop.js";
import { coverageOf, INTERACTION_KINDS, type InteractionKind } from "@agentic-workspace/app-agent/surface-interactions.js";
import {
  APP_CATALOGS, EDGE_SIDES, MAP_CORNERS, checkCatalogs, checkGuidance, checkIntent, checkLayout, checkStarters, checkTitle, MAX_INTENT_CHARACTERS,
  MAX_STARTER_CHARACTERS, MAX_STARTERS, MAX_WRITTEN_STARTERS, MIN_STARTERS, MAX_TITLE_CHARACTERS, MAX_OPEN_SURFACES, MAX_SURFACES, type LayoutNode,
} from "@agentic-workspace/definition/app-definition.js";
import {
  checkPanelAt, checkPanelSize, describeLayout, layoutKeys, MAX_SHARE, MIN_SHARE, movedPanel, resizedPanel, surfacePutBack, surfacesKept, NEW_PANE,
  sharedPaneAt, withoutPanel,
} from "@agentic-workspace/definition/layout.js";
import type { MapSession } from "@agentic-workspace/map/session.js";
import { ASK_AUTHOR_SCHEMA, ASK_AUTHOR_TOOL, checkQuestions, questionsCard } from "./builder-ask.js";
import {
  BUILD_PLAN_LABEL, checkPlan, MAX_PLAN_INTENT, MAX_PLAN_SHOWS, MAX_SURFACE_BASIS, MAX_SURFACE_NAME, planCard, PROPOSE_PLAN_TOOL,
} from "./builder-plan.js";
import {
  ARRANGE_SURFACES_TOOL, DECLINE_INTERACTIONS_TOOL, DRAFT_SURFACE_TOOL, REMOVE_SURFACE_TOOL, VALUES_TOOL, WRITE_APP_TOOL,
} from "./builder-prompt.js";
import type { BuilderTurn } from "./builder-agent.js";
import { NO_MAP, PLACING, surfaceEntries, type BuilderContext, type Submission } from "./builder-context.js";
import { unaskedSurfaces, type createSurfaceDrafting } from "./builder-surfaces.js";
import { checkDrawnWith, type createWriteWhole } from "./builder-write.js";

/** Each part of an app as the tools that write it take it. */
const PART_SCHEMAS = {
  title: { type: "string", maxLength: MAX_TITLE_CHARACTERS },
  intent: { type: "string", maxLength: MAX_INTENT_CHARACTERS },
  guidance: { type: "string", maxLength: MAX_INTENT_CHARACTERS },
  catalogs: { type: "array", items: { type: "string", enum: [...APP_CATALOGS] } },
  starters: { type: "array", minItems: MIN_STARTERS, maxItems: MAX_STARTERS, items: { type: "string", maxLength: MAX_STARTER_CHARACTERS } },
} as const;
type Part = keyof typeof PART_SCHEMAS;

/** A surface as the builder asks for it: what it shows, in words, or the one to keep (or change) by key. */
const SURFACE_ENTRY = {
  type: "object",
  properties: {
    instructions: { type: "string", maxLength: MAX_INTENT_CHARACTERS, description: "What the surface shows and for whom, in the author's language and in words: what it counts, ranks or lists, of which layer, what it keeps up with, and what its users set for it (a choice, an area drawn, a text typed), if anything. Not how to draw it." },
    key: { type: "string" },
    name: { type: "string", maxLength: MAX_SURFACE_NAME, description: "For a new surface: a short name, unique in this call, by which a later entry's at names it before its key is known." },
  },
  additionalProperties: false,
} as const;

/** Where a surface goes around the map, as `draftSurface` and `arrangeSurfaces` take it. */
const AT_SCHEMA = {
  type: "object",
  description: "{side, of, share?, pane?, collapsed?} splits the map or a surface that opens with the app (of: \"map\" or its key) and puts this one on that side,"
    + ` taking share percent of it (${MIN_SHARE}–${MAX_SHARE}), in a new dock with pane: true; {tabWith} adds it as a tab beside one, in its dock`
    + " when it is in one; {edge} puts it in the dock at that edge of the app, full height, made if there is none, and"
    + ` shows it there; {controller} puts it in the launcher at that place on the map, made if there is none. ${NEW_PANE.replaceAll("panel", "surface")}`
    + " Surfaces given the same new-dock at in one call share that one dock.",
  properties: {
    side: { type: "string", enum: ["left", "right", "top", "bottom"] },
    of: { type: "string" },
    share: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE },
    pane: { type: "boolean", enum: [true] },
    tabWith: { type: "string", description: "A surface, never \"map\": a tab beside it, in its dock when it is in one. To sit beside the map, give {side, of: \"map\"}." },
    edge: { type: "string", enum: [...EDGE_SIDES] },
    collapsed: { type: "boolean", description: "Into a dock (pane: true, edge, or tabWith a surface in one): whether the dock opens folded to its icon rail." },
    controller: { type: "string", enum: [...MAP_CORNERS] },
  },
  additionalProperties: false,
} as const;

/** How an entry's at names a surface, said once beside each tool's at. */
const AT_NAMES = "A surface at names (of or tabWith) is one that opens with the app, by its key, or one asked earlier in this same call, by its"
  + " name or key: placed once that one is written. Never this surface itself or one asked after it.";

/** The most a reason for doing without a kind may run to: a sentence. */
const MAX_DECLINE_WHY = 200;

const UNREAD = `a plan is made from the map's data, and this conversation has not read it yet: call ${VALUES_TOOL} once on all the fields the app's surfaces would count, rank, chart or list, to see what they hold and how their values spread, then propose the plan.`;

/** The builder's tools for each turn, over its draft: surfaces made by `draftSurfaces`, the app written whole by `writeWhole`. */
export function createBuilderTools(context: BuilderContext, { draftSurfaces, writeWhole }: {
  readonly draftSurfaces: ReturnType<typeof createSurfaceDrafting>["draftSurfaces"];
  readonly writeWhole: ReturnType<typeof createWriteWhole>;
}) {
  const { draft, catalog, report, written, notYet, surfaceKeys } = context;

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

  /** The turn's tools: the builder's own, and the map's reading tools over the turn's still session `reads`. */
  function turnTools(turn: BuilderTurn, submission: Submission, reads: MapSession | undefined) {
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
      description: `Shows the author a new app's plan as a card with a ${BUILD_PLAN_LABEL} button, before anything is written: a short intent, the starters, and the surfaces it opens with. Writes nothing; ends your turn. Only for an app not yet written.`,
      schema: {
        type: "object",
        properties: {
          intent: { type: "string", maxLength: MAX_PLAN_INTENT, description: `What the app is for and for whom, in the author's language: the card's summary in two or three sentences, at most ${MAX_PLAN_INTENT} characters, not the intent writeApp writes once it is built.` },
          starters: { type: "array", minItems: MIN_STARTERS, maxItems: MAX_WRITTEN_STARTERS, items: { type: "string", maxLength: MAX_STARTER_CHARACTERS }, description: "The questions the app opens with." },
          surfaces: {
            type: "array", minItems: 1, maxItems: MAX_OPEN_SURFACES,
            description: "The surfaces the app opens with, in order.",
            items: {
              type: "object",
              properties: {
                name: { type: "string", maxLength: MAX_SURFACE_NAME, description: "A short name, unique in the plan, in the author's language: writeApp gives each surface its plan name." },
                shows: { type: "string", maxLength: MAX_PLAN_SHOWS, description: `What it shows, in a sentence or two, at most ${MAX_PLAN_SHOWS} characters: what it counts, ranks, charts or lists and what its users set for it, if anything; an order, a limit or how it is drawn only where the author asked for one. The app's assistant makes it from this.` },
                at: { ...AT_SCHEMA, description: `Where it sits; leave it out for where a new panel goes. ${AT_SCHEMA.description} A surface at names is one before it in the plan, by name.` },
                basis: {
                  type: "array", minItems: 1, maxItems: MAX_SURFACE_BASIS,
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
        required: ["intent", "starters", "surfaces", "say"],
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
        + " and the surfaces it opens with, which the app's assistant makes from your instructions, each written as it is made (as long as an answer in the app)."
        + " The author can undo it. Every surface made ends your turn, unless one may show its users little or say too much: the reply says what then.",
      schema: {
        type: "object",
        properties: {
          ...PART_SCHEMAS,
          surfaces: {
            type: "array", minItems: 1, maxItems: MAX_SURFACES,
            items: { ...SURFACE_ENTRY, properties: {
              ...SURFACE_ENTRY.properties,
              key: { type: "string", description: "One of the app's surfaces: alone, to keep it; with instructions, to change it." },
              at: { ...AT_SCHEMA, description: `Where a new one opens around the map; leave it out for where a new panel goes. ${AT_SCHEMA.description} ${AT_NAMES}` },
            } },
            description: "The surfaces the app opens with: instructions for a new one, or the key of one the app has to keep.",
          },
          say: { type: "string", description: "One short sentence shown when the app is written, in the author's language." },
        },
        required: ["title", "intent", "catalogs", "starters", "surfaces"],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(WRITE_APP_TOOL);
        const text = await writeWhole(args, sourceMap, submission, turn.plan);
        report(WRITE_APP_TOOL, text);
        return text;
      },
    });
    const arrangeSurfaces = new ContractTool({
      name: ARRANGE_SURFACES_TOOL,
      description: "Arranges the surfaces the app opens with around its map, at once, as the author's hand does in the Design view: moves or resizes one,"
        + " takes one out of the opening layout (on demand), or puts one on demand back. All moves are made or none; the author can undo them.",
      schema: {
        type: "object",
        properties: {
          moves: {
            type: "array", minItems: 1,
            description: "In order: {surface, at} moves it, or puts it back when on demand; {surface, width} gives its part that percent of the"
              + " nearest row holding it beside something else, {surface, height} that percent of the nearest column; {surface, onDemand: true}"
              + " takes it out of the opening layout.",
            items: {
              type: "object",
              properties: {
                surface: { type: "string" }, at: AT_SCHEMA, width: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE },
                height: { type: "integer", minimum: MIN_SHARE, maximum: MAX_SHARE }, onDemand: { type: "boolean", enum: [true] },
              },
              required: ["surface"],
              additionalProperties: false,
            },
          },
        },
        required: ["moves"],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(ARRANGE_SURFACES_TOOL);
        let text = notYet(ARRANGE_SURFACES_TOOL);
        if (text === undefined) {
          try {
            const layout = arranged((args as { moves?: unknown } | null)?.moves);
            draft.update({ surfaces: draft.get().surfaces, layout });
            const onDemand = draft.get().surfaces.filter((surface) => !layoutKeys(layout).includes(surface.key));
            text = `Arranged: ${describeLayout(layout)}.${onDemand.length ? ` On demand: ${onDemand.map((surface) => `"${surface.key}"`).join(", ")}.` : ""}`;
          } catch (error) {
            text = `${ARRANGE_SURFACES_TOOL} was refused, and nothing was moved: ${error instanceof Error ? error.message : String(error)}`;
          }
        }
        report(ARRANGE_SURFACES_TOOL, text);
        return text;
      },
    });
    const declineInteractions = new ContractTool({
      name: DECLINE_INTERACTIONS_TOOL,
      description: "Says why the app does without a kind of use the Host advised it lacks (find, narrow, inspect, orient): a sentence each, which the author's card shows"
        + " beside it, so they may ask for it all the same. Writes nothing; ends your turn.",
      schema: {
        type: "object",
        properties: {
          declined: {
            type: "array", minItems: 1, maxItems: INTERACTION_KINDS.length,
            items: {
              type: "object",
              properties: {
                kind: { type: "string", enum: [...INTERACTION_KINDS] },
                why: { type: "string", maxLength: MAX_DECLINE_WHY, description: "Why the intent does not call for it, in a sentence, in the author's language." },
              },
              required: ["kind", "why"],
              additionalProperties: false,
            },
          },
        },
        required: ["declined"],
        additionalProperties: false,
      } as unknown as typeof ANY_ARGUMENTS,
      func: async (args: unknown) => {
        called.push(DECLINE_INTERACTIONS_TOOL);
        let text = notYet(DECLINE_INTERACTIONS_TOOL);
        if (text === undefined) {
          try {
            const given = (args as { declined?: unknown } | null)?.declined;
            if (!Array.isArray(given) || given.length === 0) throw new Error("give declined: [{kind, why}, …].");
            const coverage = coverageOf(draft.get().surfaces);
            const told = INTERACTION_KINDS.filter((kind) => (submission.interactions.advised.has(kind) || submission.advised.includes(kind)) && coverage[kind].length === 0);
            const entries = given.map((entry, index) => {
              const { kind, why } = (entry ?? {}) as Record<string, unknown>;
              if (!INTERACTION_KINDS.includes(kind as InteractionKind)) throw new Error(`declined[${index}].kind must be one of ${INTERACTION_KINDS.join(", ")}.`);
              const known = kind as InteractionKind;
              if (coverage[known].length > 0) throw new Error(`the app lets its users ${known} already (${coverage[known].map(({ title }) => `“${title}”`).join(", ")}).`);
              if (!told.includes(known)) throw new Error(`the Host has not advised that the app lacks ${known}; only a kind it advised is declined${told.length > 0 ? ` (${told.join(", ")})` : ""}.`);
              const said = typeof why === "string" ? why.trim().replace(/\s+/g, " ") : "";
              if (!said) throw new Error(`declined[${index}].why is empty: say in a sentence why the intent does not call for it.`);
              return [known, said.slice(0, MAX_DECLINE_WHY)] as const;
            });
            for (const [kind, why] of entries) submission.declined.set(kind, why);
            submission.ended = true;
            text = `The author's card shows the app does without ${entries.map(([kind]) => kind).join(", ")}, with why. Nothing is written; your turn is over.`;
          } catch (error) {
            text = submission.attempts.refuse(DECLINE_INTERACTIONS_TOOL, error);
          }
        }
        report(DECLINE_INTERACTIONS_TOOL, text);
        return text;
      },
    });
    const tools = [
      askAuthor,
      declineInteractions,
      proposePlan,
      writeApp,
      arrangeSurfaces,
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
          checkDrawnWith(catalogs, draft.get().surfaces, `Keep those catalogs, or first change the surface with ${DRAFT_SURFACE_TOOL} or remove it with ${REMOVE_SURFACE_TOOL}.`);
          draft.update({ catalogs });
          return `The catalogs are now: ${catalogs.join(", ") || "none"}`;
        }, submission),
      tool("setStarters", `Writes the questions the app opens with, shown to its users as buttons. The whole list each time; ${MIN_STARTERS} to ${MAX_STARTERS}, each at most ${MAX_STARTER_CHARACTERS} characters.`, "starters", (value) => {
          const starters = checkStarters(value);
          draft.update({ starters });
          return `The starters are now: ${starters.map((text) => JSON.stringify(text)).join(", ") || "none"}`;
        }, submission),
      new ContractTool({
        name: DRAFT_SURFACE_TOOL,
        description: "Asks the app's assistant to make surfaces from your instructions, or to change ones by key, all at once, and writes them to the app;"
          + " the Design view shows them. Takes as long as an answer in the app. Surfaces written end your turn, unless one may show its users little or say too much: the reply says what then.",
        schema: {
          type: "object",
          properties: {
            surfaces: {
              type: "array",
              minItems: 1,
              maxItems: MAX_SURFACES,
              description: "One entry per surface, everything the author asked for at once.",
              items: {
                ...SURFACE_ENTRY,
                properties: {
                  ...SURFACE_ENTRY.properties, key: { type: "string", description: "The surface to change; leave it out for a new one." },
                  at: { ...AT_SCHEMA, description: `Where it opens around the map; leave it out for where a new panel goes. ${AT_SCHEMA.description} ${AT_NAMES}` },
                },
                required: ["instructions"],
              },
            },
          },
          required: ["surfaces"],
          additionalProperties: false,
        } as unknown as typeof ANY_ARGUMENTS,
        func: async (args: unknown) => {
          called.push(DRAFT_SURFACE_TOOL);
          const asked = surfaceEntries(args);
          const text = notYet(DRAFT_SURFACE_TOOL)
            ?? unaskedSurfaces(asked, submission)
            ?? (asked.length === 0 || asked.some(({ instructions }) => !instructions)
              ? `${DRAFT_SURFACE_TOOL} was refused: give surfaces, each with instructions that say what it shows.`
              : await draftSurfaces(asked, submission));
          report(DRAFT_SURFACE_TOOL, text);
          return text;
        },
      }),
      new ContractTool({
        name: REMOVE_SURFACE_TOOL,
        description: "Takes one surface away from the app, at once.",
        schema: { type: "object", properties: { key: { type: "string" } }, required: ["key"], additionalProperties: false } as unknown as typeof ANY_ARGUMENTS,
        func: async (args: unknown) => {
          called.push(REMOVE_SURFACE_TOOL);
          const key = (args as Record<string, unknown> | null)?.["key"];
          let text = notYet(REMOVE_SURFACE_TOOL);
          if (text === undefined) {
            const gone = draft.get().surfaces.find((surface) => surface.key === key);
            if (!gone) {
              text = `${REMOVE_SURFACE_TOOL} was refused: the app has no surface ${JSON.stringify(key)}. Its surfaces: ${surfaceKeys()}.`;
            } else {
              draft.update(surfacesKept(draft.get(), (each) => each !== gone.key));
              text = `Removed surface "${gone.key}" (${gone.title}). The app's surfaces: ${surfaceKeys()}.`;
            }
          }
          report(REMOVE_SURFACE_TOOL, text);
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
    return [...tools, ...readTools];
  }

  /** The draft's layout with `moves` made, in order, held to what Save checks; throws what to fix, naming the surfaces. */
  function arranged(moves: unknown): LayoutNode | undefined {
    if (!Array.isArray(moves) || moves.length === 0) throw new Error("give moves: [{surface, at}, {surface, width}, {surface, height} or {surface, onDemand: true}, …].");
    const { surfaces } = draft.get();
    let layout = draft.get().layout;
    const panes = new Map<string, string>();
    moves.forEach((move, index) => {
      const where = `moves[${index}]`;
      const { surface: key, at, width, height, onDemand, ...rest } = (move && typeof move === "object" ? move : {}) as Record<string, unknown>;
      const open = layoutKeys(layout);
      if (typeof key !== "string" || !surfaces.some((surface) => surface.key === key)) throw new Error(`${where}.surface ${JSON.stringify(key)} is not one of the app's surfaces: ${surfaceKeys()}.`);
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
        layout = open.includes(key) ? movedPanel(layout, key, place) : surfacePutBack({ surfaces, layout }, key, { ...PLACING, at: place });
      }
    });
    return layout && checkLayout(layout, surfaces);
  }

  return turnTools;
}
