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

- **Sign in** (`/login`) once; the sign-in holds across the builder and apps.
- **The builder** (`/build[?app=id]`): pick one of your web maps on the signed-in portal (or
  paste an item id) and browse it, with no model call. Describe an app, ask for a draft, or
  click **Explore app ideas** for two clickable directions; picking one lets the builder
  propose a draft or ask one question first. The conversation writes the title, purpose,
  answer preference, catalogs and starters (`setTitle`, `setIntent`, `setGuidance`,
  `setCatalogs`, `setStarters`; `getFieldValues` so starters name values the map holds).
  **Apply** opens the app's chat beside the same map; every change has an Undo. Any preview
  answer can be referenced back to the builder as feedback. Apps are saved in this browser's
  `localStorage` as `{ id, version: 1, savedAt, definition: { title, map: { portal, itemId },
  intent, guidance?, catalogs?, starters? } }` — nothing about the map's contents.
- **The main map** loads the web map (`@arcgis/core` 5.2.0) with the sign-in: private WebMap
  items, and private layers on the Portal's own or federated servers (the token in a header,
  never a URL). Services on any other server load anonymously.
- **The app** opens with the map's layers and its starters, drawn by the Host with no model
  call. The chat works the map with `queryFeatures`, `getFieldValues`, `setLayerFilter`,
  `clearLayerFilter`, `zoomTo`, and `findPlace` where the portal has a geocoder. A query can
  be restricted by place (`spatial`), grouped by part of a date, take the top of each group
  (`top`), count per area of another layer (`groupByArea`), look past a filter
  (`ignoreFilter`), or run within an earlier result (`base`). A map whose schema is too large for a
  turn is given as its layers and field names; a layer is described (`describeLayer`) before a
  query or filter uses it, and the builder sees the map the same way. Answers are A2UI with layout and
  the map's buttons, plus the app's catalogs: `chart` (Vega-Lite) and `format` (dates, money,
  plurals).
- **Buttons in an answer** zoom to, filter by or clear a filter on the map with no model call,
  or ask a follow-up. A completed answer can be copied, or quoted into the next message so
  "locate them" refers to its features.
- **Pages:** `/` saved apps, `/build[?app=id]` the builder, `/?app=id` an app,
  `/?webmap=<item id>&intent=…` a map tried without saving.

Rules and package boundaries: [`AGENTS.md`](AGENTS.md).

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

Covered, one journey per rule: sign-in across reloads, private layers given the token in a header and other servers nothing; bound rows and a locate click with no
model call; SQL expressions sent, and refused where the layer does not advertise them; `ref`,
`base` and a filter that keeps a place; one unstored geocode; a chart, a mark per bound row; a
saved app's opening and starters; choosing a map with no model call, app ideas, and a draft
request; a layer lacking a baseline capability; quoting an earlier answer.

**Live tier** (`E2E_LIVE=1 pnpm e2e`): one smoke test, headed, against the dev server on
:5175 (the registered callback; started if not running). You sign in in the popup; it then
asks the real model about ChicagoCr and expects 134. Traces, videos and screenshots are off,
no storage state is saved, and `e2e/test-results/` is ignored by git.
For the preview feedback journey use `E2E_LIVE=builder pnpm e2e` with access to the US Major Cities web map:
it compares a population ranking before and after applying feedback on a different answer (a name ranking), changes only the purpose, and reopens the saved app before asking the population and total questions.

## Model connection

Sign in on the sign-in screen. The default is **GPT-6 Astra** on `devext.arcgis.com`;
profiles are in [`packages/web/src/model/connection-config.ts`](packages/web/src/model/connection-config.ts).

The Portal must have the exact callback registered — `http://127.0.0.1:5175/oauth-callback.html`
(dev) and `:4175` (preview) — and support PKCE S256 with browser token exchange and CORS. A
reload stays signed in (the conversation on the page is lost); closing the tab forgets it. On
devext (checked 2026-11-09) the access token lasts 30 minutes and is refreshed; the refresh
token is not rotated, so a session ends an hour after sign-in.

Requests are `POST {baseURL}/responses` with `store:false`, no streaming, no `include`, and
reasoning items stripped from replayed history; [`AGENTS.md`](AGENTS.md) explains why the
transport replays no reasoning.

## Verification

**Automated** (2026-11-23): 84/84 tests pass (`pnpm test`), 19/19 stubbed browser journeys pass
(`pnpm e2e`), `pnpm typecheck` is clean, `pnpm build` succeeds. The map session is tested
against a fake port; turns against a scripted model and a headless A2UI surface; private-WebMap
loading with the real SDK and stubbed services.

**Live**: the real UI on devext with GPT-6 Astra after a human sign-in, one run each, answers
checked against independent REST queries. Observations, not rates; the date is when each was
last seen.

### ChicagoCr — 134 crimes, one hosted point layer

- **Questions and follow-ups** (11-10): counts by type and year (ROBBERY 59, BATTERY 53,
  ASSAULT 22); 2015 robberies located (3), filtered, then narrowed "of these"; a statistics
  row's locate button and a follow-up within it by `base` (BATTERY 53 → 4 in 2015). Locate,
  filter and clear buttons run with no model call.
