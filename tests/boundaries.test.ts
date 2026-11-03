/**
 * The one rule that keeps this repository readable: **app and builder do not
 * know about each other.**
 *
 * ```
 * builder ─┐
 *          ├─→ providers ─→ shared
 * app     ─┘
 * ```
 *
 * They are two programs with two entry points, and everything they agree on is
 * in `shared/`. The only thing that crosses between them is a saved scope — a
 * serialised contract read back through `parseAppScope`, not a function call.
 * That is the whole point: if the builder could hand the app an in-memory
 * `AppScope`, the path a real app takes on load would never be exercised.
 *
 * A rule like that is a comment until something fails when it is broken, and
 * the failure has to come before the import graph is tangled again rather than
 * after. So it is a test, and it reads imports rather than intentions.
 *
 * It is also deliberately not a lint plugin or a workspace of four
 * `package.json` files. The directories are already the design; this is the
 * part of a workspace that was actually load-bearing, at about a hundredth of
 * the cost. Promoting it later is a change of paths, not of structure.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

type Layer = "shared" | "providers" | "app" | "builder";

/** Who each layer is allowed to import from, itself aside. */
const MAY_IMPORT: Record<Layer, readonly Layer[]> = {
  shared: [],
  providers: ["shared"],
  app: ["shared", "providers"],
  builder: ["shared", "providers"],
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

function layerOf(file: string): Layer | undefined {
  const [first] = path.relative(SRC, file).split(path.sep);
  return first === "shared" || first === "providers" || first === "app" || first === "builder"
    ? first
    : undefined;
}

/** Every relative specifier in a file, as a repo-relative path. */
function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const found: string[] = [];
  for (const match of text.matchAll(/(?:from|import)\s+["'](\.[^"']*)["']/g)) {
    const spec = match[1]!.split("?")[0]!;
    found.push(path.resolve(path.dirname(file), spec));
  }
  return found;
}

test("every file sits in one of the four layers", () => {
  const stray = sourceFiles(SRC).filter((file) => layerOf(file) === undefined);
  assert.deepEqual(stray.map((file) => path.relative(SRC, file)), [], "a file outside the four layers");
});

test("no layer imports from a layer it may not see", () => {
  const violations: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const from = layerOf(file)!;
    for (const target of importsOf(file)) {
      const to = layerOf(target);
      if (to === undefined || to === from) continue;
      if (!MAY_IMPORT[from].includes(to)) {
        violations.push(`${path.relative(SRC, file)} → ${path.relative(SRC, target)} (${from} may not import ${to})`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test("nothing in src imports from tests", () => {
  const violations: string[] = [];
  for (const file of sourceFiles(SRC)) {
    for (const target of importsOf(file)) {
      if (target.includes(`${path.sep}tests${path.sep}`)) {
        violations.push(`${path.relative(SRC, file)} → ${target}`);
      }
    }
  }
  // Fixtures moved into `tests/support/` when the two example apps were
  // deleted; a src file reaching back for one would mean an app had quietly
  // grown a hand-written scope again.
  assert.deepEqual(violations, []);
});
