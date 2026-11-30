/**
 * A new app's plan, proposed before it is written: a short intent, the starters, and the widgets it opens with, each by
 * a name, what it shows and where it sits — the same `at` and the same `MAX_OPEN_WIDGETS` as `writeApp`. Checking one
 * writes nothing.
 *
 * The Host draws it as a card — fixed Express, the plan put in as its data model, like the idea and change cards —
 * with a Build this button, a Host event carrying the plan's id. A typed change goes through the chat as anything
 * else, and a changed plan is a new card; only the latest one builds. A new app is written only from the plan the
 * author built (`writeApp`'s check), its widgets the plan's by name.
 */

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { checkStarters, MAX_OPEN_WIDGETS, tooManyOpen, type LayoutNode, type LayoutTabs, type Widget } from "@agentic-workspace/definition/app-definition.js";
import { checkPanelAt, checkPanes, controllersOf, describeLayout, edgeOf, sharedPaneAt, widgetAdded, withPanel } from "@agentic-workspace/definition/layout.js";

export const PROPOSE_PLAN_TOOL = "proposePlan";
export const BUILD_PLAN_ACTION = "buildPlan";
export const BUILD_PLAN_LABEL = "Build this";
/** The most characters of a new widget's name, in a plan or a call that writes it. */
export const MAX_WIDGET_NAME = 40;
export const MAX_PLAN_INTENT = 400;
export const MAX_PLAN_SHOWS = 160;

export interface PlanWidget {
  readonly name: string;
  readonly shows: string;
  /** Where it sits, as `writeApp` takes it, naming the plan's other widgets by name. */
  readonly at?: Readonly<Record<string, unknown>>;
  /** Where it sits once the plan is laid out, as the card says it: a plain panel, in a pane with whom, or in a controller. */
  readonly where: string;
}

export interface Plan {
  /** `p1`, `p2`…: the card's button carries it. */
  readonly id: string;
  /** The map it was planned on. */
  readonly mapId: string;
  readonly intent: string;
  readonly starters: readonly string[];
  readonly widgets: readonly PlanWidget[];
  /** The layout it opens with, its widgets by name. */
  readonly layout: string;
}

const quoted = (name: string) => `“${name}”`;

/**
 * Where a widget sits in the plan's whole layout, in the Host's words: in an edge pane, with whom and whether it opens
 * expanded; in a controller and its place; in a pane with whom; tabbed with whom; or a plain panel and where its `at` put it. Read from the layout, as a later widget may make
 * an earlier one's group a pane.
 */
function whereOf(layout: LayoutNode | undefined, name: string, at: Readonly<Record<string, unknown>> | undefined): string {
  const others = (keys: readonly string[]) => keys.filter((key) => key !== name).map(quoted).join(", ");
  const edge = edgeOf(layout, name);
  if (edge) {
    const with_ = others(edge.keys);
    return `In the ${edge.side} pane${with_ ? `, with ${with_}` : ""}; it opens ${edge.collapsed ? "collapsed" : "expanded"}`;
  }
  const controller = controllersOf(layout).find((each) => each.keys.includes(name));
  if (controller) {
    const with_ = others(controller.keys);
    return `In a controller, ${controller.corner.replace("-", " ")}${with_ ? `, with ${with_}` : ""}`;
  }
  const group = (node: LayoutNode | undefined): LayoutTabs | undefined => !node || "map" in node ? undefined
    : "tabs" in node ? (node.tabs.includes(name) ? node : undefined) : node.parts.map(group).find(Boolean);
  const tabs = group(layout);
  if (tabs?.pane) return `In a pane with ${others(tabs.tabs)}`;
  if (tabs && tabs.tabs.length > 1) return `Tabbed with ${others(tabs.tabs)}`;
  if (!at || typeof at["side"] !== "string") return "Plain panel";
  const side = ({ left: "left of", right: "right of", top: "above", bottom: "below" } as Record<string, string>)[at["side"]] ?? at["side"];
  return `Plain panel, ${side} ${at["of"] === "map" ? "the map" : quoted(String(at["of"]))}`;
}

