/**
 * The layers, and which way their imports may point.
 *
 * ```
 * builder ─→ runtime ─→ app-agent ─→ map ─→ core
 *    │          │           ├─────→ definition ─→ map, web
 *    ├──────────┼───────────┼─────→ chat, a2ui
 *    ├──────────┴───────────┘
 *    └──────────────────────→ web ──→ core
 * ```
 *
 * `core` is what every program must agree on — the model transport — and has
 * no DOM library in its `tsconfig`, so a browser global there is a type error.
 * `a2ui` is our layer on the official A2UI packages, and the only one that
 * touches them. `map` is what a conversation can do
 * to a map, knowing layers and fields and never a particular map; only its
 * `arcgis/` directory touches the SDK. `web` is the browser half: sign-in and
 * page chrome. `definition` is what an app is, the contract the builder writes
 * and the runtime reads; `chat` is a conversation as a transcript and on
 * screen, shared by both. `app-agent` is an app's model at work on a map, with
 * no page in it: the app runs its turns, and the builder drafts surfaces with
 * it, held to the same checks. `runtime` is the app. `builder` binds an app to a
 * map and previews it with the runtime's own page, and takes nothing else from
 * it; the runtime never imports the builder, so an app can be deployed without
 * it.
 *
 * Each layer is a workspace package whose manifest states its dependencies.
 * pnpm enforces part of that and not the rest, which is what this file is for:
 *
 *   - a relative specifier can walk out of one package and into another's
 *     `src/` without any manifest noticing;
 *   - anything the workspace root installs is reachable from every package by
 *     ancestor lookup, declared or not;
 *   - and a declared dependency can still point the wrong way.
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCOPE = "@agentic-workspace/";

type Layer = "core" | "web" | "map" | "definition" | "chat" | "a2ui" | "app-agent" | "runtime" | "builder";

/** Who each layer is allowed to import from, itself aside. */
const MAY_IMPORT: Record<Layer, readonly Layer[]> = {
  core: [],
  web: ["core"],
  map: ["core"],
  definition: ["map", "web"],
  chat: [],
  a2ui: [],
  "app-agent": ["core", "map", "definition", "chat", "a2ui"],
  runtime: ["core", "web", "map", "definition", "chat", "a2ui", "app-agent"],
  builder: ["core", "web", "map", "definition", "chat", "a2ui", "app-agent", "runtime"],
};

/**
 * What the builder may take from the runtime: the app's page, which it
 * previews as it is. Anything more and the preview could drift from the app.
 */
const BUILDER_FROM_RUNTIME = [`${SCOPE}runtime/AppPage.js`];

const LAYERS = Object.keys(MAY_IMPORT) as Layer[];

/** Every directory with its own manifest: the layers, the deployable, the tests. */
const PACKAGE_DIRS = [
  ...LAYERS.map((layer) => `packages/${layer}`),
  ...readdirSync(path.join(ROOT, "apps")).map((name) => `apps/${name}`),
  "tests",
];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

function specifiersOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  // Statements only: prose in a JSX string ("from a separate page") is not an import.
  const statements = /^\s*(?:import\s+["']([^"']+)["']|(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["'])/gm;
  return [...text.matchAll(statements)].map((match) => (match[1] ?? match[2])!.split("?")[0]!);
}

/** `@scope/name/sub/path.js` → `@scope/name`; `name/sub` → `name`. */
function packageNameOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

function manifestOf(dir: string): { name: string; deps: Set<string> } {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, dir, "package.json"), "utf8"));
  const deps = new Set<string>();
  for (const field of ["dependencies", "peerDependencies", "devDependencies"]) {
    for (const name of Object.keys(manifest[field] ?? {})) deps.add(name);
  }
  return { name: manifest.name, deps };
}

test("every layer is a package, and nothing is left in the old src/", () => {
  for (const layer of LAYERS) {
    assert.equal(manifestOf(`packages/${layer}`).name, `${SCOPE}${layer}`);
  }
  assert.equal(existsSync(path.join(ROOT, "src")), false, "src/ came back");
});

test("no relative import leaves its own package", () => {
  const violations: string[] = [];
  for (const dir of PACKAGE_DIRS) {
    const home = path.join(ROOT, dir) + path.sep;
    for (const file of sourceFiles(path.join(ROOT, dir))) {
      for (const specifier of specifiersOf(file)) {
        if (!specifier.startsWith(".")) continue;
        const target = path.resolve(path.dirname(file), specifier);
        if (!target.startsWith(home)) violations.push(`${path.relative(ROOT, file)} → ${specifier}`);
      }
    }
  }
  // A path into another package's `src/` skips its manifest and its exports,
  // and is the shape a quiet coupling takes — the tests reaching into a
  // provider's files included.
  assert.deepEqual(violations, []);
});

