/**
 * What an app shows before anyone has asked: what its map holds, and the
 * questions its author wrote for it to open with, each a button that asks it.
 *
 * It is turn 0, drawn the way every answer is — one surface, the app's own
 * catalog, the same click handling — so a starter is an `ask` like any
 * follow-up. The Host writes it, not the model: it is there the moment the
 * map loads, costs no model call, and says only what is known.
 *
 * Its Express is fixed and goes through the same compiler as a model's; what
 * varies (the layers, the starters) is put in as its data model and bound,
 * so nothing an author wrote is ever spliced into Express.
 */

import type { AgentToRendererMessage, SendUi } from "@agentic-workspace/a2ui/express.js";
import { ASK_ACTION } from "@agentic-workspace/chat/transcript.js";
import type { LayerInfo } from "@agentic-workspace/map/port.js";

const OPENING_SURFACE_ID = "turn-0";

const WITH_STARTERS = `about = Text($/about)
heading = Text("Try asking", "caption")
starter = Button(starterLabel, action=Event("${ASK_ACTION}", {text: $text}))
starterLabel = Text($text)
starters = Column(_template($/starters, starter))
root = Column([about, heading, starters])`;

const WITHOUT_STARTERS = `about = Text($/about)
hint = Text("Ask about its data below.", "caption")
root = Column([about, hint])`;

export interface OpeningContent {
  readonly layers: readonly LayerInfo[];
  readonly starters?: readonly string[];
}

export interface OpeningSurface {
  readonly id: string;
  readonly messages: readonly AgentToRendererMessage[];
  readonly afterFirstQuestion: readonly AgentToRendererMessage[];
}

export function openingSurface(sendUi: SendUi, { layers, starters = [] }: OpeningContent): OpeningSurface {
  const titles = new Intl.ListFormat("en", { type: "conjunction" }).format(layers.map((layer) => layer.title));
  const dataModel = {
    about: layers.length === 0 ? "This map has no layers to ask about."
      : layers.length === 1 ? `This map has one layer: ${titles}.`
      : `This map has ${layers.length} layers: ${titles}.`,
    starters: starters.map((text) => ({ text })),
  };
  const messages = sendUi.parse(starters.length > 0 ? WITH_STARTERS : WITHOUT_STARTERS, OPENING_SURFACE_ID);
  return {
    id: OPENING_SURFACE_ID,
    messages: messages.map(message => "createSurface" in message
      ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message),
    // Keep what the map holds, but its invitations are only for starting a conversation.
    afterFirstQuestion: [{ version: "1.0", updateComponents: {
      surfaceId: OPENING_SURFACE_ID, components: [{ id: "root", component: "Column", children: ["about"] }],
    } }],
  };
}
