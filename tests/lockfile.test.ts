/**
 * One lockfile.
 *
 * A `node_modules` two package managers have both written loads two copies of
 * `@preact/signals-core`, and the symptom is a renderer that looks like it is
 * not reactive — which is how `AGENTS.md` rule 3 came to be wrong for a day.
 * A second lockfile is how that tree happens, so it fails here.
 *
 * The lockfile is not the whole story, though — it describes the repository,
 * and what the renderer loads is the *tree*. A clean `npm ci` followed by one
 * pnpm invocation leaves `package-lock.json` untouched and the tree broken, so
 * the last test looks at `node_modules` itself and names the fix, because
 * "reactivity is broken" is the most expensive way to find this out.
 *
 * Which invocation, exactly, took three occurrences to establish: **`pnpm dev`**.
 * pnpm 12 installs before `pnpm run <script>` (`verifyDepsBeforeRun`), so a
 * command nobody reads as an install is enough. It was written up as "a stray
 * `pnpm install`" instead, which is why `pnpm run` went unexamined for ten
 * days. What refuses it now is one line in `package.json` — `packageManager`,
 * which a Corepack-shimmed pnpm obeys for every subcommand; these tests are the
 * detector behind it. A `preinstall` guard was tried and removed: `preinstall`
 * runs before *the project's dependencies* are installed, so it never fires for
 * `pnpm add <pkg>` — nor for `npm install <pkg>` or `npm ci`, which is how one
 * can tell it is the hook's scope rather than a pnpm defect.
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const LOCKFILES = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "bun.lock",
];

test("exactly one lockfile, and it is npm's", () => {
  const present = LOCKFILES.filter((name) => existsSync(`${ROOT}${name}`));
  assert.deepEqual(present, ["package-lock.json"]);
});

test("the lockfile agrees with package.json", () => {
  // `npm ci` refuses outright when these disagree, so a stale lockfile is a
  // repository that cannot be installed rather than one that installs wrongly.
  const manifest = JSON.parse(readFileSync(`${ROOT}package.json`, "utf8")) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  const lock = JSON.parse(readFileSync(`${ROOT}package-lock.json`, "utf8")) as {
    packages: Record<string, { version?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }>;
  };
  const root = lock.packages[""]!;

  assert.deepEqual(root.dependencies, manifest.dependencies);
  assert.deepEqual(root.devDependencies, manifest.devDependencies);

  for (const [name, wanted] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
    const installed = lock.packages[`node_modules/${name}`]?.version;
    assert.equal(installed, wanted, `${name} is pinned to ${wanted} but locked at ${installed}`);
  }
});

/** Every `@preact/signals-core` directory physically present in the tree. */
function signalsCopies(dir: string, found: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry);
    // `lstat`: a pnpm tree is mostly symlinks, and following them would count
    // the same directory several times over.
    let stats;
    try {
      stats = statSync(full, { throwIfNoEntry: false });
    } catch {
      continue;
    }
    if (!stats?.isDirectory()) continue;
    if (entry === "signals-core" && path.basename(dir) === "@preact") found.push(full);
    else if (entry !== ".bin") signalsCopies(full, found);
  }
  return found;
}

test("node_modules was written by one package manager", (t) => {
  if (!existsSync(`${ROOT}node_modules`)) return t.skip("nothing installed");

  const npm = existsSync(`${ROOT}node_modules/.package-lock.json`);
  const pnpm = existsSync(`${ROOT}node_modules/.pnpm`);
  assert.ok(
    !(npm && pnpm),
    "node_modules holds both npm's .package-lock.json and pnpm's store."
    + " Run: rm -rf node_modules && npm ci",
  );

  // The symptom itself, in case some other pair of managers finds a new way
  // to produce it: two instances of the signals library cannot see each
  // other's writes, and a bound node silently stops tracking data.
  const copies = signalsCopies(`${ROOT}node_modules`);
  assert.equal(
    copies.length,
    1,
    `@preact/signals-core is installed ${copies.length} times:\n  ${copies.join("\n  ")}\n`
    + "Two instances cannot see each other's signals. Run: rm -rf node_modules && npm ci",
  );
});
