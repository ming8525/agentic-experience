/** What a model's tool or a click does to the map: a filter set or cleared, layers shown or hidden, a zoom or a pan, a pop-up, the selection. */

import type { LayerInfo } from "../port.js";
import type { MapSessionHooks } from "../session.js";
import { MAX_SELECTED, SELECT_FOUND, SELECT_HOW } from "../session-tools.js";
import { objectIdsOf, optionalBoolean, optionalChoice, optionalString, optionalStrings, optionalWhere, quoteList, Refusal, requiredString } from "./args.js";
import type { Filters } from "./filters.js";
import { conditionText, type Named } from "./named.js";
import { NO_READINGS, questionText, type Neighbours } from "./readings.js";
import type { Selection } from "./selection.js";
import type { Earlier, FoundPlace, Outcome, Referent, SessionContext, Target } from "./context.js";
import type { Values } from "./values.js";

export function createMoves(
  s: SessionContext,
  { selection, filters, named, values, neighbours, referent, showPlace }: {
    readonly selection: Selection; readonly filters: Filters; readonly named: Named; readonly values: Values; readonly neighbours: Neighbours;
    /** What "these" refers to now, which the session keeps from each operation's outcome. */
    readonly referent: () => Referent | null;
    /** Marks a place and moves the view to it (`session/marks.ts`). */
    readonly showPlace: (place: FoundPlace) => Promise<void>;
  },
) {
  const { port } = s;
  const { select } = selection;
  const { placeNamed, placeText, layerNamed, filterText, keptFrom, keptText, targetOf, referentOf, hiddenNote } = named;
  const { refuseUnheld, unseenValues } = values;
  const { neighboursOf, asking } = neighbours;

  /** `earlier` is set when the model asked, not a click: a click's condition is the user's own. */
  async function setFilter(args: Record<string, unknown>, earlier?: Earlier, hooks: MapSessionHooks = {}): Promise<Outcome> {
    const target = (await targetOf(args, true))!;
    const { layer, condition, place, from } = target;
    const aimed = referentOf(target, true);
    if (condition.spatial && layer.placeFilters === false) {
      throw new Refusal(`a filter on "${layer.title}" keeps features by a where clause only: it is drawn with the other layers of`
        + ` its group${layer.group ? ` "${layer.group}"` : ""}, which a place would filter too. Filter it by its fields, or ask its features in a place with queryFeatures' spatial`);
    }
    // A model's written condition; a click's is the user's own.
    if (earlier && !target.id) await refuseUnheld(layer, optionalWhere(args), "filter");
    // A model's written condition's other readings, counted as the same filter would keep them, asked alongside what it
    // keeps; a result's or row's is its own, and a click's is the user's.
    const neighbouring = earlier && !target.id ? neighboursOf(layer, condition.where, condition.where, condition.spatial).catch(() => NO_READINGS) : Promise.resolve(NO_READINGS);
    let matched: number;
    try {
      matched = await port.count(layer.id, condition.where, condition.spatial);
    } catch (error) {
      throw new Refusal(`the filter's where clause failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const all = await port.count(layer.id, "1=1");
    // Not set on one reading: the user is asked which they mean before the map or what is said of it changes.
    const readings = await neighbouring;
    if (readings.ask.length > 0) {
      asking(readings.found);
      hooks.onQuestion?.(readings.ask);
      return { text: questionText(readings.ask, "filter") };
    }
    const previous = port.filterOf(layer.id);
    const previousText = previous && filterText(layer.id, previous);
    // Said before it is set: setting it asks again the panels that follow it, which say it.
    const words = optionalString(args, "description")?.trim() || target.words;
    filters.said(layer.id, { place: condition.spatial ? place : undefined, placeWords: condition.spatial ? target.placeWords : undefined, words });
    await port.setFilter(layer.id, condition);
    if (matched > 0) await port.goTo(layer.id, condition);
    const kept = earlier ? keptFrom(earlier, args, target.id ? undefined : condition.where, target.id) : [];
    return {
      ...(aimed ? { referent: aimed } : {}),
      ...(kept.length > 0 ? { kept } : {}),
      text: `Filter on "${layer.title}" set to ${conditionText(condition, place)}${from ? ` (${from})` : ""}: ${matched} of ${all} features drawn.`
        + (previousText ? ` It replaced the previous filter ${previousText}.` : "")
        + (matched === 0 ? ["", ...await unseenValues(layer, condition.where)].join(" ") : "")
        + keptText(kept, "filter").map((line) => ` ${line}`).join("")
        + hiddenNote(layer).map((line) => ` ${line}`).join(""),
    };
  }

  async function clearFilter(args: Record<string, unknown>): Promise<Outcome> {
    const layer = layerNamed(requiredString(args, "layer"));
    const previous = port.filterOf(layer.id);
    const previousText = previous && filterText(layer.id, previous);
    await port.setFilter(layer.id, null);
    filters.cleared(layer.id);
    const now = referent();
    return {
      ...(now?.byFilter && now.layerId === layer.id ? { referent: null } : {}),
      text: previousText ? `Filter ${previousText} cleared on "${layer.title}"; every feature is drawn.` : `"${layer.title}" had no filter.`,
    };
  }

  /**
   * Shows or hides layers. Showing one in a hidden group shows the group, and
   * with it any other layer it holds, which the reply names; `only` shows these
   * and hides every other layer. Nothing changes that the reply does not say.
   */
  async function setVisibility(args: Record<string, unknown>): Promise<Outcome> {
    const named = [...new Set((optionalStrings(args, "layers") ?? []).map((id) => layerNamed(id.trim())))];
    if (named.length === 0) throw new Refusal(`"layers" is required: the layers' ids, of ${port.layers.map((entry) => `"${entry.id}" (${entry.title})`).join(", ")}`);
    const visible = optionalBoolean(args, "visible");
    if (visible === undefined) throw new Refusal('"visible" is required: true shows the layers, false hides them');
    const only = optionalBoolean(args, "only") ?? false;
    if (only && !visible) throw new Refusal('"only" goes with "visible": true — it shows these layers and hides the others');
    const before = new Map(port.layers.map((layer) => [layer.id, port.isVisible(layer.id)]));
    for (const layer of named) if (before.get(layer.id) !== visible) port.setVisible(layer.id, visible);
    if (only) for (const layer of port.layers) if (!named.includes(layer) && port.isVisible(layer.id)) port.setVisible(layer.id, false);
    const titles = (layers: readonly LayerInfo[]) => quoteList(layers.map((layer) => `"${layer.title}"`));
    const changed = port.layers.filter((layer) => port.isVisible(layer.id) !== before.get(layer.id));
    const asked = changed.filter((layer) => named.includes(layer));
    const also = changed.filter((layer) => !named.includes(layer) && port.isVisible(layer.id));
    const others = changed.filter((layer) => !named.includes(layer) && !port.isVisible(layer.id));
    const already = named.filter((layer) => !changed.includes(layer));
    return {
      text: [
        ...(asked.length > 0 ? [`${visible ? "Shown" : "Hidden"}: ${titles(asked)}.`] : []),
        ...(also.length > 0 ? [`Also shown, with the group holding them: ${titles(also)}.`] : []),
        ...(others.length > 0 ? [`Hidden, so only these are shown: ${titles(others)}.`] : []),
        ...(already.length > 0 ? [`Already ${visible ? "shown" : "hidden"}: ${titles(already)}.`] : []),
      ].join(" "),
    };
  }

  /** `stay`: the features are selected and the view does not move, for a click from what watches the view. */
  function zoomTo(args: Record<string, unknown>, stay = false): Promise<Outcome> {
    return moveTo(args, stay, false);
  }

  /** As `zoomTo`, a click alone, but the view keeps its scale: the features are centred, however far they spread. */
  function panTo(args: Record<string, unknown>, stay = false): Promise<Outcome> {
    return moveTo(args, stay, true);
  }

  async function moveTo(args: Record<string, unknown>, stay: boolean, keepScale: boolean): Promise<Outcome> {
    const moved = keepScale ? "Panned to" : "Zoomed to";
    const goTo = (layerId: string, target: Parameters<typeof port.goTo>[1]) => port.goTo(layerId, target, keepScale ? { keepScale } : undefined);
    const placeId = optionalString(args, "place");
    if (placeId !== undefined) {
      if (keepScale) throw new Refusal("panTo centres features; zoomTo moves to a place");
      const place = placeNamed(placeId);
      await showPlace(place);
      return { text: `Moved the view to ${placeText(place)} and marked it.` };
    }
    const selecting = optionalChoice(args, "select", SELECT_FOUND) ?? "replace";
    const target = await targetOf(args, false);
    if (!target && args["objectIds"] === undefined && args["objectId"] === undefined) {
      // A layer alone, as a layer list's row names it: what the map draws of it, the features its filter keeps or all of them.
      const layer = layerNamed(requiredString(args, "layer"));
      const filter = port.filterOf(layer.id);
      const what = filter ? `the features of "${layer.title}" its filter keeps` : `"${layer.title}"`;
      if (!stay) await goTo(layer.id, filter ?? { where: "1=1" });
      return { text: [stay ? `${what}; the view stayed.` : `${moved} ${what}.`, "The selection was left as it was.", ...hiddenNote(layer)].join(" ") };
    }
    if (!target) {
      const layer = layerNamed(requiredString(args, "layer"));
      const ids = objectIdsOf(args);
      const selected = selecting === "none" ? "The selection was left as it was." : await select(selecting, layer.id, ids, `objectId ${ids.join(", ")}`);
      if (!stay) await goTo(layer.id, { objectIds: ids });
      return { text: [stay ? `${ids.length} feature(s) of "${layer.title}"; the view stayed.` : `${moved} ${ids.length} feature(s) of "${layer.title}".`, selected, ...hiddenNote(layer)].join(" ") };
    }
    // A row or a result stands for features by condition: they are found again, and zoomed to.
    const { layer, condition, from } = target;
    const aimed = referentOf(target);
    const found = await featuresOf(target);
    if (found.matched === 0) return { ...(aimed ? { referent: aimed } : {}), text: `No feature of "${layer.title}" is in ${from} now; the map did not move.` };
    const selected = selecting === "none" ? "The selection was left as it was."
      : found.ids ? await select(selecting, layer.id, found.ids, from)
      : `They are more than ${MAX_SELECTED}, so the selection was left as it was.`;
    if (!stay) await goTo(layer.id, condition);
    const text = [stay ? `The ${found.matched} feature(s) of "${layer.title}" in ${from}; the view stayed.` : `${moved} the ${found.matched} feature(s) of "${layer.title}" in ${from}.`,
      selected, ...hiddenNote(layer)].join(" ");
    return { ...(aimed ? { referent: aimed } : {}), text };
  }

  /** The features a row or a result stands for now: how many match, and their ids when there are few enough to select. */
  async function featuresOf(target: Target): Promise<{ matched: number; ids?: number[] }> {
    const { layer, condition } = target;
    const matched = await port.count(layer.id, condition.where, condition.spatial);
    if (matched === 0 || matched > MAX_SELECTED) return { matched };
    const found = await port.query(layer.id, { ...condition, outFields: [], num: MAX_SELECTED });
    return { matched, ids: found.map((row) => row[layer.objectIdField]).filter((id): id is number => typeof id === "number") };
  }

  /** Opens the pop-up of one feature, a click alone, where the map's author gave its layer one; the selection stays. */
  async function showPopup(args: Record<string, unknown>): Promise<Outcome> {
    const layer = layerNamed(requiredString(args, "layer"));
    if (!layer.popup) {
      const having = port.layers.filter((each) => each.popup);
      throw new Refusal(`"${layer.title}" has no pop-up the map's author set; ${having.length > 0 ? `layers with one: ${quoteList(having.map((each) => `"${each.id}"`))}` : "no layer has one"}`);
    }
    const ids = objectIdsOf(args);
    if (ids.length !== 1) throw new Refusal("a pop-up shows one feature: name one objectId");
    const opened = await port.openPopup(layer.id, ids[0]!);
    return { text: opened ? `Opened the pop-up of objectId ${ids[0]} of "${layer.title}". The selection was left as it was.` : `"${layer.title}" holds no feature with objectId ${ids[0]} now; no pop-up was opened.` };
  }

  /** Changes the selection as the model asks, by object ids, a row or a result; the view does not move. */
  async function selectFeatures(args: Record<string, unknown>): Promise<Outcome> {
    const how = optionalChoice(args, "how", SELECT_HOW);
    if (how === undefined) throw new Refusal(`"how" is required: one of ${quoteList(SELECT_HOW)}`);
    if (how === "clear") return { text: await select("clear") };
    const target = await targetOf(args, false);
    if (!target) {
      const layer = layerNamed(requiredString(args, "layer"));
      const ids = objectIdsOf(args);
      return { text: [`${ids.length} feature(s) of "${layer.title}":`, await select(how, layer.id, ids, `objectId ${ids.join(", ")}`), ...hiddenNote(layer)].join(" ") };
    }
    const { layer, from } = target;
    const aimed = referentOf(target);
    const found = await featuresOf(target);
    const text = found.matched === 0 ? `No feature of "${layer.title}" is in ${from} now; the selection was left as it was.`
      : !found.ids ? `The ${found.matched} features of "${layer.title}" in ${from} are more than ${MAX_SELECTED}; the selection was left as it was.`
      : [`The ${found.matched} feature(s) of "${layer.title}" in ${from}:`, await select(how, layer.id, found.ids, from), ...hiddenNote(layer)].join(" ");
    return { ...(aimed ? { referent: aimed } : {}), text };
  }

  return { setFilter, clearFilter, setVisibility, zoomTo, panTo, showPopup, selectFeatures, featuresOf };
}
