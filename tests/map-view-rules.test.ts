/**
 * The two decisions the port makes against a service and a view, kept pure so
 * they are checked without either: what scale to zoom to, and when a short
 * page means the service cut its answer.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { fetchUpTo, type Page } from "@agentic-workspace/map/paging.js";
import { zoomScale } from "@agentic-workspace/map/zoom.js";

const ANY_SCALE = { minScale: 0, maxScale: 0 };

test("a single point keeps the scale the user is at", () => {
  assert.equal(zoomScale(null, 2_000_000, ANY_SCALE), 2_000_000);
  assert.equal(zoomScale(null, 5_000, ANY_SCALE), 5_000);
});

test("several features are fitted", () => {
  assert.equal(zoomScale(120_000, 2_000_000, ANY_SCALE), 120_000);
});

test("the scale is kept inside the layer's visible range, one level in", () => {
  const visible = { minScale: 500_000, maxScale: 1_000 };
  assert.equal(zoomScale(null, 9_000_000, visible), 250_000, "too far out: in to the range");
  assert.equal(zoomScale(4_000_000, 300_000, visible), 250_000, "a fit too far out as well");
  assert.equal(zoomScale(200, 300_000, visible), 2_000, "too far in: out to the range");
  assert.equal(zoomScale(null, 300_000, visible), 300_000, "inside it: kept");
});

test("a range narrower than two levels lands in its middle", () => {
  const narrow = { minScale: 40_000, maxScale: 20_000 };
  assert.equal(Math.round(zoomScale(null, 1_000_000, narrow)), 28_284);
  assert.equal(zoomScale(null, 30_000, narrow), 30_000);
});

function service(total: number, cutAt: number) {
  const asked: (number | undefined)[] = [];
  const fetch = async (num: number | undefined): Promise<Page<number>> => {
    asked.push(num);
    const all = Array.from({ length: total }, (_, index) => index);
    const limit = num === undefined ? total : Math.min(num, cutAt);
    return { rows: all.slice(0, limit), exceededTransferLimit: limit < total };
  };
  return { asked, fetch };
}

test("a service that answers in full is asked once, with the count", async () => {
  const { asked, fetch } = service(455, Infinity);
  assert.equal((await fetchUpTo(200, fetch)).length, 200);
  assert.deepEqual(asked, [200]);
});

test("fewer rows than exist is not a short page when that is all there are", async () => {
  const { asked, fetch } = service(30, Infinity);
  assert.equal((await fetchUpTo(200, fetch)).length, 30);
  assert.deepEqual(asked, [200]);
});

test("a short page that says there were more is asked again without the count, and cut", async () => {
  const { asked, fetch } = service(455, 96);
  assert.equal((await fetchUpTo(200, fetch)).length, 200);
  assert.deepEqual(asked, [200, undefined]);
});
