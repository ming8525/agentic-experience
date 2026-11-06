import assert from "node:assert/strict";
import test from "node:test";

import { isPreview } from "@agentic-workspace/web/model/connection-bridge.js";

type Frame = Parameters<typeof isPreview>[0];

const at = (origin: string) => ({ origin }) as Location;

function frame(origin: string, parent?: { origin: string } | "cross-origin"): Frame {
  const self = { location: at(origin) } as { location: Location; parent: Window };
  if (parent === undefined) self.parent = self as unknown as Window;
  else if (parent === "cross-origin") {
    self.parent = { get location(): Location { throw new DOMException("Blocked a frame", "SecurityError"); } } as Window;
  } else self.parent = { location: at(parent.origin) } as Window;
  return self as unknown as Frame;
}

test("a top-level page is not a preview", () => {
  assert.equal(isPreview(frame("http://127.0.0.1:5175")), false);
});

test("a frame under a same-origin parent is the builder's preview", () => {
  assert.equal(isPreview(frame("http://127.0.0.1:5174", { origin: "http://127.0.0.1:5174" })), true);
});

test("a frame under another origin signs in for itself instead of waiting", () => {
  // `serveConnection` would never answer it, so a preview here would wait forever.
  assert.equal(isPreview(frame("http://127.0.0.1:5175", "cross-origin")), false);
  assert.equal(isPreview(frame("http://127.0.0.1:5175", { origin: "https://elsewhere.example" })), false);
});
