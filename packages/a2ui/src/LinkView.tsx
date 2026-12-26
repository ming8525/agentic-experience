/**
 * The browser half of `link.ts`: an anchor that opens its page in a new tab, telling nothing of the page it is on.
 * A click stays with it, so a clickable row it stands in is not clicked too.
 */

import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";
import type { ReactNode } from "react";

import { linkApi, webAddress } from "./link.js";

const shown = (value: unknown): string => (value == null ? "" : String(value));

/** An anchor to `href`, in a new tab. */
export function WebLink({ href, className, children, label }: { readonly href: string; readonly className?: string; readonly children: ReactNode; readonly label?: string }) {
  return (
    <a
      className={className ?? "a2ui-link"} href={href} target="_blank" rel="noopener noreferrer" aria-label={label}
      onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}
    >
      {children}
    </a>
  );
}

/** A value shown as it is, as a link where it is a web address whole. */
export function LinkedText({ text }: { readonly text: string }) {
  const href = webAddress(text);
  return href ? <WebLink href={href}>{text}</WebLink> : <>{text}</>;
}

/** Its words, linked to its address; nothing where the address is none, as a row may hold none, so words go nowhere. */
export const link = createComponentImplementation(linkApi, ({ props }) => {
  const href = webAddress(props.url);
  return href ? <WebLink href={href}>{shown(props.text) || href}</WebLink> : null;
}) as ReactCatalogComponent;
