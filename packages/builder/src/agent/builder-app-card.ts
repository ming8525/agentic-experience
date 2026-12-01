/**
 * The app as it stands, beside the builder's conversation: one card the Host keeps current.
 *
 * Fixed Express, the draft and the Design view's status put in as its data model, like every card of the builder's;
 * which parts it shows (a guidance, a note that the app was written for another map) is the Host's choice of its own
 * components, never a model's. Each widget is a row saying how it opens: with the app, as a tab here for lack of room,
 * not at all and why; or on demand, whether it still opens, with a Put back button the page answers with no model.
 */

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { AppCatalogName, LayoutNode, Widget } from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys } from "@agentic-workspace/definition/layout.js";
import type { DesignStatus } from "@agentic-workspace/runtime/AppPage.js";

export const APP_CARD_ID = "builder-app";
/** An on-demand widget opens with the app again; the page answers it. */
export const PUT_BACK_ACTION = "putBackWidget";

/** How a widget that opens with the app was set out, and how one on demand stands. */
export const WIDGET_STATES = {
  opens: "Opens with the app",
  folded: "Opens with the app; shown as a tab here for lack of room",
  failed: "Did not open",
  onDemand: "On demand",
} as const;

export interface AppCardState {
  readonly title: string;
  readonly intent: string;
  readonly guidance: string;
  /** Written for another map than the one open. */
  readonly elsewhere: boolean;
  readonly catalogs: readonly AppCatalogName[];
  readonly starters: readonly string[];
  readonly widgets: readonly Widget[];
  readonly layout: LayoutNode | undefined;
  /** The Design view's status, while it shows the app. */
  readonly design: DesignStatus | null;
}

/** Every part the card may show, in order; each update shows those the app has. */
const PARTS = ["title", "intent", "guidance", "elsewhere", "catalogs", "starters", "making", "problem", "widgetsLabel", "widgets", "folded", "onDemandLabel", "onDemand"];

const CARD = `title = Heading($/app/title, 2)
intent = Field("What it is for", $/app/intent)
guidance = Field("Guidance", $/app/guidance)
elsewhere = Text("Written for another map: keep it for this one, or rewrite it, in the conversation.", "caption")
catalogs = Field("Answers can also use", $/app/catalogs)
starters = Field("Starters", $/app/starters)
making = Text("Making the widgets…", "caption")
problem = Field("The widgets cannot be set out", $/app/error)
widgetsLabel = Text("Widgets", "caption")
widget = Field($title, $state)
widgets = Column(_template($/widgets, widget))
folded = Text("Dragging a tab here saves what is shown.", "caption")
onDemandLabel = Text("On demand: the app's assistant opens one when it answers a question. To delete one, ask the builder.", "caption")
demand = Row([demandField, putBack])
demandField = Field($title, $state)
putBack = Button(Text("Put back"), action=Event("${PUT_BACK_ACTION}", {key: $key}))
onDemand = Column(_template($/onDemand, demand))
root = Column([${PARTS.join(", ")}])`;

/** The card, empty, drawn on `APP_CARD_ID`; `appCardUpdate` puts the app in. */
export function appCard(catalog: ComposedCatalog<ComponentApi>): AgentToRendererMessage[] {
  return createSendUi(catalog.catalog, { macros: catalog.macros }).parse(CARD, APP_CARD_ID);
}

/** The card for the app as it stands: its data, and which of its parts it shows. */
export function appCardUpdate(state: AppCardState): AgentToRendererMessage[] {
  const { design } = state;
  const open = layoutKeys(state.layout);
  const failed = new Map(design?.failed.map((each) => [each.key, each.reason]));
  const checked = new Map(design?.onDemand.map((each) => [each.key, each]));
  const rows = state.widgets.filter((widget) => open.includes(widget.key)).map(({ key, title }) => ({
    key, title,
    state: failed.has(key) ? `${WIDGET_STATES.failed}: ${failed.get(key)}` : design?.folded.includes(key) ? WIDGET_STATES.folded : WIDGET_STATES.opens,
  }));
  const onDemand = state.widgets.filter((widget) => !open.includes(widget.key)).map(({ key, title }) => {
    const check = checked.get(key);
    return {
      key, title,
      state: !check || check.opens === undefined ? `${WIDGET_STATES.onDemand}; checking that it opens…`
        : check.opens ? `${WIDGET_STATES.onDemand}; it opens` : `${WIDGET_STATES.onDemand}; it does not open: ${check.reason ?? ""}`,
    };
  });
  const children = [
    "title", "intent",
    ...(state.guidance ? ["guidance"] : []),
    ...(state.elsewhere ? ["elsewhere"] : []),
    ...(state.catalogs.length > 0 ? ["catalogs"] : []),
    ...(state.starters.length > 0 ? ["starters"] : []),
    ...(design?.busy ? ["making"] : []),
    ...(design?.error ? ["problem"] : []),
    ...(rows.length > 0 ? ["widgetsLabel", "widgets"] : []),
    ...(design && design.folded.length > 0 ? ["folded"] : []),
    ...(onDemand.length > 0 ? ["onDemandLabel", "onDemand"] : []),
  ];
  const data = (path: string, value: unknown): AgentToRendererMessage => ({ version: "1.0", updateDataModel: { surfaceId: APP_CARD_ID, path, value } });
  return [
    data("/app", {
      title: state.title || "Untitled app", intent: state.intent, guidance: state.guidance, catalogs: state.catalogs.join(", "),
      starters: state.starters.map((text) => `“${text}”`).join(" · "), error: design?.error ?? "",
    }),
    data("/widgets", rows),
    data("/onDemand", onDemand),
    { version: "1.0", updateComponents: { surfaceId: APP_CARD_ID, components: [{ id: "root", component: "Column", children }] } },
  ];
}
