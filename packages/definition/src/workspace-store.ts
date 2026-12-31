/**
 * Where saved workspaces live: this browser's IndexedDB, apart from the apps, each under its owner (portal and username)
 * and its id. An owner is listed and given their own alone; that keeps accounts on one browser apart, and is no security
 * boundary, as the browser's storage is its user's to read.
 *
 * A record is read on its own, so a damaged one says what is wrong with it. One saved, deleted or renamed in another tab
 * since it was opened is never overwritten or made again unsaid: `save` answers with what happened instead.
 */

import { AppDefinitionError, type AppCatalogName } from "./app-definition.js";
import type { WorkspaceLooks } from "./workspace-looks.js";
import { checkWorkspaceTitle, parseWorkspaceRecord, withLook, WORKSPACE_VERSION, type WorkspaceContent, type WorkspaceLook, type WorkspaceOwner, type WorkspaceRecord } from "./workspace-record.js";
import type { WebMapBinding } from "@agentic-workspace/map/port.js";

/** One owner's records, by id, as the store keeps them. */
export interface RecordTable {
  all(owner: WorkspaceOwner): Promise<readonly { readonly id: string; readonly value: unknown }[]>;
  /** Reads the record and writes what `next` makes of it as one step, no other tab's between: undefined leaves it. */
  change(owner: WorkspaceOwner, id: string, next: (held: unknown) => unknown): Promise<void>;
  remove(owner: WorkspaceOwner, id: string): Promise<void>;
}

export type StoredWorkspace =
  | { readonly id: string; readonly workspace: WorkspaceRecord }
  | { readonly id: string; readonly error: string };

export interface WorkspaceToSave extends WorkspaceContent {
  readonly map: WebMapBinding;
  readonly catalogs?: readonly AppCatalogName[];
}

/** Which record a save replaces: `savedAt` as this page last read or saved it, or "any" once its user agreed to replace a newer. */
export interface Replacing { readonly id: string; readonly savedAt: string | "any" }

export interface WorkspaceStore {
  /** The owner's workspaces, newest first; one that cannot be read is listed with why. */
  list(owner: WorkspaceOwner): Promise<StoredWorkspace[]>;
  /** As it was last left, since it was saved too. Null when the owner has none with this id. */
  get(owner: WorkspaceOwner, id: string): Promise<StoredWorkspace | null>;
  /**
   * Saves a new workspace under `title`, or in place of one, which keeps its own title. Nothing is written when the one to
   * replace was saved since (`newer`) or is gone (`deleted`).
   */
  save(owner: WorkspaceOwner, content: WorkspaceToSave, as: { readonly title: string } | Replacing): Promise<{ readonly saved: WorkspaceRecord } | { readonly refused: "newer" | "deleted" }>;
  /** Keeps how the record saved at `savedAt` is left, at once and beside it: the record stays as it is. */
  left(owner: WorkspaceOwner, record: { readonly id: string; readonly savedAt: string }, look: WorkspaceLook): void;
  /** Throws when it is gone or cannot be read. */
  rename(owner: WorkspaceOwner, id: string, title: string): Promise<void>;
  remove(owner: WorkspaceOwner, id: string): Promise<void>;
}

type Parse = (value: unknown) => WorkspaceRecord;

function readWith(parse: Parse, owner: WorkspaceOwner, id: string, value: unknown): StoredWorkspace {
  try {
    const workspace = parse(value);
    if (workspace.id !== id || workspace.portal !== owner.portal || workspace.username !== owner.username) throw new AppDefinitionError("The record is another workspace's or another account's.");
    return { id, workspace };
  } catch (error) {
    return { id, error: error instanceof Error ? error.message : String(error) };
  }
}

export interface WorkspaceStoreOptions {
  readonly now?: () => Date;
  readonly newId?: () => string;
  /** How each was last left, beside the records. */
  readonly looks?: WorkspaceLooks;
  /** What only who draws a workspace's answers can check of a record, read or to be written: throws what is wrong with it. */
  readonly check?: (record: WorkspaceRecord) => void;
}

