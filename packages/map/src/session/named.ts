/**
 * What a model's call names, found or refused naming what there is: a layer, a place found, an action's result or row by
 * its handle, a spatial source; and the scope a query is asked in, the layer's filter, and what it keeps of earlier
 * questions.
 */

import { whereWords } from "../conditions.js";
import type { Condition, DistanceUnit, DrawnShape, GeometrySource, LayerInfo, PlaceCandidate, SpatialCondition, SpatialRelation } from "../port.js";
import { parseHandle, resultOf } from "../handles.js";
import { placeNameHash, type SavedPlace } from "../saved-state.js";
import { shapeWords } from "../result-inputs.js";
import type { KeptCondition, MapResult, Replacing } from "../results.js";
import { bestFields, DESCRIBE_LIMIT, describeLayer, fieldWords, searchFields } from "../schema-index.js";
import { DISTANCE_UNITS, SPATIAL_RELATIONS } from "../session-tools.js";
import { optionalString, optionalStrings, optionalWhere, quoteList, record, Refusal, requiredString } from "./args.js";
import type { Filters } from "./filters.js";
import type { Selection } from "./selection.js";
import type { Earlier, FoundPlace, Outcome, Place, Referent, SessionContext, Target } from "./context.js";
import { fieldNamed } from "./terms.js";
import { and, conjuncts, sameClause } from "./where.js";

/** Below this score a geocoder's best candidate is a guess, and the reply says so. */
const WEAK_MATCH = 80;

export const RELATION_TEXT: Record<SpatialRelation, string> = {
  intersects: "intersecting",
  inside: "inside",
  contains: "containing",
  touches: "sharing a boundary with",
};

/** Source features a spatial condition may combine into one shape: one service page. */
export const MAX_SPATIAL_SOURCE = 1000;

export function placed(where: string, place: { readonly condition: SpatialCondition } | undefined): Condition {
  return { where, ...(place ? { spatial: place.condition } : {}) };
}

/** A condition as a reply says it. */
export function conditionText(condition: Condition, place: string | undefined): string {
  return condition.spatial ? `${condition.where}, and only features ${place ?? "in a place"}` : condition.where;
}

/** A shape a user drew, as a reply words a place: "the shape a user drew (rectangle about 9.8 km across)". */
export function drawnText(shape: DrawnShape): string {
  return `the shape a user drew (${shapeWords(shape)})`;
}

/**
 * The places a geocoder's candidates are, best first. A candidate of the same name inside the best one's extent is the
 * same place again (another entrance of one station, found live). One of another name is an alternative even inside it:
 * a canyon's extent holds a village.
 */
function distinctPlaces(candidates: readonly PlaceCandidate[]): readonly PlaceCandidate[] {
  const [first, ...rest] = candidates;
  if (!first) return [];
  const box = first.extent;
  return [first, ...rest.filter((candidate) => candidate.name !== first.name || !box || candidate.point.x < box.xmin
    || candidate.point.x > box.xmax || candidate.point.y < box.ymin || candidate.point.y > box.ymax)];
}

