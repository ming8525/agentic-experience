/**
 * One lockfile, and one copy of each library whose identity matters.
 *
 * A `node_modules` two package managers have both written loads two copies of
 * `@preact/signals-core`, and the symptom is a renderer that looks like it is
 * not reactive — which is how `AGENTS.md` rule 3 came to be wrong for a day.
 * This repository uses pnpm; a second lockfile is how a mixed tree happens.
 *
 * A workspace finds a second way. pnpm resolves an optional peer from the
 * nearest tree that has it, so one package that also depends on the ui
 * packages (which bring zod 3) got its own `openai` → `@langchain/core` →
 * `deepagents` chain, beside everyone else's on zod 4. Two `@langchain/core`
 * instances means a message built by one fails `instanceof` in the other. The
 * fix is a pinned `zod` in that package; this is what notices the next one.
 *
 * Read from the lockfile rather than `node_modules/.pnpm`, which keeps a
 * directory for a variant the lockfile no longer resolves.
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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

/** Libraries that break when two instances load: by identity, not by version. */
const SINGLETONS = ["@preact/signals-core", "@langchain/core", "deepagents"];

test("exactly one lockfile, and it is pnpm's", () => {
  const present = LOCKFILES.filter((name) => existsSync(`${ROOT}${name}`));
  assert.deepEqual(present, ["pnpm-lock.yaml"]);
});

for (const name of SINGLETONS) {
  test(`the lockfile resolves one ${name}`, () => {
    // Two YAML documents: pnpm's own `packageManager` install, then the
    // project's. Only the one with a `settings:` block is ours.
    const project = readFileSync(`${ROOT}pnpm-lock.yaml`, "utf8")
      .split(/^---$/m)
      .find((document) => /^settings:$/m.test(document))!;
    const snapshots = project.slice(project.indexOf("\nsnapshots:\n"));
    const variants = snapshots
      .split("\n")
      .filter((line) => line.startsWith(`  ${name}@`) || line.startsWith(`  '${name}@`))
      .map((line) => line.trim().replace(/^'|'?:.*$/g, ""));
    assert.equal(
      variants.length,
      1,
      `${name} resolves ${variants.length} ways:\n  ${variants.join("\n  ")}\n`
      + "Two instances cannot see each other's state. Find the importer with the odd peer in pnpm-lock.yaml.",
    );
  });
}
