/**
 * A client-side capability provider: a small stateful map.
 *
 * Nothing here is a service. The places, the camera and the user's selection
 * live in this module, in the browser, and the capabilities in
 * `place-capabilities.json` are how the rest of the app reaches them. That is
 * the point of the slice: a provider is defined by implementing the work and
 * owning the revalidation, not by being remote.
 *
 * Three things this exists to settle, each of which the food provider could
 * not show:
 *
 *   1. **A capability whose product is a side effect.** `focusPlace` moves the
 *      camera. The surface cannot show a camera, so what it gets is the
 *      declared summary at `/result/view`. The alternative — a capability that
 *      writes nothing — would leave a generated surface unable to report its
 *      own effect, and the agent unable to tell whether anything happened.
 *   2. **Preconditions.** `focusPlace` needs places to have been found and
 *      `describeSelection` needs the user to have selected one. Neither is
 *      knowable from the declaration alone, so the provider answers
 *      `available` and the shared gate refuses with `precondition_failed`.
 *      A scope naming a conditional capability is still a valid scope.
 *   3. **Who owns a selection the user makes outside the generated surface.**
 *      The map does. A pin click is not an A2UI action — the map is not a
 *      surface — so it arrives here through `selectPlace`, which changes state
 *      and writes nothing. The data model only ever holds what a capability
 *      projected into it, which is why `describeSelection` exists.
 *
 * And the asymmetry worth stating: `focusPlace` is a capability, so the agent
 * may move the camera. Nothing in the registry moves the selection, so the
 * agent cannot choose for the user. A read-only projection of the user's
 * choice is exactly as much as it gets.
 */

import type { MethodSpec } from "../capability/contract.js";
import {
  createHost,
  dataModelWrite as write,
  type Host,
  type Implementation,
  type InvokeResult,
} from "../capability/host.js";
import { PLACE_CAPABILITIES, PLACE_SCOPE } from "../scope/place-scope.js";

export interface Place {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly walkMinutes: number;
  /** Position on a 0–100 grid. The view draws it; no capability exposes it. */
  readonly x: number;
  readonly y: number;
}

export interface RouteStop {
  readonly placeId: string;
  readonly name: string;
  readonly walkMinutes: number;
}

export interface Route {
  readonly id: string;
  readonly title: string;
  readonly stops: readonly RouteStop[];
  readonly totalMinutes: number;
}

const PLACES: readonly Place[] = [
  { id: "p-beilu-coffee", name: "Beilu Coffee", category: "cafe", walkMinutes: 4, x: 22, y: 31 },
  { id: "p-slow-roast", name: "Slow Roast", category: "cafe", walkMinutes: 11, x: 61, y: 24 },
  { id: "p-canal-cafe", name: "Canal Cafe", category: "cafe", walkMinutes: 17, x: 73, y: 62 },
  { id: "p-willow-park", name: "Willow Park", category: "park", walkMinutes: 7, x: 35, y: 58 },
  { id: "p-north-green", name: "North Green", category: "park", walkMinutes: 13, x: 48, y: 15 },
  { id: "p-stone-museum", name: "Stone Museum", category: "museum", walkMinutes: 9, x: 56, y: 44 },
  { id: "p-print-works", name: "Print Works", category: "museum", walkMinutes: 21, x: 18, y: 77 },
];

/** What the map is showing, for the view that draws it. */
export interface MapState {
  readonly shown: readonly Place[];
  readonly focusedId?: string;
  readonly selectedId?: string;
  readonly routes: readonly Route[];
}

export interface PlaceMapHost extends Host {
  /**
   * The user clicked a pin.
   *
   * Not a capability, and deliberately not reachable by the agent: this is the
   * user choosing. It changes the map's state and writes nothing into the data
   * model — a projection only appears when `describeSelection` runs.
   */
  selectPlace(placeId: string): boolean;
  clearSelection(): void;
  state(): MapState;
  /** Routes the provider actually wrote, in creation order. */
  listRoutes(): readonly Route[];
}

/** Grid distance, turned into the only unit any capability exposes. */
function walkBetween(from: Place, to: Place): number {
  const metres = Math.hypot(from.x - to.x, from.y - to.y);
  return Math.max(1, Math.round(metres / 3));
}

function label(place: Place): string {
  return `${place.name}, ${place.category}`;
}

