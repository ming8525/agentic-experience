/**
 * The turn rules, against a real Host, a scripted model and a headless surface.
 *
 * These were only ever true inside a React hook, and the turn tests that
 * exist reproduce the ordering by hand — so they show that a correct order
 * renders, not that the runner produces one. Here the runner is the thing
 * under test: what it ingests, in which order, what it does when a turn fails,
 * and when the app opens.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { createScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import type { InvokeRequest } from "@agentic-workspace/core/capability/host.js";
import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import { SAMPLE_PROVIDERS } from "@agentic-workspace/providers/registry.js";
import { createSurfaceAgent } from "@agentic-workspace/runtime/agent/surface-agent.js";
import { createTurnRunner } from "@agentic-workspace/runtime/agent/turn-runner.js";
import { FOOD_SCOPE, identityPathsOf } from "./support/example-scopes.js";
import { createHeadlessSurface } from "./support/headless-surface.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

const SURFACE_ID = "app-food";
const CONNECTION: ConnectionSettings = { baseURL: "https://models.example/v1", model: "scripted", token: "t" } as ConnectionSettings;

const scoped = createScopedCatalog({
  id: FOOD_SCOPE.catalogId,
  componentNames: FOOD_SCOPE.componentNames,
  functionNames: FOOD_SCOPE.functionNames,
});

const GET_MENU: ScriptStep = { calls: "getMenu", args: { restaurantId: "r-shuwei" } };

/** A surface that binds the menu the Host wrote, so it renders only if the data came first. */
const DRAW_MENU: ScriptStep = {
  calls: "send_ui_to_client",
  args: {
    surfaceId: SURFACE_ID,
    messages: [
      { version: "v0.9.1", createSurface: { surfaceId: SURFACE_ID, catalogId: FOOD_SCOPE.catalogId } },
      {
        version: "v0.9.1",
        updateComponents: {
          surfaceId: SURFACE_ID,
          components: [{ id: "root", component: "Text", text: { path: "/result/menu/restaurantName" } }],
        },
      },
    ],
  },
};

function setup(script: readonly ScriptStep[], connection: ConnectionSettings | null = CONNECTION) {
  const model = new ScriptedModel(script);
  const ui = createHeadlessSurface(scoped.catalog);
  /** Every batch the runner handed the renderer, in order. */
  const ingested: (readonly SpecA2UIMessage[])[] = [];
  let apps = 0;
  let current = connection;
  /** Every request any app's Host was asked to serve, in order. */
  const requests: InvokeRequest[] = [];
  const runner = createTurnRunner({
    scope: FOOD_SCOPE,
    surfaceId: SURFACE_ID,
    surface: {
      ingest: (messages) => {
        ingested.push(messages);
        ui.ingest(messages);
      },
      reset: () => ui.runtime.reset(),
      getState: () => ui.runtime.getState(),
    },
    createApp: () => {
      apps += 1;
      const app = SAMPLE_PROVIDERS.open(FOOD_SCOPE.methods);
      return {
        ...app,
        host: {
          methods: app.host.methods,
          invoke: (surfaceId, request) => {
            requests.push(request);
            return app.host.invoke(surfaceId, request);
          },
        },
      };
    },
    readConnection: () => current,
    createAgent: (_connection, hooks) => createSurfaceAgent({
      scope: FOOD_SCOPE,
      scoped,
      model,
      identityPaths: identityPathsOf(FOOD_SCOPE),
      ...hooks,
    }),
  });
  return {
    runner,
    model,
    ui,
    ingested,
    requests,
    apps: () => apps,
    connect: (next: ConnectionSettings | null) => { current = next; },
  };
}

/** What kind of message each entry of a batch is. */
const kinds = (batch: readonly SpecA2UIMessage[]) => batch.map((message) => Object.keys(message).find((key) => key !== "version"));

