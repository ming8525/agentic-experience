/**
 * Moving between the pages without reloading the document.
 *
 * Every page is one document, and every link between them goes through here: the address changes, the document does
 * not, so the sign-in is not re-read from storage.
 *
 * The address shown is held here, not read from the browser: the browser's Back changes its address before anyone can
 * be asked, and a page that would lose what it holds asks first (`useLeaveWarning`). Kept, the browser is sent back to
 * the entry it left, which each entry's place in the history (`history.state`) tells, and the page never sees the move.
 */

import { useEffect, useSyncExternalStore, type MouseEvent } from "react";
import { withBase, withoutBase } from "./base-path.js";

/** A link's `href` for an app path, so a new tab opens it too. */
export const addressOf = withBase;

/** Where the page shown is in the tab's history, and its address. */
let place = placeOf(history.state) ?? 0;
let shown = location.href;
history.replaceState({ place }, "");

const listeners = new Set<() => void>();
/** What is lost by leaving the page shown, in words to ask with; null while nothing is. */
let warning: string | null = null;

function placeOf(state: unknown): number | undefined {
  const value = (state as { place?: unknown } | null)?.place;
  return typeof value === "number" ? value : undefined;
}

function show(): void {
  shown = location.href;
  for (const listener of listeners) listener();
}

/** Whether the page shown may be left: asks its user where that loses something. */
export function mayLeave(): boolean {
  return warning === null || confirm(warning);
}

window.addEventListener("popstate", (event) => {
  const to = placeOf(event.state);
  // A fragment typed into the address: a new entry of the same page.
  if (to === undefined) {
    place += 1;
    history.replaceState({ place }, "");
    return show();
  }
  // Back where it was, a move its user took back.
  if (to === place) return;
  if (location.href !== shown && !mayLeave()) return history.go(place - to);
  place = to;
  show();
});

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => void listeners.delete(onChange);
}

/** The current app path and query, e.g. `/build?app=…`, whatever base the app is served under. */
export function useAddress(): URL {
  const url = new URL(useSyncExternalStore(subscribe, () => shown));
  url.pathname = withoutBase(url.pathname);
  return url;
}

/** Which of the tab's history entries is shown: the same as its address is replaced, another once one is left for it. */
export function useEntry(): number {
  return useSyncExternalStore(subscribe, () => place);
}

/** Go to an app path, e.g. `/build?app=…`, asking first where that loses something; a `replace`, the page's own move, asks no one. */
export function navigate(href: string, options: { readonly replace?: boolean } = {}): void {
  if (options.replace) history.replaceState({ place }, "", withBase(href));
  else {
    if (!mayLeave()) return;
    place += 1;
    history.pushState({ place }, "", withBase(href));
  }
  show();
}

/**
 * An anchor's `onClick`: navigate in place, unless the user asked for a new tab
 * or window, which is a new document and signs in on its own.
 */
export function followLink(event: MouseEvent<HTMLAnchorElement>): void {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const url = new URL(event.currentTarget.href);
  navigate(withoutBase(url.pathname) + url.search);
}

/**
 * While `words` says what leaving the page loses, every way out asks first: a link, `navigate`, Back and Forward with
 * those words, a reload or closing the tab with the browser's own. One page at a time.
 */
export function useLeaveWarning(words: string | null): void {
  useEffect(() => {
    if (words === null) return;
    warning = words;
    const unload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", unload);
    return () => {
      warning = null;
      window.removeEventListener("beforeunload", unload);
    };
  }, [words]);
}
