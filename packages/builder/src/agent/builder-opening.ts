/** The Host draws the opening and only offers ideas once the selected map is ready. */
import { composeCatalog, drawnWith, type ComponentApi, type ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { DISPLAY } from "@agentic-workspace/a2ui/display.js";
import { actionCardApi } from "@agentic-workspace/a2ui/action-card.js";
import { choiceRowApi } from "@agentic-workspace/a2ui/choice-row.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { LAYOUT } from "@agentic-workspace/a2ui/parts.js";
import { textInputApi } from "@agentic-workspace/a2ui/text-input.js";

export const BUILDER_OPENING_ID = "builder-0";

/** The opening's button that opens the page's map picker; the page answers it, not the model. */
export const CHOOSE_MAP_ACTION = "chooseMap";

export const EXPLORE_IDEAS_ACTION = "exploreAppIdeas";
export const EXPLORE_IDEAS_LABEL = "Explore app ideas";

// The model asks questions, with choices drawn as the Host draws app ideas; the Host owns the cards' layout.
const CHOICES = {
  components: [choiceRowApi],
  instructions: "ChoiceRow is one answer to a question, the whole row a button: its title the answer as the author would say it,"
    + " its description what choosing it would mean for the app, enabled true, and an action that asks the title.",
};
const questionParts = [LAYOUT, DISPLAY, CHOICES];
export const builderQuestions = composeCatalog("builder", questionParts);

export function builderCatalog<T extends ComponentApi = ComponentApi>(
  /** Implementations to draw with, each replacing the schema of its name. */
  implementations: readonly ComponentApi[] = [],
): ComposedCatalog<T> {
  // The Host's own cards also take the author's words (a plan's starters); the model's questions do not.
  return composeCatalog<T>("builder", [...questionParts, { components: [actionCardApi, textInputApi] }].map(drawnWith(implementations)));
}

const OPENING = `hint = Text($/map/hint)
pick = Button(Text("Choose a map"), action=Event("${CHOOSE_MAP_ACTION}", {}))
explore = Button(Text("${EXPLORE_IDEAS_LABEL}"), action=Event("${EXPLORE_IDEAS_ACTION}", {mapId: $/map/itemId}))
root = Column([hint, pick, explore])`;

type OpeningMap = { readonly itemId: string } | "loading" | "failed" | null;

/** Keep the same surface while the map loads or changes. */
export function openingMapUpdate(map: OpeningMap): AgentToRendererMessage[] {
  const ready = map !== null && typeof map === "object";
  const hint = ready ? "Describe what you'd like to build, or explore a few ideas for this map."
    : map === "loading" ? "Opening your map…"
    : map === "failed" ? "Retry the map on the right, or choose another."
    : "Choose a map to explore what you could build with it.";
  return [
    { version: "1.0", updateDataModel: { surfaceId: BUILDER_OPENING_ID, path: "/map", value: { hint, itemId: ready ? map.itemId : null } } },
    { version: "1.0", updateComponents: { surfaceId: BUILDER_OPENING_ID, components: [
      { id: "root", component: "Column", children: ready ? ["hint", "explore"] : map === "loading" ? ["hint"] : ["hint", "pick"] },
    ] } },
  ];
}

export function builderOpening(catalog: ComposedCatalog<ComponentApi> = builderCatalog()): AgentToRendererMessage[] {
  return [...createSendUi(catalog.catalog, { macros: catalog.macros }).parse(OPENING, BUILDER_OPENING_ID), ...openingMapUpdate(null)];
}
