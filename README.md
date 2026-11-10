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
  draws gets its own A2UI surface in the transcript. A query can be restricted by place
  (`spatial`: inside, through, near or bordering features of a layer, an earlier result, or
  the view), ask for the top features of each group (`top`), count per area of another layer
  (`groupByArea`), or look past a filter without clearing it (`ignoreFilter`).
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
e2e                 Playwright in Chromium: sign-in, model and map services stubbed
```

## Run

Node `^20.19.0 || >=22.12.0`, pnpm only.

```sh
pnpm install
pnpm dev          # http://127.0.0.1:5175/ → sign in → New app
pnpm test
pnpm typecheck
pnpm e2e          # Playwright, stubbed; not part of pnpm test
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

## End-to-end

`pnpm e2e` runs seven Playwright journeys in Chromium against a Vite server of its own on
`:5186` (a `pnpm dev` on :5175 is left alone). First time: `pnpm --filter @agentic-workspace/e2e exec playwright install chromium`.
Nothing leaves the machine and no credential is needed:

- **Sign-in:** a made-up credential is seeded into `sessionStorage` before the page loads.
- **Model:** `POST …/responses` is answered from a per-test script in the Responses wire format
  (each response carries a reasoning item); the tests read what the app sent back — tool
  outputs, no `include`, no replayed reasoning, the token header.
- **Map:** the portal item and data, the layer's `?f=json` and its `/query` come from
  `e2e/fixtures` (cut down from ChicagoCr); the SDK's CDN assets are served from the installed
  `@arcgis/core`; every other outside request is aborted. The fixture's capabilities are
  changed per test (`supportsOutFieldSQLExpression`, `supportsStatistics`).

Covered: a stored sign-in survives a reload; no sign-in redirects to `/login?next=…`; a feature
query drawn as bound rows, whose locate button zooms with no model call; a SQL-expression
statistic sent as `MAX(<expression>) DESC`; a calculated column sent as `<expr> AS <name>`, and
refused to the model where the layer does not advertise it; a layer lacking a baseline
capability stops the map.

**Live tier** (`E2E_LIVE=1 pnpm e2e`): one smoke test, headed, against the dev server on
:5175 (the registered callback; started if not running). You sign in in the popup; it then
asks the real model about ChicagoCr and expects 134. Traces, videos and screenshots are off,
no storage state is saved, and `e2e/test-results/` is ignored by git.

## Model connection

Sign in on the sign-in screen. The default is **GPT-6 Astra** on `devext.arcgis.com`;
profiles are in [`packages/web/src/model/connection-config.ts`](packages/web/src/model/connection-config.ts).

The Portal must have the exact callback registered — `http://127.0.0.1:5175/oauth-callback.html`
(dev) and `:4175` (preview) — and support PKCE S256 with browser token exchange and CORS.
The credential (access and refresh token, with their expiries) is kept under one key in the
tab's `sessionStorage` — never in a URL, log, source or env file — so a reload, including a Vite
full reload, stays signed in, though the conversation on the page is lost; closing the tab
forgets it. The access token is refreshed a minute before it expires, and once when the model
service refuses it, while the Portal's refresh token lasts. A failed refresh, signing out, or
changing the Portal clears it and sends you to the sign-in screen and back. Checked live on devext,
2026-11-09: a 30-minute access token and a 60-minute refresh token; a reload kept the
sign-in; a reload with the access token marked expired refreshed it (`grant_type=refresh_token`,
200) and the model accepted the new token. devext did not rotate the refresh token, so a
session ends an hour after sign-in (`expiration` in `portal.ts`).

Requests are `POST {baseURL}/responses` with `store:false`, no streaming, no `include`, and
reasoning items stripped from replayed history; [`AGENTS.md`](AGENTS.md) explains why the
transport replays no reasoning.

## Verification

**Automated:** 72/72 tests pass (`pnpm test`), 8/8 stubbed browser journeys pass
(`pnpm e2e`, ~8 s, unchanged over 5 repeats), `pnpm typecheck` is clean, `pnpm build`
succeeds. The map session is tested against a fake port; turns against a scripted model and
a headless A2UI surface; the app store against an in-memory `Storage`; the web map search
against a fake `fetch`. Seven rules were checked by mutation — folding the layer filter into
queries, refusing bindings to another turn's result, ingesting data before components, the
runtime never importing the builder, an ungrouped statistic carrying no record count, the
builder's tools refusing with no map open, refusing an app on another portal, quoting a
group's value in the where clause the session writes for `top`, and ordering by a field
whose name is not an identifier — and each mutation fails a test.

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

