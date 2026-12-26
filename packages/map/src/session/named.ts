/**
 * What a model's call names, found or refused naming what there is: a layer, a place found, a result or a row by its
 * handle, a spatial source; and the scope a query is asked in, the layer's filter or a base, and what it keeps of
 * earlier questions.
 */

import { whereWords } from "../conditions.js";
import type { Condition, DistanceUnit, DrawnShape, GeometrySource, LayerInfo, PlaceCandidate, SpatialCondition, SpatialRelation } from "../port.js";
import { parseHandle, resultOf } from "../handles.js";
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

const RELATION_TEXT: Record<SpatialRelation, string> = {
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

export function createNamed(s: SessionContext, selection: Selection, filters: Filters) {
  const { port, results } = s;
  const { selectedOf, selectionText } = selection;
  /** Places found in this conversation: kept in memory only, as an unstored geocode allows. */
  const places: FoundPlace[] = [];

  function placeNamed(id: string): FoundPlace {
    const found = places.find((entry) => entry.id === id.trim());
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
   * layer, of an earlier result, the map's selection, or the view — and counted
   * before it is used, so an empty or oversized source is refused with what to
   * do instead. `noneSelected`: a selection with nothing in it is a source that
   * matches nothing rather than a refusal, for a query that follows the selection.
   * `drawn`: the shape a user drew, for a query naming it (`inputsOf`).
   */
  async function spatialOf(value: unknown, noneSelected = false, drawn?: DrawnShape): Promise<Place | undefined> {
    if (value === undefined || value === null) return undefined;
    const spec = record(value);
    const given = ["layer", "result", "ref", "selection", "view", "place", "drawn"].filter((key) => spec[key] !== undefined && spec[key] !== null && spec[key] !== false);
    if (given.length !== 1) {
      throw new Refusal('"spatial" needs exactly one source: "layer" (with "where" choosing which of its features),'
        + ' "result" (the id of an earlier feature result), "ref" (a statistics row: the features it counted),'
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
    if (given[0] === "layer" || given[0] === "ref") {
      // A row stands for the features it counted: a condition on its layer, as a layer and where would be.
      const row = given[0] === "ref" ? handleOf({ ref: requiredString(spec, "ref") }, "spatial.ref") : undefined;
      if (row?.condition.spatial) {
        throw new Refusal(`${row.from} counted only features ${row.place ?? "in a place"}, so its shape is not one condition;`
          + ` use spatial { layer: "${row.layer.id}", where } with that row's condition instead`);
      }
      const sourceLayer = row?.layer ?? layerNamed(requiredString(spec, "layer"));
      const where = row?.condition.where ?? (optionalWhere(spec)?.trim() || "1=1");
      let matched: number;
      try {
        matched = await port.count(sourceLayer.id, where);
      } catch (error) {
        throw new Refusal(`spatial.where failed on layer "${sourceLayer.id}": ${error instanceof Error ? error.message : String(error)}`);
      }
      if (matched === 0) {
        throw new Refusal(`no feature of layer "${sourceLayer.id}" matches ${row ? `${row.from} now` : `spatial.where ${where}. Check the values with getFieldValues.`}`);
      }
      if (matched > MAX_SPATIAL_SOURCE) {
        throw new Refusal(`${row ? `${row.from} counted` : "spatial.where matches"} ${matched} features of layer "${sourceLayer.id}"; a source can`
          + ` combine at most ${MAX_SPATIAL_SOURCE}. Narrow it.`);
      }
      source = { layerId: sourceLayer.id, where };
      what = `${matched} feature${matched === 1 ? "" : "s"} of "${sourceLayer.title}" ${row ? `that ${row.from} counted` : `where ${where}`}`;
      const which = whereWords(where, sourceLayer);
      words = `${matched} feature${matched === 1 ? "" : "s"} of “${sourceLayer.title}”${which ? ` where ${which.replace(/^where /, "")}` : ""}`;
    } else if (given[0] === "result") {
      const id = requiredString(spec, "result");
      const result = results.get(id);
      const featureResults = results.list().filter((entry) => entry.kind === "features").map((entry) => entry.id);
      if (!result || result.kind !== "features") {
        throw new Refusal(`"${id}" is not a feature result. Feature results so far: ${featureResults.length ? quoteList(featureResults) : "none"}`);
      }
      const ids = result.rows.map((row) => row["objectId"]).filter((objectId): objectId is number => typeof objectId === "number");
      if (ids.length === 0) {
        // Asked on a selection that held nothing, it has no shape now and would have one once something is selected.
        throw new Refusal(`result ${id} has no features to take a shape from${result.selection?.objectIds.length === 0
          ? `: it was asked on the selection, and nothing was selected. For what is near what the user selects, give spatial { selection: "${result.selection.layerId}" }, which follows the selection`
          : ""}`);
      }
      source = { layerId: result.layerId, objectIds: ids };
      what = `the ${ids.length} feature${ids.length === 1 ? "" : "s"} of result ${id} (${result.description})`;
      words = `the ${ids.length} feature${ids.length === 1 ? "" : "s"} of “${layerNamed(result.layerId).title}” an earlier answer found`;
    } else if (given[0] === "place") {
      const place = placeNamed(requiredString(spec, "place"));
      // A geocoder gives a point and an extent to show it in, not a boundary:
      // "in <city>" by that extent would quietly count the wrong features.
      if (!distance) {
        throw new Refusal(`${placeText(place)} is a point the geocoder found, not a boundary. For features near it, give a`
          + " distance and units; for features in an area, use a layer whose features are that area: spatial { layer, where }.");
      }
      source = { point: place.candidate.point };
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
   * The features of an earlier result or row, and the asked-for condition,
   * together. The base already holds whatever filter the layer had when it
   * was made, so the layer's filter now does not apply. A base with a place
   * and a query with another would need two shapes intersected, which is
   * refused as it is for a filter.
   */
  function onBase(base: Target, asked: string | undefined, place: Place | undefined): { where: string; place?: Place } {
    const where = and(base.condition.where, asked?.trim() || "1=1");
    if (base.condition.spatial && place) {
      throw new Refusal(`${base.from} already keeps only features ${base.place ?? "in a place"}, and a query within it cannot add`
        + " a second place. Drop base, or drop spatial.");
    }
    const kept = place ?? (base.condition.spatial ? { condition: base.condition.spatial, text: base.place ?? `in the place of ${base.from}` } : undefined);
    return { where, ...(kept ? { place: kept } : {}) };
  }

  /**
   * The conditions of earlier questions a query keeps: what its base and
   * spatial source name, and kept themselves, and the parts of its where
   * clause an earlier question's where clause already had. A result the app
   * opened is no one's question: named by handle it is still kept, as the
   * app's; retyped, its where clause is never the source. A change's query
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
    if (typeof spatial["result"] === "string") named(spatial["result"].trim());
    if (typeof spatial["ref"] === "string") named(spatial["ref"].trim());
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
    return kept.length === 0 ? [] : [`It keeps what earlier questions asked for — ${kept.map((entry) => `${entry.from} (${entry.description}${entry.opened ? ", which the app showed" : ""})${entry.where ? `: ${entry.where}` : ""}`).join("; ")}.`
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
    // A candidate of the same name inside the best one's extent is the same
    // place again (another entrance of one station, found live). One of another
    // name is an alternative even inside it: a canyon's extent holds a village.
    const [first, ...rest] = candidates as [PlaceCandidate, ...PlaceCandidate[]];
    const box = first.extent;
    const distinct = [first, ...rest.filter((candidate) => candidate.name !== first.name || !box || candidate.point.x < box.xmin
      || candidate.point.x > box.xmax || candidate.point.y < box.ymin || candidate.point.y > box.ymax)];
    const found = distinct.map((candidate) => {
      const place: FoundPlace = { id: `p${places.length + 1}`, asked: text, candidate };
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

  /**
   * The features a result stands for: the rows it kept, not everything its
   * query matched — "the top 5" is five. A feature result is its rows' ids
   * unless it kept them all; a statistics result is its rows' conditions,
   * in its one place.
   */
  function keptBy(layer: LayerInfo, result: MapResult): Condition {
    if (result.kind === "features") {
      if (result.rows.length >= result.total) return result.condition;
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
    const target = handleOf(ref !== undefined ? { ref } : { result: resultId! }, ref !== undefined ? "ref" : "result");
    const layerId = optionalString(args, "layer");
    if (layerId !== undefined && layerId !== target.layer.id) {
      throw new Refusal(`${target.from} is on layer "${target.layer.id}", not "${layerId}"`);
    }
    return target;
  }

  /** The features a statistics row's ref or a result's id stands for. `id` is what the target reports as its referent. */
  function handleOf(named: { readonly ref: string } | { readonly result: string }, key: string): Target {
    const said = key === "base" || key === "spatial.ref" ? `${key} ` : "";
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
        throw new Refusal(`${said}"${ref}" is not a row of a statistics result. A row's ref is in its "ref" column (a feature row is`
          + ` named by layer and objectId instead); statistics results so far: ${listed("statistics")}`);
      }
      return {
        id: ref!.trim(), layer: layerNamed(result.layerId), ...row, ...(result.counted?.place ? { placeWords: result.counted.place } : {}),
        from: `row ${handle!.row} of result ${result.id} (${result.description})`,
        words: row.label ? `${result.description}: ${row.label}` : result.description,
      };
    }
    const result = results.get(resultId!.trim());
    if (!result) throw new Refusal(`${said}"${resultId}" is not a result. Results so far: ${listed()}`);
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
    placeNamed, placeText, layerNamed, spatialOf, filterText, within, onBase, keptFrom, keptText, findPlace, targetOf, handleOf,
    referentOf, hiddenNote, describe,
  };
}

export type Named = ReturnType<typeof createNamed>;
