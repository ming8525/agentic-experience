/** The map's one selection, whoever changes it, and what a reply says of it. */

import type { LayerSelection } from "../session.js";
import { MAX_SELECTED, type SelectHow } from "../session-tools.js";
import type { SessionContext } from "./context.js";

export function createSelection(s: SessionContext) {
  const { port } = s;
  /** The map's selection now, so a turn can be told and a panel can mark it; a still session's own, as it started. */
  let selection: readonly LayerSelection[] = s.options.selected ?? [];
  const listeners = new Set<() => void>();

  /** The features of a layer the map's selection holds now. */
  function selectedOf(layerId: string): readonly number[] {
    return selection.find((entry) => entry.layerId === layerId)?.objectIds ?? [];
  }

  /** What a selection holds, as a reply says it: `3 feature(s) of "Crimes"`, or `nothing`. */
  function selectionText(held: readonly LayerSelection[]): string {
    if (held.length === 0) return "nothing";
    return held.map(({ layerId, objectIds }) => `${objectIds.length} feature(s) of "${port.layers.find((layer) => layer.id === layerId)?.title ?? layerId}"`).join(" and ");
  }

  /**
   * Changes the selection, the one there is, and says so to whoever follows it: these features of a layer replace it,
   * join it or leave it, or it is emptied. A layer would hold more than `MAX_SELECTED`, it is left as it was. Returns
   * what a reply says of it, with what it held before, so no one believes a selection is still there.
   */
  async function select(how: SelectHow, layerId?: string, objectIds: readonly number[] = [], from?: string): Promise<string> {
    const before = selection;
    if (how === "clear" && before.length === 0) return "Nothing was selected.";
    const own = before.find((entry) => entry.layerId === layerId)?.objectIds ?? [];
    const others = before.filter((entry) => entry.layerId !== layerId);
    const held = (ids: readonly number[]): LayerSelection[] => (layerId !== undefined && ids.length > 0 ? [{ layerId, objectIds: ids, ...(from ? { from } : {}) }] : []);
    const next = how === "clear" ? []
      : how === "replace" ? held(objectIds)
      : how === "add" ? [...others, ...held([...new Set([...own, ...objectIds])])]
      : [...others, ...held(own.filter((id) => !objectIds.includes(id)))];
    if (next.some((entry) => entry.objectIds.length > MAX_SELECTED)) {
      return `The selection was left as it was (${selectionText(before)}): it would hold more than ${MAX_SELECTED} features of a layer.`;
    }
    await port.select(next.map((entry) => ({ layerId: entry.layerId, objectIds: entry.objectIds })));
    selection = next;
    for (const listener of listeners) listener();
    const was = before.length > 0 ? ` It held ${selectionText(before)} before.` : "";
    if (how === "clear") return `The selection was cleared; it held ${selectionText(before)}.`;
    if (how === "replace") return `They are now the selection.${was}`;
    return `The selection ${how === "add" ? "took them in" : "let them go"} and now holds ${selectionText(next)}.${was}`;
  }

  return {
    /** The selection now. */
    current: (): readonly LayerSelection[] => selection,
    selectedOf, selectionText, select,
    /** Calls `listener` each time the selection changes; the function returned stops it. */
    onChange(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Calls no listener again. */
    unfollow: (): void => listeners.clear(),
  };
}

export type Selection = ReturnType<typeof createSelection>;
