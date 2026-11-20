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

## What it does

- **Sign in first.** Everything is one page, and signing in is its own screen in front of
  it (`/login`); the sign-in then holds while you move between the builder and apps.
- **The builder** (`/build`): the header holds the app's title, its map (a picker listing
  your web maps on the signed-in portal, or an item id), whether it is saved, Save and Open
  app. On the left, a conversation writes what the app is for, which catalogs its answers
  may use and the questions it opens with (tools `setTitle`, `setIntent`, `setGuidance`, `setCatalogs`,
  `setStarters`, and `getFieldValues` so a starter names values the map holds), with the current draft shown above it. On the right, a new app starts with
  a browsable basemap. Choosing a web map opens it there without calling the model. An author
  can type their own idea or draft request, or click **Explore app ideas**. The first ideas
  reply offers directions as clickable rows, each describing who would use the app and why.
  Picking one hands it to the builder, which proposes a draft or first asks one question whose choices are drawn as the same rows. Typing “the second one, but for
  a different audience” works too. If the map gives too little context, the builder can ask a question instead.
  **Apply draft** in the proposal footer opens the app chat alongside the same map, keeping the author's view.
  A saved app opens for editing with its preview.
  The chat bubble with a plus at the lower
  right of a completed exchange attaches its question and answer to the builder composer. Hovering
  or keyboard-focusing the icon shows **Reference in Builder** and outlines the whole exchange. The chip shows the original question and
  the answer sentence; × removes it without discarding typed feedback. Sending shares that example
  with the builder so it can propose a change for review. **An app is saved as**
  `{ id, version: 1, savedAt, definition: { title, map: { portal, itemId }, intent, guidance?, catalogs?, starters? } }` —
  nothing about the map's contents — in this browser's `localStorage`. An app whose portal
  is not the signed-in one is refused with both named, not loaded.
- **The main map** loads the app's web map (`@arcgis/core` 5.2.0), using the existing
  sign-in for its Portal JSON reads, including private WebMap items. Authenticated reads
  refuse redirects and refresh on 498 for one retry. Layer services and non-JSON resources
  still load anonymously; private layer authorization is not supported yet. Failed or timed-out
  loads offer Retry, and changing maps or signing out cancels an unfinished load.
- **The app opens** with a first answer the Host draws, with no model call: the map's layers,
  and the app's starters as buttons that ask themselves. Sending the first question hides the
  starters and their prompt; the layer description stays.
