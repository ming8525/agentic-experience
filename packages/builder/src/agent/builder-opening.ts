/**
 * What the builder shows before the author has said anything: how an app is
 * made, in three steps, and a click that starts the conversation for an author
 * who does not know what to say.
 *
 * Drawn the way the app's answers are — A2UI, Express compiled by the same
 * compiler — with only the layout part, since the builder's answers draw
 * nothing else. The Host writes it; no model is asked. It names no map, so it
 * holds for any.
 */

import { composeCatalog, type Catalog, type ComponentApi } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { LAYOUT } from "@agentic-workspace/a2ui/parts.js";

export const BUILDER_OPENING_ID = "builder-0";

/** A button whose text is the author's next message. */
export const BUILDER_ASK_ACTION = "ask";

export const DRAFT_REQUEST = "Draft this app for me.";
export const MAP_REQUEST = "What could this map tell its users?";

export function builderCatalog<T extends ComponentApi = ComponentApi>(): Catalog<T> {
  return composeCatalog<T>("builder", [LAYOUT]);
}

const OPENING = `heading = Text("An app is a web map and what it is for. Three steps:")
choose = Text("1. Choose a web map with the Map button above.")
describe = Text("2. Say who the app is for and what they will want to find out, or ask for a draft. I write its title, what it is for, and the questions it opens with.")
tryIt = Text("3. Try it in the preview, as its users will see it, then Save.")
draft = Button(Text("${DRAFT_REQUEST}"), "primary", action=Event("${BUILDER_ASK_ACTION}", {text: "${DRAFT_REQUEST}"}))
explore = Button(Text("${MAP_REQUEST}"), action=Event("${BUILDER_ASK_ACTION}", {text: "${MAP_REQUEST}"}))
root = Column([heading, choose, describe, tryIt, Row([draft, explore])])`;

export function builderOpening(catalog: Catalog<ComponentApi> = builderCatalog()): AgentToRendererMessage[] {
  return createSendUi(catalog).parse(OPENING, BUILDER_OPENING_ID);
}
