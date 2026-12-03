/**
 * The app as it stands, beside the builder's conversation: one card the Host keeps current, folded by the page to one
 * line (`appSummary`) until the author opens it.
 *
 * Fixed Express, the draft and the Design view's status put in as its data model, like every card of the builder's;
 * which parts it shows (a guidance, a note that the app was written for another map) is the Host's choice of its own
 * components, never a model's. Each surface is a row saying how it opens: where it sits, as a tab here for lack of room,
 * not at all and why; or on demand, whether it still opens, with a Put back button the page answers with no model. The
 * starters, less the author's concern than what the app is for and opens with, are folded behind a button the page answers.
 */

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { AppCatalogName, LayoutNode, SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys, placeOf } from "@agentic-workspace/definition/layout.js";
import type { DesignStatus } from "@agentic-workspace/runtime/AppPage.js";

export const APP_CARD_ID = "builder-app";
/** An on-demand surface opens with the app again; the page answers it. */
export const PUT_BACK_ACTION = "putBackSurface";
/** The card's starters, folded until the author shows them; the page answers it. */
export const TOGGLE_STARTERS_ACTION = "toggleStarters";

/** How a surface that opens with the app was set out, beyond where it sits. */
export const SURFACE_STATES = {
  folded: "shown as a tab here for lack of room",
  failed: "Did not open",
} as const;

export interface AppCardState {
  readonly title: string;
  readonly intent: string;
  readonly guidance: string;
  /** Written for another map than the one open. */
  readonly elsewhere: boolean;
  readonly catalogs: readonly AppCatalogName[];
  readonly starters: readonly string[];
  readonly surfaces: readonly SavedSurface[];
  readonly layout: LayoutNode | undefined;
  /** The Design view's status, while it shows the app. */
  readonly design: DesignStatus | null;
  /** The starters are shown, not folded behind their button. */
  readonly startersShown?: boolean;
}

/** Every part the card may show, in order; each update shows those the app has. The page's fold line has the title. */
const PARTS = ["intent", "guidance", "elsewhere", "catalogs", "startersToggle", "starters", "making", "problem", "surfacesLabel", "surfaces", "folded", "onDemandLabel", "onDemand"];

const CARD = `intent = Text($/app/intent)
guidance = Field("Guidance", $/app/guidance)
elsewhere = Text("Written for another map: keep it for this one, or rewrite it, in the conversation.", "caption")
catalogs = Text(formatString("Answers can also draw: ${"$"}{/app/catalogs}"), "caption")
startersToggle = Button(Text($/startersToggle), "borderless", action=Event("${TOGGLE_STARTERS_ACTION}", {}))
starter = Text($text)
starters = List(_template($/starters, starter))
making = Text("Making the surfaces…", "caption")
problem = Field("The surfaces cannot be set out", $/app/error)
surfacesLabel = Text("Surfaces", "caption")
surface = ListItem(title=$title, subtitle=$state)
surfaces = List(_template($/surfaces, surface))
folded = Text("Dragging a tab here saves what is shown.", "caption")
onDemandLabel = Text("On demand: the app's assistant opens one when it answers a question.", "caption")
putBack = Button(Text("Put back"), action=Event("${PUT_BACK_ACTION}", {key: $key}))
demand = ListItem(title=$title, subtitle=$state, trailing=putBack)
onDemand = List(_template($/onDemand, demand))
root = Column([${PARTS.join(", ")}])`;

/**
 * The card folded, in one line: how many surfaces open with the app and how many are on demand, and how many starters;
 * a surface that did not open is named, so it is seen without opening the card.
 */
export function appSummary(state: AppCardState): string {
  const open = layoutKeys(state.layout);
  const opening = state.surfaces.filter((surface) => open.includes(surface.key)).length;
  const onDemand = state.surfaces.length - opening;
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const failed = state.design?.failed ?? [];
  return [
    count(opening, "surface"),
    ...(onDemand > 0 ? [`${onDemand} on demand`] : []),
    count(state.starters.length, "starter"),
    ...(state.elsewhere ? ["written for another map"] : []),
    ...(failed.length > 0 ? [`did not open: ${failed.map(({ title }) => `“${title}”`).join(", ")}`] : []),
  ].join(" · ");
}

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
  const place = (key: string) => placeOf(state.layout, key, (other) => `“${state.surfaces.find((surface) => surface.key === other)?.title ?? other}”`);
  const rows = state.surfaces.filter((surface) => open.includes(surface.key)).map(({ key, title }) => ({
    key, title,
    state: failed.has(key) ? `${SURFACE_STATES.failed}: ${failed.get(key)}` : design?.folded.includes(key) ? `${place(key)}; ${SURFACE_STATES.folded}` : place(key),
  }));
  const onDemand = state.surfaces.filter((surface) => !open.includes(surface.key)).map(({ key, title }) => {
    const check = checked.get(key);
    return {
      key, title,
      state: !check || check.opens === undefined ? "Checking that it opens…" : check.opens ? "It opens" : `It does not open: ${check.reason ?? ""}`,
    };
  });
  const children = [
    "intent",
    ...(state.guidance ? ["guidance"] : []),
    ...(state.elsewhere ? ["elsewhere"] : []),
    ...(state.catalogs.length > 0 ? ["catalogs"] : []),
    ...(state.starters.length > 0 ? ["startersToggle", ...(state.startersShown ? ["starters"] : [])] : []),
    ...(design?.busy ? ["making"] : []),
    ...(design?.error ? ["problem"] : []),
    ...(rows.length > 0 ? ["surfacesLabel", "surfaces"] : []),
    ...(design && design.folded.length > 0 ? ["folded"] : []),
    ...(onDemand.length > 0 ? ["onDemandLabel", "onDemand"] : []),
  ];
  const data = (path: string, value: unknown): AgentToRendererMessage => ({ version: "1.0", updateDataModel: { surfaceId: APP_CARD_ID, path, value } });
  return [
    data("/app", { intent: state.intent, guidance: state.guidance, catalogs: state.catalogs.join(", "), error: design?.error ?? "" }),
    data("/starters", state.starters.map((text) => ({ text: `“${text}”` }))),
    data("/startersToggle", state.startersShown ? "Hide the starters"
      : `Show the ${state.starters.length === 1 ? "starter" : `${state.starters.length} starters`}`),
    data("/surfaces", rows),
    data("/onDemand", onDemand),
    { version: "1.0", updateComponents: { surfaceId: APP_CARD_ID, components: [{ id: "root", component: "Column", children }] } },
  ];
}
