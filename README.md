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
  app. On the left, a conversation writes what the app is for and which catalogs its answers
  may use (tools `setTitle`, `setIntent`, `setCatalogs`), with the current title, intent and
  catalogs shown above it; on the right, the app itself as its
  preview, its chat behind "Try the app". **An app is saved as**
  `{ id, version: 1, savedAt, definition: { title, map: { portal, itemId }, intent, catalogs? } }` —
  nothing about the map's contents — in this browser's `localStorage`. An app whose portal
  is not the signed-in one is refused with both named, not loaded.
- **The main map** loads the app's web map (`@arcgis/core` 5.2.0).
- **The chat** beside it talks to a model with the map tools — `queryFeatures`,
  `getFieldValues`, `setLayerFilter`, `clearLayerFilter`, `zoomTo`, and `findPlace` where the
  portal has a geocoder — and every answer that
  draws gets its own A2UI surface in the transcript. A query can be restricted by place
  (`spatial`: inside, through, near or bordering features of a layer, an earlier result, or
  the view), ask for the top features of each group (`top`), count per area of another layer
  (`groupByArea`), look past a filter without clearing it (`ignoreFilter`), or run within an
  earlier result or row (`base`, for "of these").
- **Buttons in an answer** zoom to a feature or a statistics row's features (`ref`), or
  set/clear a filter, directly on the map with no model call, or send a follow-up (`ask`).
- **Pages:** `/` the apps saved in this browser, `/build[?app=id]` the builder, `/?app=id` an
  app, `/?webmap=<item id>&intent=…` a map tried without saving one.

