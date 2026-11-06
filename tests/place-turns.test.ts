import assert from "node:assert/strict";
import test from "node:test";

import {
  assertNoAgentDataWrites,
  assertWhatYouSeeIsWhatYouSubmit,
  describeSurfaceBindings,
} from "@agentic-workspace/core/a2ui/regions.js";
import { createScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import { componentsOf } from "./support/food-turns.js";
import { createPlaceMapHost, type PlaceMapHost } from "@agentic-workspace/providers/places/place-map.js";
import { identityPathsOf } from "@agentic-workspace/core/scope/identity.js";
import { PLACE_SCOPE } from "./support/example-scopes.js";
import {
  createPlaceSurface,
  PLACE_SURFACE_ID as SURFACE,
  turnFocused,
  turnPlaces,
  turnRouteSaved,
  turnSelection,
} from "./support/place-turns.js";
import { createHeadlessSurface, type HeadlessSurface } from "./support/headless-surface.js";

/** The same narrowed catalog the app renders with — a different subset. */
const scoped = createScopedCatalog({
  id: PLACE_SCOPE.catalogId,
  componentNames: PLACE_SCOPE.componentNames,
  functionNames: PLACE_SCOPE.functionNames,
});

const IDENTITY = identityPathsOf(PLACE_SCOPE);

function opened(): { ui: HeadlessSurface; host: PlaceMapHost } {
  const ui = createHeadlessSurface(scoped.catalog);
  ui.ingest([createPlaceSurface]);
  return { ui, host: createPlaceMapHost(PLACE_SCOPE.methods) };
}

function playTurn(
  ui: HeadlessSurface,
  result: ReturnType<PlaceMapHost["invoke"]>,
  components: readonly { readonly version: string }[],
): void {
  assert.ok(result.ok, result.ok ? "" : `${result.code}: ${result.message}`);
  ui.ingest([...result.messages, ...components] as never);
}

function textsOf(ui: HeadlessSurface): string[] {
  return ui.nodes(SURFACE)
    .filter((node) => node["type"] === "Text")
    .map((node) => String(node["text"] ?? ""));
}

const TURNS = [
  ["places", turnPlaces],
  ["focused", turnFocused],
  ["selection", turnSelection],
  ["route", turnRouteSaved],
] as const;

test("no place turn writes the data model, and each passes the display check", () => {
  for (const [name, turn] of TURNS) {
    assertNoAgentDataWrites(turn);
    assert.doesNotThrow(
      () => assertWhatYouSeeIsWhatYouSubmit(componentsOf(turn), { identityPaths: IDENTITY }),
      name,
    );
  }
});

test("no turn draws the map, because the map is not a component", () => {
  // Every binding on every surface is a projection the provider wrote. The
  // pins themselves never travel through an A2UI message.
  for (const [name, turn] of TURNS) {
    const { displayed } = describeSurfaceBindings(componentsOf(turn));
    for (const path of displayed) {
      assert.ok(
        path.startsWith("/result/") || path.startsWith("/draft/") || !path.startsWith("/"),
        `${name} binds ${path}`,
      );
    }
  }
});

test("the places turn lists one row per pin, with provider-authored text", () => {
  const { ui, host } = opened();
  playTurn(ui, host.invoke(SURFACE, { method: "findPlaces", args: { category: "cafe" }, origin: "agent" }), turnPlaces);

  assert.deepEqual(ui.errors, []);
  const checkboxes = ui.nodes(SURFACE).filter((node) => node["type"] === "CheckBox");
  assert.deepEqual(checkboxes.map((box) => box["label"]), ["Beilu Coffee", "Slow Roast", "Canal Cafe"]);
  assert.ok(checkboxes.every((box) => box["value"] === false));
  assert.ok(textsOf(ui).includes("11 min walk"), textsOf(ui).join(" | "));
  ui.dispose();
});

test("centring is a click that reports a camera move", async () => {
  const { ui, host } = opened();
  playTurn(ui, host.invoke(SURFACE, { method: "findPlaces", args: { category: "cafe" }, origin: "agent" }), turnPlaces);

  await ui.click(SURFACE, "stop-centre", "/draft/route/stops/1");
  const action = ui.actions.at(-1)!;
  assert.equal(action.name, "focusPlace");
  assert.deepEqual(action.context, { placeId: "p-slow-roast" });

  playTurn(ui, host.invoke(SURFACE, {
    method: "focusPlace",
    args: action.context as Record<string, unknown>,
    origin: "user-action",
  }), turnFocused);
  assert.deepEqual(ui.errors, []);
  // All the surface can say about a camera is what the capability declared.
  assert.ok(textsOf(ui).includes("Centred on Slow Roast, cafe"), textsOf(ui).join(" | "));
  ui.dispose();
});

test("a pin click outside the surface becomes a turn through a capability", () => {
  const { ui, host } = opened();
  playTurn(ui, host.invoke(SURFACE, { method: "findPlaces", args: { category: "cafe" }, origin: "agent" }), turnPlaces);

  // The map is not a surface, so this arrives outside A2UI entirely.
  assert.equal(host.selectPlace("p-canal-cafe"), true);
  playTurn(ui, host.invoke(SURFACE, { method: "describeSelection", args: {}, origin: "user-action" }), turnSelection);

  assert.deepEqual(ui.errors, []);
  const texts = textsOf(ui);
  assert.ok(texts.includes("Canal Cafe"));
  assert.ok(texts.includes("cafe · 17 min walk from here"), texts.join(" | "));
  assert.equal(ui.nodes(SURFACE).filter((node) => node["componentId"] === "near-row").length, 2);
  ui.dispose();
});

test("the whole walk runs end to end: find, tick, save, read back", async () => {
  const { ui, host } = opened();
  playTurn(ui, host.invoke(SURFACE, { method: "findPlaces", args: { category: "cafe" }, origin: "agent" }), turnPlaces);

  ui.edit(SURFACE, "stop-check", "value", true, "/draft/route/stops/0");
  ui.edit(SURFACE, "stop-check", "value", true, "/draft/route/stops/2");
  ui.edit(SURFACE, "route-name", "value", "Coffee crawl");
  await ui.click(SURFACE, "route-save");

  const submit = ui.actions.at(-1)!;
  assert.equal(submit.name, "saveRoute");
  const saved = host.invoke(SURFACE, {
    method: "saveRoute",
    args: submit.context as Record<string, unknown>,
    origin: "user-action",
    nonce: submit.timestamp,
  });

  playTurn(ui, saved, turnRouteSaved);
  assert.deepEqual(ui.errors, []);
  const texts = textsOf(ui);
  assert.ok(texts.includes("Coffee crawl"));
  assert.ok(texts.includes("Beilu Coffee") && texts.includes("Canal Cafe"));
  assert.ok(!texts.includes("Slow Roast"), "an unticked stop reached the saved route");
  assert.ok(texts.includes("21 min"), texts.join(" | "));
  assert.equal(host.listRoutes().length, 1);
  ui.dispose();
});
