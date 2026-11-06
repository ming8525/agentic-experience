# Agentic Workspace

Conversational map apps with generated UI:

```
an app   = a web map + what the app is for
end-user → conversation → map operations on the main map
                        + answers drawn as A2UI in the chat
```

The goal is that a user can get map work done by talking — ask about the data, find and
locate features, filter what the map shows — and that each answer is drawn as UI rather than
only written as text. See [`AGENTS.md`](AGENTS.md) for the decisions and the rules.

## Current status

Steps 1–3 of the map direction are done: a map app, its conversation, and a builder that
binds one.

- **Sign in first.** Everything is one page, and signing in is its own screen in front of
  it (`/login`); the sign-in then holds while you move between the builder and apps.
- **The builder** (`/build`): the header holds the app's title, its map (a picker listing
  your web maps on the signed-in portal, or an item id), whether it is saved, Save and Open
  app. On the left, a conversation writes what the app is for (tools `setTitle`, `setIntent`),
  with the current title and intent shown above it; on the right, the app itself as its
  preview, its chat behind "Try the app". **An app is saved as**
  `{ id, version: 1, savedAt, definition: { title, map: { portal, itemId }, intent } }` —
  nothing about the map's contents — in this browser's `localStorage`. An app whose portal
  is not the signed-in one is refused with both named, not loaded.
- **The main map** loads the app's web map (`@arcgis/core` 5.2.0).
- **The chat** beside it talks to a model with five map tools — `queryFeatures`,
  `getFieldValues`, `setLayerFilter`, `clearLayerFilter`, `zoomTo` — and every answer that
  draws gets its own A2UI surface in the transcript.
- **Buttons in an answer** zoom to a feature or set/clear a filter directly on the map, with
  no model call, or send a follow-up question (`ask`).
- **Pages:** `/` the apps saved in this browser, `/build[?app=id]` the builder, `/?app=id` an
  app, `/?webmap=<item id>&intent=…` a map tried without saving one.

The previous capability/provider/scope design, its food and places samples, and the
scope-designing builder were removed; they are on a remote backup branch.

```
packages/core       the scoped A2UI catalog and its checks, the model transport. No DOM.
packages/web        sign-in, in-page navigation, the portal's web map search, page chrome
packages/map        what a conversation can do to a map. Only src/arcgis/ touches the SDK.
packages/runtime    the app: map + chat, the turn runner, the map agent and its prompt,
                    the app definition and its store, ChatView (shared with the builder)
packages/builder    the builder page and its conversation (setTitle, setIntent), the map
                    picker, the apps list.
                    The runtime never imports it.
apps/app            the one deployable: routes, and the sign-in shared by every page
tests               node:test, no browser; a fake map port and a scripted model
```

## Run

Node `^20.19.0 || >=22.12.0`, pnpm only.

```sh
pnpm install
pnpm dev          # http://127.0.0.1:5175/ → sign in → New app
pnpm test
pnpm typecheck
pnpm build
pnpm preview      # http://127.0.0.1:4175
```

The sample web map is **ChicagoCr** on `devext.arcgis.com`: one point layer of 134 crimes
(2010–2015), 21 fields with truncated, un-aliased names (`Primary_Ty`, `Location_D`) and a
string `Arrest` field (`'TRUE'`/`'FALSE'`). Its item id is
`6ff29945e7264bb8a07bf2f6668a0588`; pick it in the builder (or paste the id), or open
`/?webmap=6ff29945e7264bb8a07bf2f6668a0588` to try it unsaved.

Every path serves `index.html` (Vite's SPA fallback does this in dev and preview; a static
host needs the same rewrite). Navigation inside the page never reloads it.

Servers bind to `127.0.0.1` and fail on an occupied port. No `.env` is required.
`@vaadin/vaadin-usage-statistics` (a usage-telemetry postinstall under `@arcgis/core`) is
denied in `pnpm-workspace.yaml`.

## Model connection

Sign in on the sign-in screen. The default is **GPT-6 Astra** on `devext.arcgis.com`;
profiles are in [`packages/web/src/model/connection-config.ts`](packages/web/src/model/connection-config.ts).

The Portal must have the exact callback registered — `http://127.0.0.1:5175/oauth-callback.html`
(dev) and `:4175` (preview) — and support PKCE S256 with browser token exchange and CORS.
The access token lives only in page memory: never in storage, logs, source or env files,
and it is not refreshed. Reloading the page signs you out — including a Vite full reload, which
is why non-component exports are kept out of `AppPage.tsx`. An expired or rejected token sends
you to the sign-in screen and back, and the conversation on the page is lost.

Requests are `POST {baseURL}/responses` with `store:false`, no streaming, no `include`, and
reasoning items stripped from replayed history; [`AGENTS.md`](AGENTS.md) explains why the
transport replays no reasoning.

## Verification