export function createWorkspaceStore(table: RecordTable, options: WorkspaceStoreOptions = {}): WorkspaceStore {
  const parse: Parse = (value) => {
    const record = parseWorkspaceRecord(value);
    options.check?.(record);
    return record;
  };
  const read = (owner: WorkspaceOwner, id: string, value: unknown) => readWith(parse, owner, id, value);
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? (() => crypto.randomUUID().replaceAll("-", "").slice(0, 12));
  const store: WorkspaceStore = {
    async list(owner) {
      const savedAt = (entry: StoredWorkspace) => ("workspace" in entry ? entry.workspace.savedAt : "");
      return (await table.all(owner)).map(({ id, value }) => read(owner, id, value)).sort((a, b) => savedAt(b).localeCompare(savedAt(a)));
    },
    async get(owner, id) {
      let held: unknown;
      await table.change(owner, id, (value) => { held = value; return undefined; });
      if (held === undefined) return null;
      const found = read(owner, id, held);
      return "error" in found ? found : { id, workspace: withLook(found.workspace, options.looks?.of(owner, id, found.workspace.savedAt)) };
    },
    left: (owner, { id, savedAt }, look) => options.looks?.keep(owner, id, savedAt, look),
    async save(owner, content, as) {
      const id = "id" in as ? as.id : newId();
      let refused: "newer" | "deleted" | undefined;
      let saved: WorkspaceRecord | undefined;
      await table.change(owner, id, (held) => {
        let title = "title" in as ? as.title : "";
        if ("id" in as) {
          if (held === undefined) { refused = "deleted"; return undefined; }
          const before = read(owner, id, held);
          if (as.savedAt !== "any" && !("workspace" in before && before.workspace.savedAt === as.savedAt)) { refused = "newer"; return undefined; }
          // Renamed since, it keeps that name.
          title = "workspace" in before ? before.workspace.title : id;
        }
        const { state, panels, closed, layout, hand, conversation, map, catalogs } = content;
        // Held to what reading it back is: one that could not be opened again is never written.
        saved = parse({
          version: WORKSPACE_VERSION, id, title, savedAt: now().toISOString(), ...owner, map, ...(catalogs?.length ? { catalogs } : {}), state, panels, closed, ...(layout ? { layout } : {}), hand, conversation,
        });
        return saved;
      });
      return refused ? { refused } : { saved: saved! };
    },
    async rename(owner, id, title) {
      const next = checkWorkspaceTitle(title);
      await table.change(owner, id, (held) => {
        const found = held === undefined ? undefined : read(owner, id, held);
        if (!found) throw new AppDefinitionError("The workspace is no longer here.");
        if ("error" in found) throw new AppDefinitionError(found.error);
        return { ...found.workspace, title: next };
      });
    },
    async remove(owner, id) {
      await table.remove(owner, id);
      options.looks?.remove(owner, id);
    },
  };
  return store;
}

/** Why a write failed, said so its user knows what to do: a browser with no room left keeps what it had. */
const whyNot = (error: unknown): unknown => (error instanceof DOMException && error.name === "QuotaExceededError"
  ? new Error("this browser has no room for it. What was saved before is unchanged.") : error);

const DATABASE = "agentic-workspace";
const TABLE = "workspaces";

/** This browser's records, in IndexedDB, opened when first asked. */
export function browserRecords(factory: IDBFactory): RecordTable {
  const done = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  let opened: Promise<IDBDatabase> | undefined;
  const database = () => {
    opened ??= (() => {
      const request = factory.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(TABLE);
      return done(request);
    })();
    // One that failed to open is tried again next time.
    opened.catch(() => { opened = undefined; });
    return opened;
  };
  const keyOf = ({ portal, username }: WorkspaceOwner, id: string) => [portal, username, id];
  /** Runs `use` in one transaction, settled only once it is written. */
  async function within<T>(mode: IDBTransactionMode, use: (table: IDBObjectStore) => Promise<T>): Promise<T> {
    const transaction = (await database()).transaction(TABLE, mode);
    const written = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(whyNot(transaction.error) ?? new Error("The browser did not keep it."));
    });
    try {
      const result = await use(transaction.objectStore(TABLE));
      await written;
      return result;
    } catch (error) {
      written.catch(() => undefined);
      try { transaction.abort(); } catch { /* It is over already. */ }
      throw whyNot(error);
    }
  }
  return {
    all: ({ portal, username }) => within("readonly", async (table) => {
      const range = IDBKeyRange.bound([portal, username], [portal, username, []]);
      const [keys, values] = await Promise.all([done(table.getAllKeys(range)), done(table.getAll(range))]);
      return keys.map((key, index) => ({ id: String((key as unknown[])[2]), value: values[index] as unknown }));
    }),
    change: (owner, id, next) => within("readwrite", async (table) => {
      const value = next(await done(table.get(keyOf(owner, id))));
      if (value !== undefined) await done(table.put(value, keyOf(owner, id)));
    }),
    remove: (owner, id) => within("readwrite", async (table) => { await done(table.delete(keyOf(owner, id))); }),
  };
}
