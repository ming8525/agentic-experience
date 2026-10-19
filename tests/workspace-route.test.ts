import assert from "node:assert/strict";
import test from "node:test";
import { resolveWorkspacePath, workspaceRoutes } from "../src/workspace-route.js";

for (const { path, label } of workspaceRoutes) {
  test(`${path}: canonical deep link stays on ${label} without replacing history`, () => {
    assert.deepEqual(resolveWorkspacePath(path), { route: path, replace: false });
  });
  for (const suffix of ["/", "///"]) {
    test(`${path}${suffix}: trailing slashes replace with the canonical path`, () => {
      assert.deepEqual(resolveWorkspacePath(`${path}${suffix}`), { route: path, replace: true });
    });
  }
}

for (const path of ["/", "", "/unknown", "/builder/child", "/app/child", "/APP", "/%61pp", "//app"]) {
  test(`${JSON.stringify(path)}: root or unknown application path replaces with /builder`, () => {
    assert.deepEqual(resolveWorkspacePath(path), { route: "/builder", replace: true });
  });
}

test("normalization is idempotent and query/fragment are not route state", () => {
  for (const input of ["/", "/unknown?source=link#main-heading", "/builder/", "/app/?source=link#main-heading"]) {
    const url = new URL(input, "https://workspace.example.test");
    const normalized = resolveWorkspacePath(url.pathname);
    assert.deepEqual(resolveWorkspacePath(normalized.route), { route: normalized.route, replace: false });
    assert.equal(normalized.route, url.pathname.startsWith("/app/") ? "/app" : "/builder");
  }
});