**Automated:** 180/180 tests pass (`pnpm test`), `pnpm typecheck` is clean, `pnpm build`
succeeds. The map session is tested against a fake port; turns against a scripted model and
a headless A2UI surface; the app store against an in-memory `Storage`; the web map search
against a fake `fetch`. Seven rules were checked by mutation — folding the layer filter into
queries, refusing bindings to another turn's result, ingesting data before components, the
runtime never importing the builder, an ungrouped statistic carrying no record count, the
builder's tools refusing with no map open, and refusing an app on another portal — and each
mutation fails a test.

**Live** (2026-11-06, GPT-6 Astra, ChicagoCr, driven through the real UI with Playwright
after a human sign-in; one run each, so observations rather than rates):

| Request | What the model did | Result | Model requests / time |
| --- | --- | --- | --- |
| 哪种犯罪最多？按年份呢？ | two grouped statistics queries | ranking and per-year breakdown drawn in the chat; numbers match the data (ROBBERY 59, BATTERY 53, ASSAULT 22) | 4 / 27 s |
| 2015 年的抢劫案在哪？ | `getFieldValues` for the exact value, then a feature query | 3 features highlighted and zoomed to; a list with a locate button per row | 4–5 / 26–27 s |
| click a row's locate button | — | zoomed to and highlighted that one feature; no model call | 0 |
| 只显示没有逮捕的 | `getFieldValues`, `setLayerFilter` | filter applied, a clear-filter button drawn; clicking it cleared the filter with no model call | 4 / 33 s |
| 在所有案件里，只显示没有逮捕的 | `getFieldValues`, `setLayerFilter` | `Arrest = 'FALSE'`, 105 of 134 drawn | 4 / 24 s |

**Builder** (same day, same model, same sign-in held across every page):

| Step | Result |
| --- | --- |
| `/build?app=…` while signed out | sent to `/login?next=…`, and back to the builder after signing in |
| open ChicagoCr, save | stored as above; the list, Edit and Open all read it back; a missing id and a damaged record each say what is wrong |
| Draft from the map, note "给社区民警用" | 6.4 s, one call; a Chinese intent about distribution, type, time and arrest, with no field names, ending with a caution that records are not risk |
| open the saved app, "一共有多少起案件？哪种最多？" | no second sign-in; 134 in total, ROBBERY 59 first; 41 s, because two ungrouped count queries failed first (below) |
| Sign out | back to `/login?next=/?app=…` |
| same question, after the fix below, signed in again | an ungrouped total (134) then a grouped count, both first time; 29 s |

**Builder, with a header, map picker and conversation** (same day, rerun after the earlier
builder above was replaced):

| Step | Result |
| --- | --- |
| "给社区民警用，写个草稿" with no map open | told to pick a map with the Map button; 6 s |
| Map picker | listed the signed-in user's web maps on devext (the `X-Esri-Authorization` header was accepted cross-origin); non-public ones marked |
| pick ChicagoCr, same request | `setIntent` (160 characters, Chinese, no field names) and `setTitle`; the summary card and header title followed; 13 s |
| preview chat | collapsed behind "Try the app" (after a CSS fix: `hidden` lost to `display: flex`); expanded, "2015 年有多少起抢劫？" → 3, 23 s; hidden and reopened, the conversation was still there |
| Save / edit the title | header went Not saved yet → Saved → Unsaved changes; Open app is inert until saved |
| Open app, "哪种犯罪最多？" | chat open with no toggle, through `ChatView`; ROBBERY 59 first |
| `?webmap=…&portal=https://www.arcgis.com` | refused, naming both portals, with Sign out |

Every surface was accepted on its first submission. Three things worth knowing:

- **Context carried into an ambiguous request.** Right after the 2015-robberies answer,
  "只显示没有逮捕的" was filtered as `Year = 2015 AND Primary_Ty = 'ROBBERY' AND Arrest = 'FALSE'`
  (3 features), not all unarrested crimes. Defensible, but not what was meant; saying "在所有案件里"
  gave the expected 105. Not addressed.
- **"How many in total" failed twice before it worked.** An ungrouped count went out with
  `resultRecordCount=200`, which the hosted service refuses ("Unable to perform query"); the
  model recovered by grouping. Fixed — a statistic with no `groupBy` now carries no record
  count or order — pinned by a test, and rerun live (both queries succeeded first time).
- **A button click did nothing** until clicks were taken from the runtime's `onAction` rather
  than from `UIAgentSurface`'s prop. Fixed; the cause in the prop path is not understood.

## Dependencies

`deepagents/browser` is the agent harness; its browser entry needs the `process.platform`
define and the bare-`path` alias in [`vite-preset.ts`](packages/web/src/vite-preset.ts), and
`@arcgis/core` then needs `process.env.ESRI_INTERNAL` defined (otherwise a blank page in dev).

The main chunk is ~2.98 MB (~845 kB gzipped); the ArcGIS SDK loads in its own lazy chunks.
Code splitting the agent harness is the obvious later fix.

`tests/lockfile.test.ts` fails on a second lockfile, or when `@preact/signals-core`,
`@langchain/core` or `deepagents` resolves more than one way — two instances of any of them
cannot see each other's state.