- **Named places** (11-10): "within 2 km of Union Station" → 4, by one unstored geocode, also
  misspelt; "take me there" marks it; an ambiguous street gets a choice of three; a place only
  a field number names ("The Loop") makes the model ask for it.
- **Same map, two intents** (11-11): five identical messages under a residents' intent and a
  patrol commander's intent differed in what was queried, how it was grouped, the columns
  shown and how the map was used, not only in wording.
- **Catalogs** (11-12): charts bind result rows (bars by type, monthly line, arrest rate by
  year); `format` gives weekdays in the browser's language. The builder adds `format` with
  every chart, unasked for. The dates carry no time, so per-hour groups are all 0, and the
  model says so.
- **Builder** (11-20): starters about districts and types named only values read with
  `getFieldValues`; four of them answered 6, 6, 5/3/3 and 2, matching REST. Combinations of two
  values are not checked. Ideas offer two directions; a schema with no meaningful titles gets
  a question instead.
- **Values** (11-23): asked for "Robbery" and "burglary", the model read the values first and
  answered 59 and "not in the data"; a three-value combination answered 0, matching REST.

- **Follow-ups** (11-23): after "the recent situation", "where needs most attention" made the
  model ask which period to compare rather than keep the last one; "and battery?" after 2015
  robberies kept 2015, and the answer said so under it (`Kept from an earlier question`).

Open: a legend may still type result values as words; a kept condition written differently (another
date) is not detected.

### USA_FeatureLayers — states, highways, 3,557 cities, parcels with a coded domain

(11-10) Counts and rankings past the service's page of 1,000; a coded value by its code (76
permitted parcels); `spatial` intersects (I-25, I-70, I-76 through Colorado), touches
(Nevada's five neighbours), within 20 miles of I-80 (455, 200 kept); `groupByArea` highways per
state; `top` largest city per state (51); `ignoreFilter` under a user's filter; an outFields
expression on the hosted parcels; a 100-mile radius around a geocoded Grand Canyon (15 cities),
Springfield answered by asking which state (9 in the layer), and a weak geocoder match not used.

### USA Census states — one MapServer layer, 52 abbreviated fields

(11-10) Abbreviated fields found from the question (`MHH_CHILD`, `AMERI_ES`, `AVG_SIZE97`;
the unit not in the data, and said so); a share computed by the service and formatted
(65+ share, FL 17.57% … ND 14.71%) with a locate button per row by `ref`; a filter from a
result (5 of 51). Open: number formatting is a prompt preference, so a raw number may be bound.

### US Major Cities — `access: org`

- **Private WebMap** (11-17): loads with the sign-in on Portal reads only; feature requests
  anonymous, no token in any URL; 3,557 cities and the first three by name match REST; a
  reload reopens it. Not exercised live: a 498, a redirect, owner-only sharing, private layer
  services.
- **Builder feedback** (11-18): from a name-ordered answer, "three locatable items by default,
  a number for totals" became a general preference; after a purpose-only edit, Save and reload,
  the population ranking returned three (New York, Los Angeles, Chicago) and the total 3,557.
- **Map change** (11-13, Hydrants → Hydrants Map → ChicagoCr): a matching schema keeps the app;
  missing fields are listed and Save waits for Keep or an applied Rewrite.

### DC Wards — `access: private`, four private hosted layers

Wards (polygons), building footprints, public schools and intermediate care facilities, all
on the Portal's hosting server. The services are private, so answers are not checked against
REST.

- **Private layers** (11-23): all four load and draw with the sign-in. Tile queries in `f=pbf`
  failed until authorized requests were posted: the server refuses the preflight of a GET
  carrying the header. The four-layer schema fits the inline budget.
- **Questions** (11-23): the highest median household income (Ward 3, $141,849); facilities
  within 500 m of a school (57, `spatial` between two point layers); footprints intersecting
  Ward 8 (10,807, after reading the ward names with `getFieldValues`); schools per ward by
  `groupByArea` (11, 12, 11, 18, 14, 14, 21, 22, as the service's rows hold them).

### DC, seven layers — two of 156 demographic fields, a 23.4k-character schema

(11-23) Past the inline budget, so turns get the catalog of field names. Each question described
only the fields it used (4 of a demographic layer; 1 and 2 across two layers, in parallel), and no
query was refused for an undescribed layer. The answers matched the four-layer map. In the
builder, ideas named 311 requests and building records from field names alone; a ward comparison
draft described the layer before writing starters on income, unemployment and poverty. Its first
starter ranked all eight wards (Ward 3 $141,849 … Ward 8 $50,931). Not checked against REST.

## Dependencies

`deepagents/browser` is the agent harness; its browser entry needs the `process.platform`
define and the bare-`path` alias in [`vite-preset.ts`](packages/web/src/vite-preset.ts), and
`@arcgis/core` then needs `process.env.ESRI_INTERNAL` defined (otherwise a blank page in dev).

Pages load when first shown and the agent harness with the first question: the sign-in loads
~260 kB (~83 kB gzipped); the harness (~1.5 MB) is its own chunk, like the ArcGIS SDK and vega.

`tests/lockfile.test.ts` fails on a second lockfile, or when `@preact/signals-core`,
`@langchain/core` or `deepagents` resolves more than one way — two instances of any of them
cannot see each other's state.
