/**
 * Moving between the pages without reloading the document.
 *
 * Every page is one document, and every link between them goes through here: the address changes, the document does
 * not, so the sign-in is not re-read from storage.
 *
 * The address shown is held here, not read from the browser: the browser's Back changes its address before anyone can
 * be asked, and a page that would lose what it holds writes what it can, then asks (`useLeaveGuard`). Kept, the browser is sent back to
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

/** What a page that keeps something does before it is left. */
export interface LeaveGuard {
  /** Something is still to be written, and can be: leaving waits for `settle`. */
  pending(): boolean;
  settle(): Promise<void>;
  /** Told as it is about to be left, or its document to go, whatever its user then answers: what can still be kept at once is. */
  leaving(): void;
  /** What is lost by leaving now, in words to ask with; null while nothing is. */
  loses(): string | null;
}
let guard: LeaveGuard | null = null;
/** The leaving asked for last: one asked for while it waits is the one done. */
let leaving = 0;
/** What waits for the browser to be back at the entry shown, which it left before the page could be asked. */
let returned: (() => void)[] = [];
/** The entry its user may go to, asked already. */
let agreed: number | undefined;

function placeOf(state: unknown): number | undefined {
  const value = (state as { place?: unknown } | null)?.place;
  return typeof value === "number" ? value : undefined;
}

function show(): void {
  shown = location.href;
  for (const listener of listeners) listener();
}

function mayLeave(): boolean {
  guard?.leaving();
  const words = guard?.loses() ?? null;
  return words === null || confirm(words);
}

/** Leaves the page shown by `go`: once what it can still write is written, and its user is asked where it loses something. */
export function leave(go: () => void): void {
  const asked = ++leaving;
  if (!guard?.pending()) { if (mayLeave()) go(); return; }
  void guard.settle().then(() => { if (asked === leaving && mayLeave()) go(); });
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
  if (to === place) {
    const waiting = returned;
    returned = [];
    return waiting.forEach((each) => each());
  }
  const may = agreed === to;
  agreed = undefined;
  if (!may && location.href !== shown) {
    const back = place - to;
    if (guard?.pending()) returned.push(() => leave(() => { agreed = to; history.go(-back); }));
    if (returned.length > 0 || !mayLeave()) return history.go(back);
  }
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
  if (options.replace) {
    // Amid Back, the browser is at another entry, which is not this page's to replace.
    if (placeOf(history.state) !== place) { returned.push(() => navigate(href, options)); return; }
    history.replaceState({ place }, "", withBase(href));
    return show();
  }
  leave(() => {
    place += 1;
    history.pushState({ place }, "", withBase(href));
    show();
  });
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
 * While a page is shown with `next`, every way out of it goes through that: a link, `navigate`, Back and Forward and Sign out
 * wait for what is being written and ask with its words; a reload or closing the tab, which waits for nothing, asks with the browser's
 * own where something is not written yet. One page at a time.
 */
export function useLeaveGuard(next: LeaveGuard): void {
  useEffect(() => {
    guard = next;
    const unload = (event: BeforeUnloadEvent) => {
      if (!next.pending() && next.loses() === null) return;
      void next.settle();
      event.preventDefault();
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("pagehide", next.leaving);
    return () => {
      guard = null;
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("pagehide", next.leaving);
    };
  }, [next]);
}
