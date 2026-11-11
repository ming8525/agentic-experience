/**
 * An answer's surface, drawn. The basic components are the official custom
 * elements, styled by `--a2ui-*` variables; ours are React through the same
 * catalog.
 *
 * Light, whatever the system says: the app around the surfaces is light, and
 * a surface following a dark system drew pale text on a white chat.
 *
 * `Text` is drawn without a Markdown renderer, so it shows its text as text:
 * nothing a model writes becomes HTML.
 */

import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";

import type { AnswerSurface } from "./surface.js";

export function SurfaceView({ answer }: { readonly answer: AnswerSurface<ReactCatalogComponent> }) {
  const surface = answer.surface;
  if (!surface) return null;
  return (
    <div className="a2ui-light">
      <A2uiSurface surface={surface} />
    </div>
  );
}
