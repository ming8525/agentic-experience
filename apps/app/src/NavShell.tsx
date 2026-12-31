/** The navigation beside the home page, a workspace and the lists, with New chat from any of them; a saved app and the builder are shown without it. */

import { Suspense, useRef, useState, type ReactNode } from "react";
import type { ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { addressOf, followLink } from "@agentic-workspace/web/navigation.js";
import { NewWorkspace } from "./NewWorkspace.js";

const LINKS = [
  { to: "/", label: "Home", icon: "M2.5 7.5L8 3l5.5 4.5M4 6.5v6.5h8V6.5" },
  { to: "/chats", label: "Chats", icon: "M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" },
  { to: "/apps", label: "Apps", icon: "M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z" },
];

export function NavShell({ at, connection, children }: {
  readonly at: "/" | "/chat" | "/chats" | "/apps";
  readonly connection: ModelConnection;
  readonly children: ReactNode;
}) {
  const [choosing, setChoosing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <div className="nav-shell">
      <nav className={at === "/chat" ? "site-nav is-narrow" : "site-nav"} aria-label="Main">
        <button ref={button} type="button" title="New chat" aria-haspopup="dialog" onClick={() => setChoosing(true)}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
          <span>New chat</span>
        </button>
        {LINKS.map(({ to, label, icon }) => (
          <a key={to} href={addressOf(to)} onClick={followLink} title={label} aria-current={to === at ? "page" : undefined}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d={icon} /></svg>
            <span>{label}</span>
          </a>
        ))}
      </nav>
      {/* The navigation stays as the page beside it loads. */}
      <Suspense>{children}</Suspense>
      {choosing && <NewWorkspace connection={connection} returnFocus={button} onClose={() => setChoosing(false)} />}
    </div>
  );
}