test("every package import is declared in the importer's manifest", () => {
  const violations: string[] = [];
  for (const dir of PACKAGE_DIRS) {
    const { name, deps } = manifestOf(dir);
    for (const file of sourceFiles(path.join(ROOT, dir))) {
      for (const specifier of specifiersOf(file)) {
        if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("node:")) continue;
        const imported = packageNameOf(specifier);
        if (imported === name || builtinModules.includes(imported)) continue;
        if (!deps.has(imported)) violations.push(`${path.relative(ROOT, file)} → ${imported} (not in ${dir}/package.json)`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test("no layer imports from a layer it may not see", () => {
  const violations: string[] = [];
  for (const from of LAYERS) {
    for (const file of sourceFiles(path.join(ROOT, "packages", from))) {
      for (const specifier of specifiersOf(file)) {
        if (!specifier.startsWith(SCOPE)) continue;
        const to = packageNameOf(specifier).slice(SCOPE.length) as Layer;
        if (to !== from && !MAY_IMPORT[from].includes(to)) {
          violations.push(`${path.relative(ROOT, file)} → ${specifier} (${from} may not import ${to})`);
        } else if (from === "builder" && to === "runtime" && !BUILDER_FROM_RUNTIME.includes(specifier)) {
          violations.push(`${path.relative(ROOT, file)} → ${specifier} (the builder takes only the app's page from the runtime)`);
        }
      }
    }
  }
  assert.deepEqual(violations, []);
});

test("no package imports from tests", () => {
  const violations: string[] = [];
  for (const layer of LAYERS) {
    const declared = manifestOf(`packages/${layer}`).deps;
    if (declared.has(`${SCOPE}tests`)) violations.push(`packages/${layer}`);
  }
  assert.deepEqual(violations, []);
});

test("only the map's arcgis/ directory touches the SDK", () => {
  // Everything that decides what a query is lives outside it, against the
  // port, so it can be tested without a browser.
  const violations: string[] = [];
  for (const layer of LAYERS) {
    for (const file of sourceFiles(path.join(ROOT, "packages", layer))) {
      const inside = path.relative(path.join(ROOT, "packages/map/src/arcgis"), file);
      if (!inside.startsWith("..")) continue;
      if (specifiersOf(file).some((specifier) => specifier.startsWith("@arcgis/"))) violations.push(path.relative(ROOT, file));
    }
  }
  assert.deepEqual(violations, []);
});

test("only packages/a2ui touches the official A2UI packages", () => {
  // One place pins their versions and absorbs their changes; the contract
  // tests read them directly, on purpose.
  const violations: string[] = [];
  for (const layer of LAYERS.filter((name) => name !== "a2ui")) {
    for (const file of sourceFiles(path.join(ROOT, "packages", layer))) {
      if (specifiersOf(file).some((specifier) => specifier.startsWith("@a2ui/"))) violations.push(path.relative(ROOT, file));
    }
  }
  assert.deepEqual(violations, []);
});

test("only the surface kernel opens or captures a surface", () => {
  // Opening asks a kept query again (`replay`) and renumbers it; capturing reads how a result was asked (`askedOf`),
  // renumbers it and makes it a saved surface (`checkSavedSurface`). A second path doing any of these would skip the kernel's checks.
  const KERNEL = "packages/app-agent/src/surface-kernel.ts";
  /** Where each is defined, and so may name it. */
  const DEFINED = ["packages/map/src/session.ts", "packages/map/src/results.ts", "packages/definition/src/app-definition.ts"];
  const OPERATIONS = /\.replay\(|\.askedOf\(|\brenamedHandles\b|\brenamedResultsIn\b|\bcheckSavedSurface\(/;
  const violations: string[] = [];
  for (const layer of LAYERS) {
    for (const file of sourceFiles(path.join(ROOT, "packages", layer))) {
      const relative = path.relative(ROOT, file).split(path.sep).join("/");
      if (relative === KERNEL || DEFINED.includes(relative)) continue;
      if (OPERATIONS.test(readFileSync(file, "utf8"))) violations.push(relative);
    }
  }
  assert.deepEqual(violations, []);
});