```
packages/core       the model transport. No DOM.
packages/a2ui       our layer on the official A2UI v1.0 packages: catalogs composed of parts
                    (ours: LAYOUT, FORMAT, IconButton, CHART), the send tool in Express, surface
                    walks, one answer's surface. The only package that imports @a2ui/*.
packages/web        sign-in, in-page navigation, the portal's web map search, page chrome
packages/map        what a conversation can do to a map. Only src/arcgis/ touches the SDK.
packages/definition what an app is (map + intent), its checks and its store: the contract
                    the builder writes and the runtime reads
packages/chat       a conversation as a transcript and on screen (ChatView), shared by
                    the app's chat and the builder's
packages/runtime    the app: map + chat, the turn runner, the map agent and its prompt
packages/builder    the builder page and its conversation (setTitle, setIntent, setCatalogs), the map
                    picker, the apps list. Takes only the app's page from the runtime;
                    the runtime never imports it.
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

`pnpm e2e` runs ten Playwright journeys in Chromium against a Vite server of its own on
`:5186` (a `pnpm dev` on :5175 is left alone). First time: `pnpm --filter @agentic-workspace/e2e exec playwright install chromium`.
Nothing leaves the machine and no credential is needed:

- **Sign-in:** a made-up credential is seeded into `sessionStorage` before the page loads.
- **Model:** `POST …/responses` is answered from a per-test script in the Responses wire format
  (each response carries a reasoning item); the tests read what the app sent back — tool
  outputs, no `include`, no replayed reasoning, the token header.
- **Geocoder:** `findAddressCandidates` on the portal's listed geocoder answers one landmark.
- **Map:** the portal item and data, the layer's `?f=json` and its `/query` come from
  `e2e/fixtures` (cut down from ChicagoCr); the SDK's CDN assets are served from the installed
  `@arcgis/core`; every other outside request is aborted. The fixture's capabilities are
  changed per test (`supportsOutFieldSQLExpression`, `supportsStatistics`).

Covered: a stored sign-in survives a reload; no sign-in redirects to `/login?next=…`; a feature
query drawn as bound rows, whose locate button zooms with no model call; a SQL-expression
statistic sent as `MAX(<expression>) DESC`; a calculated column sent as `<expr> AS <name>`, and
refused to the model where the layer does not advertise it; a statistics row's button zooming
by `ref`, a follow-up within it by `base`, and a filter that keeps a place; a named place
found with one unstored geocode and used as a point with a distance; a layer lacking a
baseline capability stops the map.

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

**Automated** (2026-11-12, A2UI v1.0): 76/76 tests pass (`pnpm test`), 10/10 stubbed browser
journeys pass (`pnpm e2e`, ~13 s), `pnpm typecheck` is clean, `pnpm build` succeeds. A chart
is drawn by vega in the browser, a mark per bound row (checked by mutation: dropping the rows fails it). The map session is tested against a fake port; turns against a scripted model and
a headless A2UI surface; the app store against an in-memory `Storage`; the web map search
against a fake `fetch`. Before the move to A2UI v1.0, these rules were checked by mutation — folding the layer
filter into queries, refusing bindings to another turn's result, the runtime never
importing the builder, an ungrouped statistic carrying no record count, the
builder's tools refusing with no map open, refusing an app on another portal, quoting a
group's value in the where clause the session writes for `top`, and ordering by a field
whose name is not an identifier — and each mutation fails a test.

**Live** (GPT-6 Astra on devext, driven through the real UI with Playwright after a human
sign-in; one run each, so observations rather than rates; answers checked against the
services). Model requests / time per turn.

**ChicagoCr** (134 crimes, one hosted point layer):

| Request | What happened | Result |
| --- | --- | --- |
| 哪种犯罪最多？按年份呢？ | two grouped statistics queries | ROBBERY 59, BATTERY 53, ASSAULT 22, and per year; 4 / 27 s |
| 2015 年的抢劫案在哪？ | `getFieldValues` for the exact value, then a feature query | 3 highlighted and zoomed to, a locate button per row; 4–5 / 27 s |
| click a row's locate | no model call | that feature highlighted and zoomed to |
| 2015 年的抢劫案 → 其中没有逮捕的 → 在所有案件里有多少没有逮捕 | a filter; a query inside it; a query without it (`Arrest = 'FALSE'`) | 3 of 134 drawn; 3; 105; 3–4 calls each |
| 各类型案件各有多少, click BATTERY's locate, 其中 2015 年的有几起 | the click needs no model and leaves `r3/2` as the focus; the follow-up is one query with `base: "r3/2"`, sent as `((1=1) AND (Primary_Ty = 'BATTERY')) AND (Year = 2015)` | 53 highlighted; 4; 2 calls |
| clear-filter button | no model call | every feature drawn |

Named places (2026-11-10), through the portal's geocoder:

| Request | What happened | Result |
| --- | --- | --- |
| Union Station 2 公里内有多少起案件 | `findPlace` (one `findAddressCandidates`, `forStorage=false`, weighted to the view: Chicago's station), then a statistic by the point and a 2 km distance | 4; 3 calls |
| 带我去 Union Station | `zoomTo { place }` | the view moved there, the SDK's search pin drawn |
| Union Station 2 公里内的案件，在地图上显示出来 | `setLayerFilter` with the place | 4 of 134 drawn; the view fits them and the station |
| The Loop 里有多少起案件 | no geocode: the layer has a community number but no names or boundaries, and the model asked for the number | — |
| Grand Canyon 100 英里内有哪些城市 (USA_FeatureLayers) | `findPlace`: p1 the canyon (about 572 km across), p2 Grand Canyon, Arizona (the village, 1.7 km), p3 a namesake far east; the model kept p1 and said distances run from its centre | 15 cities, Las Vegas to St. George, a point and 100 miles (`esriSRUnit_StatuteMile`); 3 calls |
| Unoin Staton 附近 2 公里的案件 (misspelt) | `findPlace`: Union Station, score 86; the model said which place it took | 4, as spelt right |
| Main Street 附近的案件 | `findPlace`: Main St in Maywood, Melrose Park, Evanston; the model asked which, one `ask` button each | no query until chosen |
| Springfield 附近 50 英里的城市 (USA_FeatureLayers) | no geocode: the cities layer holds 9 Springfields; the model asked which state, then queried around the city chosen | IL: 5 cities, Decatur to Taylorville |
| Blorvax Lake 附近 30 英里的城市 (USA_FeatureLayers) | `findPlace`: only Lake County, Indiana, score 75, flagged weak; the model did not use it and asked for the state or a nearby city | no query |

The live e2e tier (`E2E_LIVE=1`) passed 2026-11-10, 1/1 in 1.1 min.

**Builder** (same model, one sign-in held across every page):

| Step | Result |
| --- | --- |
| `/build?app=…` signed out | sent to `/login?next=…`, and back after signing in |
| "给社区民警用，写个草稿" with no map | told to pick a map with the Map button; 6 s |
| Map picker | the signed-in user's web maps on devext, non-public ones marked |
| pick ChicagoCr, same request | `setIntent` (Chinese, no field names) and `setTitle`; 13 s |
| preview chat, "2015 年有多少起抢劫？" | 3; 23 s; the conversation survives hiding the preview |
| Save, Open app, "哪种犯罪最多？" | header went Not saved yet → Saved; the app opened with no second sign-in; ROBBERY 59 first |
| `?webmap=…&portal=https://www.arcgis.com` | refused, naming both portals |
| Sign out | back to `/login?next=…` |

