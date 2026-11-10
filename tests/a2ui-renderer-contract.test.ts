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

test("formatString interpolates relative, absolute and nested paths inside a template, despite its Zod signature", () => {
  // The inferred type is `{ value: string }`, which reads like a coercion. The
  // catalog's description is what says otherwise, and it is the description
  // that is true.
  const runtime = open();
  runtime.ingest([
    data("/items", [{ name: "Shu Flavor House", eta: 28, cents: 4200, share: 17.566828916197576 }]),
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
          args: { value: "${name} · ${formatCurrency(value:${cents}, currency:'CNY')} · ${formatNumber(value:${share}, decimals:1)}%" },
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
    "Shu Flavor House · CN¥4,200.00 · 17.6%",
    "first up Shu Flavor House",
  ]);
  runtime.dispose();
});

test("a binding is a JSON Pointer that cannot filter, and a node renders data written before or after it", () => {
  // If the live-update half fails, look for two `@preact/signals-core`
  // instances before blaming the renderer: the data model's signals and this
  // resolver's effects must come from one copy. `@a2ui/web_core` is declared at
  // the exact version `ui-runtime` pins so that it dedupes to one.
  const pointer = open();
  pointer.ingest([
    data("/items", [{ name: "A", eta: 5 }, { name: "B", eta: 30 }]),
    components([
      { id: "root", component: "Column", children: ["index", "query"] },
      { id: "index", component: "Text", text: { path: "/items/1/name" } },
      { id: "query", component: "Text", text: { path: "/items[eta>20]/name" } },
    ]),
  ]);
  assert.deepEqual((render(pointer) as { children: { text?: unknown }[] }).children.map((child) => child.text), ["B", undefined]);
  pointer.dispose();

  const after = open();
  after.ingest([components(boundTree), data("/x", "X")]);
  assert.deepEqual(render(after), { id: "root", type: "Column", children: [{ id: "label", type: "Text", text: "X" }] });
  after.dispose();

  const runtime = open();
  runtime.ingest([components(boundTree)]);
  const surface = runtime.getState().surfaces[0]!;
  const resolver = new NodeResolver(surface, basicCatalog);
  assert.equal((getValue(resolver.rootNode)?.toJSON() as { children: { text?: unknown }[] }).children[0]!.text, undefined);
  runtime.ingest([data("/x", "X")]);
  assert.equal(
    (getValue(resolver.rootNode)?.toJSON() as { children: { text?: unknown }[] }).children[0]!.text,
    "X",
    "a built node stopped tracking data writes — check for two copies of @preact/signals-core",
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
