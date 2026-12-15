/**
 * Where saved apps live: for now, this browser's `localStorage`.
 *
 * The builder and the app are one deployable, so they share an origin and
 * this store; a saved app opens in the browser that saved it. Sharing an app
 * with someone else needs a store they can read too — a portal item, holding
 * the same `StoredApp` — and that is a different implementation of this
 * interface, not a different app format.
 *
 * Each app is its own key and is read on its own, so one damaged record says
 * what is wrong with it and does not take the others down.
 *
 * Until then, an app goes from one browser to another as a file (`appFile`):
 * its definition alone — the map by portal and item id, the intent and the
 * author's other text, the surfaces as how each is made, the layout — and
 * nothing of the browser that saved it. One imported is read only through
 * `parseDefinition`, which refuses rather than guesses, and saved under a new
 * id, so it never replaces an app already here.
 */

import { AppDefinitionError, parseDefinition, parseStoredApp, STORED_APP_VERSION, type MapAppDefinition, type StoredApp } from "./app-definition.js";

const PREFIX = "agentic-workspace/app/";

export type StoredAppRead =
  | { readonly id: string; readonly app: StoredApp }
  | { readonly id: string; readonly error: string };

export interface AppStore {
  /** Every saved app, newest first; a record that cannot be read is listed with why. */
  list(): StoredAppRead[];
  /** Null when there is no app with this id. */
  get(id: string): StoredAppRead | null;
  /** Saves a new app, or replaces the one with `id`. The definition is checked first. */
  save(definition: MapAppDefinition, id?: string): StoredApp;
  /** Saves an app file's definition as a new app; a file that is not one is refused with why (`AppDefinitionError`). */
  importFile(text: string): StoredApp;
  remove(id: string): void;
}

type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

function newId(): string {
  return crypto.randomUUID().replaceAll("-", "").slice(0, 12);
}

export function createAppStore(storage: KeyValueStorage, options: { readonly now?: () => Date; readonly newId?: () => string } = {}): AppStore {
  const now = options.now ?? (() => new Date());
  const makeId = options.newId ?? newId;

  function read(id: string, text: string): StoredAppRead {
    try {
      const app = parseStoredApp(JSON.parse(text));
      if (app.id !== id) throw new AppDefinitionError(`The record under "${id}" says its id is "${app.id}".`);
      return { id, app };
    } catch (error) {
      const reason = error instanceof SyntaxError ? "The saved app is not valid JSON." : error instanceof Error ? error.message : String(error);
      return { id, error: reason };
    }
  }

  const store: AppStore = {
    list() {
      const reads: StoredAppRead[] = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key?.startsWith(PREFIX)) continue;
        reads.push(read(key.slice(PREFIX.length), storage.getItem(key) ?? ""));
      }
      const savedAt = (entry: StoredAppRead) => ("app" in entry ? entry.app.savedAt : "");
      return reads.sort((a, b) => savedAt(b).localeCompare(savedAt(a)));
    },
    get(id) {
      const text = storage.getItem(PREFIX + id);
      return text === null ? null : read(id, text);
    },
    save(definition, id) {
      const app: StoredApp = {
        id: id ?? makeId(),
        version: STORED_APP_VERSION,
        savedAt: now().toISOString(),
        definition: parseDefinition(definition),
      };
      storage.setItem(PREFIX + app.id, JSON.stringify(app));
      return app;
    },
    importFile(text) {
      let value: unknown;
      try { value = JSON.parse(text); } catch { throw new AppDefinitionError("The file is not valid JSON."); }
      return store.save(parseDefinition(value));
    },
    remove(id) {
      storage.removeItem(PREFIX + id);
    },
  };
  return store;
}

/** A saved app as a file to share: its definition alone, as JSON, named after its title. */
export function appFile(app: StoredApp): { readonly name: string; readonly text: string } {
  const definition = parseDefinition(app.definition);
  const slug = (definition.title ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return { name: `${slug || app.id}.app.json`, text: `${JSON.stringify(definition, null, 2)}\n` };
}
