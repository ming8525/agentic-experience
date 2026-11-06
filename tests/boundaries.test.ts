/**
 * The one rule that keeps this repository readable: **app and builder do not
 * know about each other.**
 *
 * ```
 * builder ─┐
 *          ├─→ web ─→ core
 * runtime ─┘    ↑
 *          providers
 * ```
 *
 * They are two programs, and everything they agree on is in `web` and `core`.
 * Neither imports a provider: whoever deploys them builds one provider set and
 * hands it to both. The only
 * thing that crosses between them is a saved scope — a serialised contract
 * read back through `parseAppScope`, not a function call. That is the whole
 * point: if the builder could hand the app an in-memory `AppScope`, the path a
 * real app takes on load would never be exercised.
 *
 * Each layer is now a workspace package, and its `package.json` states what it
 * depends on. pnpm enforces part of that and not the rest, which is what this
 * file is for:
 *
 *   - a relative specifier can walk out of one package and into another's
 *     `src/` without any manifest noticing;
 *   - anything the workspace root installs is reachable from every package by
 *     ancestor lookup, declared or not;
 *   - and a declared dependency can still point the wrong way.
 *
 * What keeps `core` free of the browser is its own `tsconfig.json`, which has
 * no DOM library: a `window` there is a type error, and a `react` import is an
 * undeclared dependency below.
 *
 * So the rule is a test, and it reads imports rather than intentions.
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCOPE = "@agentic-workspace/";

type Layer = "core" | "web" | "providers" | "runtime" | "builder";

/** Who each layer is allowed to import from, itself aside. */
const MAY_IMPORT: Record<Layer, readonly Layer[]> = {
  core: [],
  web: ["core"],
  providers: ["core", "web"],
  runtime: ["core", "web"],
  builder: ["core", "web"],
};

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
  // Fixtures moved into `tests/support/` when the two example apps were
  // deleted; a package reaching back for one would mean an app had quietly
  // grown a hand-written scope again.
  assert.deepEqual(violations, []);
});

test("the app's deployable does not ship the builder", () => {
  // Each program is deployed on its own. The builder's deployable carries the
  // runtime, for its preview frame; the reverse would put a builder in front
  // of every end-user.
  assert.equal(manifestOf("apps/app").deps.has(`${SCOPE}builder`), false);
});
