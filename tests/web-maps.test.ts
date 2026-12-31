/**
 * The builder's map picker, as the portal sees it: who is signed in, then
 * their web maps, newest first — with the token in a header and never in a URL.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { fetchThumbnail, searchMyWebMaps, webMapQuery, webMapsById } from "@agentic-workspace/web/portal/web-maps.js";

const TOKEN = "tok-123.secret";
const CHICAGO = "6ff29945e7264bb8a07bf2f6668a0588";

interface Seen {
  readonly url: URL;
  readonly headers: Record<string, string>;
  readonly credentials?: RequestCredentials;
  readonly redirect?: RequestRedirect;
}

function portal(replies: unknown[]) {
  const seen: Seen[] = [];
  const fetch = (async (input: string, init?: RequestInit) => {
    seen.push({ url: new URL(input), headers: (init?.headers ?? {}) as Record<string, string>, ...(init?.credentials ? { credentials: init.credentials } : {}), ...(init?.redirect ? { redirect: init.redirect } : {}) });
    const reply = replies.shift();
    if (reply instanceof Response) return reply;
    return new Response(JSON.stringify(reply), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

test("asks who is signed in, then searches their web maps newest first, with the token only in a header", async () => {
  const { fetch, seen } = portal([
    { username: "merrick_devext" },
    { results: [
      { id: CHICAGO, title: "ChicagoCr", owner: "merrick_devext", modified: 1_700_000_000_000, access: "private", thumbnail: "thumbnail/map.png" },
      { id: "not-an-item-id", title: "dropped" },
    ] },
    new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "Content-Type": "image/png" } }),
  ]);
  const maps = await searchMyWebMaps({ portal: "https://devext.arcgis.com/", token: TOKEN, fetch });

  assert.deepEqual(maps, [{ id: CHICAGO, title: "ChicagoCr", owner: "merrick_devext", modified: 1_700_000_000_000, access: "private", thumbnail: "thumbnail/map.png" }]);
  // A private map's thumbnail: fetched with the header and drawn from the image, never from a URL an <img> would load.
  const image = await fetchThumbnail({ portal: "https://devext.arcgis.com", token: TOKEN, map: maps[0]!, fetch });
  assert.equal(image?.type, "image/png");
  assert.equal(seen[2]!.url.href, `https://devext.arcgis.com/sharing/rest/content/items/${CHICAGO}/info/thumbnail/map.png?v=1700000000000`, "as of when the item was modified, which the portal does not redirect");
  assert.equal(seen[0]!.url.href, "https://devext.arcgis.com/sharing/rest/community/self?f=json");
  const search = seen[1]!.url;
  assert.equal(search.origin + search.pathname, "https://devext.arcgis.com/sharing/rest/search");
  assert.equal(search.searchParams.get("q"), 'type:"Web Map" AND owner:"merrick_devext"');
  assert.equal(search.searchParams.get("sortField"), "modified");
  assert.equal(search.searchParams.get("sortOrder"), "desc");
  assert.equal(search.searchParams.get("num"), "20");
  for (const request of seen) {
    assert.equal(request.headers["X-Esri-Authorization"], `Bearer ${TOKEN}`);
    assert.equal(request.credentials, "omit");
    assert.equal(request.redirect, "error", "the token never follows a redirect");
    assert.ok(!request.url.href.includes(TOKEN), "the token never goes in a URL");
    assert.ok(!request.url.searchParams.has("token"));
  }
});

test("a thumbnail is one file under the item's info, and only an image is drawn", async () => {
  const { fetch, seen } = portal([{ error: { code: 403, message: "no" } }]);
  for (const thumbnail of ["../../community/self", "thumbnail/x.png?token=a", "https://elsewhere.example/x.png", undefined]) {
    assert.equal(await fetchThumbnail({ portal: "https://devext.arcgis.com", token: TOKEN, map: { id: CHICAGO, ...(thumbnail ? { thumbnail } : {}) }, fetch }), null);
  }
  assert.equal(seen.length, 0, "nothing is asked for a name that is not a thumbnail");
  assert.equal(await fetchThumbnail({ portal: "https://devext.arcgis.com", token: TOKEN, map: { id: CHICAGO, thumbnail: "thumbnail/a.png" }, fetch }), null);
});

test("maps are asked for by id in one search, each once and only by what is an id; with none, nothing is asked", async () => {
  const { fetch, seen } = portal([{ results: [{ id: CHICAGO, title: "ChicagoCr", owner: "another" }] }]);
  const search = { portal: "https://devext.arcgis.com", token: TOKEN, fetch };
  assert.deepEqual(await webMapsById(search, ["x OR owner:me"]), []);
  assert.equal(seen.length, 0);
  const other = "0".repeat(32);
  assert.deepEqual((await webMapsById(search, [CHICAGO, other, CHICAGO])).map(({ id, owner }) => [id, owner]), [[CHICAGO, "another"]]);
  assert.equal(seen[0]!.url.searchParams.get("q"), `id:${CHICAGO} OR id:${other}`);
  assert.equal(seen[0]!.headers["X-Esri-Authorization"], `Bearer ${TOKEN}`);
});

test("a keyword is one quoted phrase, so it cannot widen the query", async () => {
  assert.equal(webMapQuery("me", "  crime  "), 'type:"Web Map" AND owner:"me" AND "crime"');
  assert.equal(
    webMapQuery("me", 'x" OR owner:"someone \\'),
    'type:"Web Map" AND owner:"me" AND "x\\" OR owner:\\"someone \\\\"',
  );
  assert.equal(webMapQuery("me", "   "), 'type:"Web Map" AND owner:"me"');
});
