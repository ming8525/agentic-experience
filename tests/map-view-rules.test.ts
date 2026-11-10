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

test("a single point keeps the user's scale, several are fitted, and either is kept one level inside the layer's visible range", () => {
  assert.equal(zoomScale(null, 2_000_000, ANY_SCALE), 2_000_000);
  assert.equal(zoomScale(120_000, 2_000_000, ANY_SCALE), 120_000);
  const visible = { minScale: 500_000, maxScale: 1_000 };
  assert.equal(zoomScale(null, 9_000_000, visible), 250_000, "too far out: in to the range");
  assert.equal(zoomScale(4_000_000, 300_000, visible), 250_000, "a fit too far out as well");
  assert.equal(zoomScale(200, 300_000, visible), 2_000, "too far in: out to the range");
  assert.equal(zoomScale(null, 300_000, visible), 300_000, "inside it: kept");
  // A range narrower than two levels lands in its middle.
  assert.equal(Math.round(zoomScale(null, 1_000_000, { minScale: 40_000, maxScale: 20_000 })), 28_284);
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

test("a short page that says there were more is asked again without the count and cut; a full answer is asked once", async () => {
  const cut = service(455, 96);
  assert.equal((await fetchUpTo(200, cut.fetch)).length, 200);
  assert.deepEqual(cut.asked, [200, undefined]);
  for (const total of [455, 30]) {
    const whole = service(total, Infinity);
    assert.equal((await fetchUpTo(200, whole.fetch)).length, Math.min(total, 200));
    assert.deepEqual(whole.asked, [200], "fewer rows than asked is not a short page when that is all there are");
  }
});