- **The chat** beside it talks to a model with the map tools — `queryFeatures`,
  `getFieldValues`, `setLayerFilter`, `clearLayerFilter`, `zoomTo`, and `findPlace` where the
  portal has a geocoder — and every answer that
  draws gets its own A2UI surface in the transcript. A query can be restricted by place
  (`spatial`: inside, through, near or bordering features of a layer, an earlier result, or
  the view), group by a date's year, month, day or hour, ask for the top features of each
  group (`top`), count per area of another layer (`groupByArea`), look past a filter without
  clearing it (`ignoreFilter`), or run within an earlier result or row (`base`, for "of
  these"). Answers are drawn with layout and the map's buttons, plus the catalogs the app
  names: `chart` (Vega-Lite charts of results) and `format` (dates, money, plurals).
- **Buttons in an answer** zoom to a feature or a statistics row's features (`ref`), or
  set/clear a filter, directly on the map with no model call, or send a follow-up (`ask`).
- Hover over a completed answer or focus it with the keyboard to reveal its toolbar; on touchscreens
  the toolbar is visible. **Copy answer** copies the answer as plain text, including displayed list rows.
  **Quote this answer** (quotation marks) attaches the answer to the app composer.
  For example, after two different rankings, reply to the first with “Locate
  them” to refer to its features. The question, answer and its session result handles travel
  with that message; selecting an answer makes no model call or map change. The same toolbar
  in the builder preview replies to the app. Only the preview also offers **Reference in Builder** outside the bubble.
- **Pages:** `/` the apps saved in this browser, `/build[?app=id]` the builder, `/?app=id` an
  app, `/?webmap=<item id>&intent=…` a map tried without saving one.

Packages and what each may import: [`AGENTS.md`](AGENTS.md); the structure for review:
[`ARCHITECTURE.md`](ARCHITECTURE.md).

## Run

Node `^20.19.0 || >=22.12.0`, pnpm only.

```sh
pnpm install
pnpm dev          # http://127.0.0.1:5175/ → sign in → New app
                  # http://127.0.0.1:5175/dev/gallery — recorded answers, drawn (dev only)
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

`pnpm e2e` runs the stubbed Playwright journeys in Chromium against a Vite server of its own on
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

Covered: a stored sign-in survives a reload, and none redirects to `/login?next=…`; a feature
query drawn as bound rows, whose locate button zooms with no model call; a SQL-expression
statistic and a calculated column as sent, and refused where the layer does not advertise
it; a statistics row's button zooming by `ref`, a follow-up within it by `base`, a filter
that keeps a place; a named place found with one unstored geocode; a chart drawn by vega, a
mark per bound row; a saved app opening with its starters, no model call, and a starter
asking itself; choosing a map without a model call, discussing app ideas or typing a draft request directly; a layer
lacking a baseline capability stops the map.

**Live tier** (`E2E_LIVE=1 pnpm e2e`): one smoke test, headed, against the dev server on
:5175 (the registered callback; started if not running). You sign in in the popup; it then
asks the real model about ChicagoCr and expects 134. Traces, videos and screenshots are off,
no storage state is saved, and `e2e/test-results/` is ignored by git.
For the preview feedback journey use `E2E_LIVE=builder pnpm e2e` with access to the US Major Cities web map:
it compares a population ranking before and after applying feedback on a different answer (a name ranking), changes only the purpose, and reopens the saved app before asking the population and total questions.

**Builder ideas check (2026-11-20):** In Chromium with the ChicagoCr fixture, a real GPT-6 Sol
response offered “Explore local incident history” and “Investigate arrest patterns” as clickable
rows. Clicking the second discussed a journalist's visit without draft tools (a choice now goes to the builder itself); a typed follow-up
adapted it for community workers. A separate GPT-6 Astra run on a representative US Major Cities
schema offered two directions in Chinese; with just an object ID and no meaningful layer title it
asked for context instead. These runs used a local model endpoint, not a signed-in Portal map.

**Builder starters check (2026-11-20):** Signed in, with the real model, on ChicagoCr. Asked for
starters about specific districts and incident types, the builder read `District` and `Primary_Ty`
with `getFieldValues` before proposing, and named districts 7, 3 and 8 (the three with the most
records) and only types the layer holds. Choosing the residents' direction also read two fields
first and proposed at once, with no map-pointing or filter instructions in the intent. Asked for
starters without specific values, it proposed with no read. In the applied preview, four district
and type questions answered 6, 6, 5/3/3 and 2 records, each matching a direct REST count. Before
this, guessed starters named Ward 1 (3 records) and District 1 (1). Combinations of two values are
not checked; time to the proposal was not measured.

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

**Automated** (2026-11-19, A2UI v1.0): 80/80 tests pass (`pnpm test`), 18/18 stubbed browser
journeys pass (`pnpm e2e`), `pnpm typecheck` is clean, `pnpm build` succeeds. One browser
journey replies to a three-feature answer after a five-feature answer: the wrong result handle
is refused and the service receives the three original feature IDs. The map
session is tested against a fake port; turns against a scripted model and a headless A2UI
surface; the app store against an in-memory `Storage`; the web map search against a fake
`fetch`. Private-WebMap loading is currently checked with the real SDK and stubbed
services: Portal-only authorization headers, same-origin and cross-origin redirects
refused, one refresh/retry on 498, redacted errors, deadlines and cancellation.

**Live — builder feedback** (2026-11-18, US Major Cities, signed-in Chromium with the real
model and services). The default preview requested 10 rows ordered by name. Using that answer,
the author asked for three locatable cities by default and a number for totals. After Apply,
retry sent `NAME ASC` with limit 3; clicking the first row targeted OBJECTID 2975. Changing
only the purpose, saving and reloading preserved the preference: the same query still
requested 3, and a separate total question showed 3,557 without action buttons. One full
scripted author journey passed. An earlier run failed a displayed-text assertion; its stage
was not recorded. This checks an end-to-end example, not reliability or human usability.

**Live — transfer to a different question** (2026-11-18, US Major Cities, signed-in Chromium, real model
and services). The default preview answered “人口最多的是哪些城市？” with 10 rows ordered by
`POP2007 DESC`. Only a later answer about **name** order was referenced. The author asked for
three items by default, each locatable, and just the number for totals. The builder proposed
“列出城市时默认只给前三项，并为每项提供可点击的地图定位操作；用户只问总数时，只回答数字，不列城市或添加说明。”
It did not restrict the preference to name rankings. After Apply, retry, a purpose-only edit,
Save and a reload, the **first** question was the original population question with no reminder.
The service still received `POP2007 DESC`, now with limit 3. New York, Los Angeles and Chicago
were shown in that order; clicking their controls targeted object IDs 2210, 1509 and 894
respectively. The independent total question showed “3557座。” with no buttons. This run
checks transfer between two list tasks on this map, not all questions or model runs.

**Live — non-public WebMap** (2026-11-17, GPT-6 Sol, Playwright after a human sign-in):
`504e67e205ca4351989f3806a71a971f` (US Major Cities) has `access: org`, not owner-only
`private`; anonymous access returned 403 before and after the run. Signed in, its item
and data loaded with Portal authorization headers, while its feature service requests
remained anonymous and no observed Portal/service URL contained a token parameter.
The app counted 3,557 cities and listed Abbeville (LA), Aberdeen (WA), Aberdeen (MD),
matching independent anonymous REST queries; two tools, three model requests. Clicking
Abbeville's locate queried OBJECTID 2975, highlighted/located one feature and made no
model request. Reload reopened the map without another sign-in or model call. The
basemap server timed out, so the background was absent, but features, queries and locate
worked. This did not exercise a live 498, a redirect, owner-only sharing or private layer
authorization; those should not be inferred from this run.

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
| five new apps described (2026-11-12) | catalogs chosen with the intent: residents asking whether things improve → `chart, format`; duty officers who only locate one case → none, then "add charts" → `chart`; reporters needing weekdays and yearly change → `chart, format`; 5–18 s. `format` comes with every chart, unasked for |
| `?webmap=…&portal=https://www.arcgis.com` | refused, naming both portals |
| Sign out | back to `/login?next=…` |

Map-change flow (2026-11-13, real model and services, one run): an app proposed and
applied on Hydrants moved to Hydrants Map (`cef3e4174113435b84dcc67230e8e05c`).
The Host found matching layers and fields, kept the definition automatically, and Save
stayed enabled. Moving next to ChicagoCr listed the missing fields and disabled Save;
Keep enabled it without rewriting. Rewrite then started a new builder conversation and
disabled Save until a new proposal was applied; the applied definition and preview
opening were about crimes, not hydrants. This checked the flow and Save availability,
not saving to storage or answering the resulting app's starters. The second map had to
be shared publicly before it opened; the earlier private-map attempts stayed loading.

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

**On A2UI v1.0** (2026-11-11, `send_ui` in Express; the same messages plus "list every type",
a 2016 filter and "show that breakdown again"): 15 surfaces in 16 turns, one refusal (a bound
`count` where the rows have `case_count`, repaired), 22 s per turn on average; every value on
screen bound, none blank. Single statistics bind `rows/0/<column>`; both summaries count with
`base` instead of re-listing; "show that breakdown again" bound the earlier result without a
query and said it predates the filter. Typed numbers that a tool output also holds: none
but two date-range captions. A legend may still type result values (`STREET`, `FALSE`) as
words, which no check catches.

**Catalogs** (2026-11-11/12), apps on this map that name them:

- `format`: four requests that invite dates, 4 of 4 accepted first time; a weekday per row
  (`formatDate($Date, "yyyy-MM-dd EEEE")`), a date range inside `formatString`. In a zh-CN
  browser the weekday reads 星期二 (`inLocale`); an answer in another language than the
  browser's names weekdays in the browser's.
- `groupBy: [{ field, part }]`: "per month in 2015", "per year", "robberies by hour" were one
  query and one surface each, 16–29 s. The hours all came back 0 — the dates carry no time —
  and the model said so.
- `chart,format`, twice: "cases by type, draw it", "the monthly trend in 2015", "how the
  arrest rate changed by year", "how many cases in all". Every chart bound
  `$/results/<id>/rows` and named their columns — bars for the types, a line over the months
  returned, a line of `AVG(CASE …)` per year — and "how many in all" was a sentence. A brace
  short at the end of a nested spec is the one recurring refusal; with the refusal quoting
  the place, it is repaired in one. 7–54 s.

**Openings and starters** (2026-11-12): four new apps on this map, from the builder's draft
button, a description in Chinese, one in English, and "change the starters to arrests". Each
got four starters with its intent (14–18 s; the change, 5 s). In a first run, 2 of the 4
first starters could not be answered as clicked ("我选的位置附近…", "这个案件…"): the model
asked for the place or the case. The builder's prompt now says a starter must be answerable
as written, naming a value the map holds rather than "my area" or "this record". After that,
every starter of the four apps was clicked in the preview: 16 of 16 were answered by a
query, 6–32 s — the date range, ROBBERY 59 / BATTERY 53 / ASSAULT 22, district 7 with 14
cases and 14.3 % arrested, 29 arrested against 105 not, the most recent arrests listed.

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

The main chunk is ~2.1 MB (~580 kB gzipped); the ArcGIS SDK and vega load in their own lazy chunks.
Code splitting the agent harness is the obvious later fix.

`tests/lockfile.test.ts` fails on a second lockfile, or when `@preact/signals-core`,
`@langchain/core` or `deepagents` resolves more than one way — two instances of any of them
cannot see each other's state.
