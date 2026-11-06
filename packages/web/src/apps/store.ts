/**
 * Where the apps live between the two programs.
 *
 * The builder writes here and the app reads here, and that is the only thing
 * that passes between them. It is a serialised contract rather than a function
 * call for a reason: an app loaded from storage goes through exactly what an
 * app loaded from anywhere else would go through, so the path a real app takes
 * is the path the preview takes too. Hand the runner an in-memory `AppScope`
 * and everything below this line stops being exercised.
 *
 * Which means storage is **untrusted input**, no differently from model
 * output. It was written by an earlier build, possibly by an earlier registry,
 * possibly by a user editing devtools. So reading is not `JSON.parse`: it is
 * `parseAppScope` plus `assertScopeCanRender` against the registry *this*
 * build has, and the answer may legitimately be "this app names a capability
 * nothing here provides any more".
 *
 * That refusal is the honest behaviour, not a bug to paper over. A scope pins
 * no registry version — it cannot, yet — so the only moment the mismatch can
 * be caught is this one, and the message has to name what went missing.
 *
 * `localStorage` rather than IndexedDB because a scope is a few hundred bytes
 * and a synchronous read means no page has a loading state. The `Storage`
 * argument is what keeps that a choice: tests pass their own, and a move to
 * IndexedDB is a new implementation of `AppStore`, not a change to any caller.
 */

import type { CapabilityRegistry } from "@agentic-workspace/core/capability/registry.js";
import { assertScopeCanRender } from "@agentic-workspace/core/scope/can-render.js";
import type { AppScope } from "@agentic-workspace/core/scope/contract.js";
import { parseAppScope, serializeAppScope } from "@agentic-workspace/core/scope/load-scope.js";

export const STORAGE_KEY = "agentic-workspace/apps";

/** Bumped when the envelope changes shape. Older envelopes are discarded. */
export const ENVELOPE_VERSION = 1;

export interface SavedApp {
  /** The scope's own id. One app, one entry; saving again replaces it. */
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** The scope as submitted. Unvalidated until `readApp` is called. */
  readonly scope: unknown;
}

export interface AppStore {
  list(): readonly SavedApp[];
  /** The raw entry, with its scope still unchecked. */
  find(id: string): SavedApp | undefined;
  /** The entry with its scope checked against the current registry. */
  read(id: string): LoadedApp | undefined;
  save(scope: AppScope, title?: string): SavedApp;
  rename(id: string, title: string): void;
  remove(id: string): void;
  /** Fires whenever this tab or another one writes. */
  subscribe(listener: () => void): () => void;
}

export type LoadedApp =
  | { readonly ok: true; readonly saved: SavedApp; readonly scope: AppScope }
  | { readonly ok: false; readonly saved: SavedApp; readonly error: string };

function isSavedApp(value: unknown): value is SavedApp {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry["id"] === "string"
    && typeof entry["title"] === "string"
    && typeof entry["createdAt"] === "string"
    && typeof entry["updatedAt"] === "string"
    && "scope" in entry;
}

/**
 * @param registry What this build provides. A scope is read against it, so the
 * same storage read from a build with fewer providers legitimately refuses.
 */
export function createAppStore(
  registry: CapabilityRegistry,
  storage: Storage,
  now: () => string = () => new Date().toISOString(),
): AppStore {
  const listeners = new Set<() => void>();

  /**
   * The last parse, keyed by the raw string it came from.
   *
   * `list` is a `useSyncExternalStore` snapshot, and React compares snapshots
   * by identity: a fresh array on every call is an infinite render loop, which
   * is exactly how this was first found. So equal storage must give back the
   * very same array.
   */
  let cachedRaw: string | null = null;
  let cachedList: readonly SavedApp[] = [];

  function readAll(): readonly SavedApp[] {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedList;
    cachedRaw = raw;
    cachedList = parse(raw);
    return cachedList;
  }

  function parse(raw: string | null): readonly SavedApp[] {
    if (!raw) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Unreadable storage is dropped rather than thrown: the alternative is a
      // page that cannot open at all until the user clears a key by hand.
      return [];
    }
    if (typeof parsed !== "object" || parsed === null) return [];
    const envelope = parsed as Record<string, unknown>;
    if (envelope["version"] !== ENVELOPE_VERSION) return [];
    const apps = envelope["apps"];
    if (!Array.isArray(apps)) return [];
    // Sorted here rather than in `list`, so the cached array is the one handed
    // out — sorting it on the way past would mutate the cache in place.
    return apps.filter(isSavedApp).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  function writeAll(apps: readonly SavedApp[]): void {
    storage.setItem(STORAGE_KEY, JSON.stringify({ version: ENVELOPE_VERSION, apps }));
    for (const listener of listeners) listener();
  }

  return {
    list: readAll,

    find: (id) => readAll().find((app) => app.id === id),

    read(id) {
      const saved = readAll().find((app) => app.id === id);
      if (!saved) return undefined;
      try {
        const scope = parseAppScope(saved.scope, registry);
        assertScopeCanRender(scope);
        return { ok: true, saved, scope };
      } catch (failure) {
        return { ok: false, saved, error: (failure as Error).message };
      }
    },

    save(scope, title) {
      const apps = readAll();
      const existing = apps.find((app) => app.id === scope.id);
      const timestamp = now();
      const entry: SavedApp = {
        id: scope.id,
        title: title ?? existing?.title ?? scope.id,
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
        // The seven choices, not the resolved method table. Storing a resolved
        // scope would store one that *declares*, and it would not load back.
        scope: serializeAppScope(scope),
      };
      writeAll([...apps.filter((app) => app.id !== scope.id), entry]);
      return entry;
    },

    rename(id, title) {
      const apps = readAll();
      const existing = apps.find((app) => app.id === id);
      if (!existing) return;
      writeAll(apps.map((app) => (app.id === id ? { ...app, title, updatedAt: now() } : app)));
    },

    remove(id) {
      writeAll(readAll().filter((app) => app.id !== id));
    },

    subscribe(listener) {
      listeners.add(listener);
      // `storage` fires in the *other* document, which is exactly the case
      // that matters: the builder saves, the preview iframe is told.
      const onStorage = (event: StorageEvent) => {
        if (event.key === null || event.key === STORAGE_KEY) listener();
      };
      globalThis.addEventListener?.("storage", onStorage);
      return () => {
        listeners.delete(listener);
        globalThis.removeEventListener?.("storage", onStorage);
      };
    },
  };
}
