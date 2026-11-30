/**
 * Pins behaviour of `@a2ui/web_core` 0.15.0 and `@a2ui/agent` 0.1.0 (protocol
 * v1.0) that this app depends on.
 *
 * These tests do not assert what the protocol should do; they record what the
 * installed packages actually do, so an upgrade that changes it shows up as a
 * failure here rather than as a mis-rendered surface.
 *
 * They are only as trustworthy as the tree they ran against — see the
 * reactivity test, which once spent a day recording the opposite of the truth
 * because two package managers had both written `node_modules`.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { getValue, MessageProcessor, NodeResolver } from "@a2ui/web_core/v1_0";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import { CommonSchemas, composeCatalog, inLocale, z } from "@agentic-workspace/a2ui/catalog.js";
import { sized } from "@agentic-workspace/a2ui/chart.js";
import { createSendUi, SurfaceRefusal } from "@agentic-workspace/a2ui/express.js";

const V = "1.0" as const;
const surfaceId = "s";

function open(components: unknown[], dataModel?: Record<string, unknown>) {
  const processor = new MessageProcessor([basicCatalog]);
  const errors = processor.processMessagesWithErrors([
    { version: V, createSurface: { surfaceId, catalogId: basicCatalog.id, components, ...(dataModel ? { dataModel } : {}) } },
  ]).map(({ error }) => error.message);
  return { processor, errors };
}

function render(processor: MessageProcessor): Record<string, unknown> | undefined {
  const surface = processor.getSurface(surfaceId);
  if (!surface) return undefined;
  const resolver = new NodeResolver(surface, basicCatalog);
  try {
    return getValue(resolver.rootNode)?.toJSON();
  } finally {
    resolver.dispose();
  }
}

test("a Button action is { event: { name, context } } or a functionCall; a bare { name } is refused", () => {
  const label = { id: "t", component: "Text", text: "go" };
  const bare = open([{ id: "root", component: "Button", child: "t", action: { name: "go" } }, label]);
  assert.match(bare.errors.join("\n"), /Button.*action/);
  const wrapped = open([{ id: "root", component: "Button", child: "t", action: { event: { name: "go" } } }, label]);
  assert.deepEqual(wrapped.errors, []);
  assert.equal(render(wrapped.processor)?.["type"], "Button");
});

test("a binding is { @path }; a v0.9 { path } is a literal object, not a binding", () => {
  // The v1.0 migration trap: nothing refuses the old spelling, it just stops binding.
  const { processor } = open([
    { id: "root", component: "Column", children: ["bound", "literal"] },
    { id: "bound", component: "Text", text: { "@path": "/x" } },
    { id: "literal", component: "Text", text: { path: "/x" } },
  ], { x: "X" });
  const texts = (render(processor) as { children: { text?: unknown }[] }).children.map((child) => child.text);
  assert.deepEqual(texts, ["X", { path: "/x" }]);
});

test("formatString interpolates relative, absolute and nested paths inside a template", () => {
  const { processor, errors } = open([
    { id: "root", component: "Column", children: { componentId: "row", path: "/items" } },
    { id: "row", component: "Column", children: ["relative", "nested", "absolute"] },
    { id: "relative", component: "Text", text: { "@call": "formatString", args: { value: "about ${eta} min" } } },
    {
      id: "nested",
      component: "Text",
      text: { "@call": "formatString", args: { value: "${name} · ${formatCurrency(value:${cents}, currency:'CNY')} · ${formatNumber(value:${share}, decimals:1)}%" } },
    },
    { id: "absolute", component: "Text", text: { "@call": "formatString", args: { value: "first up ${/items/0/name}" } } },
  ], { items: [{ name: "Shu Flavor House", eta: 28, cents: 4200, share: 17.566828916197576 }] });
  assert.deepEqual(errors, []);
  const row = (render(processor) as { children: { children: { text?: unknown }[] }[] }).children[0]!;
  assert.deepEqual(row.children.map((child) => child.text), [
    "about 28 min",
    "Shu Flavor House · CN¥4,200.00 · 17.6%",
    "first up Shu Flavor House",
  ]);
});

test("a binding is a JSON Pointer that cannot filter, and a built node follows later data writes", () => {
  const pointer = open([
    { id: "root", component: "Column", children: ["index", "query"] },
    { id: "index", component: "Text", text: { "@path": "/items/1/name" } },
    { id: "query", component: "Text", text: { "@path": "/items[eta>20]/name" } },
  ], { items: [{ name: "A", eta: 5 }, { name: "B", eta: 30 }] });
  assert.deepEqual((render(pointer.processor) as { children: { text?: unknown }[] }).children.map((child) => child.text), ["B", undefined]);

  // If this half fails, look for two `@preact/signals-core` instances before
  // blaming the renderer: the data model's signals and the resolver's effects
  // must come from one copy (`tests/lockfile.test.ts`).
  const { processor } = open([{ id: "root", component: "Text", text: { "@path": "/x" } }]);
  const resolver = new NodeResolver(processor.getSurface(surfaceId)!, basicCatalog);
  assert.equal(getValue(resolver.rootNode)?.toJSON()["text"], undefined);
  processor.processMessages([{ version: V, updateDataModel: { surfaceId, path: "/x", value: "X" } }]);
  assert.equal(getValue(resolver.rootNode)?.toJSON()["text"], "X", "a built node stopped tracking data writes");
  resolver.dispose();
});

test("a single view's axis over whole four-digit numbers reads them as years: labelled whole, ticks a year apart at least; a format the spec gives stays", () => {
  const years = { mark: "line", data: { values: [2010, 2011, 2012, 2013, 2014, 2015].map((year, i) => ({ Year: year, count: 10 + i })) },
    encoding: { x: { field: "Year", type: "quantitative" }, y: { field: "count", type: "quantitative" } } };
  // Wide, Vega would tick every half year, and "d" label both ticks of a year alike.
  const wide = sized(years, 1200, 240) as { width: number; encoding: Record<string, { axis?: unknown }> };
  assert.equal(wide.width, 1200);
  assert.deepEqual(wide.encoding["x"]!.axis, { format: "d", tickMinStep: 1 });
  assert.equal(wide.encoding["y"]!.axis, undefined, "counts are not years");
  const formatted = sized({ ...years, encoding: { ...years.encoding, x: { ...years.encoding.x, axis: { format: "%Y" } } } }, 1200, 240) as typeof wide;
  assert.deepEqual(formatted.encoding["x"]!.axis, { format: "%Y" });
});

test("a DynamicValue property resolves bindings nested in an object; a plain object property leaves them literal", () => {
  // What a chart's spec needs to bind result rows instead of inlining them,
  // as the official VegaChart declares its spec.
  const spec = { mark: "bar", data: { values: { "@path": "/rows" } }, title: { "@call": "formatString", args: { value: "n=${/total}" } } };
  const draw = (schema: z.ZodTypeAny) => {
    const catalog = composeCatalog("c", [{ components: [{ name: "Chart", schema: z.object({ spec: schema }) }], functions: ["formatString"] }]).catalog;
    const processor = new MessageProcessor([catalog]);
    processor.processMessages([{ version: V, createSurface: { surfaceId, catalogId: "c", components: [{ id: "root", component: "Chart", spec }], dataModel: { total: 2, rows: [{ a: 1 }, { a: 2 }] } } }]);
    const resolver = new NodeResolver(processor.getSurface(surfaceId)!, catalog);
    try {
      return getValue(resolver.rootNode)?.toJSON()["spec"];
    } finally {
      resolver.dispose();
    }
  };
  assert.deepEqual(draw(CommonSchemas.DynamicValue), { mark: "bar", data: { values: [{ a: 1 }, { a: 2 }] }, title: "n=2" });
  assert.deepEqual(draw(z.record(z.unknown())), spec);
  // Express writes the same spec with $ paths inside an object literal.
  const sendUi = createSendUi(composeCatalog("c", [{ components: [{ name: "Chart", schema: z.object({ spec: CommonSchemas.DynamicValue }) }], functions: ["formatString"] }]).catalog);
  const [message] = sendUi.parse({ ui: 'root = Chart({mark: "bar", data: {values: $/rows}, title: formatString("n=${/total}")})' }, surfaceId);
  assert.deepEqual((message as { createSurface: { components: { spec?: unknown }[] } }).createSurface.components[0]!.spec, spec);
  // A brace short at the end of a nested spec, as found live: the refusal quotes where.
  assert.throws(() => sendUi.parse({ ui: 'x = Text("a")\nroot = Chart({mark: "bar", data: {values: $/rows})' }, surfaceId),
    /Syntax error at line 3:\d+.*That is line 2 of your ui, marked ⟨here⟩: …root = Chart\(\{mark: "bar", data: \{values: \$\/rows\}⟨here⟩\)…/s);
});

test("the basic formatting functions write en-US whatever the page; inLocale draws them in a locale, the catalog otherwise unchanged", () => {
  const { catalog } = composeCatalog("c", [{ components: ["Text"], functions: ["formatDate"] }]);
  const messages = createSendUi(catalog).parse({ ui: 'root = Text(formatDate("2015-06-06", "EEEE"))' }, surfaceId);
  const draw = (drawn: typeof catalog) => {
    const processor = new MessageProcessor([drawn]);
    processor.processMessages(messages);
    const resolver = new NodeResolver(processor.getSurface(surfaceId)!, drawn);
    try {
      return getValue(resolver.rootNode)?.toJSON()["text"];
    } finally {
      resolver.dispose();
    }
  };
  assert.equal(draw(catalog), "Saturday");
  assert.equal(draw(inLocale(catalog, "zh-CN")), "星期六");
  assert.equal(inLocale(catalog, "zh-CN").id, catalog.id);
});

test("the renderer still draws an unknown function, in a value or a template, or a dangling child blank, and a path outside formatString as written; only send_ui refuses them", () => {
  // Why every surface goes through `createSendUi` before it reaches a renderer.
  const unknownFunction = open([{ id: "root", component: "Text", text: { "@call": "sumOf", args: { a: 1 } } }]);
  assert.deepEqual(unknownFunction.errors, []);
  assert.equal(render(unknownFunction.processor)?.["text"], undefined);
  const templated = open([{ id: "root", component: "Text", text: { "@call": "formatString", args: { value: "Total ${sumOf(a: 1)}" } } }]);
  assert.deepEqual(templated.errors, []);
  assert.equal(render(templated.processor)?.["text"], "Total ");
  const dangling = open([{ id: "root", component: "Column", children: ["gone"] }]);
  assert.deepEqual(dangling.errors, []);

  const sendUi = createSendUi(basicCatalog.derive({ catalogId: "c", components: ["Text", "Column"], functions: ["formatString"] }));
  assert.throws(() => sendUi.parse({ ui: "root = Text(sumOf(1))" }, surfaceId), /Function 'sumOf' is not defined in the catalog/);
  assert.throws(() => sendUi.parse({ ui: 'root = Text(formatString("Total ${sumOf(a: 1)}"))' }, surfaceId), /formatString calls sumOf, which this catalog does not have/);
  assert.throws(() => sendUi.parse({ ui: 'root = Column([a, gone])\na = Text("x")' }, surfaceId), /non-existent component 'gone'/);

  // A path in a plain string is drawn as written; found live as a total shown as its path.
  const literal = open([{ id: "root", component: "Text", text: "Total ${/total}" }], { total: 3 });
  assert.equal(render(literal.processor)?.["text"], "Total ${/total}");
  assert.throws(() => sendUi.parse({ ui: 'root = Text("Total ${/total}")' }, surfaceId), (error: SurfaceRefusal) => /"root" has "Total \$\{\/total\}" as plain text/.test(error.message) && /formatString/.test(error.advice ?? ""));
  assert.doesNotThrow(() => sendUi.parse({ ui: 'root = Text(formatString("Total ${/total}"))' }, surfaceId));
});
