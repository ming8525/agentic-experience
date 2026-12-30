/**
 * What the map holds apart from its layers and the selection, whoever changes it: features marked, each pinned with the
 * Host's name for it, sets of features shown apart, each as found when it was shown, and the place last gone to. What a
 * reply and a turn say of the first two.
 */

import { parseHandle } from "../handles.js";
import type { LayerInfo } from "../port.js";
import { MARK_HOW, MAX_MARKS, MAX_SELECTED, MAX_SHOWN_SETS } from "../session-tools.js";
import { objectIdsOf, optionalChoice, optionalString, quoteList, Refusal, requiredString } from "./args.js";
import type { FoundPlace, Outcome, SessionContext, Target } from "./context.js";
import type { Named } from "./named.js";

/** A feature marked on the map: its name is the Host's (`namesOf`), never a model's. */
export interface Mark {
  readonly layerId: string;
  readonly objectId: number;
  readonly name: string;
}

/** Features shown apart from their layer, as found when shown: never asked again. */
export interface ShownSet {
  /** The result or row they were shown from, which names the set while it stays. */
  readonly handle: string;
  readonly layerId: string;
  /** What they are, in words: the result's description, and the row's values. */
  readonly words: string;
  readonly objectIds: readonly number[];
  /** One of `SHOWN_COLORS`, no two sets alike. */
  readonly color: string;
}

/** The colours sets shown apart are drawn in, one each: as many as the map shows at once (`MAX_SHOWN_SETS`). */
export const SHOWN_COLORS = ["#e8590c", "#6741d9", "#0c8599", "#c2255c", "#2b8a3e"] as const;