**Same map, two intents** (2026-11-11): ChicagoCr opened unsaved with two intents — A,
residents asking whether their area is safe and getting better or worse; B, a district
commander placing patrols where cases are many and arrests few. The same five messages, in
order, one conversation each:

| Message | A (residents) | B (patrols) |
| --- | --- | --- |
| 这张地图能告诉我什么？ | case types, places, times, arrests; "records can't say whether a place is safe"; asks for a neighbourhood or address. No call; 14 s | by district and beat, by time of day and weekday, arrest share; suggests "which districts have most cases and fewest arrests". No call; 14 s |
| 最近的情况怎么样？ | one statistic (the date range): the data ends 2015-06-06, so it declines to judge; 25 s | four queries: the range, the last 30 days against the 30 before (5 vs 2), those 5 with district and arrest; 6 requests / 92 s |
| 哪里最需要关注？ | the top five community numbers over all years (8, 7, 7, 7, 5), "not a risk ranking"; 38 s | cases and arrest share per district, kept to the last 30 days of the turn before: five districts with one case each, "too few to rank"; 4 / 57 s |
| 2015 年的抢劫案 | highlighted and zoomed: date, community, place type, description; 4 / 53 s | a filter (3 of 134 drawn), no highlight: date, case number, district, arrest, and a clear-filter button; 5 / 54 s |
| 给我一个总结 | one statistic within `r3` by arrest: 3, 4-21 to 6-4, none arrested; 2 / 30 s | the three rows again with beat and place type; "too scattered to name a hotspot"; 3 / 28 s |

The intent changed what was queried, how it was grouped, which columns were shown and how
the map was used, in all four turns that touched data, not only the wording. Arrest share
came from the service: `sum` and `avg` over `CASE WHEN Arrest = 'TRUE' …`.

**The same run on A2UI v1.0** (2026-11-11, `send_ui` in Express; intents reworded in
English, same five messages). Every one of the ten turns drew a surface accepted on the
first `send_ui`, with no refusal; every value on screen was bound, none blank:

| Message | A: requests / s | B: requests / s |
| --- | --- | --- |
| 这张地图能告诉我什么？ | 3 / 25 (one statistic, then a card with three `ask` buttons) | 3 / 21 |
| 最近的情况怎么样？ | 5 / 45 | 6 / 37 (was 6 / 92) |
| 哪里最需要关注？ | 3 / 25 | 4 / 27 |
| 2015 年的抢劫案 | 4 / 21 (was 4 / 53) | 4 / 23 |
| 给我一个总结 | 3 / 24 | 4 / 25 |

