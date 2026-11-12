/**
 * What the builder shows before the author has said anything: how an app is
 * made, in three steps, and a click that starts the conversation for an author
 * who does not know what to say.
 *
 * Drawn the way the app's answers are — A2UI, Express compiled by the same
 * compiler — with the layout and display parts, so a step is an item and the
 * buttons stack as an app's starters do. The Host writes it; no model is
 * asked. It names no map, so it holds for any.
 *
 * Which map is open is its data model, updated as the author chooses one
 * (`openingMapUpdate`): the first step names it, and the buttons that start
 * the conversation are disabled until there is one — by the Button's own
 * checks, so the renderer holds them, not a rule here. Its first step opens
 * the page's map picker (`CHOOSE_MAP_ACTION`). It is a way in: once the
 * author says anything, the runner takes it away (`builder-runner.ts`).
 */

import { composeCatalog, drawnWith, type ComponentApi, type ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { DISPLAY } from "@agentic-workspace/a2ui/display.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { LAYOUT } from "@agentic-workspace/a2ui/parts.js";
import { ASK_ACTION } from "@agentic-workspace/chat/transcript.js";

export const BUILDER_OPENING_ID = "builder-0";

/** The opening's button that opens the page's map picker; the page answers it, not the model. */
export const CHOOSE_MAP_ACTION = "chooseMap";

export const DRAFT_REQUEST = "Draft this app for me.";
export const MAP_REQUEST = "What could this map tell its users?";

export function builderCatalog<T extends ComponentApi = ComponentApi>(
  /** Implementations to draw with, each replacing the schema of its name. */
  implementations: readonly ComponentApi[] = [],
): ComposedCatalog<T> {
  return composeCatalog<T>("builder", [LAYOUT, DISPLAY].map(drawnWith(implementations)));
}

const OPENING = `title = Heading("Make an app from a web map", 2)
about = Text("An app is a web map and what it is for.", "caption")
choose = ListItem(leading=one, title="Choose a web map", subtitle=$/map/about, trailing=pick)
pick = Button(Text($/map/choose), action=Event("${CHOOSE_MAP_ACTION}", {}))
one = Badge("1", "info")
describe = ListItem(leading=two, title="Say what it is for", subtitle="Who will use it and what they want to find out, or ask for a draft. I write its title, purpose and opening questions.")
two = Badge("2", "info")
tryIt = ListItem(leading=three, title="Try it, then Save", subtitle="The preview is the app as its users will see it.")
three = Badge("3", "info")
start = Text("Start with", "caption")
draft = Button(Text("${DRAFT_REQUEST}"), "primary", checks=[{condition: $/map/open, message: "Choose a web map first."}], action=Event("${ASK_ACTION}", {text: "${DRAFT_REQUEST}"}))
explore = Button(Text("${MAP_REQUEST}"), checks=[{condition: $/map/open, message: "Choose a web map first."}], action=Event("${ASK_ACTION}", {text: "${MAP_REQUEST}"}))
root = Column([title, about, choose, describe, tryIt, Divider(), start, draft, explore])`;

/** The open map's title, or null while none is. */
function openMap(title: string | null) {
  return title === null
    ? { open: false, about: "None is open yet.", choose: "Choose" }
    : { open: true, about: `${title} is open.`, choose: "Change" };
}

export function builderOpening(catalog: ComposedCatalog<ComponentApi> = builderCatalog(), mapTitle: string | null = null): AgentToRendererMessage[] {
  const dataModel = { map: openMap(mapTitle) };
  return createSendUi(catalog.catalog, { macros: catalog.macros }).parse(OPENING, BUILDER_OPENING_ID)
    .map((message) => ("createSurface" in message ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message));
}

/** What the opening shows once the open map changes. */
export function openingMapUpdate(mapTitle: string | null): AgentToRendererMessage[] {
  return [{ version: "1.0", updateDataModel: { surfaceId: BUILDER_OPENING_ID, path: "/map", value: openMap(mapTitle) } }];
}
