/**
 * What is currently on screen, as the model sees it between turns.
 *
 * The conversation keeps sentences, not tool results — resending every past
 * result would grow without bound and would also be *wrong*, because the user
 * has been editing. So each turn carries a snapshot of the surface's data
 * model instead, and it answers the two questions a transcript cannot:
 *
 *   - what did the last turn put on screen? (`/result`, Host-written)
 *   - what has the user changed since? (`/draft`, Host-seeded, user-edited)
 *
 * The second is the load-bearing one. No capability returns "the user set the
 * quantity to three", and telling the model to call something again would not
 * recover it — it would overwrite it.
 *
 * `/result` is included even though the tool that produced it returned the
 * same data earlier in the same turn, because across turns that tool result
 * is gone: the transcript keeps `{role, text}` only. Without it the model
 * starts each turn blind to the screen it is about to replace.
 *
 * The snapshot is inlined whole while it fits. When it does not, this reports
 * an inventory and says the data was withheld, which is honest but not yet
 * useful — the fix is a capability-shaped `read_workspace(path)` tool, and it
 * is deliberately not here: nothing in the food scope comes close to the cap,
 * so it would ship unexercised. The provider that will need it is the map,
 * whose features are not supposed to reach `/result` at all.
 */

/** Characters of pretty-printed JSON a turn message will carry. */
export const WORKSPACE_INLINE_LIMIT = 6000;

export interface WorkspaceSnapshot {
  /** Path → value, for every populated region of the data model. */
  readonly entries: Readonly<Record<string, unknown>>;
  /** False when `entries` was too large to send and only paths are reported. */
  readonly inlined: boolean;
}

/** Reads a surface's data model. Narrow on purpose: the runtime's is wider. */
export interface DataModelReader {
  get(path: string): unknown;
}

/**
 * Collects the paths this scope's capabilities declare they write.
 *
 * Derived from the contract rather than walked from the root, so a region the
 * app never declared cannot leak into the model's context by appearing in the
 * tree. `/view` is excluded for the same reason it exists: scroll positions
 * and expanded groups are not state the model needs to reason about.
 */
export function workspacePathsOf(
  methods: readonly { readonly output: { readonly path: string }; readonly seed?: { readonly path: string } }[],
): readonly string[] {
  const paths = new Set<string>();
  for (const method of methods) {
    paths.add(method.output.path);
    if (method.seed) paths.add(method.seed.path);
  }
  return [...paths].sort();
}

export function readWorkspace(
  model: DataModelReader,
  paths: readonly string[],
  limit = WORKSPACE_INLINE_LIMIT,
): WorkspaceSnapshot {
  const entries: Record<string, unknown> = {};
  for (const path of paths) {
    const value = model.get(path);
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    entries[path] = value;
  }
  const inlined = JSON.stringify(entries, null, 2).length <= limit;
  return { entries, inlined };
}

/** The snapshot as it appears in a turn message, or `undefined` when empty. */
export function describeWorkspace(snapshot: WorkspaceSnapshot): string | undefined {
  const paths = Object.keys(snapshot.entries);
  if (paths.length === 0) return undefined;
  if (!snapshot.inlined) {
    return [
      `The screen currently holds data at: ${paths.join(", ")}.`,
      "It was too large to include here. Bind to those paths, and call a capability again if you need to see the values.",
    ].join("\n");
  }
  return [
    "On screen right now (the Host wrote /result; the user may have edited /draft since):",
    JSON.stringify(snapshot.entries, null, 2),
  ].join("\n");
}
