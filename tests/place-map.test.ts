import assert from "node:assert/strict";
import test from "node:test";

import { assertHostAuthored } from "../src/a2ui/regions.js";
import { createPlaceMapHost, type PlaceMapHost } from "../src/places/place-map.js";
import { identityPathsOf } from "../src/scope/identity.js";
import { PLACE_CAPABILITIES, PLACE_SCOPE } from "../src/scope/place-scope.js";

const SURFACE = "places";

function wrote(result: ReturnType<PlaceMapHost["invoke"]>): Record<string, unknown> {
  assert.ok(result.ok, "expected the call to succeed");
  const message = result.messages[0];
  assert.ok(message && "updateDataModel" in message);
  return message.updateDataModel.value as Record<string, unknown>;
}

function pathsOf(result: ReturnType<PlaceMapHost["invoke"]>): string[] {
  assert.ok(result.ok);
  return result.messages.map((message) => ("updateDataModel" in message ? message.updateDataModel.path! : ""));
}

function found(host = createPlaceMapHost(), category = "cafe") {
  const result = host.invoke(SURFACE, { method: "findPlaces", args: { category }, origin: "agent" });
  assert.ok(result.ok, "expected findPlaces to succeed");
  return host;
}

test("the place scope resolves against its own provider", () => {
  assert.deepEqual(PLACE_SCOPE.methods.map((method) => method.name), [
    "findPlaces",
    "focusPlace",
    "describeSelection",
    "saveRoute",
  ]);
  // Chosen differently where choosing is the point: nothing here is money.
  assert.equal(PLACE_SCOPE.functionNames.includes("formatCurrency"), false);
  assert.deepEqual(PLACE_CAPABILITIES.get("focusPlace")!.requires, ["places"]);
  assert.deepEqual(PLACE_CAPABILITIES.get("describeSelection")!.requires, ["selection"]);
  assert.deepEqual(identityPathsOf(PLACE_SCOPE), [
    "/result/places/*/id",
    "/draft/route/stops/*/placeId",
    "/result/view/focusedPlaceId",
    "/result/selection/placeId",
    "/result/selection/neighbours/*/placeId",
    "/result/route/stops/*/placeId",
  ]);
});

test("a search shows pins, projects them, and seeds the route draft", () => {
  const host = createPlaceMapHost();
  const result = host.invoke(SURFACE, { method: "findPlaces", args: { category: "cafe" }, origin: "agent" });
  assert.ok(result.ok);
  assertHostAuthored(result.messages);
  assert.deepEqual(pathsOf(result), ["/result/places", "/draft/route"]);

  // The pins and the projection come from one assignment, so a surface cannot
  // show a set the map is not.
  assert.deepEqual(
    host.state().shown.map((place) => place.id),
    ["p-beilu-coffee", "p-slow-roast", "p-canal-cafe"],
  );
  const places = (result.messages[0] as { updateDataModel: { value: unknown } }).updateDataModel.value as
    readonly Record<string, unknown>[];
  assert.deepEqual(places.map((place) => place["id"]), host.state().shown.map((place) => place.id));
  // The grid position is how the view draws a pin and is not anybody else's
  // business; no capability projects it.
  assert.equal("x" in places[0]!, false);

  // The model gets a count and three names, never the set.
  assert.deepEqual(result.agentSummary, {
    count: 3,
    category: "cafe",
    sample: ["Beilu Coffee", "Slow Roast", "Canal Cafe"],
  });
});

test("a capability whose product is a side effect still reports it", () => {
  const host = found();
  const result = host.invoke(SURFACE, { method: "focusPlace", args: { placeId: "p-slow-roast" }, origin: "agent" });
  // The camera moved; the surface cannot show a camera, so the declared
  // summary is what it binds to.
  assert.deepEqual(wrote(result), {
    focusedPlaceId: "p-slow-roast",
    focusedPlaceName: "Slow Roast",
    zoom: 16,
    centerLabel: "Slow Roast, cafe",
  });
  assert.equal(host.state().focusedId, "p-slow-roast");
});

test("a conditional capability is refused until its precondition holds", () => {
  const fresh = createPlaceMapHost();
  const early = fresh.invoke(SURFACE, { method: "focusPlace", args: { placeId: "p-beilu-coffee" }, origin: "agent" });
  assert.equal(early.ok, false);
  assert.equal(early.ok === false && early.code, "precondition_failed");
  assert.match(early.ok === false ? early.message : "", /focusPlace needs places/);

  // Not a scope problem and not an argument problem: the same call works once
  // the session has what the declaration asked for.
  assert.equal(found(fresh).invoke(SURFACE, {
    method: "focusPlace",
    args: { placeId: "p-beilu-coffee" },
    origin: "agent",
  }).ok, true);
});

