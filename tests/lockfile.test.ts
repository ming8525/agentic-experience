/**
 * One lockfile, and one copy of the signals library.
 *
 * A `node_modules` two package managers have both written loads two copies of
 * `@preact/signals-core`, and the symptom is a renderer that looks like it is
 * not reactive — which is how `AGENTS.md` rule 3 came to be wrong for a day.
 * This repository uses pnpm; a second lockfile is how a mixed tree happens.
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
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

test("exactly one lockfile, and it is pnpm's", () => {
  const present = LOCKFILES.filter((name) => existsSync(`${ROOT}${name}`));
  assert.deepEqual(present, ["pnpm-lock.yaml"]);
});

test("node_modules holds one @preact/signals-core", (t) => {
  if (!existsSync(`${ROOT}node_modules/.pnpm`)) return t.skip("not a pnpm install");

  const copies = readdirSync(`${ROOT}node_modules/.pnpm`).filter((entry) => entry.startsWith("@preact+signals-core@"));
  assert.equal(
    copies.length,
    1,
    `@preact/signals-core is installed ${copies.length} times: ${copies.join(", ")}\n`
    + "Two instances cannot see each other's signals. Run: rm -rf node_modules && pnpm install",
  );
});