**A second web map:** USA_FeatureLayers (`59e29124…`, devext): states, highways, cities
(3557, over the service's page of 1000), Atlanta parcels with a coded domain, mixing two
MapServer layers and two hosted ones. Seventeen questions were run as a baseline with the
tools above minus the four additions, then the failures again after them. Answers were
checked against the services directly.

| Request | Baseline | After (2026-11-09, generic descriptions) |
| --- | --- | --- |
| 一共有多少个城市 / 人口最多的 10 个 / 各大区人口 / 显示所有州府 | right; 10–32 s | — |
| 收费公路有多少条 / 有许可证的地块 / 2024 年以后的地块 / 当前视图里的城市 | right (111, 76 by the coded value, 1, 0); 11–43 s | — |
| 只显示德州的城市 → 其中人口最多的 | 205, then Houston | — |
| 哪些高速公路经过科罗拉多州 | declined: no spatial query | checked the state's value, then `spatial` intersects → I-25, I-70, I-76; 5 / 24 s |
| 和内华达州接壤的州 | declined | `touches` → AZ, CA, ID, OR, UT; 4 / 17 s |
| I-80 附近 20 英里内的城市 | declined | 20-mile buffer → 455, 200 kept; the service's short page (96, flagged) was refetched; 4 / 18 s |
| 每个州有多少条高速 | declined | `groupByArea` over the states, one call; 3 / 17 s |
| 每个州人口最多的城市 | right, but paged statistics five times and retyped 51 values into a where clause; 9 / 87 s | `top` → the same 51; 3 / 21 s |
| 哪个州面积最大 | `ss6.gdb.States.area` refused as not an identifier; worked around; 4 / 27 s | ordered by it directly → Alaska; 2 / 11 s |
| 只显示州府城市, then 加州人口超过 50 万的城市 | cleared the user's filter to answer | `ignoreFilter`; LA, San Diego, San Jose, San Francisco, the filter kept; 4 / 16 s |

The first "After" run had tool descriptions with examples from this map
(`state_name = 'Colorado'`, "the largest city of each state"); the column above is the rerun
with those removed (`tests/no-map-names.test.ts`), and every question was answered on the
first call. Every declined baseline question said why and what the data could answer
instead; none was answered from general knowledge.

Three defects were found against these services, each fixed for any service:

- **A short page.** The MapServer answered a buffered query asking for 200 rows with 96 of
  455, flagged `exceededTransferLimit`. A short, flagged page is now asked again without the
  count; a service that answers properly is asked once.
- **A doubled id.** `objectid` listed twice in `outFields` returned no id at all, so every
  locate button zoomed to nothing. The id is asked once, and a list binding a column the rows
  lack is refused at submission.
- **Zoom measured in the wrong units.** With the fixed point scale replaced by a rule (fit
  several features; pan to one at the current scale; stay inside the layer's scale range),
  five Texas cities zoomed to the deepest level: the MapServer's extent was in degrees and
  the view's in metres. The extent is now projected to the view before it is measured.
  Rerun: the same five cities fit El Paso to Houston with a margin (level 7), and clicking
  one city panned to it at level 7.

**A third web map, fields with no meaning attached:** USA Census states (`f950e17…`,
devext), one MapServer layer of 52 fields, every alias equal to its name, most of them
abbreviations. It fits the inline schema (about 2k of 16k characters), so it tests reading
fields, not ranking them. 2026-11-09, same model, checked against the service:

| Request | Result |
| --- | --- |
| 哪个州的单亲父亲家庭最多 | `MHH_CHILD` → California, 292,346; 2 / 21 s |
| 美洲原住民人口最多的州 | `AMERI_ES` → California, 333,346; 2 / 16 s |
| 平均农场面积最大的州，单位是什么 | `AVG_SIZE97` → Arizona, 4,379; said the data does not give the unit; 2 / 15 s |
| 65 岁以上人口占比最高的 5 个州 | right (FL 17.57%, PA, WV, IA, ND), but: an expression in `orderBy` was refused as a field, so it narrowed with `AGE_65_UP > POP2000 * 0.145` thresholds, listed the rows by count, and wrote the percentages into its sentence by hand; 6 / 53 s |
| 只显示人口密度超过每平方英里 500 的州 | `POP07_SQMI > 500`, the later of two years, said so → 6 of 51; 3 / 18 s |
| 新英格兰地区各州的人口 | checked `SUB_REGION`'s values, `ignoreFilter` past the density filter, `POP2007` → six states; 4 / 23 s |

Unexplained field names were not the problem here, though this is a well-known dataset a
model has likely seen; a unit no field states was answered honestly as unknown. What did
go wrong is a value derived from two fields — a share, a per-capita rate, a density not
stored. Nothing let a query rank by one, so the model guessed thresholds and did the
arithmetic itself.

Since then a statistic or an order may be a SQL expression, where the layer's service says
it evaluates them. Asked again in English ("Which 5 states have the highest share of people
aged 65 and over?"): one statistics query, `max` of `CAST(AGE_65_UP AS FLOAT) / POP2000 * 100`
per `STATE_NAME`, ordered by it (sent as `MAX(…) DESC`), gave the same five states with the
shares bound in the answer; 4 / 19 s. Two things remain: the shares were drawn unrounded
(17.566829681396484%), and to highlight the states the model queried them again by
retyping their names, because a statistics row has no feature to point at.

A feature query may now also carry such a value as a column (`"<expression> AS <name>"` in
`outFields`) and order by it, where the layer's service advertises
`supportsOutFieldSQLExpression`; the Census MapServer does not, and is refused. On
USA_FeatureLayers' hosted parcels, "Which 5 parcels have the highest ratio of legal area to
mapped shape area? Show the ratio." went out as `Legal_Area / Shape__Area AS area_ratio`,
ordered by the expression (the service refuses ordering by the column's name). The first
five held two parcels with no legal area, so the model asked again with
`Legal_Area IS NOT NULL`: three parcels, ratios bound, highlighted, matching the service;
2 queries, 4 / 26 s.

A statistics row now names its features: each row carries `ref` (`r1/2`), and `zoomTo` and
`setLayerFilter` take it, or a whole result (its kept rows), so acting on a group needs no
retyped value. Rerun 2026-11-10 on the Census map, in Chinese, "65岁以上人口占比最高的5个州，
每行可以在地图上定位": a calculated column was tried first and refused (MapServer), then one
statistics query; a locate button per row bound to `ref`; 4 / 49 s. Clicking Pennsylvania's:
no model call; the session wrote `(POP2000 > 0) AND (STATE_NAME = 'Pennsylvania')` and sent a
count, the ids and the extent; one state highlighted and zoomed to. Then "地图上只显示这5个州":
`setLayerFilter { result: "r1" }`, the five rows' conditions joined with OR → 5 of 51 drawn,
the five states on the map; 3 / 32 s. Still open: the wasted first call on a service that
cannot calculate columns.

The shares were drawn raw (17.566828916197576%): the surface binds the service's double, and
nothing said how to show a number. A surface rule now asks for `formatNumber` (pinned in
`tests/a2ui-renderer-contract.test.ts`). Rerun the same day: the shares came out as 17.57%, and
"人口最多的5个州，显示人口" as 37,483,448; 4 / 30 s and 3 / 23 s. A preference, not a rule: a
model may still bind a raw number.

In this run the browser could not reach the basemap host (connection reset; `curl` reached
it), and the map refused to open: `loadAll` rejected for the basemap alone. Only the feature
layers are loaded and checked now; a basemap that fails leaves the view without a background.

Every layer's schema line now says whether outFields takes SQL expressions, and the refusal
names the alternative (a statistic over the expression, grouped by the object id field). Not
yet rerun on the Census map, where the wasted call was seen.

"Of these" now narrows by handle: `queryFeatures` takes `base` (a result id or a row's ref),
and each turn's state names the focus — the last result, or the row or result a click or
action aimed at. Live 2026-11-10 on ChicagoCr. "2015 年的抢劫案" was answered with a filter
(3 of 134; 3 calls), "其中没有逮捕的" ran inside it (3; 4 calls), "在所有案件里有多少没有逮捕"
went out as `Arrest = 'FALSE'` alone (105; 3 calls). Then, filter cleared, "各类型案件各有多少"
(59 / 53 / 22), a click on BATTERY's locate (53 highlighted, no model call, focus `r3/2`), and
"其中 2015 年的有几起": one query with `base: "r3/2"`, sent as
`((1=1) AND (Primary_Ty = 'BATTERY')) AND (Year = 2015)` → 4; 2 calls. The live e2e tier
(`E2E_LIVE=1`) passed the same day, 1/1 in 1.1 min.

On ChicagoCr, every surface was accepted on its first submission. Three things worth knowing:

- **Context carried into an ambiguous request.** Right after the 2015-robberies answer,
  "只显示没有逮捕的" was filtered as `Year = 2015 AND Primary_Ty = 'ROBBERY' AND Arrest = 'FALSE'`
  (3 features), not all unarrested crimes. Defensible, but not what was meant; saying "在所有案件里"
  gave the expected 105. Since `base` and the focus (above), the same sequence kept the
  two apart: "of them" ran inside the filter, "all cases" went out without it.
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
