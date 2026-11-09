/**
 * Moving between the builder and an app without reloading the document.
 *
 * The builder and the apps are one document, and every link between them goes
 * through here: the address changes, the document does not, so a conversation
 * on the page survives and the sign-in is not re-read from storage.
 */

import { useSyncExternalStore, type MouseEvent } from "react";

const CHANGE = "agentic-workspace/navigate";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("popstate", onChange);
  window.addEventListener(CHANGE, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(CHANGE, onChange);
  };
}

/** The current path and query, e.g. `/build?app=…`. */
export function useAddress(): URL {
  const href = useSyncExternalStore(subscribe, () => location.href);
  return new URL(href);
}

export function navigate(href: string, options: { readonly replace?: boolean } = {}): void {
  if (options.replace) history.replaceState(null, "", href);
  else history.pushState(null, "", href);
  window.dispatchEvent(new Event(CHANGE));
}

/**
 * An anchor's `onClick`: navigate in place, unless the user asked for a new tab
 * or window, which is a new document and signs in on its own.
 */
export function followLink(event: MouseEvent<HTMLAnchorElement>): void {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(event.currentTarget.getAttribute("href")!);
}