/** A stand-in widget for laying a plan out: only its key counts. */
const standIn = (name: string): Widget => ({ key: name, title: name, purpose: name, queries: [{ id: "r1", args: {} }], ui: "root = Text(\"\")" });

/**
 * `proposePlan`'s arguments checked, as `writeApp` would check the app they name: its widgets laid out in order, each
 * where it asks — naming the map, a corner or one named before it — and held to the layout's rules. Throws what to fix.
 */
export function checkPlan(args: unknown, id: string, mapId: string): Plan {
  const { intent, starters, widgets, ...rest } = (args ?? {}) as Record<string, unknown>;
  const extra = Object.keys(rest).filter((name) => name !== "say");
  if (extra.length > 0) throw new Error(`the plan has ${extra.map((name) => `"${name}"`).join(", ")}: give intent, starters, widgets and say.`);
  if (typeof intent !== "string" || !intent.trim() || intent.length > MAX_PLAN_INTENT) throw new Error(`intent must be a short summary, at most ${MAX_PLAN_INTENT} characters.`);
  const questions = checkStarters(starters ?? []);
  if (!Array.isArray(widgets) || widgets.length === 0) throw new Error("widgets must list the widgets the app opens with, at least one.");
  if (widgets.length > MAX_OPEN_WIDGETS) throw new Error(tooManyOpen(widgets.length));
  const names: string[] = [];
  let laid: { readonly widgets: readonly Widget[]; readonly layout: LayoutNode | undefined } = { widgets: [], layout: undefined };
  const panes = new Map<string, string>();
  const planned = widgets.map((entry, index): Omit<PlanWidget, "where"> => {
    const where = `widgets[${index}]`;
    const { name, shows, at, ...others } = (entry ?? {}) as Record<string, unknown>;
    if (Object.keys(others).length > 0) throw new Error(`${where} has ${Object.keys(others).map((each) => `"${each}"`).join(", ")}: give name, shows and at.`);
    if (typeof name !== "string" || !name.trim() || name.trim().length > MAX_WIDGET_NAME) throw new Error(`${where}.name must be a short name, at most ${MAX_WIDGET_NAME} characters.`);
    const own = name.trim();
    if (own === "map" || names.includes(own)) throw new Error(`${where}.name "${own}" is ${own === "map" ? "the map's" : "another widget's"}: give each its own.`);
    if (typeof shows !== "string" || !shows.trim() || shows.length > MAX_PLAN_SHOWS) throw new Error(`${where}.shows must say in a few words what it shows, at most ${MAX_PLAN_SHOWS} characters.`);
    let asked: Record<string, unknown> | undefined;
    if (at !== undefined && at !== null) {
      if (typeof at !== "object" || Array.isArray(at)) throw new Error(`${where}.at is not {side, of, share?, pane?}, {tabWith, pane?}, {edge, collapsed?} or {controller}.`);
      asked = { ...(at as Record<string, unknown>) };
      for (const field of ["of", "tabWith"] as const) {
        const named = asked[field];
        if (typeof named !== "string" || named === "map") continue;
        if (named === own) throw new Error(`${where}.at.${field} "${named}" is this widget: name one before it in the plan.`);
        if (!names.includes(named)) {
          throw new Error(`${where}.at.${field} "${named}" is not a widget before it in the plan: name one of ${names.map(quoted).join(", ") || "none (it is the first)"}${field === "of" ? ', or "map"' : ""}.`);
        }
      }
      const checked = checkPanelAt(asked, laid.layout, own, `${where}.at`);
      const placed = sharedPaneAt(panes, checked, own, laid.layout);
      laid = { widgets: [...laid.widgets, standIn(own)], layout: withPanel(laid.layout, own, placed) };
    } else {
      const added = widgetAdded(laid, standIn(own));
      laid = { widgets: added.widgets, layout: added.layout };
    }
    names.push(own);
    return { name: own, shows: shows.trim(), ...(asked ? { at: asked } : {}) };
  });
  checkPanes(laid.layout, "The plan's layout");
  return {
    id, mapId, intent: intent.trim(), starters: questions, layout: describeLayout(laid.layout, quoted),
    widgets: planned.map((widget) => ({ ...widget, where: whereOf(laid.layout, widget.name, widget.at) })),
  };
}