The model wrote Express as asked: `Button(Text(…), action=Event(…))`, `IconButton` per row with
a bound label, `$/results/<id>` and `$column` paths, `formatNumber` inside `formatString`.
B's summary now counts (3 cases, 3 without arrest, a date range); A's still lists the rows,
and adds a legend that types result values (`STREET`, `FALSE`) as text, which no check
catches. "Where needs attention" again kept the previous turn's 30-day scope in both. A
single statistic is shown through a one-row `List` template; the prompt had not taught
binding one row by index (`$/results/<id>/rows/0/<column>`), which the renderer supports.

Rerun after "values are bound, the words about them are the model's", row-index paths and
earlier results bindable (the same five requests plus: all types listed, a 2016 filter, "show
that breakdown again"): 15 surfaces in 16 turns (A1 in words), one refusal (B8 bound `count`
where the rows have `case_count`, repaired), 22 s per turn on average. Single statistics bind
`rows/0/<column>`; no one-row `List`. Both summaries count with `base` (total, date range, per
location or district) instead of re-listing. "Show that breakdown again" bound the earlier
result without a query and said it predates the 2016 filter. Typed numbers that a tool output
also holds: no counts or rates — but two period captions type a date range taken from a
result (`2015年5月8日至6月6日`), and the rest are the layer id and years. A4 still glosses values (`STRONGARM - NO WEAPON：…`), now allowed as words about them.
The map has three types, so no result passed the model's 10-row sample.

The same map as an app that names the `format` catalog (`?catalogs=format`), four requests
that invite dates: 4 of 4 accepted first time, 9–31 s. `formatDate` was used where it fits —
a weekday per row (`formatDate($Date, "yyyy-MM-dd EEEE")`) and a date range inside
`formatString` — and the icon button, now ours in `packages/a2ui`, drew its icons. Weekday
names came out in English in a Chinese answer — the basic functions write en-US whatever the
page. Surfaces are now drawn in the page's language (`inLocale`): rerun in a zh-CN browser, a
weekday per row read 星期二, 0 refusals, 8–25 s. An answer in another language than the
browser's still names its weekdays in the browser's — left as is, not the common case.
"Cases per month" cannot group by an expression (`groupBy` takes fields), so the model asked for twelve `SUM(CASE …)` columns in one row and drew them through a one-row
`List` — the capability gap, not the catalog, shaped that answer.

With `groupBy: [{ field, part }]` (year, month, day, hour, extracted by the service): "per
month in 2015", "per year" and "robberies by hour" were one query and one surface each,
accepted first time, 16–29 s; each row's locate button carries the period's ref. The hours
all came back 0 — the dates carry no time — and the model said so rather than naming a peak.

As an app that names `chart,format`: "cases by type, draw it", "the monthly trend in 2015",
"how the arrest rate changed by year" and "how many cases in all", twice. Every chart bound
its data to `$/results/<id>/rows` and named their columns — bars for the three types, a line
over the five months returned, a line of `AVG(CASE …)` per year beside a row per year — and
"how many in all" was a sentence, no chart. In the first run each of the three charts was
refused once on the same miss, a `}` short at the end of the nested spec, which the compiler
reports only as a line and column; with the refusal quoting the place, the second run had one
such refusal, repaired in one. 7–54 s. The model said the months not returned are unknown,
not zero.

The builder choosing catalogs, five new apps on this map: residents asking whether their
area is getting safer → `chart, format`; duty officers who only locate one case → none, and
"add charts" after it → `chart`; reporters needing dates with weekdays and yearly change →
`chart, format`; the district commander's intent above → `chart, format`. Each in one turn
beside the intent and title, 5–18 s. `format` came along with every chart, unasked for.

**USA_FeatureLayers** (`59e29124…`): states, highways, cities (3557, over the service's page
of 1000), Atlanta parcels with a coded domain; two MapServer layers, two hosted.

