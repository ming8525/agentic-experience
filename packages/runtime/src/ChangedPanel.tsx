/** A changed panel as the app will show it, drawn from its own session (`agent/surface-preview.ts`). */

import { useSyncExternalStore } from "react";
import type { ReactCatalogComponent } from "@agentic-workspace/a2ui/react.js";
import type { AnswerSurface } from "@agentic-workspace/a2ui/surface.js";
import type { SurfacePreview } from "./agent/surface-preview.js";
import { renderPanel } from "./AppPage.js";

export function ChangedPanel({ preview, title }: { readonly preview: SurfacePreview; readonly title: string }) {
  const { view, note } = useSyncExternalStore(preview.subscribe, preview.panel);
  return (
    <figure className="app-preview" aria-label={`Preview of ${title}`}>
      {/* The page drafts with its own renderer (`AppPage.tsx`), so what a preview draws with is one. */}
      <div className="app-preview-body">{renderPanel(view as unknown as AnswerSurface<ReactCatalogComponent>)}</div>
      {note && <figcaption className="subtle">{note}</figcaption>}
    </figure>
  );
}
