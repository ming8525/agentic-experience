/** The navigation beside New workspace, a workspace and the apps list; a saved app and the builder are shown without it. */

import { Suspense, type ReactNode } from "react";
import { addressOf, followLink } from "@agentic-workspace/web/navigation.js";

const LINKS = [
  { to: "/", label: "New workspace", icon: "M8 3v10M3 8h10" },
  { to: "/workspaces", label: "Workspaces", icon: "M2.5 3h11v10h-11zM2.5 6h11M7 6v7" },
  { to: "/apps", label: "Apps", icon: "M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z" },
];

export function NavShell({ at, children }: { readonly at: "/" | "/workspace" | "/workspaces" | "/apps"; readonly children: ReactNode }) {
  return (
    <div className="nav-shell">
      <nav className={at === "/workspace" ? "site-nav is-narrow" : "site-nav"} aria-label="Main">
        {LINKS.map(({ to, label, icon }) => (
          <a key={to} href={addressOf(to)} onClick={followLink} title={label} aria-current={to === at ? "page" : undefined}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d={icon} /></svg>
            <span>{label}</span>
          </a>
        ))}
      </nav>
      {/* The navigation stays as the page beside it loads. */}
      <Suspense>{children}</Suspense>
    </div>
  );
}