export function createMarks(s: SessionContext, { named, featuresOf }: {
  readonly named: Named;
  /** The features a row or a result stands for now: how many match, and their ids when there are few enough to select. */
  readonly featuresOf: (target: Target) => Promise<{ matched: number; ids?: number[] }>;
}) {
  const { port, results } = s;
  const { layerNamed, targetOf, referentOf } = named;
  let marks: readonly Mark[] = [];
  let shown: readonly ShownSet[] = [];
  /** The place marked: one at a time, as the map draws it. */
  let place: FoundPlace | undefined;
  const listeners = new Set<() => void>();

  const titleOf = (layerId: string) => port.layers.find((layer) => layer.id === layerId)?.title ?? layerId;

  /** What marks hold, as a reply says it: `3 feature(s) of "Crimes"`, or `nothing`. */
  function marksText(held: readonly Mark[]): string {
    if (held.length === 0) return "nothing";
    const layers = [...new Set(held.map((mark) => mark.layerId))];
    return layers.map((layerId) => `${held.filter((mark) => mark.layerId === layerId).length} feature(s) of "${titleOf(layerId)}"`).join(" and ");
  }

  /** What sets shown apart hold, as a reply says it: each by the handle it was shown from, or `nothing`. */
  function shownText(held: readonly ShownSet[]): string {
    if (held.length === 0) return "nothing";
    return held.map((set) => `${set.handle} (${set.objectIds.length} feature(s) of "${titleOf(set.layerId)}")`).join(", ");
  }

  /**
   * Each feature's name: its pop-up's title as its author wrote it, filled from its fields; else the field the service names
   * it by; else its layer's title and id. A title naming no field, or missing a value, would not tell it apart. An id the
   * layer lacks has none.
   */
  async function namesOf(layer: LayerInfo, ids: readonly number[]): Promise<Map<number, string>> {
    const title = layer.popup?.title;
    const titled = title ? [...new Set([...title.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]!.trim()))] : [];
    const held = (value: unknown) => value !== null && value !== undefined && String(value).trim() !== "";
    const rows = await port.query(layer.id, {
      where: `${layer.objectIdField} IN (${ids.join(", ")})`,
      outFields: [...new Set([layer.objectIdField, ...titled, ...(layer.displayField ? [layer.displayField] : [])])],
      num: ids.length,
    });
    return new Map(rows.flatMap((row) => {
      const id = row[layer.objectIdField];
      if (typeof id !== "number") return [];
      const name = titled.length > 0 && titled.every((field) => held(row[field]))
        ? title!.replace(/\{([^{}]+)\}/g, (_, field: string) => String(row[field.trim()])).trim()
        : layer.displayField && held(row[layer.displayField]) ? String(row[layer.displayField]).trim() : `${layer.title} ${id}`;
      return [[id, name] as const];
    }));
  }

  async function setMarks(next: readonly Mark[]): Promise<void> {
    await port.setMarks(next);
    marks = next;
    for (const listener of listeners) listener();
  }

  async function setShown(next: readonly ShownSet[]): Promise<void> {
    await port.setShown(next.map(({ handle, layerId, objectIds, color }) => ({ key: handle, layerId, objectIds, color })));
    shown = next;
    for (const listener of listeners) listener();
  }

  /** Marks a place in place of the one before, and moves the view to it. */
  async function showPlace(next: FoundPlace): Promise<void> {
    // Marked at once, whether or not the view then gets there.
    place = next;
    for (const listener of listeners) listener();
    await port.showPlace(next.candidate);
  }

  /** Marks a saved workspace's place again, the view staying where it was left, which may be elsewhere. */
  async function putPlace(next: FoundPlace): Promise<void> {
    await port.showPlace(next.candidate, { stay: true });
    place = next;
    for (const listener of listeners) listener();
  }

  /** Marks features, takes marks off, or clears them, by layer and ids or a features result; the reply says what it marked before. */
  async function markFeatures(args: Record<string, unknown>): Promise<Outcome> {
    const how = optionalChoice(args, "how", MARK_HOW);
    if (how === undefined) throw new Refusal(`"how" is required: one of ${quoteList(MARK_HOW)}`);
    const before = marks;
    if (how === "clear") {
      if (before.length === 0) return { text: "Nothing was marked." };
      await setMarks([]);
      return { text: `Every mark was taken off the map; it marked ${marksText(before)}.` };
    }
    const target = await targetOf(args, false);
    let layer: LayerInfo;
    let ids: number[];
    const aimed = target && referentOf(target);
    if (target) {
      if (parseHandle(target.id ?? "")?.row !== undefined || results.get(target.id ?? "")?.kind === "statistics") {
        throw new Refusal(`a mark is one feature's, and ${target.from} counts features rather than holding them: mark a result of features,`
          + " or features by layer and objectIds, or draw what it counted with showOnMap");
      }
      layer = target.layer;
      const found = await featuresOf(target);
      if (found.matched === 0) return { ...(aimed ? { referent: aimed } : {}), text: `No feature of "${layer.title}" is in ${target.from} now; the marks were left as they were.` };
      if (!found.ids || found.matched > MAX_MARKS) {
        throw new Refusal(`${target.from} holds ${found.matched} features, and the map marks at most ${MAX_MARKS}: mark fewer, or draw them apart with showOnMap`);
      }
      ids = found.ids;
    } else {
      layer = layerNamed(requiredString(args, "layer"));
      ids = [...new Set(objectIdsOf(args))];
    }
    const marked = (id: number) => before.some((mark) => mark.layerId === layer.id && mark.objectId === id);
    const was = before.length > 0 ? ` It marked ${marksText(before)} before.` : "";
    if (how === "remove") {
      const next = before.filter((mark) => mark.layerId !== layer.id || !ids.includes(mark.objectId));
      if (next.length === before.length) return { ...(aimed ? { referent: aimed } : {}), text: `None of them was marked; the map marks ${marksText(before)}.` };
      await setMarks(next);
      return { ...(aimed ? { referent: aimed } : {}), text: `${before.length - next.length} mark(s) taken off; the map now marks ${marksText(next)}.${was}` };
    }
    const fresh = ids.filter((id) => !marked(id));
    if (before.length + fresh.length > MAX_MARKS) {
      throw new Refusal(`the map marks at most ${MAX_MARKS} features and marks ${before.length} now: take some off first (how "remove" or`
        + ` "clear"); the marks were left as they were`);
    }
    const names = fresh.length > 0 ? await namesOf(layer, fresh) : new Map<number, string>();
    const lacking = fresh.filter((id) => !names.has(id));
    if (lacking.length > 0) throw new Refusal(`"${layer.title}" holds no feature with objectId ${lacking.join(", ")}; the marks were left as they were`);
    const added = fresh.map((id) => ({ layerId: layer.id, objectId: id, name: names.get(id)! }));
    const next = [...before, ...added];
    if (added.length > 0) await setMarks(next);
    return {
      ...(aimed ? { referent: aimed } : {}),
      text: (added.length > 0 ? `Marked ${added.length} feature(s) of "${layer.title}": ${added.map((mark) => `“${mark.name}” (objectId ${mark.objectId})`).join(", ")}.` : "")
        + (fresh.length < ids.length ? ` ${ids.length - fresh.length} of them were marked already.` : "")
        + ` The map now marks ${marksText(next)}.${added.length > 0 ? was : ""}`,
    };
  }

  /** Shows a row's or a result's features apart, as found now, takes a set off by the handle it was shown from, or clears them. */
  async function showOnMap(args: Record<string, unknown>): Promise<Outcome> {
    const how = optionalChoice(args, "how", MARK_HOW);
    if (how === undefined) throw new Refusal(`"how" is required: one of ${quoteList(MARK_HOW)}`);
    const before = shown;
    if (how === "clear") {
      if (before.length === 0) return { text: "Nothing was shown apart." };
      await setShown([]);
      return { text: `Every set shown apart was taken off the map: ${shownText(before)}.` };
    }
    const handle = (optionalString(args, "ref") ?? optionalString(args, "result"))?.trim();
    if (handle === undefined) {
      throw new Refusal('showOnMap shows the features of a statistics row (ref) or a result (result); to pin features by id, use markFeatures');
    }
    if (how === "remove") {
      const next = before.filter((set) => set.handle !== handle);
      if (next.length === before.length) return { text: `${handle} is not shown apart; shown apart: ${shownText(before)}.` };
      await setShown(next);
      return { text: `${handle} was taken off the map; shown apart now: ${shownText(next)}.` };
    }
    const target = (await targetOf(args, false))!;
    const { layer, from } = target;
    const aimed = referentOf(target);
    const found = await featuresOf(target);
    if (found.matched === 0) return { ...(aimed ? { referent: aimed } : {}), text: `No feature of "${layer.title}" is in ${from} now; nothing was shown.` };
    if (!found.ids) throw new Refusal(`${from} holds ${found.matched} features, and a set shown apart holds at most ${MAX_SELECTED}: show fewer, or set a filter`);
    const kept = before.find((set) => set.handle === target.id);
    const others = before.filter((set) => set !== kept);
    if (others.length >= MAX_SHOWN_SETS) {
      throw new Refusal(`the map shows at most ${MAX_SHOWN_SETS} sets apart, and shows ${shownText(others)}: take one off first (how "remove" with its`
        + ' ref or result, or "clear"); they were left as they were');
    }
    const color = kept?.color ?? SHOWN_COLORS.find((each) => !others.some((set) => set.color === each))!;
    await setShown([...others, { handle: target.id!, layerId: layer.id, words: target.words ?? from ?? target.id!, objectIds: found.ids, color }]);
    return {
      ...(aimed ? { referent: aimed } : {}),
      text: `Showed the ${found.matched} feature(s) of "${layer.title}" in ${from} on the map apart from their layer, as found now; they are not asked again.`
        + (kept ? ` They replace what ${kept.handle} showed before.` : "")
        + (before.length > 0 ? ` Shown apart before: ${shownText(before)}.` : ""),
    };
  }

  return {
    markFeatures, showOnMap, showPlace, putPlace,
    /** The place marked now. */
    placeShown: (): FoundPlace | undefined => place,
    /** Marks a saved workspace's features again, under the names they had. */
    putMarks: setMarks,
    /** Shows a saved workspace's sets apart again, as each was found then. */
    putShown: setShown,
    /** The features marked now. */
    marks: (): readonly Mark[] => marks,
    /** The sets shown apart now. */
    shown: (): readonly ShownSet[] => shown,
    /** What a turn is told of them, a line each that holds any. */
    stateLines(): string[] {
      return [
        ...(marks.length > 0 ? [`Marked on the map (markFeatures), apart from the selection: ${marks.map((mark) => `“${mark.name}” (objectId ${mark.objectId} of layer "${mark.layerId}")`).join("; ")}.`] : []),
        ...(shown.length > 0 ? [`Shown on the map apart from their layers (showOnMap), as found when shown: ${shown.map((set) => `${set.handle} — ${set.words}: ${set.objectIds.length} feature(s) of layer "${set.layerId}"`).join("; ")}.`] : []),
      ];
    },
    /** Calls `listener` each time the marks, the sets shown apart or the place marked change; the function returned stops it. */
    onChange(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Calls no listener again. */
    unfollow: (): void => listeners.clear(),
  };
}

export type Marks = ReturnType<typeof createMarks>;