/** The plan as the next turns read it: what the author was shown. */
export function planText(plan: Plan, built: boolean): string {
  return [
    `Plan ${plan.id} (${built ? "the author clicked Build this" : `shown with a ${BUILD_PLAN_LABEL} button; not built`}): ${plan.intent}`,
    `Opens with: ${plan.widgets.map((widget) => `${quoted(widget.name)} — ${widget.shows} (${widget.where}${widget.at ? `; at ${JSON.stringify(widget.at)}` : ""})`).join("; ")}.`,
    `Layout: ${plan.layout}. Starters: ${plan.starters.map((text) => JSON.stringify(text)).join(", ") || "none"}.`,
  ].join("\n");
}

const CARD = `label = Text("Plan", "caption")
intent = Field("What it is for", $/plan/intent)
widget = Column([widgetShows, widgetWhere])
widgetShows = Field($name, $shows)
widgetWhere = Text($where, "caption")
opensWith = Text("Opens with", "caption")
widgets = Column(_template($/plan/widgets, widget))
layout = Field("Layout", $/plan/layout)
starters = Field("Starters", $/plan/starters)
build = Button(Text("${BUILD_PLAN_LABEL}"), checks=[{condition: $/build/fresh, message: "Built."}, {condition: $/build/latest, message: "A newer plan replaces this one."}, {condition: $/build/onMap, message: "Its map is not open."}, {condition: $/build/idle, message: "Wait for the builder to finish."}], action=Event("${BUILD_PLAN_ACTION}", {id: $/plan/id}))
actions = Row([build], justify="end")
body = Column([label, intent, opensWith, widgets, layout, starters])
root = ActionCard(body, actions)`;

export interface PlanButton {
  /** Not yet built, or what it built was undone. */
  readonly fresh: boolean;
  /** No plan since replaces it. */
  readonly latest: boolean;
  readonly onMap: boolean;
  readonly idle: boolean;
}

/** The card for `plan`, drawn on `surfaceId`. */
export function planCard(catalog: ComposedCatalog<ComponentApi>, plan: Plan, surfaceId: string): AgentToRendererMessage[] {
  const dataModel = {
    plan: {
      id: plan.id, intent: plan.intent, layout: plan.layout, starters: plan.starters.join(" · ") || "None",
      widgets: plan.widgets.map(({ name, shows, where }) => ({ name, shows, where })),
    },
    build: { fresh: true, latest: true, onMap: true, idle: true } satisfies PlanButton,
  };
  return createSendUi(catalog.catalog, { macros: catalog.macros }).parse(CARD, surfaceId)
    .map((message) => ("createSurface" in message ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message));
}

/** What a card's button shows, as the plans, the map and the turn now stand. */
export function planState(surfaceId: string, button: PlanButton): AgentToRendererMessage[] {
  return [{ version: "1.0", updateDataModel: { surfaceId, path: "/build", value: button } }];
}

/**
 * The widgets a new app's `writeApp` asks for, against the plan built: the same names, none missing or added. Throws
 * the difference.
 */
export function checkAgainstPlan(plan: Plan, names: readonly (string | undefined)[]): void {
  const planned = plan.widgets.map((widget) => widget.name);
  const unnamed = names.filter((name) => name === undefined).length;
  const given = names.filter((name): name is string => name !== undefined);
  const missing = planned.filter((name) => !given.includes(name));
  const added = given.filter((name) => !planned.includes(name));
  if (missing.length === 0 && added.length === 0 && unnamed === 0) return;
  throw new Error([
    `the widgets must be the plan's (${plan.id}), each given its name:`,
    ...(missing.length ? [`missing from this call: ${missing.map(quoted).join(", ")};`] : []),
    ...(added.length ? [`not in the plan: ${added.map(quoted).join(", ")};`] : []),
    ...(unnamed ? [`${unnamed} without a name;`] : []),
    `to change what the app opens with, propose a new plan with ${PROPOSE_PLAN_TOOL} for the author to build.`,
  ].join(" "));
}

