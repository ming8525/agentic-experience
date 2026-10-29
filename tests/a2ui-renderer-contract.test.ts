/**
 * Pins behaviour of `@a2ui/web_core` 0.11.0 that this architecture depends on.
 *
 * These tests do not assert what the protocol should do; they record what the
 * installed renderer actually does, so a package upgrade that changes it shows
 * up as a failure here rather than as a mis-rendered surface. The second test
 * records a limitation, not an endorsement of it.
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

test("a built node never picks up a later data write; a new resolver does", () => {
  // Measured 2026-10-29, and it reverses what this test asserted the day
  // before. A node binds its dynamic props once, when it is built: the data
  // model does receive the later write, and a resolver created afterwards
  // renders it, but the node that already exists stays blank forever.
  //
  // So `AGENTS.md` rule 3 — ingest the Host's writes before the agent's
  // components — is a correctness requirement under this install, not a
  // precaution against an empty-shape flash. Both spikes already order it that
  // way, which is why nothing in the app depended on the softer reading.
  //
  // The reversal has no version behind it: the integrity hashes of
  // @a2ui/web_core, ui-core, ui-runtime and ui-react are identical in both
  // lockfiles. What changed between the two measurements is that the tree was
  // reinstalled with a different package manager. The earlier measurement is
  // simply not reproducible here, so this is what the test now records.
  const runtime = open();
  runtime.ingest([components(boundTree)]);
  const surface = runtime.getState().surfaces[0]!;
  const resolver = new NodeResolver(surface, basicCatalog);
  const blank = { id: "root", type: "Column", children: [{ id: "label", type: "Text", text: undefined }] };
  assert.deepEqual(getValue(resolver.rootNode)?.toJSON(), blank);

  runtime.ingest([data("/x", "X")]);
  // The write landed, on the same surface object and the same data model.
  assert.equal(surface.dataModel.get("/x"), "X");
  assert.equal(runtime.getState().surfaces[0], surface);
  assert.deepEqual(
    getValue(resolver.rootNode)?.toJSON(),
    blank,
    "renderer behaviour changed — a built node now tracks later data writes",
  );

  // The escape hatch, and why per-turn full surface replacement works: a
  // resolver built after the write renders it.
  const later = new NodeResolver(surface, basicCatalog);
  assert.equal(
    (getValue(later.rootNode)?.toJSON() as { children: { text?: unknown }[] }).children[0]!.text,
    "X",
  );
  later.dispose();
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
