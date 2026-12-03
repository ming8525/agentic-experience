/**
 * Where the app is served: `/` in development, a sub-path such as `/agentic-experience/`
 * when deployed beside other apps (`APP_BASE` at build time, `apps/app/vite.config.ts`).
 *
 * Pages name app paths (`/build?app=…`); the browser's address carries the base.
 * Only `navigation.ts`, links and the sign-in's callback cross between the two.
 */
export const BASE_PATH: string = import.meta.env?.BASE_URL ?? "/";

/** An app path's address: `/build` is `/agentic-experience/build`. */
export function withBase(path: string, base = BASE_PATH): string {
  return base.replace(/\/$/, "") + path;
}

/** An address's app path: `/agentic-experience/build` is `/build`, and `/agentic-experience` is `/`. */
export function withoutBase(pathname: string, base = BASE_PATH): string {
  const root = base.replace(/\/$/, "");
  if (!root) return pathname;
  if (pathname === root) return "/";
  return pathname.startsWith(`${root}/`) ? pathname.slice(root.length) : pathname;
}