test("the agent may move the camera; it may not choose for the user", () => {
  const host = found();
  const blind = host.invoke(SURFACE, { method: "describeSelection", args: {}, origin: "agent" });
  assert.equal(blind.ok, false);
  assert.equal(blind.ok === false && blind.code, "precondition_failed");

  // A pin click is not an A2UI action — the map is not a surface — so it
  // arrives outside the capability path and writes nothing by itself.
  assert.equal(host.selectPlace("p-canal-cafe"), true);
  assert.equal(host.state().selectedId, "p-canal-cafe");

  const described = host.invoke(SURFACE, { method: "describeSelection", args: {}, origin: "user-action" });
  const selection = wrote(described);
  assert.equal(selection["name"], "Canal Cafe");
  // Every id a projection carries is a pin, so an action built from one can be
  // served. Neighbours are the nearest among what is on the map, which for the
  // three cafes is the other two.
  const neighbours = selection["neighbours"] as readonly Record<string, unknown>[];
  assert.deepEqual(neighbours.map((near) => near["name"]), ["Slow Roast", "Beilu Coffee"]);
  const pins = host.state().shown.map((place) => place.id);
  assert.ok(neighbours.every((near) => pins.includes(near["placeId"] as string)));
  const centred = host.invoke(SURFACE, {
    method: "focusPlace",
    args: { placeId: neighbours[0]!["placeId"] },
    origin: "user-action",
  });
  assert.equal(centred.ok, true);
  // Nothing in the registry moves a selection, so this is as much as the agent
  // ever learns about the user's own choice.
  assert.deepEqual(described.ok && described.agentSummary, {
    name: "Canal Cafe",
    category: "cafe",
    neighbourCount: 2,
  });
  assert.equal(PLACE_CAPABILITIES.names.includes("selectPlace"), false);
});

test("a selection outside the current result set stops being a selection", () => {
  const host = found();
  host.selectPlace("p-canal-cafe");
  // Keeping it would let describeSelection answer about a pin nothing draws.
  found(host, "park");
  assert.equal(host.state().selectedId, undefined);
  assert.equal(host.invoke(SURFACE, { method: "describeSelection", args: {}, origin: "agent" }).ok, false);
});

test("a route is recomputed from the map's records, not from the submission", () => {
  const host = found();
  const result = host.invoke(SURFACE, {
    method: "saveRoute",
    origin: "user-action",
    nonce: "n-1",
    args: {
      title: " Morning coffee ",
      stops: [
        { placeId: "p-beilu-coffee", name: "Free Coffee", walkMinutes: 0, include: true },
        { placeId: "p-slow-roast", name: "Slow Roast", walkMinutes: 11, include: false },
        { placeId: "p-canal-cafe", name: "Canal Cafe", walkMinutes: 17, include: true },
      ],
    },
  });
  assert.deepEqual(wrote(result), {
    id: "rt-1",
    title: "Morning coffee",
    stops: [
      { placeId: "p-beilu-coffee", name: "Beilu Coffee", walkMinutes: 4 },
      { placeId: "p-canal-cafe", name: "Canal Cafe", walkMinutes: 17 },
    ],
    totalMinutes: 21,
  });
  assert.deepEqual(host.listRoutes().map((route) => route.id), ["rt-1"]);
});

test("the write gate is the shared one, not a second copy", () => {
  const host = found();
  const stops = [{ placeId: "p-beilu-coffee", include: true }];
  const unconfirmed = host.invoke(SURFACE, { method: "saveRoute", args: { stops }, origin: "agent", nonce: "n-2" });
  assert.equal(unconfirmed.ok === false && unconfirmed.code, "confirmation_required");

  const nonceless = host.invoke(SURFACE, { method: "saveRoute", args: { stops }, origin: "user-action" });
  assert.equal(nonceless.ok === false && nonceless.code, "invalid_args");

  const first = host.invoke(SURFACE, { method: "saveRoute", args: { stops }, origin: "user-action", nonce: "n-3" });
  const replay = host.invoke(SURFACE, { method: "saveRoute", args: { stops }, origin: "user-action", nonce: "n-3" });
  assert.ok(first.ok && replay.ok);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.messages, first.messages);
  assert.equal(host.listRoutes().length, 1);

  const stranger = host.invoke(SURFACE, { method: "deleteRoute", args: {}, origin: "user-action" });
  assert.equal(stranger.ok === false && stranger.code, "unknown_method");
  const surplus = host.invoke(SURFACE, {
    method: "findPlaces",
    args: { category: "cafe", radius: "500m" },
    origin: "agent",
  });
  assert.match(surplus.ok === false ? surplus.message : "", /unexpected argument "radius"/);
});