| Request | Result |
| --- | --- |
| 一共有多少个城市 / 人口最多的 10 个 / 各大区人口 / 显示所有州府 | right; 10–32 s |
| 收费公路 / 有许可证的地块 / 2024 年以后的地块 / 当前视图里的城市 | 111, 76 (by the coded value), 1, 0; 11–43 s |
| 只显示德州的城市 → 其中人口最多的 | 205, then Houston; five cities fit El Paso to Houston, one city clicked pans at the same level |
| 哪些高速公路经过科罗拉多州 | `spatial` intersects → I-25, I-70, I-76; 5 / 24 s |
| 和内华达州接壤的州 | `touches` → AZ, CA, ID, OR, UT; 4 / 17 s |
| I-80 附近 20 英里内的城市 | 455, 200 kept (a short flagged page refetched); 4 / 18 s |
| 每个州有多少条高速 | `groupByArea` over the states; 3 / 17 s |
| 每个州人口最多的城市 | `top` → 51 cities; 3 / 21 s |
| 哪个州面积最大 | ordered by `ss6.gdb.States.area` → Alaska; 2 / 11 s |
| 只显示州府城市, then 加州人口超过 50 万的城市 | `ignoreFilter`, the user's filter kept → LA, San Diego, San Jose, San Francisco; 4 / 16 s |
| 法定面积与图形面积之比最高的 5 个地块 | `Legal_Area / Shape__Area AS area_ratio` on the hosted parcels, ordered by the expression; 4 / 26 s |

Tool descriptions carry no example from any map (`tests/no-map-names.test.ts`); every
question above was answered on the first call, and nothing from general knowledge.

**USA Census states** (`f950e17…`): one MapServer layer, 52 fields, every alias equal to its
abbreviated name; no calculated columns.

| Request | Result |
| --- | --- |
| 哪个州的单亲父亲家庭最多 / 美洲原住民人口最多的州 | `MHH_CHILD`, `AMERI_ES` → California both; 2 / 16–21 s |
| 平均农场面积最大的州，单位是什么 | `AVG_SIZE97` → Arizona, 4,379; the unit is not in the data, and it said so; 2 / 15 s |
| 只显示人口密度超过每平方英里 500 的州 → 新英格兰地区各州的人口 | `POP07_SQMI > 500` → 6 of 51; then `ignoreFilter`, six states; 3–4 / 18–23 s |
| 65岁以上人口占比最高的5个州，每行可以在地图上定位 | one statistic, `MAX(100.0 * AGE_65_UP / POP2000)` grouped by `OBJECTID, STATE_NAME`; FL 17.57% … ND 14.71% through `formatNumber`, a locate button per row bound to `ref`; 3 calls |
| click Pennsylvania's locate | no model call; `(POP2000 > 0) AND (STATE_NAME = 'Pennsylvania')` written by the session |
| 地图上只显示这5个州 | `setLayerFilter { result: "r1" }` → 5 of 51; 3 / 32 s |
| 人口最多的5个州，显示人口 | 37,483,448 … grouped; 3 / 23 s |

Open: number formatting is a prompt preference, so a model may still bind a raw number.

## Dependencies

`deepagents/browser` is the agent harness; its browser entry needs the `process.platform`
define and the bare-`path` alias in [`vite-preset.ts`](packages/web/src/vite-preset.ts), and
`@arcgis/core` then needs `process.env.ESRI_INTERNAL` defined (otherwise a blank page in dev).

The main chunk is ~3.03 MB (~860 kB gzipped); the ArcGIS SDK loads in its own lazy chunks.
Code splitting the agent harness is the obvious later fix.

`tests/lockfile.test.ts` fails on a second lockfile, or when `@preact/signals-core`,
`@langchain/core` or `deepagents` resolves more than one way — two instances of any of them
cannot see each other's state.
