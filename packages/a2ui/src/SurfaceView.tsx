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

/** What is only read with, not acted with: a table's order, and an answer's fold in a card's frame. */
const ACTS = ".a2ui-light button:not(.a2ui-table-sort, .chat-fold)";

/**
 * Takes the buttons of the surfaces drawn `within` out of use, those there and those drawn later, until the returned function
 * is called: nothing of a surface is drawn again, and its words, links and folds stay in use.
 */
export function holdButtons(within: Element): () => void {
  const held = new Set<Element>();
  const hold = () => {
    for (const button of within.querySelectorAll(ACTS)) {
      if (held.has(button)) continue;
      button.setAttribute("inert", "");
      held.add(button);
    }
  };
  hold();
  const observer = new MutationObserver(hold);
  observer.observe(within, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    for (const button of held) button.removeAttribute("inert");
  };
}

/** Ordinary answers fill the frame. An ActionCard root gives the same frame its two children separately. */
export function renderSurface(answer: AnswerSurface<ReactCatalogComponent>, frame: Frame) {
  const surface = answer.surface;
  if (!surface) return null;
  const view = <div className="a2ui-light"><A2uiSurface surface={surface} /></div>;
  return surface.componentsModel.get(surface.rootId)?.type === actionCardApi.name
    ? <CardFrame.Provider value={frame}>{view}</CardFrame.Provider>
    : frame(view);
}
