/**
 * A saved surface shown before it is used, as the app will open it: on a still session of its own with no filter on any
 * layer, in a workspace of its own, so nothing of it reaches the map or the conversation. What its user would set or type
 * in it asks again as it will in the app; its map actions, its Draw and what it would ask the chat do nothing.
 */

import type { ActionPayload } from "@agentic-workspace/a2ui/surface.js";
import type { SendUi } from "@agentic-workspace/a2ui/express.js";
import { RUN_ACTION, SUGGEST_ACTION } from "@agentic-workspace/app-agent/surface-inputs.js";
import { withoutFilters, type HeldSurface } from "@agentic-workspace/app-agent/surface-kernel.js";
import type { SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import type { MapPort } from "@agentic-workspace/map/port.js";
import { createMapSession, type MapSession } from "@agentic-workspace/map/session.js";
import { createWorkspace, type Panel } from "../ui/workspace.js";
import { makeSurface } from "./saved-surfaces.js";
import { createSurfacePanels, type ConversationSurface, type SurfaceRenderer } from "./surface-panels.js";

export interface SurfacePreview {
  /** What draws it, and what the Host says on it. */
  panel(): Pick<Panel<SurfaceRenderer>, "view" | "note">;
  subscribe(listener: () => void): () => void;
  /** Its session, and the surface as it opened there, to check what is saved of it. */
  readonly session: MapSession;
  readonly opened: HeldSurface;
  dispose(): void;
}

/** Throws why the surface does not open. */
export async function createSurfacePreview(surface: SavedSurface, { port, sendUiOn, createSurface }: {
  readonly port: MapPort;
  sendUiOn(session: MapSession): SendUi;
  createSurface(onAction: (action: Pick<ActionPayload, "name" | "context" | "surfaceId">) => void): SurfaceRenderer;
}): Promise<SurfacePreview> {
  const session = createMapSession(withoutFilters(port), { still: true });
  const workspace = createWorkspace<SurfaceRenderer>();
  const answers = new Map<string, ConversationSurface>();
  const panels = createSurfacePanels({
    session, workspace, answers,
    createSurface: () => createSurface(({ name, context, surfaceId }) => {
      if (name === RUN_ACTION) panels.run(surfaceId, context);
      else if (name === SUGGEST_ACTION) panels.suggest(surfaceId, context["name"], context["typed"]);
    }),
  });
  const dispose = () => {
    panels.dispose();
    workspace.getState().panels.forEach(({ view }) => view.dispose());
    session.dispose();
  };
  try {
    const id = await makeSurface(surface, { key: surface.key, title: surface.title, ...(surface.icon ? { icon: surface.icon } : {}) }, { session, sendUi: sendUiOn(session), answers, next: () => "preview" });
    const opened = answers.get(id)!;
    panels.place(id);
    return { panel: () => workspace.getState().panels[0]!, subscribe: workspace.subscribe, session, opened, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
