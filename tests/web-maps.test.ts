/**
 * The builder's map picker, as the portal sees it: who is signed in, then
 * their web maps, newest first — with the token in a header and never in a URL.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { PortalSearchError, searchMyWebMaps, webMapQuery } from "@agentic-workspace/web/portal/web-maps.js";

const TOKEN = "tok-123.secret";
const CHICAGO = "6ff29945e7264bb8a07bf2f6668a0588";

interface Seen {
  readonly url: URL;
  readonly headers: Record<string, string>;
  readonly credentials?: RequestCredentials;
}

function portal(replies: unknown[]) {
  const seen: Seen[] = [];
  const fetch = (async (input: string, init?: RequestInit) => {
    seen.push({ url: new URL(input), headers: (init?.headers ?? {}) as Record<string, string>, ...(init?.credentials ? { credentials: init.credentials } : {}) });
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
      { id: CHICAGO, title: "ChicagoCr", owner: "merrick_devext", modified: 1_700_000_000_000, access: "public" },
      { id: "not-an-item-id", title: "dropped" },
    ] },
  ]);
  const maps = await searchMyWebMaps({ portal: "https://devext.arcgis.com/", token: TOKEN, fetch });

  assert.deepEqual(maps, [{ id: CHICAGO, title: "ChicagoCr", owner: "merrick_devext", modified: 1_700_000_000_000, access: "public" }]);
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
    assert.ok(!request.url.href.includes(TOKEN), "the token never goes in a URL");
    assert.ok(!request.url.searchParams.has("token"));
  }
});

test("a keyword is one quoted phrase, so it cannot widen the query", async () => {
  assert.equal(webMapQuery("me", "  crime  "), 'type:"Web Map" AND owner:"me" AND "crime"');
  assert.equal(
    webMapQuery("me", 'x" OR owner:"someone \\'),
    'type:"Web Map" AND owner:"me" AND "x\\" OR owner:\\"someone \\\\"',
  );
  assert.equal(webMapQuery("me", "   "), 'type:"Web Map" AND owner:"me"');
});

test("a portal's error envelope, an HTTP failure and an unknown user each come back as a readable error", async () => {
  const refused = portal([{ error: { code: 498, message: "Invalid token." } }]);
  await assert.rejects(searchMyWebMaps({ portal: "https://devext.arcgis.com", token: TOKEN, fetch: refused.fetch }),
    (error: unknown) => error instanceof PortalSearchError && error.message === "The portal refused who is signed in: Invalid token. (498)." && !error.message.includes(TOKEN));

  const down = portal([new Response("", { status: 502 })]);
  await assert.rejects(searchMyWebMaps({ portal: "https://devext.arcgis.com", token: TOKEN, fetch: down.fetch }), /answered who is signed in with HTTP 502/);

  const nobody = portal([{}]);
  await assert.rejects(searchMyWebMaps({ portal: "https://devext.arcgis.com", token: TOKEN, fetch: nobody.fetch }), /did not say who is signed in/);

  await assert.rejects(searchMyWebMaps({ portal: "http://devext.arcgis.com", token: TOKEN, fetch: nobody.fetch }), /is not a portal address/);
});
