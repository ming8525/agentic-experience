/** What every module of one session is given (`createMapSession` makes it), and the shapes they pass each other. */

import type { Condition, LayerInfo, MapPort, PlaceCandidate, SpatialCondition } from "../port.js";
import type { KeptCondition, MapResult, ResultStore } from "../results.js";
import type { MapSessionOptions } from "../session.js";

/** A spatial condition, and how a reply says it. */
export interface Place {
  readonly condition: SpatialCondition;
  readonly text: string;
  /** The place in the Host's words for a person, with no handle, where clause or model's words (`MapResult.counted`). */
  readonly words?: string;
  /** Its source was the map's selection of a layer: what it held then. */
  readonly selection?: NonNullable<MapResult["selection"]>;
}

/** Features an action is aimed at, named by a result or a row of one rather than by retyped values. */
export interface Target {
  readonly layer: LayerInfo;
  readonly condition: Condition;
  readonly place?: string;
  /** Its place in the Host's words (`Place.words`). */
  readonly placeWords?: string;
  /** Which result or row it came from, for the reply. */
  readonly from?: string;
  /** That result's id or row's ref. */
  readonly id?: string;
  /** What it is, in words: the result's description, and the row's values. */
  readonly words?: string;
}

/** A place the geocoder found, under an id a spatial source or zoomTo names. */
export interface FoundPlace {
  readonly id: string;
  /** What was asked for. */
  readonly asked: string;
  readonly candidate: PlaceCandidate;
  /** The candidate's name as a workspace keeps it (`placeNameHash`). */
  readonly nameHash: string;
}

/**
 * What "these" refers to next: the result or row the last query produced or
 * the last action by ref or result aimed at, or what the last answer drew
 * (`MapSession.drew`).
 */
export interface Referent {
  /** A result id or a row's ref. */
  readonly id: string;
  readonly text: string;
  readonly layerId: string;
  /** Set by a filter on this layer, so clearing that filter clears it too. */
  readonly byFilter?: boolean;
}

/**
 * What an operation did, said explicitly rather than written into the
 * session's state from inside it: the text its caller reads, and the referent it
 * leaves — `null` clears it, absent leaves it as it was.
 */
export interface Outcome {
  readonly text: string;
  readonly referent?: Referent | null;
  /** A filter's conditions of earlier questions; a query's are on its result. */
  readonly kept?: readonly KeptCondition[];
}

/** What a turn found already there: results and places of earlier questions. */
export interface Earlier {
  readonly results: ReadonlySet<string>;
  readonly places: ReadonlySet<string>;
}

/** What each module of one session is given: none of it changes. Each piece of the session's state is its one module's. */
export interface SessionContext {
  /** The map as the session moves it (`stoppablePort`). */
  readonly port: MapPort;
  readonly results: ResultStore;
  readonly options: MapSessionOptions;
}
