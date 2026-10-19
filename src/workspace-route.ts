import { useEffect, useState, type MouseEvent } from "react";

export const workspaceRoutes = [
  { path: "/builder", label: "构建 Schema" },
  { path: "/app", label: "使用 Schema" },
] as const;
export type WorkspaceRoute = typeof workspaceRoutes[number]["path"];

function isWorkspaceRoute(path: string): path is WorkspaceRoute {
  return workspaceRoutes.some((route) => route.path === path);
}

/** Accept pathname only. The OAuth callback has its own HTML entry, not this app. */
export function resolveWorkspacePath(pathname: string): { route: WorkspaceRoute; replace: boolean } {
  const path = pathname.replace(/\/+$/, "");
  const route = isWorkspaceRoute(path) ? path : "/builder";
  return { route, replace: pathname !== route };
}

export function useWorkspaceRoute() {
  const [route, setRoute] = useState(() => resolveWorkspacePath(window.location.pathname).route);

  useEffect(() => {
    function syncLocation() {
      const next = resolveWorkspacePath(window.location.pathname);
      if (next.replace) {
        window.history.replaceState(null, "", `${next.route}${window.location.search}${window.location.hash}`);
      }
      setRoute(next.route);
    }
    syncLocation();
    window.addEventListener("popstate", syncLocation);
    return () => window.removeEventListener("popstate", syncLocation);
  }, []);

  useEffect(() => {
    document.title = `${workspaceRoutes.find((entry) => entry.path === route)!.label} · Agentic Workspace`;
    document.getElementById("main-heading")?.focus();
  }, [route]);

  function onNavigate(event: MouseEvent<HTMLAnchorElement>) {
    const link = event.currentTarget;
    // Preserve native new-tab, download, modified-click and fragment behavior.
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
      || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
    const url = new URL(link.href);
    if (url.origin !== window.location.origin || !isWorkspaceRoute(url.pathname) || url.search || url.hash) return;
    event.preventDefault();
    if (window.location.pathname === url.pathname) return;
    // No business state or credentials belong in browser history.
    window.history.pushState(null, "", url.pathname);
    setRoute(url.pathname);
  }

  return { route, onNavigate };
}
