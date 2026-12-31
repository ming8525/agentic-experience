/**
 * How each saved workspace was last left (`WorkspaceLook`), where it was only looked at since it was saved: beside its record,
 * which stays as it is, so nothing is listed otherwise and no other tab finds it changed. In `localStorage`, as that alone is
 * written whole while a page is being reloaded or closed.
 *
 * It is worth something only with its record: held to the `savedAt` it was left at, and let go of once the record is saved
 * again. Whatever fails here is said to no one: the workspace then opens as it was saved.
 */

import type { WorkspaceLook, WorkspaceOwner } from "./workspace-record.js";

export interface WorkspaceLooks {
  /** As stored, unread, for the record as saved at `savedAt`; undefined where there is none for that. */
  of(owner: WorkspaceOwner, id: string, savedAt: string): unknown;
  /** Never over one of a record saved later, which another tab has. */
  keep(owner: WorkspaceOwner, id: string, savedAt: string, look: WorkspaceLook): void;
  remove(owner: WorkspaceOwner, id: string): void;
}

const keyOf = ({ portal, username }: WorkspaceOwner, id: string) => `agentic-workspace.look:${JSON.stringify([portal, username, id])}`;

export function createWorkspaceLooks(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">): WorkspaceLooks {
  function read(key: string): { readonly savedAt?: unknown; readonly look?: unknown } {
    try {
      const held: unknown = JSON.parse(storage.getItem(key) ?? "null");
      return held !== null && typeof held === "object" ? held : {};
    } catch {
      return {};
    }
  }
  return {
    of(owner, id, savedAt) {
      const held = read(keyOf(owner, id));
      return held.savedAt === savedAt ? held.look : undefined;
    },
    keep(owner, id, savedAt, look) {
      const key = keyOf(owner, id);
      const held = read(key).savedAt;
      if (typeof held === "string" && held > savedAt) return;
      try { storage.setItem(key, JSON.stringify({ savedAt, look })); } catch { /* No room for it. */ }
    },
    remove(owner, id) {
      try { storage.removeItem(keyOf(owner, id)); } catch { /* It is of no record now. */ }
    },
  };
}
