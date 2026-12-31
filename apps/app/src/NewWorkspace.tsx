/** Choosing the map a new workspace is on, from any page: a modal, which asks no model. Leaving a workspace with something unsaved asks first, once a map is chosen. */

import type { RefObject } from "react";
import type { ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { navigate } from "@agentic-workspace/web/navigation.js";
import { MapPicker } from "@agentic-workspace/web/portal/MapPicker.js";

export const startOn = (itemId: string) => navigate(`/workspace?webmap=${itemId}`);

export function NewWorkspace({ connection, current, returnFocus, onClose }: {
  readonly connection: ModelConnection;
  /** The map of the workspace open now, marked. */
  readonly current?: string;
  readonly returnFocus: RefObject<HTMLElement | null>;
  onClose(): void;
}) {
  return (
    <MapPicker
      title="New workspace: choose a web map" connection={connection} {...(current ? { current } : {})} returnFocus={returnFocus} onClose={onClose}
      onChoose={(itemId) => { onClose(); startOn(itemId); }}
    />
  );
}