/** The restaurant name the Host wrote, as the surface holds it — or undefined if it never arrived. */
function menuName(ui: ReturnType<typeof createHeadlessSurface>): string | undefined {
  const value = ui.read(SURFACE_ID, "/result/menu/restaurantName");
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Asserts a batch carries a Host write, and that every write precedes the first component. */
function assertDataFirst(batch: readonly SpecA2UIMessage[]): void {
  const order = kinds(batch);
  assert.ok(order.includes("updateDataModel"), `no Host write in the batch: ${order.join(", ")}`);
  assert.ok(order.includes("updateComponents"), `no components in the batch: ${order.join(", ")}`);
  assert.ok(order.lastIndexOf("updateDataModel") < order.indexOf("updateComponents"), `components before data: ${order.join(", ")}`);
}

const errors = (runner: ReturnType<typeof setup>["runner"]) =>
  runner.getState().log.filter((entry) => entry.kind === "error").map((entry) => entry.text);

test("a typed turn lands the Host's writes and the surface in one batch, data first", async () => {
  const { runner, ui, ingested } = setup([GET_MENU, DRAW_MENU, { says: "Here is the menu." }]);
  await runner.ask("show me the menu at Shu Flavor House");

  const [opening, turn, ...rest] = ingested;
  assert.deepEqual(kinds(opening!), ["createSurface"]);
  assert.deepEqual(rest, []);
  assertDataFirst(turn!);
  // Rendered, not merely stored: the bound Text shows the name the Host wrote.
  const name = menuName(ui);
  assert.ok(name);
  const texts = ui.nodes(SURFACE_ID).filter((node) => node["type"] === "Text").map((node) => node["text"]);
  assert.deepEqual(texts, [name]);

  const state = runner.getState();
  assert.equal(state.drawn, true);
  assert.equal(state.busy, false);
  assert.deepEqual(state.dialogue.map((entry) => entry.role), ["user", "assistant"]);
  assert.deepEqual(errors(runner), []);
});

test("a turn that ran a capability and drew nothing fails, and its writes still land", async () => {
  // The model fetches the menu and then only talks. A turn that moved the data
  // owes a redraw; the screen must not deny the write either way.
  const { runner, ui } = setup([GET_MENU, { says: "Done." }, { says: "Done." }, { says: "Done." }, { says: "Done." }]);
  await runner.ask("show me the menu at Shu Flavor House");

  assert.equal(runner.getState().drawn, false);
  assert.equal(runner.getState().busy, false);
  assert.match(errors(runner).join("\n"), /The turn failed/);
  assert.ok(menuName(ui), "the model's getMenu write landed anyway");
});

test("a click runs its capability as a user action before the model is asked anything", async () => {
  const { runner, model, ingested, requests } = setup([DRAW_MENU, { says: "There it is." }]);
  await runner.run("getMenu", { restaurantId: "r-shuwei" }, { nonce: "click-1" });

  // One request, from the click, carrying what a click carries. The model's
  // script calls nothing, so this is the only way the menu could have arrived.
  assert.deepEqual(requests.map(({ method, origin, nonce }) => ({ method, origin, nonce })), [
    { method: "getMenu", origin: "user-action", nonce: "click-1" },
  ]);
  assert.ok(model.calls >= 1);
  assertDataFirst(ingested.at(-1)!);
  assert.deepEqual(errors(runner), []);
  assert.match(runner.getState().log.map((entry) => entry.text).join("\n"), /Ran getMenu/);
});

test("a click that the model answers only in words owes a redraw, and fails without one", async () => {
  const { runner, ui } = setup([{ says: "Fetched it." }, { says: "Fetched it." }, { says: "Fetched it." }, { says: "Fetched it." }]);
  await runner.run("getMenu", { restaurantId: "r-shuwei" });

  assert.match(errors(runner).join("\n"), /The turn failed/);
  assert.ok(menuName(ui), "the click's write landed anyway");
});

test("a click the Host refuses never reaches the model", async () => {
  const { runner, model } = setup([DRAW_MENU]);
  const before = runner.getState().tick;
  // A write needs a nonce from a real click; without one the gate refuses it.
  await runner.run("createOrder", { restaurantId: "r-shuwei", lines: [], note: "" }, { origin: "agent" });

  assert.equal(model.calls, 0);
  assert.match(errors(runner).join("\n"), /The Host refused createOrder/);
  assert.equal(runner.getState().tick, before + 1, "a panel is told to re-read after a refusal");
});

test("an action name the app does not have is reported, not guessed at", async () => {
  const { runner, model } = setup([DRAW_MENU]);
  await runner.run("orderDinner", {});
  assert.equal(model.calls, 0);
  assert.match(errors(runner).join("\n"), /orderDinner was triggered, but this app has no such capability/);
});

test("without a connection nothing is generated, but a click's write still lands", async () => {
  const { runner, model, ui } = setup([DRAW_MENU], null);
  await runner.ask("hello");
  await runner.run("getMenu", { restaurantId: "r-shuwei" });

  assert.equal(model.calls, 0);
  assert.match(errors(runner).join("\n"), /There is no model connection/);
  assert.ok(menuName(ui), "the click's write landed");
});

test("the app opens once per restart, and only once it has a connection", async () => {
  const opening: ScriptStep[] = [DRAW_MENU, { says: "Welcome." }];
  const { runner, model, connect, apps } = setup([...opening, ...opening], null);

  await runner.open();
  assert.equal(model.calls, 0, "no connection yet: the caller retries when one arrives");

  connect(CONNECTION);
  await runner.open();
  await runner.open();
  const afterFirst = model.calls;
  assert.ok(afterFirst > 0);
  assert.deepEqual(runner.getState().dialogue.map((entry) => entry.role), ["assistant"], "nobody said anything to open it");

  const generation = runner.getState().generation;
  runner.restart();
  assert.equal(runner.getState().generation, generation + 1);
  assert.deepEqual(runner.getState().dialogue, []);
  assert.equal(runner.getState().drawn, false);
  assert.equal(apps(), 2, "a restart builds a fresh app, so no provider state survives it");

  await runner.open();
  assert.ok(model.calls > afterFirst, "a fresh app introduces itself again");
});

test("each turn is told what was said before it", async () => {
  const { runner, model } = setup([GET_MENU, DRAW_MENU, { says: "Here is the menu." }, { says: "It is spicy." }]);
  await runner.ask("show me the menu at Shu Flavor House");
  const callsBefore = model.calls;
  await runner.ask("is it spicy?");

  const second = model.seen.slice(callsBefore).join("\n");
  assert.match(second, /show me the menu at Shu Flavor House/);
  assert.match(second, /Here is the menu\./);
});
