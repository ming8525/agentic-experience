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

import { createContext, useContext, type ReactNode } from "react";
import { A2uiSurface, createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";

import { actionCardApi } from "./action-card.js";
import type { AnswerSurface } from "./surface.js";

type Frame = (body: ReactNode, action?: ReactNode) => ReactNode;
const CardFrame = createContext<Frame | undefined>(undefined);

export const actionCard = createComponentImplementation(actionCardApi, ({ props, buildChild }) => {
  const frame = useContext(CardFrame);
  const body = buildChild(props.body), action = buildChild(props.action);
  return frame ? <CardFrame.Provider value={undefined}>{frame(body, action)}</CardFrame.Provider> : <>{body}{action}</>;
}) as ReactCatalogComponent;

/** Ordinary answers fill the frame. An ActionCard root gives the same frame its two children separately. */
export function renderSurface(answer: AnswerSurface<ReactCatalogComponent>, frame: Frame) {
  const surface = answer.surface;
  if (!surface) return null;
  const view = <div className="a2ui-light"><A2uiSurface surface={surface} /></div>;
  return surface.componentsModel.get(surface.rootId)?.type === actionCardApi.name
    ? <CardFrame.Provider value={frame}>{view}</CardFrame.Provider>
    : frame(view);
}
