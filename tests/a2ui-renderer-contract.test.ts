/**
 * Pins behaviour of `@a2ui/web_core` 0.11.0 that this architecture depends on.
 *
 * These tests do not assert what the protocol should do; they record what the
 * installed renderer actually does, so a package upgrade that changes it shows
 * up as a failure here rather than as a mis-rendered surface.
 *
 * They are only as trustworthy as the tree they ran against — see the
 * reactivity test, which spent a day recording the opposite of the truth
 * because two package managers had both written `node_modules`.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { A2UI_PROTOCOL_VERSION as V } from "@agentic-ui-experience/ui-core";
import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { basicCatalog, createUIRuntime } from "@agentic-ui-experience/ui-runtime";
import { getValue, NodeResolver } from "@a2ui/web_core/v0_9";

const surfaceId = "s";

function open(): ReturnType<typeof createUIRuntime> {
  const runtime = createUIRuntime({ catalog: basicCatalog, normalizeMode: "strict" });
  runtime.ingest([{ version: V, createSurface: { surfaceId, catalogId: basicCatalog.id } }]);
  return runtime;
}

const components = (list: Record<string, unknown>[]): SpecA2UIMessage =>
  ({ version: V, updateComponents: { surfaceId, components: list as never } });
const data = (path: string, value: unknown): SpecA2UIMessage =>
  ({ version: V, updateDataModel: { surfaceId, path, value } });

const boundTree = [
  { id: "root", component: "Column", children: ["label"] },
  { id: "label", component: "Text", text: { path: "/x" } },
];

function render(runtime: ReturnType<typeof createUIRuntime>): Record<string, unknown> | undefined {
  const surface = runtime.getState().surfaces[0]!;
  const resolver = new NodeResolver(surface, basicCatalog);
  try {
    return getValue(resolver.rootNode)?.toJSON();
  } finally {
    resolver.dispose();
  }
}

test("v0.9.1 wraps a Button action as { event: { name, context } }", () => {
  const runtime = open();
  const errors: string[] = [];
  const strict = createUIRuntime({
    catalog: basicCatalog,
    normalizeMode: "strict",
    onError: (error) => errors.push(error.message),
  });
  strict.ingest([
    { version: V, createSurface: { surfaceId, catalogId: basicCatalog.id } },
    // The bare `{ name, context }` form still published by @a2ui-sdk/types 0.4.0
    // is rejected by the renderer; only the wrapped form validates.
    components([
      { id: "root", component: "Button", child: "t", action: { name: "go" } },
      { id: "t", component: "Text", text: "go" },
    ]),
  ]);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /Button.*action/);

  runtime.ingest([components([
    { id: "root", component: "Button", child: "t", action: { event: { name: "go" } } },
    { id: "t", component: "Text", text: "go" },
  ])]);
  assert.equal((render(runtime) as { type?: string }).type, "Button");
  runtime.dispose();
  strict.dispose();
});

test("an action context may carry literal values, not only bindings", async () => {
  // The generated opening screen rests on this. With nothing in the data model
  // yet — and the model forbidden from writing it — a suggestion button can
  // only carry its arguments as literals, so `findPlaces cafe` has to be
  // expressible as `context: { category: "cafe" }`. The schema says the
  // context arrives "after resolving all data bindings", which leaves open
  // whether an unbound value survives; it does.
  const seen: { name: string; context: Record<string, unknown> }[] = [];
  const runtime = createUIRuntime({
    catalog: basicCatalog,
    normalizeMode: "strict",
    onAction: (action) => seen.push(action as never),
  });
  runtime.ingest([
    { version: V, createSurface: { surfaceId, catalogId: basicCatalog.id } },
    components([
      {
        id: "root",
        component: "Button",
        child: "t",
        action: { event: { name: "searchRestaurants", context: { query: "Sichuan" } } },
      },
      { id: "t", component: "Text", text: "Sichuan" },
    ]),
  ]);
  const surface = runtime.getState().surfaces[0]!;
  const button = surface.componentsModel.get("root") as { properties: Record<string, unknown> };
  await surface.dispatchAction(button.properties["action"], "root");

  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.name, "searchRestaurants");
  assert.deepEqual(seen[0]!.context, { query: "Sichuan" });
  runtime.dispose();
});

test("formatString interpolates paths and nested calls, despite its Zod signature", () => {
  // The inferred type is `{ value: string }`, which reads like a coercion. The
  // catalog's description is what says otherwise, and it is the description
  // that is true.
  const runtime = open();
  runtime.ingest([
    data("/items", [{ name: "Shu Flavor House", eta: 28, cents: 4200 }]),
    components([
      { id: "root", component: "Column", children: { componentId: "row", path: "/items" } },
      { id: "row", component: "Column", children: ["relative", "nested", "absolute"] },
      {
        id: "relative",
        component: "Text",
        text: { call: "formatString", args: { value: "about ${eta} min" }, returnType: "string" },
      },
      {
        id: "nested",
        component: "Text",
        text: {
          call: "formatString",
          args: { value: "${name} · ${formatCurrency(value:${cents}, currency:'CNY')}" },
          returnType: "string",
        },
      },
      {
        id: "absolute",
        component: "Text",
        text: { call: "formatString", args: { value: "first up ${/items/0/name}" }, returnType: "string" },
      },
    ]),
  ]);
  const row = (render(runtime) as { children: { children: { text?: unknown }[] }[] }).children[0]!;
  assert.deepEqual(row.children.map((child) => child.text), [
    "about 28 min",
    "Shu Flavor House · CN¥4,200.00",
    "first up Shu Flavor House",
  ]);
  runtime.dispose();
});

test("a tree resolved after its data renders that data", () => {
  const runtime = open();
  runtime.ingest([components(boundTree), data("/x", "X")]);
  assert.deepEqual(render(runtime), {
    id: "root",
    type: "Column",
    children: [{ id: "label", type: "Text", text: "X" }],
  });
  runtime.dispose();
});

test("a live node does pick up a later data write", () => {
  // This test has recorded both answers, and the disagreement was never the
  // renderer's. On 2026-10-29 it measured the opposite — a built node stayed
  // blank forever — and that was then written into `AGENTS.md` rule 3 as a
  // correctness requirement. It was an artifact of the installed tree:
  //
  //   - `@a2ui/web_core` was an *undeclared* dependency, so it only resolved
  //     through npm's flat hoist at node_modules/@a2ui/web_core;
  //   - `ui-runtime` resolved its own copy out of the pnpm store;
  //   - each copy loaded its own `@preact/signals-core` (two distinct files on
  //     disk, 103 npm-flat real directories beside 15 pnpm symlinks).
  //
  // So the data model's signals came from one signals instance and this
  // resolver's effects from another, and no write could ever reach a node. The
  // fix is in package.json: `@a2ui/web_core` is declared at the exact version
  // `ui-runtime` pins, so it dedupes to one shared instance. Reactivity works,
  // and rule 3 is back to being a preference.
  //
  // The lesson worth keeping is not about this renderer: a measurement taken
  // against a tree two package managers both wrote is not a measurement.
  const runtime = open();
  runtime.ingest([components(boundTree)]);
  const surface = runtime.getState().surfaces[0]!;
  const resolver = new NodeResolver(surface, basicCatalog);
  assert.deepEqual(getValue(resolver.rootNode)?.toJSON(), {
    id: "root",
    type: "Column",
    children: [{ id: "label", type: "Text", text: undefined }],
  });

  runtime.ingest([data("/x", "X")]);
  assert.equal(surface.dataModel.get("/x"), "X");
  assert.equal(runtime.getState().surfaces[0], surface);
  assert.deepEqual(
    getValue(resolver.rootNode)?.toJSON(),
    { id: "root", type: "Column", children: [{ id: "label", type: "Text", text: "X" }] },
    "a built node stopped tracking data writes — check for two copies of @preact/signals-core",
  );

  resolver.dispose();
  runtime.dispose();
});

test("a live resolver follows per-turn replacement when the data precedes it", () => {
  const runtime = open();
  runtime.ingest([data("/x", "X"), components(boundTree)]);
  const surface = runtime.getState().surfaces[0]!;
  const resolver = new NodeResolver(surface, basicCatalog);
  assert.equal(
    (getValue(resolver.rootNode)?.toJSON() as { children: { text?: unknown }[] }).children[0]!.text,
    "X",
  );

  // A second turn: new data, then the components that bind it.
  runtime.ingest([
    data("/y", "Y"),
    components([
      { id: "root", component: "Column", children: ["other"] },
      { id: "other", component: "Text", text: { path: "/y" } },
    ]),
  ]);
  assert.deepEqual(getValue(resolver.rootNode)?.toJSON(), {
    id: "root",
    type: "Column",
    children: [{ id: "other", type: "Text", text: "Y" }],
  });
  resolver.dispose();
  runtime.dispose();
});
