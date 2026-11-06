/**
 * Lending the builder's sign-in to the app it is previewing.
 *
 * The preview is an iframe — the runtime's own page, served beside the builder,
 * so it cannot quietly differ from the real thing — and an iframe is a separate document with a
 * separate React tree, which means a separate `useModelConnection`. Asking the
 * user to sign in twice to look at their own app is absurd, so the builder
 * hands the authorization down.
 *
 * The alternative was `sessionStorage`, and it is worth saying why not. Today
 * the token lives only in a closure; writing it to storage would move it
 * somewhere any injected script can read, for the convenience of one frame.
 * That is a change to the threat model, not a plumbing decision, so the token
 * stays in memory in both documents and crosses between them as a message.
 *
 * Three things keep that message narrow:
 *
 *   - both sides pin `location.origin`, as the target and as the check, so
 *     nothing is accepted from or sent to another origin;
 *   - the parent only answers a frame it is currently rendering, checked by
 *     comparing `event.source` against its own `contentWindow`;
 *   - the child only ever *asks*. It cannot push a credential upward, so a
 *     page that embeds this one gains nothing by replying.
 *
 * An app opened on its own is the ordinary case and signs in for itself: it
 * has no parent to ask, the request is never sent, and nothing about the page
 * depends on the builder existing.
 */

import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";

const REQUEST = "agentic-workspace/connection-request";
const OFFER = "agentic-workspace/connection-offer";

/** What crosses the frame boundary. Deliberately not the whole settings object. */
interface ConnectionOffer {
  readonly type: typeof OFFER;
  readonly connection: { readonly baseURL: string; readonly model: string; readonly token: string } | null;
}

/**
 * Parent side: answer the preview frame, and push again when the sign-in
 * changes.
 *
 * @param frame The iframe to serve. Any other sender is ignored.
 * @returns A teardown, and a `push` for when the connection changes.
 */
export function serveConnection(
  frame: HTMLIFrameElement,
  read: () => ConnectionSettings | null,
): { push(): void; stop(): void } {
  const send = () => {
    const target = frame.contentWindow;
    if (!target) return;
    const connection = read();
    const offer: ConnectionOffer = {
      type: OFFER,
      // `onCredentialRejected` is a closure over the parent's state and must
      // not cross; the child gets the three strings it needs and no more.
      connection: connection
        ? { baseURL: connection.baseURL, model: connection.model, token: connection.token }
        : null,
    };
    target.postMessage(offer, location.origin);
  };

  const onMessage = (event: MessageEvent) => {
    if (event.origin !== location.origin) return;
    if (event.source !== frame.contentWindow) return;
    if ((event.data as { type?: unknown } | null)?.type !== REQUEST) return;
    send();
  };

  window.addEventListener("message", onMessage);
  return {
    push: send,
    stop: () => window.removeEventListener("message", onMessage),
  };
}

/**
 * Child side: ask the parent, if it is one that could answer.
 *
 * @returns A teardown. `onOffer` may be called more than once — the parent
 * pushes again when the user signs in or out while the preview is open.
 */
export function requestConnection(
  onOffer: (connection: ConnectionSettings | null) => void,
): () => void {
  if (!isPreview()) return () => {};

  const onMessage = (event: MessageEvent) => {
    if (event.origin !== location.origin) return;
    if (event.source !== window.parent) return;
    const data = event.data as ConnectionOffer | null;
    if (data?.type !== OFFER) return;
    onOffer(data.connection ? { ...data.connection } : null);
  };

  window.addEventListener("message", onMessage);
  window.parent.postMessage({ type: REQUEST }, location.origin);
  return () => window.removeEventListener("message", onMessage);
}

/**
 * True when this document is the builder's preview frame.
 *
 * Being in a frame is not enough. A page on another origin that embeds an app
 * gets no answer from `serveConnection` — the origin check refuses it — so an
 * app that took any frame for a preview would wait for a sign-in that never
 * comes. Only a same-origin parent can be the builder that serves this one, and
 * reading a cross-origin parent's `location` throws, which is the test.
 */
export function isPreview(frame: Pick<Window, "parent" | "location"> = window): boolean {
  if (frame.parent === frame) return false;
  try {
    return frame.parent.location.origin === frame.location.origin;
  } catch {
    return false;
  }
}