export function createPlaceMapHost(methods: readonly MethodSpec[] = PLACE_SCOPE.methods): PlaceMapHost {
  const specs = new Map(methods.map((spec) => [spec.name, spec]));
  const pathOf = (method: string, which: "output" | "seed" = "output") => {
    const shape = which === "output" ? specs.get(method)?.output : specs.get(method)?.seed;
    if (!shape) throw new Error(`method ${method} declares no ${which}`);
    return shape.path;
  };

  let shown: readonly Place[] | undefined;
  let focusedId: string | undefined;
  let selectedId: string | undefined;
  let zoom = 12;
  const routes: Route[] = [];

  function findPlaces(surfaceId: string, category: string): InvokeResult {
    const matches = PLACES.filter((place) => place.category === category.trim().toLowerCase());
    if (matches.length === 0) {
      return { ok: false, code: "not_found", message: `no places of category "${category}"` };
    }
    // The pins and the data come from the same assignment, so the surface
    // cannot be showing a set the map is not.
    shown = matches;
    focusedId = undefined;
    // A selection outside the new result set is no longer a selection. Keeping
    // it would let `describeSelection` answer about a pin that is not drawn.
    if (selectedId && !matches.some((place) => place.id === selectedId)) selectedId = undefined;
    zoom = 12;

    return {
      ok: true,
      replayed: false,
      messages: [
        write(surfaceId, pathOf("findPlaces"), matches.map(({ id, name, category: kind, walkMinutes }) =>
          ({ id, name, category: kind, walkMinutes }))),
        // Seeded by the provider, edited by the user: the ticked state has to
        // sit in the same array as the name a template renders beside it.
        write(surfaceId, pathOf("findPlaces", "seed"), {
          title: "",
          stops: matches.map((place) => ({
            placeId: place.id,
            name: place.name,
            walkMinutes: place.walkMinutes,
            include: false,
          })),
        }),
      ],
      // The screen gets every pin; the model gets a count and three names.
      agentSummary: { count: matches.length, category, sample: matches.slice(0, 3).map((place) => place.name) },
    };
  }

  function focusPlace(surfaceId: string, placeId: string): InvokeResult {
    const place = (shown ?? []).find((entry) => entry.id === placeId);
    if (!place) return { ok: false, code: "not_found", message: `no pin ${placeId} on the map` };
    focusedId = place.id;
    zoom = 16;
    return {
      ok: true,
      replayed: false,
      // What happened is on the map. This is the declared summary of it.
      messages: [write(surfaceId, pathOf("focusPlace"), {
        focusedPlaceId: place.id,
        focusedPlaceName: place.name,
        zoom,
        centerLabel: label(place),
      })],
      agentSummary: { focused: place.name, zoom },
    };
  }

  function describeSelection(surfaceId: string): InvokeResult {
    const place = PLACES.find((entry) => entry.id === selectedId);
    // The gate has already refused this when nothing is selected; this is the
    // provider not trusting its own precondition check either.
    if (!place) return { ok: false, code: "precondition_failed", message: "nothing is selected on the map" };
    // Nearest *among the pins*, not among everything the provider knows. The
    // browser run found why: neighbours drawn from the whole set put ids into
    // `/result/selection` that no pin matched, and the Centre button beside
    // them called focusPlace with one — a surface offering an action that
    // could only be refused. Every id a projection carries is a pin.
    const neighbours = (shown ?? [])
      .filter((entry) => entry.id !== place.id)
      .map((entry) => ({ placeId: entry.id, name: entry.name, walkMinutes: walkBetween(place, entry) }))
      .sort((a, b) => a.walkMinutes - b.walkMinutes)
      .slice(0, 3);
    return {
      ok: true,
      replayed: false,
      messages: [write(surfaceId, pathOf("describeSelection"), {
        placeId: place.id,
        name: place.name,
        category: place.category,
        walkMinutes: place.walkMinutes,
        neighbours,
      })],
      agentSummary: { name: place.name, category: place.category, neighbourCount: neighbours.length },
    };
  }

  function saveRoute(surfaceId: string, args: Record<string, unknown>): InvokeResult {
    const submitted = args["stops"] as readonly Record<string, unknown>[];
    // Only `placeId` and `include` are read back. The names and minutes in the
    // submission are display copies; the route is recomputed from the map's own
    // records, so a stale or tampered surface cannot change what is saved.
    const wanted = submitted.filter((stop) => stop["include"] === true);
    const stops: RouteStop[] = [];
    for (const stop of wanted) {
      const place = (shown ?? []).find((entry) => entry.id === stop["placeId"]);
      if (!place) {
        return { ok: false, code: "not_found", message: `no pin ${String(stop["placeId"])} on the map` };
      }
      stops.push({ placeId: place.id, name: place.name, walkMinutes: place.walkMinutes });
    }
    if (stops.length === 0) return { ok: false, code: "invalid_args", message: "no stop is ticked" };

    const submittedTitle = typeof args["title"] === "string" ? args["title"].trim() : "";
    const route: Route = {
      id: `rt-${routes.length + 1}`,
      title: submittedTitle === "" ? `Walk ${routes.length + 1}` : submittedTitle,
      stops,
      totalMinutes: stops.reduce((sum, stop) => sum + stop.walkMinutes, 0),
    };
    routes.push(route);
    return {
      ok: true,
      replayed: false,
      messages: [write(surfaceId, pathOf("saveRoute"), route)],
      agentSummary: { routeId: route.id, title: route.title, stopCount: stops.length, totalMinutes: route.totalMinutes },
    };
  }

  const implementations: Readonly<Record<string, Implementation>> = {
    findPlaces: (surfaceId, args) => findPlaces(surfaceId, args["category"] as string),
    focusPlace: (surfaceId, args) => focusPlace(surfaceId, args["placeId"] as string),
    describeSelection: (surfaceId) => describeSelection(surfaceId),
    saveRoute,
  };

  const host = createHost({
    methods,
    registry: PLACE_CAPABILITIES,
    implementations,
    // The declared preconditions, answered from state the declaration cannot
    // see. An unknown requirement is unmet: a capability asking for something
    // this provider does not understand must not run.
    available: (requirement) => (requirement === "places"
      ? shown !== undefined
      : requirement === "selection" ? selectedId !== undefined : false),
  });

  return {
    methods,
    invoke: host.invoke,
    selectPlace(placeId) {
      const place = (shown ?? []).find((entry) => entry.id === placeId);
      if (!place) return false;
      selectedId = place.id;
      return true;
    },
    clearSelection() {
      selectedId = undefined;
    },
    state: () => ({
      shown: shown ?? [],
      ...(focusedId ? { focusedId } : {}),
      ...(selectedId ? { selectedId } : {}),
      routes: [...routes],
    }),
    listRoutes: () => [...routes],
  };
}