export function createNamed(s: SessionContext, selection: Selection, filters: Filters) {
  const { port, results } = s;
  const { selectedOf, selectionText } = selection;
  /** Places found in this conversation: kept in memory only, as an unstored geocode allows. */
  const places: FoundPlace[] = [];
  /** Places of the workspace opened that could not be found again, by id, and why. */
  const lostPlaces = new Map<string, { readonly saved: SavedPlace; readonly reason: string }>();
  /** The last id given: a place kept by a workspace has the id its panels name it by, so new ones follow it. */
  let lastPlace = 0;

  function placeNamed(id: string): FoundPlace {
    const found = places.find((entry) => entry.id === id.trim());
    const lost = found ? undefined : lostPlaces.get(id.trim());
    if (lost) throw new Refusal(lost.reason);
    if (!found) {
      throw new Refusal(`there is no place "${id}". ${places.length ? `Places found so far: ${quoteList(places.map((entry) => entry.id))}` : "Find one with findPlace first."}`);
    }
    return found;
  }

  function placeText(place: FoundPlace): string {
    return `${place.candidate.name} (place ${place.id})`;
  }

  function layerNamed(id: string): LayerInfo {
    const layer = port.layers.find((entry) => entry.id === id);
    if (!layer) {
      throw new Refusal(`there is no layer "${id}". Layers: ${port.layers.map((entry) => `"${entry.id}" (${entry.title})`).join(", ")}`);
    }
    return layer;
  }

  /**
   * The shape a query is restricted by, named by the model as features — of a
   * layer by a where clause, the map's selection, or the view — never by an earlier result, whose definition it copies
   * instead, so the query holds without it; counted
   * before it is used, so an empty or oversized source is refused with what to
   * do instead. `noneSelected`: a selection with nothing in it is a source that
   * matches nothing rather than a refusal, for a query that follows the selection.
   * `drawn`: the shape a user drew, for a query naming it (`inputsOf`).
   */
  async function spatialOf(value: unknown, noneSelected = false, drawn?: DrawnShape): Promise<Place | undefined> {
    if (value === undefined || value === null) return undefined;
    const spec = record(value);
    if (spec["result"] !== undefined || spec["ref"] !== undefined) {
      throw new Refusal("a spatial source names no earlier result: copy its definition as spatial { layer, where } (a row's, with its group's"
        + ' values in where), or, for the features a cut list kept or the user picked, spatial { selection: "<layer>" }');
    }
    const given = ["layer", "selection", "view", "place", "drawn"].filter((key) => spec[key] !== undefined && spec[key] !== null && spec[key] !== false);
    if (given.length !== 1) {
      throw new Refusal('"spatial" needs exactly one source: "layer" (with "where" choosing which of its features),'
        + ' "selection" (a layer id: its features selected on the map), "place" (a place findPlace found, with a distance), or "view": true');
    }
    const relation = (optionalString(spec, "relation") ?? "intersects") as SpatialRelation;
    if (!SPATIAL_RELATIONS.includes(relation)) throw new Refusal(`spatial.relation must be one of ${quoteList(SPATIAL_RELATIONS)}`);
    let distance: SpatialCondition["distance"];
    if (spec["distance"] !== undefined && spec["distance"] !== null) {
      const amount = spec["distance"];
      const units = spec["units"];
      if (typeof amount !== "number" || !(amount > 0)) throw new Refusal("spatial.distance must be a positive number");
      if (typeof units !== "string" || !DISTANCE_UNITS.includes(units as DistanceUnit)) {
        throw new Refusal(`spatial.distance needs "units", one of ${quoteList(DISTANCE_UNITS)}`);
      }
      if (relation !== "intersects") throw new Refusal('spatial.distance means "within that distance of the source"; use it with relation "intersects"');
      distance = { value: amount, units: units as DistanceUnit };
    }

    let source: GeometrySource;
    let what: string;
    let words: string;
    let chosen: Place["selection"];
    if (given[0] === "layer") {
      const sourceLayer = layerNamed(requiredString(spec, "layer"));
      const where = optionalWhere(spec)?.trim() || "1=1";
      let matched: number;
      try {
        matched = await port.count(sourceLayer.id, where);
      } catch (error) {
        throw new Refusal(`spatial.where failed on layer "${sourceLayer.id}": ${error instanceof Error ? error.message : String(error)}`);
      }
      if (matched === 0) {
        throw new Refusal(`no feature of layer "${sourceLayer.id}" matches spatial.where ${where}. Check the values with getFieldValues.`);
      }
      if (matched > MAX_SPATIAL_SOURCE) {
        throw new Refusal(`spatial.where matches ${matched} features of layer "${sourceLayer.id}"; a source can`
          + ` combine at most ${MAX_SPATIAL_SOURCE}. Narrow it.`);
      }
      source = { layerId: sourceLayer.id, where };
      what = `${matched} feature${matched === 1 ? "" : "s"} of "${sourceLayer.title}" where ${where}`;
      const which = whereWords(where, sourceLayer);
      words = `${matched} feature${matched === 1 ? "" : "s"} of “${sourceLayer.title}”${which ? ` where ${which.replace(/^where /, "")}` : ""}`;
    } else if (given[0] === "place") {
      const place = placeNamed(requiredString(spec, "place"));
      // A geocoder gives a point and an extent to show it in, not a boundary:
      // "in <city>" by that extent would quietly count the wrong features.
      if (!distance) {
        throw new Refusal(`${placeText(place)} is a point the geocoder found, not a boundary. For features near it, give a`
          + " distance and units; for features in an area, use a layer whose features are that area: spatial { layer, where }.");
      }
      source = { point: place.candidate.point, place: place.id };
      what = placeText(place);
      words = place.candidate.name;
    } else if (given[0] === "drawn") {
      if (!drawn) throw new Refusal('a shape a panel\'s user draws is an input, for queryFeatures alone: inputs: { <name>: { spatial: { drawn: true } } }, with Draw(name) and Run in the panel');
      source = { drawn };
      what = drawnText(drawn);
      words = what;
    } else if (given[0] === "selection") {
      const sourceLayer = layerNamed(requiredString(spec, "selection"));
      const ids = selectedOf(sourceLayer.id);
      if (ids.length === 0 && !noneSelected) {
        throw new Refusal(`no feature of layer "${sourceLayer.id}" is selected on the map now (${selectionText(selection.current())} is)`);
      }
      source = { layerId: sourceLayer.id, objectIds: ids };
      what = `the ${ids.length} feature${ids.length === 1 ? "" : "s"} of "${sourceLayer.title}" selected on the map`;
      words = `the ${ids.length} selected feature${ids.length === 1 ? "" : "s"} of “${sourceLayer.title}”`;
      chosen = { layerId: sourceLayer.id, objectIds: ids };
    } else {
      source = { extent: port.viewExtent() };
      what = "the map view as it was then";
      words = "the map's view as it was then";
    }
    return {
      condition: { source, relation, ...(distance ? { distance } : {}) },
      text: distance ? `within ${distance.value} ${distance.units} of ${what}` : `${RELATION_TEXT[relation]} ${what}`,
      words: distance ? `within ${distance.value} ${distance.units} of ${words}` : `${RELATION_TEXT[relation]} ${words}`,
      ...(chosen ? { selection: chosen } : {}),
    };
  }

  /** A filter as a reply says it: its where clause, and its place when it has one. */
  function filterText(layerId: string, filter: Condition): string {
    return conditionText(filter, filters.placeOf(layerId));
  }

  /**
   * The layer's filter and the asked-for condition, together. A filter with a
   * place and a query with another would need the two shapes intersected,
   * which nothing does yet, so that is refused rather than half-applied.
   */
  function within(layerId: string, asked: string | undefined, place: Place | undefined): { where: string; place?: Place } {
    const filter = port.filterOf(layerId);
    const where = asked?.trim() || "1=1";
    if (!filter) return { where, ...(place ? { place } : {}) };
    if (filter.spatial && place) {
      throw new Refusal(`the layer's filter already keeps only features ${filters.placeOf(layerId) ?? "in a place"}, and a query inside`
        + " it cannot add a second place. Use ignoreFilter, or clear the filter first.");
    }
    const merged = where === "1=1" ? filter.where : filter.where === "1=1" ? where : `(${filter.where}) AND (${where})`;
    const kept = place ?? (filter.spatial ? { condition: filter.spatial, text: filters.placeOf(layerId) ?? "in the filter's place", words: filters.placeWordsOf(layerId) ?? "in the filter's place" } : undefined);
    return { where: merged, ...(kept ? { place: kept } : {}) };
  }

  /**
   * The conditions of earlier questions a query or filter keeps: what an action's target names, and kept itself, a place
   * found then, and the parts of its where clause an earlier question's where clause already had, copied. A result the
   * app opened is no one's question: named by handle it is still kept, as the app's; copied, its where clause is never
   * the source. A change's query
   * (`replacing`) names only its surface's own data, and what it shares
   * with the query it replaces is the surface's own: kept from that query's
   * question if it was one, never matched to another.
   */
  function keptFrom(earlier: Earlier, args: Record<string, unknown>, asked: string | undefined, handle: string | undefined, replacing?: Replacing): KeptCondition[] {
    const kept: KeptCondition[] = [];
    const named = (handle: string) => {
      const result = results.get(resultOf(handle));
      if (!result) return;
      if (earlier.results.has(result.id) && !(replacing && result.opened)) {
        kept.push({ from: handle, description: result.description, ...(result.opened ? { opened: true as const } : {}) });
      }
      kept.push(...result.kept ?? []);
    };
    if (handle) named(handle);
    const spatial = record(args["spatial"]);
    const place = typeof spatial["place"] === "string" ? places.find((entry) => entry.id === (spatial["place"] as string).trim()) : undefined;
    if (place && earlier.places.has(place.id)) kept.push({ from: place.id, description: place.candidate.name });
    const before = results.list().filter((result) => earlier.results.has(result.id) && !result.opened && !kept.some((entry) => resultOf(entry.from) === result.id)).reverse();
    const own = replacing ? conjuncts(replacing.where ?? "1=1").map(sameClause) : [];
    const replaced = replacing?.result ? results.get(replacing.result) : undefined;
    for (const part of conjuncts(asked ?? "1=1")) {
      if (own.includes(sameClause(part))) {
        if (replaced && earlier.results.has(replaced.id) && !replaced.opened) kept.push({ from: replaced.id, description: replaced.description, where: part });
        continue;
      }
      const source = before.find((result) => conjuncts(result.condition.where).some((clause) => sameClause(clause) === sameClause(part)));
      if (source) kept.push({ from: source.id, description: source.description, where: part });
    }
    return kept.filter((entry, index) => kept.findIndex((other) => other.from === entry.from && other.where === entry.where) === index);
  }

  function keptText(kept: readonly KeptCondition[], what: "query" | "filter"): string[] {
    // Copied from a result its own count cut: its condition, not the rows it kept.
    const cut = (entry: KeptCondition) => {
      const result = entry.where ? results.get(resultOf(entry.from)) : undefined;
      return result?.cut === "query" ? `, its condition, not the ${result.rows.length} ${result.kind === "features" ? "features" : "groups"} it kept` : "";
    };
    return kept.length === 0 ? [] : [`It keeps what earlier questions asked for — ${kept.map((entry) => `${entry.from} (${entry.description}${entry.opened ? ", which the app showed" : ""})${entry.where ? `: ${entry.where}${cut(entry)}` : ""}`).join("; ")}.`
      + ` The user is shown this under the answer. If the question did not ask for it, ${what === "query" ? "query" : "set the filter"} again without it.`];
  }

  /** One name to places, through the portal's geocoder: one request, unstored. */
  async function findPlace(args: Record<string, unknown>): Promise<Outcome> {
    const text = requiredString(args, "text").trim();
    if (!text) throw new Refusal('"text" is the place\'s name or address, as the user said it');
    let candidates: readonly PlaceCandidate[];
    try {
      candidates = await port.geocode!(text);
    } catch (error) {
      throw new Refusal(`the geocoder failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (candidates.length === 0) return { text: `The geocoder found nothing for "${text}". Ask the user for a fuller name or an address.` };
    const distinct = distinctPlaces(candidates);
    const hashes = await Promise.all(distinct.map((candidate) => placeNameHash(candidate.name)));
    const found = distinct.map((candidate, index) => {
      const place: FoundPlace = { id: `p${++lastPlace}`, asked: text, candidate, nameHash: hashes[index]! };
      places.push(place);
      return place;
    });
    const said = (place: FoundPlace) => `${place.id} — ${place.candidate.name} (${place.candidate.kind}, score ${Math.round(place.candidate.score)}`
      + `${place.candidate.acrossKm !== undefined ? `, about ${place.candidate.acrossKm < 10 ? place.candidate.acrossKm.toFixed(1) : Math.round(place.candidate.acrossKm)} km across` : ""})`;
    const [best, ...others] = found as [FoundPlace, ...FoundPlace[]];
    return {
      text: [
        `Place ${said(best)}.` + (best.candidate.score < WEAK_MATCH ? " A weak match: say which place you took, or ask the user." : ""),
        ...(others.length ? [`Other candidates: ${others.map(said).join("; ")}.`] : []),
        "A place is a point, not a boundary; for one many kilometres across, a distance is measured from its centre, so say so"
        + " or choose a smaller candidate. For features near it: queryFeatures or setLayerFilter with spatial"
        + ` { place: "${best.id}", distance, units }. To show it: zoomTo { place: "${best.id}" }.`,
      ].join("\n"),
    };
  }

  /** The places a workspace names, found or not found again, as it keeps them: what was looked up, and which was taken. */
  function placesSaved(ids: readonly string[]): SavedPlace[] {
    return [...new Set(ids)].flatMap((id) => {
      const found = places.find((place) => place.id === id);
      const saved = found ? { id, asked: found.asked, nameHash: found.nameHash } : lostPlaces.get(id)?.saved;
      return saved ? [saved] : [];
    });
  }

  /**
   * Finds a workspace's places again, each under its own id, one request per text looked up: the candidate of the same
   * name, the same place given twice counted once. None of that name, or several, is not guessed at: the place is lost,
   * and whatever names it is refused with why.
   */
  async function findAgain(saved: readonly SavedPlace[]): Promise<void> {
    lastPlace = Math.max(lastPlace, ...saved.map((place) => Number(place.id.slice(1))));
    const wanted = saved.filter((place) => !places.some((each) => each.id === place.id));
    await Promise.all([...new Set(wanted.map((place) => place.asked))].map(async (asked) => {
      let candidates: readonly { readonly candidate: PlaceCandidate; readonly nameHash: string }[] = [];
      let failed: string | undefined;
      try {
        if (!port.geocode) throw new Error("this portal names no geocoder");
        const found = distinctPlaces(await port.geocode(asked));
        candidates = await Promise.all(found.map(async (candidate) => ({ candidate, nameHash: await placeNameHash(candidate.name) })));
      } catch (error) {
        failed = error instanceof Error ? error.message : String(error);
      }
      for (const place of wanted.filter((each) => each.asked === asked)) {
        const same = candidates.filter((each) => each.nameHash === place.nameHash);
        if (same.length === 1) {
          lostPlaces.delete(place.id);
          if (!places.some((each) => each.id === place.id)) places.push({ id: place.id, asked, ...same[0]! });
        } else {
          lostPlaces.set(place.id, { saved: place, reason: `the place “${asked}” could not be found again: `
            + (failed ?? (same.length === 0 ? "the geocoder no longer gives the one that was taken" : "the geocoder gives more than one of the name that was taken")) });
        }
      }
    }));
  }

  /**
   * The features an action on a result is aimed at: what its query matched, unless its own count cut it (`MapResult.cut`)
   * — "the top 5" is five: a feature result is then its rows' ids, a statistics result its rows' conditions, in its one
   * place. Cut only to the rows a result keeps, it is everything it matched.
   */
  function keptBy(layer: LayerInfo, result: MapResult): Condition {
    if (result.cut !== "query") return result.condition;
    if (result.kind === "features") {
      const ids = result.rows.map((row) => row["objectId"]).filter((id): id is number => typeof id === "number");
      return placed(`${layer.objectIdField} IN (${ids.join(", ")})`, undefined);
    }
    const rows = result.rowConditions ?? [];
    if (rows.length === 0) return result.condition;
    const spatial = rows[0]!.condition.spatial;
    const where = rows.length === 1 ? rows[0]!.condition.where : rows.map((row) => `(${row.condition.where})`).join(" OR ");
    return { where, ...(spatial ? { spatial } : {}) };
  }

  /**
   * What an action is aimed at, named the way a click can carry it: a row of a
   * statistics result (`ref`), a whole result (`result`), or — when `written`
   * — a condition on a layer. Undefined when none of them is given.
   */
  async function targetOf(args: Record<string, unknown>, written: boolean): Promise<Target | undefined> {
    const ref = optionalString(args, "ref");
    const resultId = optionalString(args, "result");
    if (ref === undefined && resultId === undefined) {
      if (!written) return undefined;
      const layer = layerNamed(requiredString(args, "layer"));
      const place = await spatialOf(args["spatial"]);
      const where = optionalWhere(args)?.trim();
      if (!where && !place) throw new Refusal('a filter needs "where", "spatial", or both — or "ref" or "result" to filter to what they hold');
      return { layer, condition: placed(where || "1=1", place), ...(place ? { place: place.text, ...(place.words ? { placeWords: place.words } : {}) } : {}) };
    }
    if (ref !== undefined && resultId !== undefined) throw new Refusal('give "ref" or "result", not both');
    const target = handleOf(ref !== undefined ? { ref } : { result: resultId! });
    const layerId = optionalString(args, "layer");
    if (layerId !== undefined && layerId !== target.layer.id) {
      throw new Refusal(`${target.from} is on layer "${target.layer.id}", not "${layerId}"`);
    }
    return target;
  }

  /** The features a statistics row's ref or a result's id stands for. `id` is what the target reports as its referent. */
  function handleOf(named: { readonly ref: string } | { readonly result: string }): Target {
    const ref = "ref" in named ? named.ref : undefined;
    const resultId = "result" in named ? named.result : undefined;
    const listed = (kind?: MapResult["kind"]) => {
      const ids = results.list().filter((entry) => !kind || entry.kind === kind).map((entry) => entry.id);
      return ids.length ? quoteList(ids) : "none";
    };
    if (ref !== undefined) {
      const handle = parseHandle(ref);
      const result = handle?.row !== undefined ? results.get(handle.id) : undefined;
      const row = result?.rowConditions?.[handle!.row! - 1];
      if (!result || !row) {
        throw new Refusal(`"${ref}" is not a row of a statistics result. A row's ref is in its "ref" column (a feature row is`
          + ` named by layer and objectId instead); statistics results so far: ${listed("statistics")}`);
      }
      return {
        id: ref!.trim(), layer: layerNamed(result.layerId), ...row, ...(result.counted?.place ? { placeWords: result.counted.place } : {}),
        from: `row ${handle!.row} of result ${result.id} (${result.description})`,
        words: row.label ? `${result.description}: ${row.label}` : result.description,
      };
    }
    const result = results.get(resultId!.trim());
    if (!result) throw new Refusal(`"${resultId}" is not a result. Results so far: ${listed()}`);
    const layer = layerNamed(result.layerId);
    return {
      id: result.id, layer, condition: keptBy(layer, result), ...(result.spatial ? { place: result.spatial } : {}),
      ...(result.counted?.place ? { placeWords: result.counted.place } : {}), from: `result ${result.id} (${result.description})`,
      words: result.description,
    };
  }

  /** The referent an action by ref or result leaves; one by a written condition or by object ids leaves none. */
  function referentOf(target: Target, byFilter = false): Referent | undefined {
    const { id } = target;
    return id ? { id, text: target.from ?? id, layerId: target.layer.id, ...(byFilter ? { byFilter } : {}) } : undefined;
  }

  /** What a reply adds when what it drew is on a layer that is hidden: the map shows none of it. */
  function hiddenNote(layer: LayerInfo): string[] {
    return port.isVisible(layer.id) ? [] : [`"${layer.title}" is hidden on the map, so none of it is drawn until it is shown.`];
  }

  /**
   * A layer's fields: those named, then those a search finds, best first and
   * as many as one reply holds; or all, when they fit. A search that finds
   * nothing says the words the layer's fields are named by.
   */
  async function describe(args: Record<string, unknown>, described: Set<string>): Promise<Outcome> {
    const layer = layerNamed(requiredString(args, "layer"));
    const names = optionalStrings(args, "fields");
    const search = optionalString(args, "search")?.trim();
    const named = [...new Set((names ?? []).map((name) => fieldNamed(layer, name)))];
    if (names === undefined && !search) {
      const text = describeLayer(layer);
      if (text.length > DESCRIBE_LIMIT) {
        throw new Refusal(`layer "${layer.id}" has ${layer.fields.length} fields, too many to describe at once; call again with "search":`
          + ` words of what the fields this answer needs mean, or "fields": their names. Words its fields are named by: ${fieldWords(layer).join(", ")}`);
      }
      described.add(layer.id);
      return { text: `Layer "${layer.id}", which this turn may now query and filter:\n${text}` };
    }
    if (describeLayer(layer, named).length > DESCRIBE_LIMIT) {
      throw new Refusal(`these ${named.length} fields are too many to describe at once; name fewer, the ones this answer needs`);
    }
    const found = search ? searchFields(layer, search).filter((field) => !named.includes(field)) : [];
    if (named.length === 0 && found.length === 0) {
      throw new Refusal(`no field of layer "${layer.id}" is named by any of the words "${search}". Search again with other words —`
        + ` the fields are named in words like: ${fieldWords(layer).join(", ")}`);
    }
    const fields = [...named];
    for (const field of found) {
      if (describeLayer(layer, [...fields, field]).length > DESCRIBE_LIMIT) break;
      fields.push(field);
    }
    const more = named.length + found.length - fields.length;
    // More than one field found best is more than one field for what was asked: said, each named.
    const tied = search ? bestFields(layer, search) : [];
    described.add(layer.id);
    return {
      text: `Layer "${layer.id}", ${fields.length} of its ${layer.fields.length} fields${search ? ` (${named.length > 0 ? "those named, then " : ""}those "${search}" finds, best first)` : ""},`
        + ` which this turn may now query and filter:\n${describeLayer(layer, fields)}`
        + (more > 0 ? `\n${more} more fields match less well; search with more exact words if none of these is the one.` : "")
        + (tied.length > 1 ? `\n${tied.length} fields are found equally well by "${search}": ${quoteList(tied.map((field) => field.name))}; each may count different features.` : ""),
    };
  }

  const found: readonly FoundPlace[] = places;
  return {
    /** The places found so far, in order. */
    places: found,
    placeNamed, placeText, layerNamed, spatialOf, filterText, within, keptFrom, keptText, findPlace, targetOf, handleOf,
    referentOf, hiddenNote, describe, placesSaved, findAgain,
    /** Why a place of the workspace opened is not found again; undefined while it is. */
    lostPlace: (id: string): string | undefined => lostPlaces.get(id)?.reason,
  };
}

export type Named = ReturnType<typeof createNamed>;
