/**
 * A new app's plan, proposed before it is written: a short intent, the starters, and the surfaces it opens with, each by
 * a name, what it shows and where it sits — the same `at` and the same `MAX_OPEN_SURFACES` as `writeApp`. Checking one
 * writes nothing.
 *
 * The Host draws it as a card — fixed Express, the plan put in as its data model, like the idea and change cards —
 * with a Build this button, a Host event carrying the plan's id. A typed change goes through the chat as anything
 * else, and a changed plan is a new card; only the latest one builds. A new app is written only from the plan the
 * author built (`writeApp`'s check), its surfaces the plan's by name.
 *
 * The author edits the latest card by hand, with no model: a surface left out or put back, the starters rewritten. Where
 * a surface sits is arranged in Design once built, or asked for in words. Each edit is the plan proposed, revised (`revisePlan`) and held to `checkPlan` again, under a new
 * id on the same card; the next turn is told the plan as it stands and what the author changed.
 *
 * Each surface's basis names the fields' values the conversation read that it rests on; the Host draws their numbers
 * under the surface on the card from what it read, never from a model's word.
 */

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { checkStarters, MAX_OPEN_SURFACES, MAX_WRITTEN_STARTERS, tooManyOpen, type LayoutNode, type SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import type { ValuesRead } from "@agentic-workspace/map/session.js";
import { checkPanelAt, describeLayout, placeOf, sharedPaneAt, surfaceAdded, withPanel } from "@agentic-workspace/definition/layout.js";

export const PROPOSE_PLAN_TOOL = "proposePlan";
export const BUILD_PLAN_ACTION = "buildPlan";
export const BUILD_PLAN_LABEL = "Build this";
/** The most characters of a new surface's name, in a plan or a call that writes it. */
export const MAX_SURFACE_NAME = 40;
/** The most characters of a plan's intent, the card's summary: two or three sentences. */
export const MAX_PLAN_INTENT = 600;
/** The most characters of what a planned surface shows: a sentence or two, as long as the purposes surfaces are given. */
export const MAX_PLAN_SHOWS = 240;
/** The most reads a surface names as its basis. */
export const MAX_SURFACE_BASIS = 2;
/** The read a surface's basis names, as the map package's tool is called. */
const READ_TOOL = "getFieldValues";

export interface PlanSurface {
  readonly name: string;
  readonly shows: string;
  /** Where it sits, as `writeApp` takes it, naming the plan's other surfaces by name. */
  readonly at?: Readonly<Record<string, unknown>>;
  /** Where it sits once the plan is laid out, as the card says it: a plain panel, in a pane with whom, or in a controller. */
  readonly where: string;
  /** The reads it rests on, as the Host read them. */
  readonly basis: readonly ValuesRead[];
}

export interface Plan {
  /** `p1`, `p2`…: the card's button carries it. */
  readonly id: string;
  /** The map it was planned on. */
  readonly mapId: string;
  readonly intent: string;
  readonly starters: readonly string[];
  readonly surfaces: readonly PlanSurface[];
  /** The layout it opens with, its surfaces by name. */
  readonly layout: string;
  /** The plan proposed that the author edited by hand into this one, and what they changed. */
  readonly edited?: { readonly from: string; readonly changes: readonly string[] };
}

/** The card's buttons that edit a plan by hand: one event, what it does named by `edit`. */
export const EDIT_PLAN_ACTION = "editPlan";

/** What the author changed by hand on a proposed plan. */
export interface PlanRevision {
  /** Surfaces left out, by name. */
  readonly left: readonly string[];
  readonly starters?: readonly string[];
}

export const NO_REVISION: PlanRevision = { left: [] };

/** The surface an `at` places by, when it names one. */
const placedBy = (at: Readonly<Record<string, unknown>> | undefined) =>
  [at?.["of"], at?.["tabWith"]].find((name): name is string => typeof name === "string" && name !== "map");

/**
 * `proposed` as the author revised it, checked as `checkPlan` checks a proposal, under `id`. A surface placed by one left
 * out takes that one's place. Throws what `checkPlan` refuses.
 */
export function revisePlan(proposed: Plan, revision: PlanRevision, id: string): Plan {
  const kept = proposed.surfaces.filter((surface) => !revision.left.includes(surface.name));
  const original = new Map(proposed.surfaces.map((surface) => [surface.name, surface.at]));
  // Where a surface goes: its own place, or, while the one it was placed by is left out, that one's place.
  const placeOfSurface = (name: string): Readonly<Record<string, unknown>> | undefined => {
    let at = original.get(name);
    for (let by = placedBy(at), seen = 0; by !== undefined && revision.left.includes(by) && seen < proposed.surfaces.length; by = placedBy(at), seen += 1) {
      at = original.get(by);
    }
    return at;
  };
  const plan = checkPlan({
    intent: proposed.intent, starters: revision.starters ?? proposed.starters,
    surfaces: kept.map(({ name, shows, basis }) => {
      const at = placeOfSurface(name);
      return { name, shows, ...(at ? { at } : {}), basis: basis.map((read) => ({ layer: read.layer.id, field: read.field.name })) };
    }),
  }, id, proposed.mapId, proposed.surfaces.flatMap((surface) => surface.basis));
  const changes = [
    ...revision.left.map((name) => `left out ${quoted(name)}`),
    ...(revision.starters ? ["rewrote the starters"] : []),
  ];
  return { ...plan, ...(changes.length > 0 ? { edited: { from: proposed.id, changes } } : {}) };
}

const quoted = (name: string) => `“${name}”`;

/** A stand-in surface for laying a plan out: only its key counts. */
const standIn = (name: string): SavedSurface => ({ key: name, title: name, purpose: name, mode: "live", data: [{ id: "d1", query: {} }], ui: "root = Text(\"\")" });

const readName = (read: ValuesRead) => `${read.field.name} on layer "${read.layer.id}"`;
const same = (asked: unknown, ...names: string[]) => typeof asked === "string" && names.some((name) => name.toLowerCase() === asked.trim().toLowerCase());

/** Why `text` is not a plan's `what`, at most `most` characters, saying how long it is; undefined when it is. */
function lengthProblem(text: unknown, most: number, what: string, asked: string): string | undefined {
  if (typeof text !== "string" || !text.trim()) return `${what} must say ${asked}, at most ${most} characters.`;
  return text.length > most ? `${what} is ${text.length} characters, ${text.length - most} over ${most}: say ${asked} in fewer words.` : undefined;
}

/** `check`'s value, or undefined with what it threw added to `problems`. */
function attempt<T>(problems: string[], check: () => T): T | undefined {
  try {
    return check();
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
    return undefined;
  }
}

/** The reads a surface's basis names, each one of `reads`, the latest of a field read again; what is wrong goes to `problems`. */
function checkBasis(basis: unknown, reads: readonly ValuesRead[], where: string, problems: string[]): ValuesRead[] {
  if (!Array.isArray(basis) || basis.length === 0 || basis.length > MAX_SURFACE_BASIS) {
    problems.push(`${where}.basis must name the fields read with ${READ_TOOL} that it rests on, 1 to ${MAX_SURFACE_BASIS}, each {layer, field}.`);
    return [];
  }
  const named: ValuesRead[] = [];
  basis.forEach((entry, index) => {
    const { layer, field } = (entry ?? {}) as Record<string, unknown>;
    const read = [...reads].reverse().find((each) => same(layer, each.layer.id, each.layer.title) && same(field, each.field.name));
    if (!read) problems.push(`${where}.basis[${index}] ${JSON.stringify(entry)} is not a field this conversation read with ${READ_TOOL}: read it first, with any other missing in the same call, or name one read.`);
    else if (!named.includes(read)) named.push(read);
  });
  return named;
}

/**
 * `proposePlan`'s arguments checked, as `writeApp` would check the app they name: its surfaces laid out in order, each
 * where it asks — naming the map, a corner or one named before it — and held to the layout's rules; each one's basis,
 * against the fields `reads` read. Throws every problem at once, so one plan more fixes them all.
 */
export function checkPlan(args: unknown, id: string, mapId: string, reads: readonly ValuesRead[]): Plan {
  const { intent, starters, surfaces, ...rest } = (args ?? {}) as Record<string, unknown>;
  const problems: string[] = [];
  const extra = Object.keys(rest).filter((name) => name !== "say");
  if (extra.length > 0) problems.push(`the plan has ${extra.map((name) => `"${name}"`).join(", ")}: give intent, starters, surfaces and say.`);
  const intentProblem = lengthProblem(intent, MAX_PLAN_INTENT, "intent", "what the app is for and for whom");
  if (intentProblem) problems.push(intentProblem);
  const questions = attempt(problems, () => checkStarters(starters ?? [], MAX_WRITTEN_STARTERS)) ?? [];
  if (!Array.isArray(surfaces) || surfaces.length === 0) {
    problems.push("surfaces must list the surfaces the app opens with, at least one.");
    throw planProblems(problems, reads, false);
  }
  if (surfaces.length > MAX_OPEN_SURFACES) problems.push(tooManyOpen(surfaces.length));
  const names: string[] = [];
  let laid: { readonly surfaces: readonly SavedSurface[]; readonly layout: LayoutNode | undefined } = { surfaces: [], layout: undefined };
  const panes = new Map<string, string>();
  let unread = false;
  const planned = surfaces.map((entry, index): Omit<PlanSurface, "where"> | undefined => {
    const where = `surfaces[${index}]`;
    const { name, shows, at, basis, ...others } = (entry ?? {}) as Record<string, unknown>;
    if (Object.keys(others).length > 0) problems.push(`${where} has ${Object.keys(others).map((each) => `"${each}"`).join(", ")}: give name, shows, at and basis.`);
    const own = typeof name === "string" && name.trim() && name.trim().length <= MAX_SURFACE_NAME ? name.trim() : undefined;
    if (own === undefined) problems.push(`${where}.name must be a short name, at most ${MAX_SURFACE_NAME} characters.`);
    else if (own === "map" || names.includes(own)) problems.push(`${where}.name "${own}" is ${own === "map" ? "the map's" : "another surface's"}: give each its own.`);
    const showsProblem = lengthProblem(shows, MAX_PLAN_SHOWS, `${where}.shows`, "what it shows");
    if (showsProblem) problems.push(showsProblem);
    let asked: Record<string, unknown> | undefined;
    if (own !== undefined && at !== undefined && at !== null) {
      attempt(problems, () => {
        if (typeof at !== "object" || Array.isArray(at)) throw new Error(`${where}.at is not {side, of, share?, pane?}, {tabWith, pane?}, {edge, collapsed?} or {controller}.`);
        const placing = { ...(at as Record<string, unknown>) };
        for (const field of ["of", "tabWith"] as const) {
          const named = placing[field];
          if (typeof named !== "string" || named === "map") continue;
          if (named === own) throw new Error(`${where}.at.${field} "${named}" is this surface: name one before it in the plan.`);
          if (!names.includes(named)) {
            throw new Error(`${where}.at.${field} "${named}" is not a surface before it in the plan: name one of ${names.map(quoted).join(", ") || "none (it is the first)"}${field === "of" ? ', or "map"' : ""}.`);
          }
        }
        const checked = checkPanelAt(placing, laid.layout, own, `${where}.at`);
        const placed = sharedPaneAt(panes, checked, own, laid.layout);
        laid = { surfaces: [...laid.surfaces, standIn(own)], layout: withPanel(laid.layout, own, placed) };
        asked = placing;
      });
    } else if (own !== undefined) {
      const added = surfaceAdded(laid, standIn(own));
      laid = { surfaces: added.surfaces, layout: added.layout };
    }
    const basisProblems: string[] = [];
    const rests = checkBasis(basis, reads, where, basisProblems);
    if (basisProblems.length > 0) unread = true;
    problems.push(...basisProblems);
    if (own !== undefined && !names.includes(own)) names.push(own);
    // One with a problem is never returned: the plan is refused whole.
    return own === undefined || typeof shows !== "string"
      ? undefined
      : { name: own, shows: shows.trim(), ...(asked ? { at: asked } : {}), basis: rests };
  });
  if (problems.length > 0) throw planProblems(problems, reads, unread);
  return {
    id, mapId, intent: (intent as string).trim(), starters: questions, layout: describeLayout(laid.layout, quoted),
    surfaces: planned.flatMap((surface) => surface ? [{ ...surface, where: placeOf(laid.layout, surface.name, quoted) }] : []),
  };
}

/** What a plan refused must fix, all of it, and, where a basis was wrong, the fields this conversation read. */
function planProblems(problems: readonly string[], reads: readonly ValuesRead[], unread: boolean): Error {
  const known = unread ? [`The fields read in this conversation: ${[...new Set(reads.map(readName))].join("; ") || "none"}.`] : [];
  return new Error(problems.length === 1
    ? [problems[0], ...known].join(" ")
    : [`the plan has ${problems.length} problems; fix them all in the next plan:`, ...problems.map((problem) => `- ${problem}`), ...known].join("\n"));
}

/** The plan as the next turns read it: what the author was shown. */
export function planText(plan: Plan, built: boolean): string {
  return [
    `Plan ${plan.id} (${built ? "the author clicked Build this" : `shown with a ${BUILD_PLAN_LABEL} button; not built`}${plan.edited ? `; the author edited ${plan.edited.from} into it by hand: ${plan.edited.changes.join("; ")}` : ""}): ${plan.intent}`,
    `Opens with: ${plan.surfaces.map((surface) => `${quoted(surface.name)} — ${surface.shows} (${surface.where}${surface.at ? `; at ${JSON.stringify(surface.at)}` : ""}; rests on ${surface.basis.map(readName).join(" and ")})`).join("; ")}.`,
    `Layout: ${plan.layout}. Starters: ${plan.starters.map((text) => JSON.stringify(text)).join(", ") || "none"}.`,
  ].join("\n");
}

const open = `{condition: $/edit/open, message: "This plan is built or replaced."}`;
const edit = (what: string, more = "") => `action=Event("${EDIT_PLAN_ACTION}", {id: $/plan/id, edit: "${what}"${more}})`;
const CARD = `label = Heading("Plan", 2)
intent = Text($/plan/intent)
rule = Divider()
opensWith = Heading("Opens with", 3)
leave = Button(Text("Leave out"), "borderless", checks=[${open}, {condition: $/edit/canLeave, message: "A plan opens with one surface at least."}], ${edit("leave", ", name: $name")})
surfaceName = Heading($name, 3)
surfaceHead = Row([surfaceName, leave], justify="spaceBetween", align="center")
surfaceShows = Text($shows)
surfaceWhere = Text($where, "caption")
surfaceRead = Text($read, "caption")
surfaceBody = Column([surfaceHead, surfaceShows, surfaceWhere, surfaceRead])
surface = Card(surfaceBody)
surfaces = Column(_template($/plan/surfaces, surface))
leftLabel = Heading("Left out", 3)
putBack = Button(Text("Put back"), "borderless", checks=[${open}], ${edit("putBack", ", name: $name")})
leftName = Heading($name, 3)
leftHead = Row([leftName, putBack], justify="spaceBetween", align="center")
leftShows = Text($shows, "caption")
leftBody = Column([leftHead, leftShows])
leftSurface = Card(leftBody)
left = Column(_template($/plan/left, leftSurface))
startersRule = Divider()
startersLabel = Heading("Starters", 3)
editStarters = Button(Text("Edit"), "borderless", checks=[${open}], ${edit("starters")})
startersHead = Row([startersLabel, editStarters], justify="spaceBetween", align="center")
starter = Text($text)
starters = Column(_template($/plan/starters, starter))
s0 = TextInput("Starter 1", $/edit/s0)
s1 = TextInput("Starter 2", $/edit/s1)
s2 = TextInput("Starter 3", $/edit/s2)
cancelStarters = Button(Text("Cancel"), "borderless", ${edit("cancel")})
useStarters = Button(Text("Use these"), checks=[${open}], ${edit("setStarters", ", s0: $/edit/s0, s1: $/edit/s1, s2: $/edit/s2")})
startersActions = Row([cancelStarters, useStarters], justify="end")
problem = Text($/edit/problem, "caption")
build = Button(Text("${BUILD_PLAN_LABEL}"), checks=[{condition: $/build/fresh, message: "Built."}, {condition: $/build/latest, message: "A newer plan replaces this one."}, {condition: $/build/onMap, message: "Its map is not open."}, {condition: $/build/idle, message: "Wait for the builder to finish."}], action=Event("${BUILD_PLAN_ACTION}", {id: $/plan/id}))
actions = Row([build], justify="end")
body = Column([${["label", "intent", "rule", "opensWith", "surfaces", "leftLabel", "left", "startersRule", "startersHead", "starters", "s0", "s1", "s2", "startersActions", "problem"].join(", ")}])
root = ActionCard(body, actions)`;

export interface PlanButton {
  /** Not yet built, or what it built was undone. */
  readonly fresh: boolean;
  /** No plan since replaces it. */
  readonly latest: boolean;
  readonly onMap: boolean;
  readonly idle: boolean;
}

/** What the author is doing on a plan's card by hand, beside the plan it shows. */
export interface PlanEditing {
  /** The plan as proposed, which every edit revises. */
  readonly proposed: Plan;
  readonly revision: PlanRevision;
  /** The starters are open to rewrite. */
  readonly starters?: boolean;
  /** Why the last edit was not taken, in the Host's words. */
  readonly problem?: string;
}

/** The plan's data as the card shows it, and the parts it shows. */
function planView(plan: Plan, editing: PlanEditing): { readonly data: Record<string, unknown>; readonly parts: readonly string[] } {
  const left = editing.proposed.surfaces.filter((surface) => editing.revision.left.includes(surface.name));
  const layers = new Set(plan.surfaces.flatMap((surface) => surface.basis.map((read) => read.layer.id))).size;
  return {
    data: {
      id: plan.id, intent: plan.intent, starters: plan.starters.map((text) => ({ text })),
      surfaces: plan.surfaces.map(({ name, shows, where, basis }) => ({ name, shows, where, read: readSaid(basis, layers) })),
      left: left.map(({ name, shows }) => ({ name, shows })),
    },
    parts: [
      "label", "intent", "rule", "opensWith", "surfaces",
      ...(left.length > 0 ? ["leftLabel", "left"] : []),
      "startersRule", "startersHead", ...(editing.starters ? ["s0", "s1", "s2", "startersActions"] : ["starters"]),
      ...(editing.problem ? ["problem"] : []),
    ],
  };
}

/** The most values a read is drawn with on the card. */
const VALUES_DRAWN = 3;

/** A surface's reads in a line, each its field (and layer, when the plan reads more than one) and its values. */
function readSaid(basis: readonly ValuesRead[], layers: number): string {
  return `Data: ${basis.map((read) => `${read.field.label}${layers > 1 ? ` (${read.layer.title})` : ""}, ${valuesSaid(read)}`).join("; ")}`;
}

/** A read in a line: how many distinct values, and the most common with their counts. */
function valuesSaid(read: ValuesRead): string {
  const count = (value: number) => value.toLocaleString("en-US");
  const value = (each: ValuesRead["values"][number]) => `${each.value === null || each.value === "" ? "(empty)" : String(each.value)} ${count(each.count)}`;
  const shown = read.values.slice(0, VALUES_DRAWN).map(value);
  const distinct = `${count(read.values.length)}${read.more ? "+" : ""} ${read.values.length === 1 && !read.more ? "value" : "values"}`;
  return `${distinct}: ${shown.join(" · ")}${read.values.length > shown.length || read.more ? " · …" : ""}`;
}

/** The card for `plan`, drawn on `surfaceId`. */
export function planCard(catalog: ComposedCatalog<ComponentApi>, plan: Plan, surfaceId: string): AgentToRendererMessage[] {
  const editing: PlanEditing = { proposed: plan, revision: NO_REVISION };
  const dataModel = {
    plan: planView(plan, editing).data,
    edit: { open: true, canLeave: plan.surfaces.length > 1, problem: "", s0: "", s1: "", s2: "" },
    build: { fresh: true, latest: true, onMap: true, idle: true } satisfies PlanButton,
  };
  return [
    ...createSendUi(catalog.catalog, { macros: catalog.macros }).parse(CARD, surfaceId)
      .map((message) => ("createSurface" in message ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message)),
    shownParts(surfaceId, planView(plan, editing).parts),
  ];
}

const shownParts = (surfaceId: string, parts: readonly string[]): AgentToRendererMessage =>
  ({ version: "1.0", updateComponents: { surfaceId, components: [{ id: "body", component: "Column", children: [...parts] }] } });

/**
 * The card as the author's edit left it: the plan it shows now, and what is open. The starters' fields are filled
 * only as they open, so a refresh never takes what the author is typing.
 */
export function planEdited(surfaceId: string, plan: Plan, editing: PlanEditing, opening: { readonly starters?: boolean } = {}): AgentToRendererMessage[] {
  const view = planView(plan, editing);
  const set = (path: string, value: unknown): AgentToRendererMessage => ({ version: "1.0", updateDataModel: { surfaceId, path, value } });
  const fields = opening.starters ? [0, 1, 2].map((index) => set(`/edit/s${index}`, plan.starters[index] ?? "")) : [];
  return [
    set("/plan", view.data), set("/edit/canLeave", plan.surfaces.length > 1),
    set("/edit/problem", editing.problem ?? ""), ...fields, shownParts(surfaceId, view.parts),
  ];
}

/** What a card's button shows, as the plans, the map and the turn now stand; a plan is edited only while it would build. */
export function planState(surfaceId: string, button: PlanButton): AgentToRendererMessage[] {
  return [
    { version: "1.0", updateDataModel: { surfaceId, path: "/build", value: button } },
    { version: "1.0", updateDataModel: { surfaceId, path: "/edit/open", value: button.fresh && button.latest && button.idle } },
  ];
}

/**
 * The surfaces a new app's `writeApp` asks for, against the plan built: the same names, none missing or added. Throws
 * the difference.
 */
export function checkAgainstPlan(plan: Plan, names: readonly (string | undefined)[]): void {
  const planned = plan.surfaces.map((surface) => surface.name);
  const unnamed = names.filter((name) => name === undefined).length;
  const given = names.filter((name): name is string => name !== undefined);
  const missing = planned.filter((name) => !given.includes(name));
  const added = given.filter((name) => !planned.includes(name));
  if (missing.length === 0 && added.length === 0 && unnamed === 0) return;
  throw new Error([
    `the surfaces must be the plan's (${plan.id}), each given its name:`,
    ...(missing.length ? [`missing from this call: ${missing.map(quoted).join(", ")};`] : []),
    ...(added.length ? [`not in the plan: ${added.map(quoted).join(", ")};`] : []),
    ...(unnamed ? [`${unnamed} without a name;`] : []),
    `to change what the app opens with, propose a new plan with ${PROPOSE_PLAN_TOOL} for the author to build.`,
  ].join(" "));
}

