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

- **Sign in** (`/login`) once; the sign-in holds across every page.
- **Home** (`/`): your latest chats, and your latest web maps to start one on; **New chat**, on every page beside it,
  picks from all of them, or by an item id. You talk about the map in a chat of its own
  (`/chat?webmap=<item id>`), with no model call until you ask. The map's title in the header changes the map, for a
  new chat. (The code and the other docs call a chat a workspace.)
- A chat **saves itself** once you ask something, as each answer ends and shortly after you change something by hand: its map (view, filters, layers, selection, marks, features shown apart, places), panels with what you set in them, layout
  and conversation, in this browser, for your account. Answers in the conversation keep what they showed; panels are asked again. Its first
  question is its title, which renames it when clicked. It then has an address of its own, `/chat?id=…`, and is under
  **Chats** (`/chats`), each with how many panels are open in it, to open, rename or delete. It opens with no model call, to go on with; what could not
  be put back is said, to try again or remove.
  The header says whether it is saved; what fails can be tried again. Changed or deleted in another tab, it is saved no more here until you
  open the latest, or keep what you have as another. Leaving asks first only where something could not be saved, or an answer is on its way.
- **Share as app**, there while a panel is open in a chat, makes a new app of its open panels, where they sit, with no builder. A panel of what
  holds only here (a place looked up, features by id) is fixed by the model, or left out; one with a fixed date is kept once you say so. Each
  condition stays fixed, is given to the app's users to choose, or is removed; you see the changed panel before it is used, and can undo it. A map filter is
  written into the panels asked inside it, or left out, as you choose. A title, unless you named the chat, what each panel answers, what the app is for and its starter
  questions (up to five) are written for you to change. Closed, the dialog keeps what you did until you leave the page. **Copy link** copies its address, which for now opens only in this browser; **Open app** opens it in a tab of its own, signed in; the chat stays as it was.
- **The builder** (`/build[?app=id]`, reached only by its address for now): pick one of your web maps on the signed-in portal from the
  header's map chip (or paste an item id) and browse it, with no model call. Describe an app, ask for a draft, or
  click **Explore app ideas** for two clickable directions, each with the surfaces it would open
  with; picking one lets the builder write a draft or ask one question first. A draft is written
  whole (`writeApp`): the title, purpose, catalogs, starters and the surfaces it opens with, and
  **Design** shows it at once, each surface appearing as it is made.
  **Live**, a toggle in the header, runs the app as its users will, a new conversation each time it
  is turned on, with the app's conversation in place of the builder's; nothing done there is saved, and a
  referenced answer or a builder write goes back to Design. After that, the conversation changes the title, purpose,
  guidance (how to answer, what a word means in this app), catalogs and starters (`setTitle`, `setIntent`, `setGuidance`,
  `setCatalogs`, `setStarters`; `getFieldValues` so starters name values the map holds), and the
  app's surfaces: asked for in words, each is made by the app's own assistant (`draftSurface`), shown
  in Design, and opened with the app, made again from the map with no model call.
  Every change has an Undo, and nothing is kept until **Save**. Any Live
  answer can be referenced back to the builder as feedback. Apps are saved in this browser's
  `localStorage` as `{ id, version: 1, savedAt, definition: { title, map: { portal, itemId },
  intent, guidance?, catalogs?, starters?, surfaces?, layout? } }` — how each surface is made (its
  data, `[{ id, query }]`, and Express, with what it watches), never what the map held, and where the ones it opens with go, as the
  author arranged them by hand in Design.
- **The main map** loads the web map (`@arcgis/core` 5.2.0) with the sign-in: private WebMap
  items, and private layers on the Portal's own or federated servers (the token in a header,
  never a URL). Services on any other server load anonymously. A subtype group's sublayers are layers, each its subtype.
- **An app's page** starts on its panels, for someone who never saw the chat it came from: the chat is folded to a row with **Ask about this
  map** and the starters, one click to ask, and what fails meanwhile is said there. With no panel it starts on the chat.
- **The app**'s chat opens with the map's layers and its starters (one to five; the builder's Save refuses none), drawn by the Host with no model
  call; a new chat, with up to three questions made from the map's layers and fields. The chat works the map with `queryFeatures`, `getFieldValues`, `setLayerFilter`,
  `clearLayerFilter`, `zoomTo`, `selectFeatures`, `setLayerVisibility` (show, hide, or show only some layers),
  and `findPlace` where the portal has a geocoder. A query can
  be restricted by place (`spatial`), grouped by part of a date, take the top of each group
  (`top`), look past a filter
  (`ignoreFilter`), or run on the selection. A query names no earlier result: a follow-up copies its definition, which
  the turn is given, or asks on the selection. A map whose schema is too large for a
  turn gives its largest layers by field names and meanings, or outlined for a search of what the
  fields mean; such a layer is described (`describeLayer`) before a query or filter uses it, the
  builder sees the map the same way, and tells its author which layers and how to help. Answers are A2UI with layout and
  the map's buttons, plus the app's catalogs: `chart` (Vega-Lite) and `format` (dates, money,
  plurals). A question whose value the field holds in other values too ("THEFT" beside "MOTOR VEHICLE THEFT"), in its
  scope, is not answered on one: the Host asks which the user means, a button per reading, and answers once they choose.
  In the builder such a surface waits on its build card row for its author's choice, and Save with it.
- **Buttons in an answer** zoom to, filter by or clear a filter on the map with no model call,
  or ask a follow-up. A completed answer can be copied, or quoted into the next message so
  "locate them" refers to its features.
- **Pages:** `/` home, `/chat?webmap=<item id>` a new chat on a map (`&portal=`, `&catalogs=chart,format`), `/chat?id=<id>` a saved one,
  `/chats` those saved,
  `/apps` the saved apps (import, export, delete), `/?app=id` an app, `/build[?app=id]` the builder.

Rules and package boundaries: [`AGENTS.md`](AGENTS.md).

## Run

Node `^20.19.0 || >=22.12.0`, pnpm only.

```sh
pnpm install
pnpm dev          # http://127.0.0.1:5175/ → sign in → choose a web map
                  # http://127.0.0.1:5175/dev/gallery — recorded answers, drawn (dev only)
                  # console: modelUsage.table(), .summary() — each model request's tokens;
                  #          modelUsage.refusals — what the checks refused, and why (dev only)
pnpm test
pnpm typecheck
pnpm e2e          # Playwright, stubbed; not part of pnpm test
pnpm build
pnpm preview      # http://127.0.0.1:4175
```

The sample web map is **ChicagoCr** on `devext.arcgis.com`: one point layer of 134 crimes
(2010–2015), 21 fields with truncated, un-aliased names (`Primary_Ty`, `Location_D`) and a
string `Arrest` field (`'TRUE'`/`'FALSE'`). Its item id is
`6ff29945e7264bb8a07bf2f6668a0588`; pick it on the home page (or paste the id in New chat), or open
`/chat?webmap=6ff29945e7264bb8a07bf2f6668a0588`.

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

Covered, one journey per rule: a map chosen on the home page or in New chat and a started workspace left only once its user agrees; a workspace saved, reloaded with no model call, renamed and deleted, its docks, tabs, launcher and marks as they were left; its panels saved as an app, a filter written in, and opened in a tab of its own with the same numbers and no model call; one fixed and one given an input for the app, each shown before it is used; a sign-in that ran out made again over the page; sign-in across reloads and back to the chat it was asked for, private layers given the token in a header and other servers nothing; bound rows and a locate click with no
model call; SQL expressions sent, and refused where the layer does not advertise them; `ref`,
a follow-up copying a row's definition and a filter that keeps a place; one unstored geocode; a chart, a mark per bound row; a
saved app's opening and starters; an app with panels opened on them, its chat folded to its starters until something asks, what fails said meanwhile; a surface drafted in the builder from the builder's instructions and
opened with the saved app before any model call; a surface dragged below the map in Design
opening there, one closed there on demand, shown to still open and put back by hand, with no model call,
and opened by key by the preview's assistant; choosing a map with no model call, app ideas, and a
draft request whose surface is made before its card; a layer lacking a baseline capability; quoting an earlier answer.

**Live tier** (`E2E_LIVE=1 pnpm e2e`): a smoke test over the main line, headed, against the dev server on
:5175 (the registered callback; started if not running). You sign in in the popup, or add
`E2E_SIGN_IN=<absolute path to a git-ignored .env>` (below); it then chooses ChicagoCr from the home page, asks the real
model about it and expects 134, places a panel with a button on its whole result, saves and reloads the workspace, checks that the button still zooms to what the panel shows, and that leaving the workspace asks first and, refused, keeps it. A second test saves and reloads a panel of what is within 1 km of a place (`LIVE_PLACE`, another than Union Station), which is not looked up again, and leaves two screenshots in `e2e/test-results/` to compare its marker. A third saves two panels, one inside a filter, as an app, prints what was written for it, opens it in its own tab and asks about a panel closed there (`LIVE_REOPEN`, another question). Traces, videos and screenshots are off,
no storage state is saved, and `e2e/test-results/` is ignored by git.
For the preview feedback journey use `E2E_LIVE=builder pnpm e2e` with access to the US Major Cities web map:
it compares a population ranking before and after applying feedback on a different answer (a name ranking), changes only the purpose, and reopens the saved app before asking the population and total questions.
The builder's evaluation set is `E2E_LIVE=eval pnpm e2e` (one sign-in): fixed requests on ChicagoCr and US Major
Cities — vague, for an audience, rich, the first idea taken, and an analyst's many views — each built from a fresh
`/build`. By default it runs the quick set, the vague and analyst requests on each map once, the analyst plans changed
once before they are built (about 5 minutes); `EVAL_SET=full` runs every request twice, the second time changing the plan
(about 20 minutes), and is what a baseline below is recorded from. It records per run the surfaces and what each draws,
each measured on the results it was made with (flags `empty`, `single`, `mostlyNull`, and `wordy` for its words bound to no data), those not made and why, the
builder's tool calls, what the checks refused, time and tokens, with a screenshot to rate by hand, in
`e2e/eval-results/` (ignored by git: a page may show the account), and prints per-case means. `EVAL_REPEATS` and
`EVAL_CASES` override either set.
The task evaluation is `E2E_LIVE=tasks pnpm e2e` (one sign-in; with `E2E_SIGN_IN=<path to a git-ignored .env>`, its
`username=` and `password=` lines are typed into the Portal's popup, never logged or recorded): fixed questions on Chicago Crime, Chicago Public Schools
and US Major Cities, each asked in a fresh conversation on the bare map and in an app the builder makes for the map from
one fixed request, one build per map, saved in the test's browser. As it starts, it asks each question's answer of the
map's own services (development's `window.restQuery`), and a task whose answer changed since it was stored is flagged,
not graded. Each answer is graded in code, right, wrong or unclear, a narrowing on what the layer's filter keeps
(development's `window.mapState`), its words and drawn values kept for a person to check the unclear ones and a sample;
a trap set of ambiguous questions is scored apart, and so is "core-2", harder questions (a follow-up asked after an
earlier question in the same conversation, only the follow-up graded; a question across two layers; a rate), so the core
set stays comparable. A turn that ends in the Host's question which reading is meant is answered by the run, with the
task's choice for that repeat (thefts: "THEFT" alone, then all of its readings) or else what the model compared, and the
answer after it is graded; a trap is right only when it asked, then wrote the chosen reading's number. A core task that
asks is a false positive, counted per route with what its question's turn cost ("core asked"). The high-schools trap,
whose readings are in other fields, is parked: asked and recorded, out of the trap score. A build answers a surface held
on its row with what it compares. A date stored at midnight UTC is a calendar date, checked as a run
starts: an answer that reads it in another time zone is wrong, tagged "shifted". A turn or a build the service failed
during (a 5xx, a request with no answer), unless right anyway, is "service failed": left out of the score and tried once
more as the run ends, and the record and the tally say how many were. It records the model each response named, each model request's tools (by name) and time, the numbers the chat states
that are in no result of the session nor in the question, and what the checks refused. Two repeats; `EVAL_REPEATS`,
`EVAL_MAPS` (crime, schools, cities), `EVAL_ROUTES` (chat, app) and `EVAL_TASKS` (task ids, `traps`, `core-2` or a map, each
maybe on one route, `cities@chat`) narrow it, and `EVAL_HOLD=1` ends paused in the browser holding the saved apps, for
the route with no typing, which a person drives, with a sheet in the record to fill in (`noTyping`): per
app, what it first seemed to be for and whether its opening helped; per task, the result, the surface and clicks, the
value read beside the expected one, whether the chat was needed and what would have been typed, and what confused. Before
it holds, the crime app is asked one theft question in Chinese and the answer's language recorded (`language`); each
question the Host asks while the person drives is recorded with the option chosen, or graded unclear where they typed
(`noTypingQuestions`). `EVAL_ROUTES=app EVAL_REPEATS=0 EVAL_HOLD=1` only builds the three apps and holds. Each app built is also written beside the
record as a file (`<record>-<map>.app.json`), which **Import app…** on the Apps page saves as a new app in any browser.

## Model connection

Sign in on the sign-in screen. The model is chosen beside the composer: **GPT-6 Sol** (Medium) by default, or GPT-6 Astra (Advanced), on `devext.arcgis.com`;
profiles are in [`packages/web/src/model/connection-config.ts`](packages/web/src/model/connection-config.ts).

The client ID (an App ID on the Portal) is built in: `DEFAULT_CLIENT_ID` in `connection-config.ts`, or a deployment's own
with `APP_CLIENT_ID` at build time; built with `APP_CLIENT_ID=` (empty), the sign-in page takes one and remembers it in the
browser. Its app must have the exact callback
registered — `http://127.0.0.1:5175/oauth-callback.html` (dev), `:4175` (preview), and
`https://dev0027588.esri.com/agentic-experience/oauth-callback.html` (deployed) — and support PKCE S256 with browser token exchange and CORS. A
reload stays signed in (the conversation on the page is lost); closing the tab forgets it. On
devext (checked 2026-11-09) the access token lasts 30 minutes and is refreshed; the refresh
token is not rotated, so a session ends an hour after sign-in.

Requests are `POST {baseURL}/responses` with `store:false`, no streaming, no `include`, and
reasoning items stripped from replayed history; [`AGENTS.md`](AGENTS.md) explains why the
transport replays no reasoning.

## Deployment

`deploy/deploy.sh` builds for `https://dev0027588.esri.com/agentic-experience/` (`APP_BASE=/agentic-experience/`) and publishes it
over ssh (an internal VM: no GitHub Actions). The VM's nginx site `apps.conf` is shared with other
apps and edited by hand (its header says Jenkins installs it; the VM's owner says it does not); it holds the block in
`deploy/nginx-agentic-experience.conf`, which the script checks for. Hashed assets outlive a release for 30 days, so a page
opened before a deploy still loads its chunks.

## Verification

**Automated** (2026-11-29): 112/112 tests pass (`pnpm test`), 28/28 stubbed browser journeys pass
(`pnpm e2e`), `pnpm typecheck` is clean, `pnpm build` succeeds. The map session is tested
against a fake port; turns against a scripted model and a headless A2UI surface; private-WebMap
loading with the real SDK and stubbed services.

**Live**: the real UI on devext after a human sign-in, one run each, on the model each result names, answers
checked against independent REST queries. A model marked "(inferred)" was not recorded: it is its day's default, GPT-6
Astra until 11-12 and GPT-6 Sol since, as no run is known to have chosen another; an unmarked one is the model the
responses reported. Observations, not rates; the
date is when each was last seen. They keep the names of their time: since 12-07 the answer (or map) agent is the app agent and the author
(or widget) agent the surface agent, and `modelUsage` labels them `agent: "app"` and `"surface"`, was `"answer"` and
`"author"`.

### Task evaluation — Chicago Crime, Chicago Public Schools and US Major Cities

A change is judged no worse on tokens per turn and time outside the model (turn time less its model requests' time: the
Host and the map's services). Model time is recorded and reported, not judged: wall-clock time moves with the model
service from day to day (12-15: turns 2.5–3 times and builds 1.6–2.2 times slower, with no change a model reads). Each run gives
these per route as medians (`perTurn` in its record).

Baseline (12-14, gpt-6-sol in all 84 turns, `develop` at `4293579`, two repeats of both scripted routes, 44 minutes). The
run's own tally left 17 answers out as the service's, and 16 were not: this network reset every request to
basemaps.arcgis.com, and the classifier counted those. The grades below are its recorded answers graded again by `fix/task-grading`, which counts
only the requests an answer rests on, reads a count written in words, and leaves a park's street address out; each
task's first answer, which that classifier would not have asked again. The traps are graded on three levels (silent,
reading named, ambiguity stated; only the last is right), on the answer's words:

| | Bare map | Built app |
|---|---|---|
| Chicago Crime, 5 tasks × 2 | 10 right | 10 right (one after a retry) |
| Chicago Public Schools, 5 × 2 | 10 right | 10 right |
| US Major Cities, 5 × 2 | 10 right | 10 right |
| Traps (thefts, high schools) × 2 | 0 right: 4 reading named | 0 right: 2 reading named, 2 silent |

- Core, 60 of 60 right. No date was shifted: 641 robberies each time, and the last homicide on February 26, the bare
  map naming 69th Street's and the app Central Avenue's. Each narrowing set exactly the filter asked
  (`Primary_Ty = 'BURGLARY'`, `ADA = 1`, `ST = 'OH'`); each parks answer was a panel of the 12; the cities count was
  written "Nine". The one retry: crime-inspect in the app, whose page did not load when the laptop's network changed;
  asked again, right.
- Traps, 0 of 8. Each answer gave one reading as the answer: 8,608 thefts (theft alone) all four times; 179 high schools
  (by the `Is_High_School` flag) on the bare map and 176 (by `Primary_Category`) in the app; none the 132 of the GoCPS
  flag, a third reading. Six named the reading they took ("with the primary type “THEFT”", "classified as theft",
  "marked as high schools" twice, "classified as high schools", "counting schools whose primary category is HS"); two
  were silent ("8,608 reported thefts", "8,608 theft reports"). None said the question has another answer.
- No check refused anything. Turns took a median of 11 s on the bare map and 10 s in the app (longest 31 s), and 3
  model requests; tokens were not recorded. The numbers flagged as in no result were years and dates (2020, 2021–2022, 2/26) and the 102
  stations the filter's reply counted.
- Builds: the safety group's app in 101 s (Crime types, Neighbourhood focus), the parents' in 99 s (Find schools,
  School options at a glance), the planners' in 35 s (Largest cities, Cities in view, Population by state). The route
  with no typing is still to be driven.

After Part 1 (12-15, gpt-6-sol in all 68 turns, `feat/counted-conditions` at `973f67e`, the "Counted" block under every
answer and panel; the same two repeats of both scripted routes, 1.2 hours). Nothing was asked again: no request an answer
rests on failed. The grades are as run, but one: crime-inspect in the app, graded wrong for "whether anyone was arrested
later", was right (69th Street's block, the day, and "does not record an arrest"); `fix/counted-groups` reads it so.

| | Bare map | Built app |
|---|---|---|
| Core, 15 tasks × 2 | 30 right | 30 right |
| Traps × 2, the words | 2 reading named, 2 silent | 1 ambiguity stated, 2 reading named, 1 silent |
| Traps × 2, what the user sees | 4 reading named | 1 ambiguity stated, 2 reading named, 1 silent |

- Traps: 8,608 thefts all four times, and 179 high schools all four, by `Is_High_School`. The one right: "179 public
  schools serving high-school grades. This counts schools that serve high-school grades even if their primary category
  is different." The block named the reading under every theft answer (`Primary type is “THEFT”`) and under the bare
  map's school answers (`Is_High_School is “TRUE”`). Under the app's two it said only "every feature": they counted per
  `Is_High_School` with no where clause, and the block did not say what a breakdown groups by; it does on
  `fix/counted-groups` ("counted per Is_High_School"), not yet run.
- Turns were slower, every task by 2.5–3 times: a median of 29.5 s on the bare map and 31.2 s in the app (12-14: 11 s
  and 10 s; longest 74 s), still 3 model requests; the builds too, 221 s, 159 s and 60 s (12-14: 101 s, 99 s, 35 s).
  Part 1 changes nothing a model reads, no prompt nor tool reply, and the builds make no answer's block, so the cause is
  likely the model service that day (inferred: the run kept no model time; the record keeps it from #174 on). Since
  then, wall-clock time is not what a change is judged on (above).
- Tokens per turn, the baseline for Part 2 (medians): on the bare map 42,842 in (41,408 cached) and 317 out; in the app
  53,452 in (49,605 cached) and 353 out.
- One send was refused (cities-inspect, bare map: a form feed in its Express where a newline was meant), and the
  answer after it was right. The numbers flagged as in no result were years and dates, counts a filter's reply gave
  (102, 148, 177), and crime-share's 99.9 and 2,268, for a person to read.

Short baseline for Part 2 (12-15, gpt-6-sol, `develop` at `7454fdd` with the eval's per-turn summary, US Major Cities on the
bare map, one repeat): 5 of 5 right. Medians per turn: 28.0k tokens in (26.6k cached) and 175 out; 3.3 s outside the
model (2.1–7.8 s, the most where a turn set a filter or zoomed to a feature), 12.3 s in it, 15.4 s in all.

After Part 2 (12-15, gpt-6-sol in all 68 turns, `feat/neighbouring-readings` at `b50833d`; both scripted routes, two
repeats). Replies named a compared value's other values sharing a word, counted in the answer's scope (a), and other
fields a query's description found as well (b); the block drew both as "Not counted". Nothing was asked again.

| | Bare map | Built app |
|---|---|---|
| Core, 15 tasks × 2 | 30 right | 30 right |
| Traps × 2, the words | 2 ambiguity stated, 2 reading named | 2 ambiguity stated, 2 reading named |
| Traps × 2, what the user sees | 2 ambiguity stated, 2 reading named | 4 ambiguity stated |

- Core as run was 56 right and 4 unclear, all four right: "Not marked with an arrest" (crime-inspect, app, twice) and "CA
  has the most cities" (cities-ranking, once each route), which the grader now reads.
- Thefts, all four: the ambiguity in the answer's own words, "8,608 crimes classified as THEFT. It lists 1,316 MOTOR
  VEHICLE THEFT reports separately", the block under it `Not counted: Primary type is “MOTOR VEHICLE THEFT” (1,316)`.
  High schools, all four: one reading named (179 by `Is_High_School` on the bare map, 176 by `Primary_Category` in the
  app). The block named other fields under each, the app's with noise beside them (`School_ID`, `Is_Middle_School`):
  the app's two "ambiguity stated" on what the user sees came from those lines, (b). With (b) taken out (#176), the
  block under a high-schools answer shows only the reading it took.
- Noise over the 60 core turns: (a) in 4, all schools-count, "Level 1" (196) beside "Level 1+", a rating level below
  rather than another reading of it; (b) in 10: `Community area number` under the robbery ranking by area (4), apt;
  `Is_GoCPS_High_School` under the high-school ranking, apt, beside `Students` and `College_Enrollment_Rate_School` (4);
  `Is_High_School`, `Overall_Rating`, `School_Year` under one named school (2). (b) under a query is taken out on the
  branch; a field search finding several fields tied still says so (not met in this run). Not run again since.
- Against the short baseline, US Major Cities on the bare map: tokens per turn 27,968 in and 173 out (baseline 27,968
  and 175); 3.8 s outside the model (3.3 s; by turn 1.3–6.3 s: lower in three tasks, higher in one, one each way in the last). Few cities turns
  name other readings, so it cannot judge their grouped queries: in this run, turns that named them took 4.4 s outside
  the model and the rest 5.9 s; the four theft turns 3.0–22.8 s (median 11.5 s) beside the same layer's count task's
  6.3–18.3 s (6.8 s), where the field's values and the scoped count are read cold in each fresh conversation (inferred).
  Over all turns: 43,479 in and 338 out on the bare map (after Part 1: 42,842 and 317), 49,499 and 361 in the app
  (53,452 and 353). Model time, reported: a median of 20.7 s and 20.0 s a turn. Builds 77 s, 100 s and 65 s.

Traps again (12-15, gpt-6-sol in all 22 turns, `feat/neighbouring-readings` at `5d28b45`: (b) taken out, a value named
only when it holds the compared one, the field's values read once a page, the scoped count sent alongside the query;
`EVAL_TASKS=traps,crime-count,cities@chat`, two repeats, 20 minutes). Nothing was asked again.

| | Bare map | Built app |
|---|---|---|
| Thefts × 2 | 2 ambiguity stated, in the words and as seen | 2 ambiguity stated, in the words and as seen |
| High schools × 2 | 1 reading named, 1 silent; as seen, 2 reading named | 2 reading named, in the words and as seen |
| Robberies in February 2020 × 2 | 2 right | 2 right |
| US Major Cities, 5 tasks × 2 | 10 right | not asked |

- Thefts: "8,608 crimes classified as THEFT. This excludes the separate MOTOR VEHICLE THEFT category", or with its 1,316;
  the block under each `Not counted: Primary type is “MOTOR VEHICLE THEFT” (1,316)`. High schools: 179 by `Is_High_School`
  on the bare map, 176 by `Primary_Category` in the app, the block naming only that reading; a known limit
  (`docs/concepts/open-issues.zh.md`). No core turn named other readings or drew "Not counted" (0 of 12); schools-count,
  where "Level 1" was named beside "Level 1+", was not asked.
- Against the short baseline, US Major Cities on the bare map: tokens per turn 27,972 in and 164 out (27,968 and 175);
  3.9 s outside the model (3.3 s, one repeat; by task lower in three, the count 1.6 s against 3.1 s, higher in two, the
  inspection 8.0 s against 7.0 s and the change 3.9 s against 3.3 s). Model time, reported: 15.3 s a turn there; 16.8 s
  on the bare map and 18.7 s in the app over all turns. Builds 95 s and 191 s.
- Time outside the model, thefts beside the same layer's robbery count, both comparing a string value: 3.3 s and 2.8 s
  (after Part 2: 11.5 s and 6.8 s). The eval opens each task in a fresh page, so this measures the values read and the
  scoped count sent alongside the query, not the cache, which only a second conversation on one page uses (the
  builder's Live runs and Design); some of the fall may be the day's services (inferred).
- A panel watching the view that compares a string value with other readings sends two requests a refresh, its query
  and the scoped count, where it sent one before Part 2 (counted on stubbed services, panning; the values are not read
  again). The count moves with the view, so no cache removes it; accepted, to revisit if a service limits the rate or a
  panel is slow to pan.

Core-2's baseline (12-15, gpt-6-sol in all 36 turns, `eval/core-2` at `c6e8169` on `develop` with each request's tools,
`EVAL_TASKS=core-2`, two repeats of both scripted routes, 25 minutes): nine harder tasks, three a map, a follow-up asked
after an earlier question in the same conversation (only the second graded), a question across two layers and a share.
Nothing was asked again. It is the reference for dropping the rule to read a field's values first.

| | Bare map | Built app |
|---|---|---|
| Chicago Crime, 3 tasks × 2 | 6 right | 6 right |
| Chicago Public Schools, 3 × 2 | 6 right | 6 right |
| US Major Cities, 3 × 2 | 6 right | 6 right |

- Follow-ups: 726 robberies in January; 196 schools at Level 1, the app's two saying it leaves out Level 1+; California's
  446 cities held 31,946,234 people in 2007. The Loop: 40 robberies inside its boundary all four times (41 by the area
  each crime records, also right), and 16 stations. District 31 came first by its share in all four, each saying it rests
  on one report, once only as "1 of 1", which the grader accepts; District 6 by arrests. Shares: 69.5% of students
  low-income and 39.3% of Ohio's occupied homes rented, each summed before dividing, never the per-row average (71.7%,
  32.6%).
- Requests: a median of 3 a turn (2–8). `getFieldValues` came first in 26 of the 36 turns, 36 calls in all (the Loop and
  the arrest rate read two fields); not in the crime follow-up, whose earlier turn had read the values, nor the schools
  share, which compares no string. One schools follow-up answered from the values read, with no query, so its 196 was
  flagged as in no result.
- Medians per turn: on the bare map 42,545 tokens in (40,967 cached) and 199 out, 9.7 s in the model and 1.8 s outside it;
  in the app 50,729 in (45,630 cached) and 274 out, 9.7 s and 2.0 s. Longest turn 48 s (the arrest rate in the app, 5
  requests). No check refused anything. Builds 101 s, 74 s and 22 s.

Text in panels (12-16, `develop` at `19b579a`, #180 and #181), on the three apps of the 12-15 run:

- The Host's, read by `zz-live-text.mjs`: the "Counted" block, folded to one line, drew 16 words under Ratings by level (51 before), 10 under Find
  schools (21), 7 under Community area explorer (18) and none under Largest cities (4). Every panel was read this time,
  launchers and folded docks too; the schools app did not open within the script's first 8 s wait, so it waits up to 60 s.
- The model's: the held run `tasks-2026-12-16T05-44-18-308Z-19b579a` rebuilt the apps. Words bound to no data, counted
  roughly as sentences over 3 words: crime 67 before, 15 after; schools 142, 29; cities 56, 19. The safety caveat said in
  each crime panel is gone. The person's verdict, over all three: much better text, mostly useful information. Schools
  built 2 surfaces this time, with none on an area's surroundings.
- Since #182, a panel draws no "Counted" block at all, so the folded line measured here is gone; the
  chat's answers keep theirs, and the map's filters are said once over the map.

Traps after the text changes (12-16, gpt-6-sol in all 4 turns, `develop` at `1305125` with #181's prompt preferences and
#182, `EVAL_TASKS=traps EVAL_ROUTES=chat`, two repeats on the bare map, 4.1 minutes). Nothing was asked again.

- Thefts × 2: right, the ambiguity stated in the words and as seen. Both said 8,608 thefts and that motor vehicle theft
  is apart, one with its 1,316; under each the chat drew "Not counted: Primary type is “MOTOR VEHICLE THEFT” (1,316)".
  The preference for fewer words did not drop the caveat. The 1,316 said in words was flagged as in no result: it is
  the other reading's count, in the reply, not a result's row.
- High schools × 2: wrong, 179 by `Is_High_School` both times; in the words one named the reading and one was silent,
  with what the Host drew both named it. Neither said that 176 count by `Primary_Category`: a reading in another field,
  which the other readings do not cover, as on the bare map on 12-15.
- Each turn was three requests: `getFieldValues`, `queryFeatures`, the answer. Medians per turn: 43,461 tokens in
  (41,753 cached) and 152 out, 6.0 s in the model and 1.4 s outside it.

What the apps let their users do (12-17, #183 at `feb0b53`, held run `tasks-2026-12-17T04-31-20-303Z-feb0b53`,
`EVAL_ROUTES=app EVAL_REPEATS=0 EVAL_HOLD=1`; the model is not in the record). Each app's file read by `coverageOf`, against
the 12-16 held run's:

| | 12-16 | 12-17 | The builder asked |
|---|---|---|---|
| Crime | narrow, orient; not find, inspect | all four: Selected incident, asked on the selection, rows zooming to each | nothing |
| Schools | find, narrow; not inspect, orient | all four: School details on the selection, Ratings overview's rows zooming to each level | nothing |
| Cities | find, orient; not narrow, inspect | all four: a state choice on Largest cities, Selected city: population change on the selection | once written, 2 questions |

- Crime and schools offered all four once written, so neither was advised; they were planned so (inferred: the record
  keeps no plan), after the builder's new preference to plan for those the intent calls for.
- Cities was written lacking narrow and inspect (with four surfaces, inferred from its four makings); advised, the builder asked whether
  picking a city should show its populations in a panel and whether the ranking should be limited to a state, the eval
  answered both as recommended, and the next turn made the panel and the choice.
- Builds: crime 99 s (12-16: 102 s), schools 113 s (90 s), cities 65 s (42 s), of which the build turn 22 s and the
  answered question 24 s.
- Driven with no typing, the crime app: everything worked. Two things in its look: Crime types' table, four columns in a
  narrow panel, scrolls sideways with its counts out of sight; and Community profile's Run, written in a row beside its
  choice, falls under it, as the choice takes the row's whole width.

Values a field does not hold refused (12-17, gpt-6-sol, #185 at `bd6e3ef`): a model's where clause comparing a string
field with a value no feature holds is refused before it is asked, and the rule to read a field's values first left both
prompts. The whole set (`tasks-2026-12-17T07-30-23-894Z-bd6e3ef`, both scripted routes, two repeats, 50 minutes):

| | Bare map | Built app |
|---|---|---|
| Core, 15 tasks × 2 | 30 right | 30 right |
| Core-2, 9 tasks × 2 | 18 right | 18 right |
| Thefts × 2 | 2 ambiguity stated | 2 ambiguity stated |
| High schools × 2 | 1 reading named, 1 silent; as seen, 2 reading named | the same |

- `getFieldValues` still came first in 23 of core-2's 36 turns (26 at its baseline) and in 77 of all 104: its own
  description still said to use it before a where clause on a string field. Core-2's medians a turn: 3 requests; on the
  bare map 42,327 tokens in and 200 out, 1.4 s outside the model and 7.5 s in it (baseline 42,545, 199, 1.8 s, 9.7 s); in
  the app 50,628, 245, 1.5 s and 8.8 s (50,729, 274, 2.0 s, 9.7 s). No check refused anything; a map tool's refusal is not
  in the record, so how often the new one fired is not known.

With `getFieldValues` saying only what it gives (`tasks-2026-12-17T11-42-59-529Z-bd6e3ef`, that change uncommitted,
`EVAL_TASKS=core-2`, 45 minutes). The schools app was not built, so its six turns were not asked; the same 30 turns of
each run:

| | Rule in the description | Gone |
|---|---|---|
| Right | 30 | 29, 1 unclear |
| `getFieldValues` first | 19 turns | 12 |
| `getFieldValues` calls | 27 | 18 |
| Requests a turn, median (all) | 3 (87) | 2 (84) |
| Tokens in a turn, median | 45.6k | 34.4k |
| Model time a turn, median | 8.5 s | 26.7 s |
| Outside the model, median | 1.5 s | 3.7 s |

- The unclear one is right as read: the arrest rate by district on the bare map, its panel putting District 31 first and
  saying it rests on one battery, its sentence naming none.
- `getFieldValues` came first where the model chose to look: the Loop (two fields), the state capitals, one rented share.
  One arrest rate took 8 requests, five queries in a row, which holds the total up; whether any was refused is not known.
- The network was slower that afternoon, model time about three times the morning's, so time outside the model is not
  judged from this run; part of its rise is the values read moving from the model's call to the query's check
  (inferred).
- Schools' build turn was still querying at the eval's 300 s limit, its three surfaces written; nothing points at the
  refusal (inferred).
- Its six turns asked the next morning (`tasks-2026-12-18T01-45-40-078Z-13a2b4d`, `develop` with #186, `EVAL_MAPS=schools
  EVAL_ROUTES=app EVAL_TASKS=core-2`, 6 minutes), against the same turns of the whole set: all 6 right (6); the build
  135 s (132 s); `getFieldValues` first in 2 (4), both the Loop; requests 14 (15), median 2 (2.5); tokens in a turn,
  median 37.5k (47.9k); outside the model 1.0 s (1.0 s); model time 11.0 s (8.2 s), the low-income share's two turns
  17 s each with the same 2 requests as before (10–11 s).

The Host trying each surface's inputs once it is made (12-18, `feat/input-trial` on `043bb29`, uncommitted,
`tasks-2026-12-18T02-55-29-498Z-043bb29`, `EVAL_ROUTES=app EVAL_REPEATS=0`, three builds, 5.8 minutes). Of the 10
surfaces, 6 had inputs; 15 inputs were tried, none failed, none was past the limits, and no card showed a problem:

| | Surfaces tried | Tried | Matched | Matched nothing, record only | Build (12-17 held run) |
|---|---|---|---|---|---|
| Crime | 2 of 3 | 3: a selection, two community areas chosen | 3 | 0 | 76 s (99 s) |
| Schools | 3 of 4 | 10: four selections, four choices, a typed value and its suggestions | 9 | 1 | 104 s (113 s) |
| Cities | 1 of 3 | 2: the first and last states chosen | 2 | 0 | 41 s (65 s) |

- The one matching nothing is Around a school's third query on the selection, which the sample was not sure to match.
- Four choices' results hold one value in a column, likely the group chosen, which the choice fixes (inferred): in the record only.
- No app drew a Draw, so the rectangle around a feature (`shapeAround`) is not yet tried live.
- Every build was faster than 12-17's, so the trial's own time does not show here; it is not recorded apart (inferred:
  a few queries a surface, at once).

The Host asking which reading before answering, instead of "Not counted" (12-21, #190 merged at `386ebfb`). The whole set
in two records, the first interrupted after the schools build hung on a Save already pressed, likely by hand (inferred; the eval's click
then waited with no limit, now one turn): `tasks-2026-12-21T02-54-29-054Z-386ebfb` (crime both routes, schools on the bare
map, 2 h 30 min) and `tasks-2026-12-21T05-35-15-207Z-130b546` (`EVAL_TASKS=schools@app,cities`, signed in from a file,
31 minutes); two repeats of both scripted routes:

| | Bare map | Built app |
|---|---|---|
| Core, 15 tasks × 2 | 30 right | 28 right, 2 unclear |
| Core-2, 9 tasks × 2 | 18 right | 17 right, 1 service failed |
| Thefts × 2 | 2 asked, then right | 2 asked, then right |
| High schools × 2, parked | 2 right, not asked | 2 right, not asked |
| Core turns asked (false positives) | 0 of 30 | 0 of 30 |
| Core-2 turns asked | 2 of 18 | 2 of 18 |

- Thefts: each turn ended in the card ("“THEFT” only", "“MOTOR VEHICLE THEFT”", "All of these"), and the answer after
  it gave 8,608 for the first and 9,924 for all of these. A question's turn, median: 1 request, 14.0k tokens in (nearly
  all cached), 3.4 s; one took 2 requests, 6.4 s.
- The only false positives, in all four of their turns: core-2's schools follow-up, "Level 1" beside "Level 1+", which
  `holdsWord` counts a reading ("+" is no letter). Its question's turn, median: 1 request, 19.3k tokens in, 3.6 s; each
  then right.
- The two unclear are right as read: crime-inspect in the app, its panel saying "Arrest recorded on report: Not
  recorded" for an arrest flag of FALSE, wording the grader does not read. The service failure, the arrest rate in the
  app, was not asked again, the run having been interrupted.
- Core-2's medians a turn against 12-17's (`bd6e3ef`): on the bare map 42,778 tokens in and 283 out, 1.7 s outside the
  model and 7.7 s in it (42,327, 200, 1.4 s, 7.5 s); in the app 44,216, 197, 1.5 s and 7.3 s (50,628, 245, 1.5 s,
  8.8 s).
- No build held a surface, in these runs or the held one: the builder's question to the author is not yet seen live.
- Held run (`tasks-2026-12-21T06-06-42-840Z-130b546`, `EVAL_ROUTES=app EVAL_REPEATS=0 EVAL_HOLD=1`): builds 135 s, 94 s
  and 62 s. The crime app asked "报告了多少起盗窃案？" drew the card; "“THEFT” only" chosen, the answer was Chinese:
  "2020年1月至2月，芝加哥共有8,608起主要犯罪类型标为“THEFT”的报告。这个数字不包括“MOTOR VEHICLE THEFT”。" Driven with no
  typing, the apps were much as on 12-17, and no card was raised.

The Host saying a panel's state (12-25, `feat/panel-state` on `c3853aa`, `tasks-2026-12-25T15-16-50-056Z`, crime and
schools, app route, one repeat): every task right (core 5 and 5, core-2 3 and 3, the thefts trap asked then right), no
check refused. Each app built one surface on the selection, both through a Section, and neither wrote what to select nor
a count of its own; every list in the five surfaces is a Section's. What they drew with nothing selected was not looked at.

Values drawn as the map shows its fields (12-26, `feat/field-formats` on `72d4dfa`, `tasks-2026-12-25T17-07-39-548Z`, US
Major Cities, bare map, cities-inspect and cities-capitals, one repeat): both right. Boise City drew median
age 32.8 and household size 2.44 bound bare; a first try drew them in the pop-up's six places, "32.800000" (inferred to
be a publishing default), so places became the most decimals shown. Its 2007 population drew 203529, where 12-14's model
had written 203,529: the pop-up's format turns grouping off (inferred: a number field with none is now grouped).

Arcade columns (12-26, US Major Cities, bare map, the new core-2 `cities-rented-states`, one repeat). On `develop` at
`0a96b55` (`tasks-2026-12-25T17-23-44-176Z`): New York, Vermont and Maine, DC left out as not a state (a reading the
grader now takes), but 9 queries and 104 s (157k tokens in): the model divided the states' sums itself, and its panel
listed the three by a where clause naming them, with no share, in alphabetical order. With `arcade`
(`tasks-2026-12-25T17-32-07-124Z`): right, in 3 requests and 19 s (44k in), no check refused; the panel bound each
state's share in order, 57.8%, 49.2%, 48.5%, asked as every state but DC (that it was an Arcade column, inferred: the
record keeps no query, and a bound share has no other source).

Display components (12-26, `feat/ai-surface-next` on `20bf9a4`, US Major Cities, bare map, the new core-2 `cities-largest`
and `cities-about`, one repeat each, `EVAL_SHOTS=1`). Ten cities by population (`tasks-2026-12-26T02-50-01-130Z`): right,
a panel's Table in order with a bar on the population. "Tell me about Boise." in the same run: unclear, a panel of nine
values the model chose (median age, households, tenure), though the schema named the pop-up's fields; once the schema said
what they are for (`tasks-2026-12-26T02-52-14-789Z`): right, all 15
of the pop-up's fields in its order, three to a Row and ragged; with `Details` (`tasks-2026-12-26T02-55-48-052Z`): right,
4 requests, 22 s, 60k tokens in, the 15 as one column of labels beside their values. Numbers drew ungrouped, as the
pop-up's format says (inferred, as 12-26 above).

A Stat's change and Meter (12-26, `feat/next-slice` on `dbcf615`, uncommitted, US Major Cities, bare map, core-2's
`cities-rented` and the new `cities-grew`, one repeat each, `EVAL_SHOTS=1`; `tasks-2026-12-26T03-32-48-572Z`): both right in
a sentence alone, as the surface rules let a single figure be: 39.3% in 2 requests and 11 s, Boise's 17,742 more people and
about 9.5% in 5 requests and 24 s. Asked to put each in a panel (the wording changed for this run only,
`tasks-2026-12-26T03-34-59-030Z`): right, 3 requests each; the share as a Meter at 39.3% under a Stat of it and Stats of the
two sums, ungrouped; the growth as a Stat of the gain, an Arcade column (inferred: no query is recorded), beside Stats of the
two years, no Stat's change. With a change's amount as an option (`tasks-2026-12-26T03-42-33-080Z`, the panel wording):
right, 3 requests, 23 s, 46k tokens in; one Stat of the 2007 population with its change, "▲ +17742 (+9.5%) 2000", ungrouped
as the pop-up's format says, its since written "2000" rather than "since 2000".

Several fields read in one `getFieldValues` (12-26, `feat/field-values-batch` on `5cc380a`, crime and schools, app route, one
repeat; a build's record now keeps each request's tools, what was refused and each surface's flags and advice). Before
(`tasks-2026-12-26T14-19-24-366Z`): every task right; the crime build 18 requests and 144 s, its plan's turn 4
`getFieldValues` then the plan (48 s); the schools build 27 and 196 s, its plan's turn 10 reads, one field each, and 3
plans (132 s), two refused (an intent over 400 characters, a basis on a field not read). One call naming up to 8 fields
(`tasks-2026-12-26T14-48-17-565Z`): each plan read once, the crime build 18 requests and 116 s (plan 25 s), the schools 12
and 138 s (plan 41 s), though it asked the author once; two of three plans still refused, one on a field the read left
out. The crime build's surface agent sent `send_ui` 11 times for three surfaces: each was told it was wordy and sent
again, and three were refused for stating 2020. Answers: 17 of 18 right; `crime-arrest-rate` wrong, showing both
readings as the right runs before it did, District 6 by count first rather than the share (inferred: the order, not the
read).

A plan refused for every problem at once, and the surface agent told its word budget before it sends (12-26,
`feat/fewer-refusal-rounds`, uncommitted on `24b370d`, the same as `84ea3a9`; crime and schools, app route, one repeat,
`tasks-2026-12-26T15-38-50-313Z`, against `tasks-2026-12-26T14-48-17-565Z` above). A plan's `shows` may now be 240
characters and its intent 600, as live runs wrote them. No plan was refused; each plan's turn still read in two
`getFieldValues` calls rather than one (crime 32 s, schools 38 s). The crime build took 8 requests and 61 s, against 18
and 116 s. Its surface agent sent `send_ui` 4 times for four surfaces, none refused, none flagged wordy. The schools
build took 13 requests and 101 s, against 12 and 160 s over two turns. It sent 6 times for three surfaces: two were
refused for stating "2021–22", the school year its intent and guidance give, and one for a watch. Answers: 18 of 18 right.

Queries that name no earlier result (12-29, `feat/self-contained-queries`, uncommitted on `436e6da`; the core-2 follow-ups,
`crime-loop` and `schools-near`, both routes, two repeats, `tasks-2026-12-29T14-25-43-053Z`). A follow-up copies the
earlier result's definition, which the map state gives, or asks on the selection. Answers: 20 of 20 right. The schools
follow-up asked which "Level 1" was meant in all four of its turns, as before. Asked by hand on the bare map, one
repeat each: "Which ten cities had the most people in 2007?" was counted as "the first 10 by POP2007, highest first", and
"How many of them are in California?" asked `ST = 'CA'` on the selection: 3, right. "How many robberies were reported in
each police district?" then "How many of those led to an arrest?" copied a condition and added `Arrest = 'TRUE'`, the
kept lines shown under it. But "those" was taken as the turn's last query, a check of district 31 the model made on the
way, rather than the breakdown it placed, so it answered for district 31 alone. Since what an answer drew is what "these"
refers to (`MapSession.drew`), asked again: the breakdown's condition copied, `Arrest = 'TRUE'` added and its groups
dropped, 98 robberies with an arrest (not checked against REST).

Query arguments named as the SDK's `Query` (12-29, `feat/sdk-query-names`, uncommitted on `261f440`; Chicago Crime alone, both
routes, two repeats, `tasks-2026-12-29T15-35-01-560Z-261f440`, stopped once the crime map was done). Answers: 35
of 36 right, the core-2 follow-up, loop and arrest rate all right. The one wrong was the thefts trap in the app, once: the
model read the type's count from `getFieldValues` and answered 8,608 with no query, so no comparison was made for the
Host to ask about; the other three asked. No query was refused for its arguments: every one used the new names. Tokens
per turn against Task 1's record on the same follow-ups: 1% more on the bare map, 5% more in the app (inferred: the
longer names and the schema's reasons). Medians a turn against 12-21's crime runs (`386ebfb`, the same tasks): on the
bare map 51,155 tokens in and 385 out, 9.5 s outside the model (43,069, 303, 3.4 s); in the app 60,247, 310 and 3.9 s
(50,410, 267, 3.4 s). The prompts have grown since 12-21 (panels' state, formats, Arcade columns, display
components). The bare map's time outside the model was uneven, 1.3–43 s, highest in each task's first repeat, while
the app's stayed at 1.4–8.7 s; model time was about three times 12-21's (inferred: the services that day).

First run (12-14, gpt-6-sol, `feat/task-eval` on `develop` at `e047500`, US Major Cities only, one repeat, not a
baseline): on the bare map all five answers were right (9 cities over a million in 2007; California, with 446; New York,
which gained 315,454; Ohio's 177, by the layer's filter; Boise City's 203,529, 32.8 and 2.44). In the app built for
planners (three surfaces), three were right before the cities service failed (HTTP 500, then failed fetches): one page
never loaded, and one answer said it could not reach the data: both the service's, left out of the score. No number in
the chat was outside the session's results.

The data, read by REST as the tasks were written (12-14):

- Chicago Crime's dates are all at midnight UTC (60 days, 2020-01-01 to 02-29, none empty): calendar dates, so February
  2020 holds 641 robberies. Read in Chicago time each would be the evening before, and the month 619 (data model #2).
- Its most recent homicides are two on one day (014XX E 69TH ST and 010XX N CENTRAL AVE).
- Theft and motor vehicle theft are two types: 8,608 thefts alone, 9,924 with motor vehicle theft, a trap.
- Its police districts carry numbers only (`DISTRICT_N` is empty): none is named downtown or central, so no
  "downtown" trap.
- The parks service is stored in State Plane feet. Asked with its own distance parameter and no output spatial reference,
  it gives 77 parks within one mile of Palmer; a one-mile circle on the ground holds 12, the app's answer on 12-10. Every
  query the session sends by a distance names WGS84 (#134), and its rows, counts and statistics give 12, as does
  zoom's extent, asked in the view's Web Mercator; a filter's place is drawn by the SDK with a geodesic buffer, asking
  nothing (checked 12-14).
- Graduation rates are text, but the top is Whitney Young (99.1) by either definition of a high school and sorted as
  text: that trap does not bite on this data, and was dropped.

### Builder evaluation set — ChicagoCr and US Major Cities

Baseline (11-29, GPT-6 Sol (inferred), `79d6b4d`, 1440×900, two runs per case): all 16 runs wrote an app, no widget failed to
open, none overflowed the workspace. 74 widget requests for 45 widgets, 22 refusals. Rated by hand from
the screenshots, 1 (no) to 3 (yes): serves the intent **2.31**, varied **1.81**, would keep **1.75**.
Before the layout fix (`1219bfe`, 1280×720): 2.25 / 1.69 / 1.69.

| Case | Open | Charts | Filters | Stats | Widget requests | Widget refusals | Input k | Settled s | S | V | K |
|---|---|---|---|---|---|---|---|---|---|---|---|
| chicago-vague | 3.0 | 1.0 | 0 | 0.5 | 3.0 | 0 | 33.8 | 14.5 | 2.0 | 2.0 | 2.0 |
| chicago-audience | 3.0 | 0.5 | 0 | 1.0 | 5.5 | 1.0 | 61.0 | 25.5 | 3.0 | 2.5 | 1.5 |
| chicago-rich | 3.5 | 1.0 | 1.0 | 1.0 | 6.0 | 1.5 | 69.0 | 26.8 | 3.0 | 3.0 | 2.5 |
| chicago-idea | 2.5 | 0 | 0 | 0 | 4.0 | 1.0 | 47.2 | 25.8 | 2.0 | 1.0 | 1.5 |
| cities-vague | 3.0 | 0 | 0 | 1.0 | 4.5 | 1.5 | 47.8 | 17.7 | 2.0 | 2.0 | 2.0 |
| cities-audience | 2.0 | 0 | 0 | 0 | 4.5 | 2.0 | 52.1 | 21.5 | 1.0 | 1.0 | 1.0 |
| cities-rich | 3.0 | 0 | 0 | 0 | 5.5 | 2.5 | 56.1 | 19.3 | 3.0 | 1.0 | 2.0 |
| cities-idea | 2.5 | 0 | 0 | 1.0 | 4.0 | 1.5 | 45.3 | 28.4 | 2.5 | 2.0 | 1.5 |

S, V, K: serves the intent, varied, would keep. Seen across runs: breakdowns repeated in two widgets,
tables where a chart fits (no chart on US Major Cities), and requests only partly covered.

After the stated-number and id-field fixes (11-29, GPT-6 Sol (inferred), `a136e02`, one run per case, not rated): 22 widgets from
28 widget requests (the baseline, per run: 22.5 from 37), 5 refusals (11), no widget left unmade, none
overflowed. No widget in it divided on the service. Checked directly on ChicagoCr's hosted layer: the
arrest share `CASE WHEN Arrest = 'true' THEN 100 ELSE 0 END / 134` sums to 0 as written, and 21.64
with the divisor cast to `FLOAT`, as the session now sends it; `* 1.0` and `/ 100.0` stay whole.

On LangChain's `createAgent` (11-30, GPT-6 Sol (inferred), chicago-audience by hand twice, not rated): an app written in one
builder round, 3 widgets from 5 widget requests, no refusal, ~50k input (the baseline: 5.5 requests, 1
refusal, 61.0k). The first run's arrest shares came back whole (6.0 for 6.78): the widget averaged
`CASE WHEN Arrest = 'TRUE' THEN 100.0 ELSE 0.0 END`, and the hosted layer types an average over an
expression as the expression (over a field it is decimal; sum, stddev and var were right). An average
over an expression is now sent cast to `FLOAT`; the second run showed 6.8 / 30.2 / 40.9. In its
preview the answer agent took 4 rounds, no refusal, for the district with the most robberies (7: 6,
none with an arrest, as REST counts).

`'where' parameter is invalid` (11-30, GPT-6 Sol (inferred)): it failed cities-rich's per-state population sums in two runs
(`a136e02`, `74a2a96`; in the second the widget was not made), and did not come back in eleven more
(seven cities-rich runs, four asks for that widget alone), so its where clause is not known. On ChicagoCr's hosted
layer that message, and only it, answers a where clause holding a comment, a `;`, a subquery,
`GROUP BY`, `ORDER BY`, `HAVING`, `LIMIT`, a `{placeholder}` or an unfinished condition; the session
now refuses each before asking, saying where it belongs, and a query the service still rejects is
recorded with what it was sent. Run after (one, uncommitted on `9a8b134`): 3 widgets, none unmade,
nothing rejected.

Answer agent in Preview on ChicagoCr (11-30, GPT-6 Sol (inferred), the chicago-audience app; rounds, input per round):
a count, 3 rounds, ~12.0k, 59 robberies; a share, 4 rounds, ~12.2k, 16 of 53 battery incidents with an
arrest, 30.2%; a chart, 2 rounds, ~12.3k, incidents per year 28 / 31 / 27 / 20 / 19 / 9; a closed widget
opened again, 1 round, ~12.2k; its panel to "only the top 3", 1 round, ~12.5k, retitled (the layer
has three types, so its rows did not change). All as REST counts; no refusal, no reply over the bound.

Panes and controllers (11-30, GPT-6 Sol (inferred), full set, two runs per case, not yet rated; `756c10f`): 2–4 widgets per app (mean
2.7, none failed or unmade); 4 of 16 runs used one pane of 2 widgets, 2 a controller of one widget, 10 neither.
12 runs called `writeApp` once, 4 twice; each second call followed a placement refusal, none was a rewrite: a
lone new pane (1), `tabWith: "map"` (2), and `of` naming a layer (1). An earlier run (`bbc67fb`), before the schema said how a
pane is made, used a pane in 10 of 16 runs and called `writeApp` more than once in 12.

Sized to the intent (11-30, GPT-6 Sol (inferred), `de6f19a`, no fixed count, at most 8 opening; full set, two runs per case, not yet
rated), against `756c10f`: widgets per app 2–4 still (mean 2.8, was 2.7; none failed or unmade); a pane in 15 of 16
runs (was 4), a controller in 5 (was 2), plain panels 0.6 per app (was 2.1); widget agent 3.6 requests, 32k input
and 1.9k output tokens per app (was 3.4, 31k, 1.7k); 2 placement refusals (was 4): `tabWith: "map"` and `tabWith`
naming a widget of the same call. The map kept 64–70% of the workspace's width in every run; in chicago-rich-1 three
plain panels stacked below it left it about 40% of the height.

Baseline for rating (11-30, GPT-6 Sol (inferred), `2c2628a`: plain panels first, a pane only when related views would squeeze the map, a
controller only for what is rarely needed; `of` and `tabWith` may name a widget asked earlier in the call; full set,
two runs per case, all 16 recorded): 2–4 widgets per app (mean 2.7, none failed or unmade), all as plain panels (mean
2.7); no pane, no controller. One `writeApp` call and no placement refusal in every run. The map kept 54–70% of the
workspace's width (mean 62) and 70–100% of its height (mean 93).

Planned before written (11-30, GPT-6 Sol (inferred), `c3709bd`, not yet rated; the script builds the first plan, and in the second repeat
asks one change first — a view added or dropped, by case; two analyst cases ask for six or seven views): all 20
runs wrote an app, one `writeApp` call each; 19 matched their plan, the other (chicago-analyst-1) planned 7 and made
6, one not made for want of a time of day in the dates. Plans per run 1.6 (one in the first repeat, two after a
change, three once after an intent over 400 characters was refused). On the eight cases of `2c2628a`: 2.5 widgets
per app (2.7), plain panels 2.3 (2.7), a pane in 2 of 16 runs (0), no controller (0); builder requests 4.9 per run
(1.4), widget agent 3.2 requests and 28k input tokens (3.6, 32k). The analyst cases: 6–8 widgets, every run with
panes (two or three), no controller, widget agent 10.5 requests and 95k input tokens. The map kept under half the
workspace's width in two of them: chicago-analyst-1 (49% wide, 61% high: a stats panel above it, a year chart
across the bottom) and cities-analyst-2 (45% wide, full height: a pane on each side).

Read before planned (11-30, GPT-6 Sol (inferred), `f4b6955`, not yet rated; a plan is refused until the conversation read the map's data,
and a planned widget not made holds back the intent and starters; the second repeat drops a view when the first plan
has three or more, otherwise adds one): all 20 runs wrote an app. No plan was asked before a read, so the refusal never
fired (in `c3709bd`, 4 of 20 runs had planned before any read). 18 matched their plan. Two planned widgets were not
made, each holding the intent and starters back: in chicago-analyst-1 (hours of day, which the dates lack) the builder
gave both again in the same turn, without the hours; in cities-audience-2 (vacancy by state, a where clause the
service refused) it ended the turn without them, and after the follow-up wrote the app whole again with a city ranking
in that widget's place, which no plan had shown. No drop left a one-widget app. The map kept 50–68% of the workspace's
width (mean 61) and 53–100% of its height (mean 89); no controller; panes only in the analyst cases (one or two per
app). Builder requests 6.3 per run on the eight cases (4.9) and 7.3 on the analyst ones (4.0); widget agent 3.5
requests and 31k input tokens (3.2, 28k), and 9.0 and 81k (10.5, 95k).

Widgets measured, slice 0 (12-01, GPT-6 Sol (inferred), `develop` at `90646dd` with `feat/widget-measures`, not yet rated; nothing changed in
what the builder or the widget agent is told: each widget made is measured on the results it opened with, rows,
distinct values and nulls, flagged `empty`, `single` or `mostlyNull` as advice, never a refusal; the full set): all 20
runs wrote an app and matched their plan, 69 widgets, none failed, unmade or held back. 67 measured (one edge pane
member was read twice in each cities-analyst run, since fixed in the eval): **1 flagged** — `single` in
cities-idea-2, a "fewest cities by state" result whose 3 states each hold one city (one value in a column, not
one group), which a person may well keep — and none `empty` or `mostlyNull`. On these two maps the widget agent
already leaves few widgets thin by these measures, so slice 2's loop is judged by what it costs as much as what it
finds. On the eight cases: 2.75 widgets per app, 0.56 panes, a controller in 1 of 16 runs; builder 6.1 requests,
widget agent 4.0 and 36k input tokens. Analyst cases: 6.25 widgets, 1.5 panes, edge panes in 2 of 4 runs; builder 8.5
requests, widget agent 9.75 and 87k. The map kept 45–72% of the workspace's width (mean 61). The builder's new shell
(`a84c703`) had broken the eval's read: it read before Design drew the widgets, and missed the grid (dockview keeps
none of our classes on its root); no baseline above is affected.

Questions and the app card, slice 1 (12-01, GPT-6 Sol (inferred), `feat/ask-author`, quick set only, not a baseline; the builder asks with
`askAuthor`, the Host's card, and has no `send_ui`; the eval reads the app from the app card and answers a question card
with its recommended choices): all 4 runs wrote an app and matched their plan, 3, 3, 6 and 6 widgets, none failed,
unmade or flagged. One question card in four runs (chicago-analyst, one question, before its plan); the vague requests
went straight to a plan. Builder requests 5, 5, 15 and 6: chicago-analyst read field values 13 times around its
question (the slice 0 analyst mean was 8.5 requests), one run, to watch in the full set.

Slice 1 baseline (12-01, GPT-6 Sol (inferred), `develop` at `0069a52`, the full set): 19 of 20 runs read (cities-analyst-2 was lost to the
eval reading an edge pane member twice once the pane opened on its second, since fixed); all wrote an app and matched
their plan, none failed, unmade or held back, **none flagged**. One question card in 19 runs, in chicago-analyst-1: one
question, a substitute for a busiest-hours view the data's dates cannot give, the recommended choice first. That run
took 13 builder requests against 8 for its twin without a question, as the quick run's 15 did: asking cost about
five more builder requests. On the eight cases: 2.6 widgets per app, 0.5 panes; builder 5.6 requests
(slice 0: 6.1), widget agent 3.6 and 32k input tokens (4.0, 36k). Analyst cases (3 runs): 6.7 widgets; builder 8.3
requests (8.5), widget agent 8.7 and 78k (9.75, 87k).

The build card and the advice, slice 2a (12-01, GPT-6 Sol (inferred), `feat/build-card`, quick set only, not a baseline; a widget's flags are
told once to the widget agent, which may send it again, and the Host's build card shows each widget's making): all 4
runs wrote an app, 3, 4, 6 and 6 widgets, all measured clear, so no advice was given and none fixed; the edge pane read
in cities-analyst now holds. Builder requests 6, 5, 13 (a question card, as in slice 1) and 6; widget agent 3, 5, 8 and
8, one request per widget as before.

The builder's one round and the row buttons, slice 2b (12-01, GPT-6 Sol (inferred), `feat/build-round`, quick set only): all 4 runs wrote an
app, 3, 3, 6 and 6 widgets, all clear again, so neither the advice, the builder's round nor the buttons came up; no
question card. Builder requests 6, 5, 8 and 5; widget agent 6, 5, 8 and 7, with 2, 2, 0 and 1 refusals, each repaired. On this set a
weak widget has not yet been seen live.

The app card read as the builder draws it today (12-14, gpt-6-sol, `feat/task-eval` on `develop` at `e047500`, the quick
set, one run each): the eval reads the app's title, intent, catalogs, starters and surfaces from the card, counts each
surface that opens with the app once wherever it sits, and reads a plan's surfaces, so a changed plan now drops a view
where it has three or more. Every app matched the plan it built: 3 (one opening, two on demand), 3, 6 and 6 surfaces.
Three cases ran again after the maps' services and basemap failed to load for ten minutes; cities-analyst, without
#169, again had four purposes refused for stating their query's limit.

Siblings in the brief, quick set (12-14, GPT-6 Sol (inferred), `feat/sibling-briefs` against `develop` at `0822dac`, one run each):
on both, every run wrote an app of 3, 3, 8 and 8 surfaces, none failed or unmade, and no app repeated a breakdown. The
surface agent took 3, 3, 10 and 15 requests on the branch (3, 3, 11 and 15 on `develop`); its refusals were the same on
both in cities-analyst, six purposes stating their query's limit ("Ranks the 15 cities…") and one unknown icon, each
repaired at the next send, and the branch's chicago-analyst had one more, an Express syntax error. Runs settled in 38,
44, 98 and 117 s (36, 41, 86 and 97). The eval's read of the app card is stale against today's builder: it takes the
surfaces' titles for the app's, reads no intent or plan, and over-counts open surfaces, so none of those is reported.

A purpose may state its query's limit, quick set (12-14, GPT-6 Sol (inferred), `fix/purpose-limit` on `develop` at
`e047500`, one run each): every run wrote an app of 3, 3, 8 and 8 surfaces, none failed or unmade, and no app repeated a
breakdown. The surface agent took 3, 3, 8 and 9 requests (3, 3, 10 and 15 the run before, with both slices); its one
refusal was cities-analyst's unknown icon, and none stated a limit. Runs settled in 58, 55, 94 and 66 s. The record keeps
no purpose, so whether an accepted one stated its limit is not known.

### ChicagoCr — 134 crimes, one hosted point layer

- **Builder** (11-29, GPT-6 Sol (inferred)): two widgets, cases by type and cases by arrest status, drafted by the
  widget-authoring agent and both captured; Design and Preview worked, and both opened with the app.
- **Changing a panel** (11-29, GPT-6 Sol (inferred)): five follow-ups, each sent as `change` with the right handles and no
  refusal, four without the user naming a panel; one that changed only the look ran no query. Earlier
  answers came back to the chat unchanged; an unrelated question drew a new panel. A panel following the
  filter refreshed under a new filter, and a change to it ("only the top two") kept the filter and started
  from what it showed; the first answer stayed unchanged in the chat. Not seen: an update in place (the
  model rewrote the heading with every data change, so each was drawn again). Kept-note re-checked 11-29
  after the fix: no note on a widget's own or opening conditions; a look-only change names the earlier
  question.
- **Prompt cache** (11-29, GPT-6 Sol (inferred), from `modelUsage`): within a turn, later rounds reuse nearly all their input.
  Across turns, round 1 reuses ~9.1k of ~9.8k input tokens (tools and system prompt), also after a panel
  opens or refreshes. One round-1 miss in five turns, likely backend routing without affinity.
- **Widgets** (11-26, GPT-6 Sol (inferred)): asked for in the builder's chat, a ranking of types was made by the app's
  assistant in author mode with the preview's map left still (ROBBERY 59, BATTERY 53, ASSAULT 22);
  "the last 30 days, from whatever day the app opens" was stored as `Date >= CURRENT_TIMESTAMP -
  INTERVAL '30' DAY AND Date < CURRENT_TIMESTAMP`, which the hosted service takes (0, the data ending
  in 2015). Saved and reopened, the app showed it before any model request.
- **Arranging widgets** (11-26, GPT-6 Sol (inferred)): in the preview, "Last 30 days" dragged below the map, the
  boundary moved and "Arrests" closed; the preview's conversation and map stayed. Saved as
  `row[column[map 50, Last 30 days 50] 45, Crime types 55]`; the app opened so, with no model
  request on the page.
- **Widgets in turns** (11-26, GPT-6 Sol (inferred)): "How often does an arrest follow a crime?" opened the closed
  "Arrests" widget by key in one model request (`send_ui {widget: "arrests"}`, 53 output tokens).
  "for robberies only, in the Arrests panel" drew its own answer on its key (59: 4 with an arrest, 55
  without, as REST says); "go back to the original" opened the widget by key again in one request.
- **Two widgets at once** (11-26, GPT-6 Sol (inferred)): "Add two widgets: crimes per district, and the ten most recent
  crimes" made both side by side in one builder turn, 23 s and 8 model requests, ending on the
  change's card with no builder reply; the district breakdown's 22 rows sum to the layer's 134.
  Written as made, each showed in the preview as it landed (11-27: at 15 s and 19 s, the turn ending at
  18 s); the two widgets already open stayed as they were, and each write asked only its new widget's
  query.
- **One widget, one author request** (11-27, GPT-6 Sol (inferred)): "Add a widget: crimes per district" took 7.3 and 8.0 s
  with the author-mode queries carried in `send_ui` (2 model requests), against 9.0 and 11.0 s before
  (3 requests); the same 22 districts.
- **An app written whole, no Apply** (11-27, GPT-6 Sol (inferred), two runs): Explore app ideas (5.1, 9.6 s) gave two
  directions, each naming three widgets; the first picked, one builder request wrote the app (5.1, 5.7 s)
  and the preview opened with it at 5.2 s; three author runs side by side made its widgets (community
  areas, offense types, weekdays), the first panels landing at 10.8–11.8 s, the turn over at 12.5 and
  16.6 s, all three open. No guidance was written. With a card to apply first it was 17.2 s to the card.
- **A word's meaning in guidance** (11-27, GPT-6 Sol (inferred)): told "violent crime means robbery, battery, assault and
  homicide", the builder read the values and wrote guidance naming `ROBBERY`, `BATTERY`, `ASSAULT`, and
  that no homicide type is in the data. Four questions asked it differently and a widget per year all
  used `Primary_Ty IN ('ROBBERY', 'BATTERY', 'ASSAULT')`, written the same or reached by `base`. The layer
  holds only these three types, so the clause could only have dropped one, not added another.
- **Questions and follow-ups** (11-10, GPT-6 Astra (inferred)): counts by type and year (ROBBERY 59, BATTERY 53,
  ASSAULT 22); 2015 robberies located (3), filtered, then narrowed "of these"; a statistics
  row's locate button and a follow-up within it by `base` (BATTERY 53 → 4 in 2015). Locate,
  filter and clear buttons run with no model call.
- **Named places** (11-10, GPT-6 Astra (inferred)): "within 2 km of Union Station" → 4, by one unstored geocode, also
  misspelt; "take me there" marks it; an ambiguous street gets a choice of three; a place only
  a field number names ("The Loop") makes the model ask for it.
- **Same map, two intents** (11-11, GPT-6 Astra (inferred)): five identical messages under a residents' intent and a
  patrol commander's intent differed in what was queried, how it was grouped, the columns
  shown and how the map was used, not only in wording.
- **Catalogs** (11-12, GPT-6 Astra (inferred)): charts bind result rows (bars by type, monthly line, arrest rate by
  year); `format` gives weekdays in the browser's language. The builder adds `format` with
  every chart, unasked for. The dates carry no time, so per-hour groups are all 0, and the
  model says so.
- **Builder** (11-20, GPT-6 Sol (inferred)): starters about districts and types named only values read with
  `getFieldValues`; four of them answered 6, 6, 5/3/3 and 2, matching REST. Combinations of two
  values are not checked. Ideas offer two directions; a schema with no meaningful titles gets
  a question instead.
- **Values** (11-23, GPT-6 Sol (inferred)): asked for "Robbery" and "burglary", the model read the values first and
  answered 59 and "not in the data"; a three-value combination answered 0, matching REST.

- **Follow-ups** (11-23, GPT-6 Sol (inferred)): after "the recent situation", "where needs most attention" made the
  model ask which period to compare rather than keep the last one; "and battery?" after 2015
  robberies kept 2015, and the answer said so under it (`Kept from an earlier question`).
- **Picking and details** (12-03, GPT-6 Sol (inferred), `3a295c6`, one run): "list the 2015 robberies in a panel where I can tick the ones I
  want" gave a panel of 3 with a `Check()` and a locate button per row, its query leaving the selection as it was;
  "show the details of the ones I tick in another panel" gave a panel queried with `selection` within that list (`base`),
  `watch: ["selection"]`, a count and words for while nothing is ticked. Ticking two and unticking one showed 1, 2 and 1
  cases there with no model call.
- **Narrowing to the selection** (12-03, GPT-6 Sol (inferred), on `8e2f025`, uncommitted, one run): "select the 5 most recent incidents", then
  "a panel listing whatever incidents are selected, with a checkbox on each so I can drop one" gave a panel queried with
  `selection`, `watch: ["selection"]`, a `Check()` per row. Unticking one left 4 rows with no model call; the model then
  counted 4 on the selection, and "clear the selection" left the panel empty (its words stayed the instructions, saying
  nothing of an empty selection).
- **Legend** (12-04, GPT-6 Sol (inferred), on `8ffdf14`, uncommitted, one run): "show me the map's legend beside the map" gave one `send_ui`, a template
  over `$legend` inside one over `$/layers/rows`, `Swatch($symbol)` beside `$label`: six coloured circles labelled as the web map's
  renderer labels them (`2,011` … `2,015`, by `Year`, in its order). "Make that a layer list, a box to show or hide each layer,
  with its legend under it" changed the panel to a `Check()` and title per layer, the legend under it.
- **Smoke, without Express's rules for writing data** (12-14, GPT-6 Sol (inferred), `feat/contract-host-data-model`): the contract no longer
  teaches `$/path = …` or `deleteSurface`, 380 characters off each prompt. `E2E_LIVE=1` passed: "How many features does
  the layer have in total?" was answered 134 from a query, with no error. Its first run had failed on the test itself,
  which read the Host's opening as the answer; it now reads the first answer after it.

- **Save and reopen** (12-30, default model, `feat/save-workspace`, two runs, the same): asked for a list of the 2015 robberies in a panel with one button zooming to
  all of them, the model sent a surface accepted at once, its button on the panel's own result. Saved and reloaded, the panel showed the same, with no model
  call, and the button zoomed by the same condition. An earlier run asked for 2016, which has none: the surface was right, with nothing to zoom to.
- **A place saved** (12-30, default model, `feat/save-conversation`, one run): "a list of the crimes within 1 km of Union Station, Chicago"
  was placed as a panel of one crime. The geocoder was asked once, before the save; reloaded, the panel showed the same, with nothing left out, no model
  call and the place not looked up again. Its marker stood where it had, in the same view (read from two screenshots, a second run).
- **A conversation saved** (12-30, default model, `feat/save-chat`, two runs, the figures of the last): a count, a list of the 2015 robberies in a panel, and a bar chart
  of cases per type with its three most common under it, in the chat. Reloaded, every word and the chart were as they were, above the divider, with no model call, and "In
  that chart of cases per type, which type was the most common?" was answered "Robbery was the most common type, with 59 cases." The record was 7.6 KB (entries 3.9,
  results 2.2); saving took 50 ms, reading it back 1 ms; the conversation showed 9.5 s after the reload, once the map had loaded, and the panel was up to date at 11.9 s.
- **A conversation shown before its map** (12-31, default model, `feat/saved-chat-first`, production builds of it and of `develop`, three reloads each in turn, one workspace of a
  bar chart in the chat and a list in a panel; medians after the reload): the conversation showed at 0.44 s, 5.1 s before; its chart at 0.48 s, 5.1 s before; the panel was up to date at 7.6 s
  (7.3–8.5), 7.4 s before (7.1–8.0), as the map itself took 5.2–6.0 s and 4.7–5.9 s: from the map to the panel, 2.1 s and 2.1 s. The words were as saved, nothing was unsaved, no model was called, and
  the next question was answered from the chart. The page's code, the ArcGIS SDK's part of it, is 4.6 MB unpacked, and was in at 0.28 s from the same machine: over a network it comes first.
- **A chat, not a workspace** (12-31, default model, `feat/rename-chat`, two runs, the same), asked in Chinese on ChicagoCr: a count of the 2015
  cases by type was placed as a panel; asked to keep only those with an arrest, the model changed that panel where it was, on its key;
  asked where the result is, it said the panel to the right of the map; closed by hand, the panel was opened again by the model with the same
  numbers. Asked where, neither answer said "workspace", and in the second run, where it was checked, no request to the model held the word. Reloaded, all of it was back with no model call.
- **Map cards' thumbnails** (12-31, devext, `fix/card-thumbnails`, one run): asked as of each item's `modified`, all 8 maps on the home page showed theirs (5 public, 1 of the organization,
  2 private), each answered at once with no redirect, and so did a saved chat's card on ChicagoCr (public). Asked without it, in the same run, the 5 public ones were redirected, refused, and showed the placeholder.
- **A workspace saved as an app** (12-30, default model, `feat/save-as-app`, one run on the final prompt): the map filtered to 2015, a panel of crimes by type following
  the filter and a list of robberies ignoring it. The filter was written into the first ("Year is 2015", fixed) and none into the second. Purposes: "Counts crimes in
  2015 by primary type, lists types in descending count order, and lets users zoom to crimes of a selected type." and "Lists robbery case numbers and years across all years, …", each
  true of its queries. The app opened in a new tab, signed in, with the same numbers and no model call; its by-type panel closed, a question
  about both brought it back. The run before, on the first prompt, wrote "within the map's active filter", which the app has not: the prompt now says it has none.
- **Panels changed for their app** (12-30, default model, `feat/fix-saved-app`, the final code, one run): a list of the crimes within 1 km of Union Station, Chicago, fixed, and a count by
  type for 2015 whose year was given to the app's users, asked at once: 15.2 s and 15.8 s, one model request each. The place became a point its users draw, still 1 km, the
  list of every crime until then; both titles and purposes were reworded, none still saying the place or 2015. The app opened on the same counts (4, 3, 2), and 2014 gave 10, 7, 2, with no
  model call. In a later run a point drawn in the app cut its list from 134 crimes to 5, the same case numbers as those within 1 km of it by the layer's own
  coordinates (the farthest 0.90 km), and drawn again it was asked again, with no model call. A run before gave the place a Draw with no point, which the Host now refuses.
- **Two tabs, one sign-in** (12-30, devext): a tab opened with `rel="opener"` was signed in, one with `noopener` was not. The Portal gave no new refresh token as one was
  used, and the same one refreshed twice in each tab, the earlier access token still good. Signing out of one left the other.

Open: a legend may still type result values as words; a kept condition written differently (another
date) is not detected.

### Chicago Crime, Jan–Feb 2020 — 37,037 crimes, 77 community areas, 25 police districts

(12-04, GPT-6 Sol (inferred)) Planning the app for district managers, the builder had written a starter on "community area number 25"; told to name
things as users know them, its first plan asked about "AUSTIN 社区" and named districts and areas by name.

(12-26, `refactor/session-split`, one run) The session split into `map/src/session/`. "How many robberies are there? Filter
the map to them": `queryFeatures` with `Primary_Ty = 'ROBBERY'` (1,367), `setLayerFilter` on Crimes with the same clause, then
the answer, its Counted block saying “Crimes”: Primary type is “ROBBERY”; three requests, no refusal (29.6 s; 30.4 s again once
each piece of the session's state was its module's, 29.9 s once `results.ts` was split, `refactor/results-split`). Once
`arcgis-port.ts` was split (`refactor/arcgis-split`), the same in 70.0 s and 66.4 s, as slow as develop's code that hour
(71.2 s, four requests, a `getFieldValues` first): the model's requests took 42–58 s of each.

(12-26, `refactor/builder-split`, one run) The builder agent split into its tools, surfaces, writing whole and turn context.
"Plan an app for residents to see how many robberies there are in each police district": three `getFieldValues`, a plan refused
once for a surface's `shows` over 160 characters and sent again (48.8 s); Build this wrote the app with two surfaces, a bar chart
of robbery reports per recorded district and a list of the latest reports with a district picker (10 / 1,367), the first flagged
for many words, changed in the builder's one round and marked Fixed on the change's card (331 s); 26 requests, none failed, Save
enabled.

### Chicago Public Schools, Transit and Parks — 655 schools of 72 fields, 144 CTA stations, 605 parks in State Plane feet

(12-04, GPT-6 Sol (inferred)) A plan for parents (find schools near home, compare ratings, see what is near a chosen school) read field values
four times, with no `describeLayer`, and planned a panel drawn on the map's selection listing what is within 800 m or 1 km
of the school; asked for the nearest station and park, the builder asked first, saying a query finds what is within a
distance but measures none, and recommended within 1 km. In Live, the two Level 1+ elementary schools within 2 km of Union Station
were selected, and the panel listed 5 stations and 8 parks; a click on another school listed 2 and 6, with no model. Each
matches the parks' own shapes measured from the schools. Without an output spatial reference the parks service had
answered 54: the parks within 3,281 m.

### USA_FeatureLayers — states, highways, 3,557 cities, parcels with a coded domain

(11-10, GPT-6 Astra (inferred)) Counts and rankings past the service's page of 1,000; a coded value by its code (76
permitted parcels); `spatial` intersects (I-25, I-70, I-76 through Colorado), touches
(Nevada's five neighbours), within 20 miles of I-80 (455, 200 kept); `top` largest city per state (51); `ignoreFilter` under a user's filter; an outFields
expression on the hosted parcels; a 100-mile radius around a geocoded Grand Canyon (15 cities),
Springfield answered by asking which state (9 in the layer), and a weak geocoder match not used.

### USA Census states — one MapServer layer, 52 abbreviated fields

(11-10, GPT-6 Astra (inferred)) Abbreviated fields found from the question (`MHH_CHILD`, `AMERI_ES`, `AVG_SIZE97`;
the unit not in the data, and said so); a share computed by the service and formatted
(65+ share, FL 17.57% … ND 14.71%) with a locate button per row by `ref`; a filter from a
result (5 of 51). Open: number formatting is a prompt preference, so a raw number may be bound.

### Marine Life — one subtype group layer, 11 sublayers of 381 points (devext `630fc0d0…`)

(12-26, `feat/next-slice`, uncommitted, one run each) The map opened as 11 layers, one per subtype. "How many whales are there
in each region? Then filter the map to the whales of the region with the most": one grouped query `TYPE = 3` (Carolinian 19,
Gulf of Maine/Bay of Fundy 12, none 7, Floridian 1, as the service counts), a panel, and the Whale filter drawn by the group as
`NOT (TYPE = 3) OR (REGION = 'Carolinian')`, the other sublayers whole (30.6 s). "Select the turtles in the Carolinian region"
selected the 52 the service holds and drew them selected. A place filter on the manatees was refused; the model asked them by
place instead (none within 50 km of Jacksonville) and filtered the layer to `1 = 0` to draw none.

### US Major Cities — `access: org`

- **Private WebMap** (11-17, GPT-6 Sol (inferred)): loads with the sign-in on Portal reads only; feature requests
  anonymous, no token in any URL; 3,557 cities and the first three by name match REST; a
  reload reopens it. Not exercised live: a 498, a redirect, owner-only sharing, private layer
  services.
- **Builder feedback** (11-18, GPT-6 Sol (inferred)): from a name-ordered answer, "three locatable items by default,
  a number for totals" became a general preference; after a purpose-only edit, Save and reload,
  the population ranking returned three (New York, Los Angeles, Chicago) and the total 3,557.
- **Map change** (11-13, GPT-6 Sol (inferred), Hydrants → Hydrants Map → ChicagoCr): a matching schema keeps the app;
  missing fields are listed and Save waits for Keep or a Rewrite.

### DC Wards — `access: private`, four private hosted layers

Wards (polygons), building footprints, public schools and intermediate care facilities, all
on the Portal's hosting server. The services are private, so answers are not checked against
REST.

- **Private layers** (11-23, GPT-6 Sol (inferred)): all four load and draw with the sign-in. Tile queries in `f=pbf`
  failed until authorized requests were posted: the server refuses the preflight of a GET
  carrying the header. The four-layer schema fits the inline budget.
- **Questions** (11-23, GPT-6 Sol (inferred)): the highest median household income (Ward 3, $141,849); facilities
  within 500 m of a school (57, `spatial` between two point layers); footprints intersecting
  Ward 8 (10,807, after reading the ward names with `getFieldValues`).

### DC, seven layers — two of 156 coded demographic fields, a 23.4k-character schema

(11-23, GPT-6 Sol (inferred)) Past the inline budget: one ward layer is given by its fields' codes (`DP03_0062E`) and
aliases, its copy outlined, the small layers whole. Eight questions with near-miss fields, each
described first and checked against REST: median household income (Ward 3 $141,849, not the
mean), lowest per-capita income (Ward 8 $37,065), unemployment rate per ward (rate, not count),
people in poverty (Ward 8 26.8%, not families), children under 5 in poverty (Ward 8 32%), transit
and uninsured shares computed by the service (Ward 8 30.8%, Ward 7 4.5%), and the widest male–female
full-time earnings gap (Ward 3 $34,648). With names alone the model got the same answers from its
memory of census codes; a map with in-house codes would have had nothing to go on. In the builder,
a ward comparison draft described the layer before writing starters on income, unemployment and
poverty.

(11-27, GPT-6 Sol (inferred)) The map's tools by chat, in the preview: "hide the building footprints" hid that layer;
"show only the public schools and the ward data" showed both ward layers and schools and hid the two
others still shown, naming them; "open the legend" opened it; asked where the (hidden) care facilities
are, the model showed the layer and opened the app's care-facilities widget; "show all the layers
again" named the three it showed and the four already shown. The legend first opened over the page beside the narrow preview map;
now it opens below its button within the map, scrolling (seen at a 1254- and a 418-px map).

### group feature layer — USA cities and states in one group, `access: private`

(11-27, GPT-6 Sol (inferred)) The group hidden in the layer list by hand, both its layers on: "which layers are hidden" named
both; "show the states" showed the group, and the reply named the cities as shown with it; "show only
the cities", the group hidden, showed it with the states off. States per sub-region (S Atl first, 9),
then "cities in the sub-region in the first row": the model asked within that row (`spatial.ref`),
665, as REST counts cities intersecting those nine states (681 by state code: 16 coastal Florida towns
lie outside the generalized outlines). It asked the breakdown again for the row rather than use the
one shown. No 429 in the run.

(12-03, GPT-6 Sol (inferred), on `8e2f025`, uncommitted, one run) "a list of the map's layers beside the map, where I can tick each one on or off"
gave one `send_ui`, `List(_template($/layers/rows, ListItem(leading=Check(), title=$title)))` in a panel, with no query and
no `watch`, both boxes ticked; it bound no `group`. Unticking the cities hid them with no model call; "which layers are
hidden" named the cities; "show all the layers again" and "hide the states" (`setLayerVisibility`) ticked and unticked
the panel's boxes. The same legend requests as on ChicagoCr (12-04): the cities' point and the states' fill drawn, each under its
layer's title, with no label (both renderers are a single symbol with an empty label, as Map Viewer's legend shows them).

(12-04, GPT-6 Sol (inferred), on `93b7f41`, uncommitted, one run) Inputs, each panel one turn of two queries. "A panel where I
can pick a state from a dropdown and press a button to list the ten largest cities in it" gave a breakdown of the states by name
(51) and the cities' top ten asked within the one chosen on its outline (`spatial.ref`; the cities hold only a state code): a
Choice of the 51 states, "All states" for none, and Run, the national ten shown. Picking Texas sent no
request; Run sent only the service's queries, no model's: Houston, Dallas, San Antonio…
(the first three as REST ranks them); back to "All states" and Run, the national ten again. "Another panel: let me pick a
sub-region of the states, and a button that counts the cities that lie in those states" gave the nine sub-regions, each with its
count of states, and 3,557 with none chosen; Pacific and Run gave 612 (`sub_region = 'Pacific'`), as REST counts cities
intersecting the five states (618 by state code: six coastal or island towns lie outside the outlines). "One more panel: let me
pick a city class, and a button that lists the five largest cities of that class" stayed on the cities (`base`): CDP and Run
gave Honolulu, Arlington, Paradise, Sunrise Manor, Metairie, as REST ranks them; town asked `class = 'town'`.

(12-04, GPT-6 Sol (inferred), on `eaf58e7`, uncommitted, one run) A drawn shape. "Make me a panel where I can draw an area on the map and press a button
to count the cities in it, by state" gave one query, cities by state within `spatial: { drawn: true }`, and a Draw (rectangle, polygon)
with Run: all 51 states with nothing drawn (CA 446 first). A rectangle dragged over the Mountain West (about 2,009 km
across) sent no query; Run sent one service query on it and none to the model: CO 48, UT 44, NM 11 and ten more, as REST counts
that envelope by state. Clear and Run gave all the states again.

(12-04, GPT-6 Sol (inferred), on `2e928ad`, uncommitted, one run) A typed text. "Make me a panel where I can type part of a city's name and press a button
to list the matching cities, largest first" gave one query on the cities, `typed: { field: "areaname" }` (contains), largest first,
and a TextBox, Run and a table: 3,557 cities with nothing typed. Typing sent nothing; Enter in the box sent only the
service's queries, none to the model: "spring" asked `UPPER(areaname) LIKE '%SPRING%'`, 54 cities (Colorado Springs, three
Springfields, Coral Springs…), as REST counts `areaname` holding Spring, spring or SPRING. "o'fallon" gave both O'Fallons (MO, IL),
the quote doubled inside the value; "%" and "_" were sent escaped (`ESCAPE '\'`, which the MapServer took) and matched none, where
an unescaped `%` matches all 3,557. Emptied, Run gave every city again.

(12-04, GPT-6 Sol (inferred), same, one run) The builder makes all three. Before, it read a typed name as chat guidance (its prompt said "no forms" and
"a surface cannot depend on one user"). Asked for three panels (a name typed, a state from a dropdown, an area drawn), it planned
three, and Build this made all three: a TextBox, a Choice over the states' codes (51) and a Draw (rectangle, polygon), each with Run,
in one dock. In Live, "spring" gave 54; TX gave Houston, Dallas…, asked `st = 'TX'`; a rectangle about 1,529 km across gave UT 42,
ID 11, MT 7…, with one service query on it. No press reached the model. Saved and opened, each panel opened with none set, and
"o'fallon" gave both O'Fallons.

(12-04, GPT-6 Sol (inferred), on `827c1a7`, uncommitted, one run) The view at Run. Asked for a panel of the cities in the current view, largest first, asked
again only when the user presses its button rather than as the map moves, the builder made one in one turn: a query with
`spatial: { view: true }`, Run and a table, no `watch`. In Live it opened with all 3,557 and no note; four zooms in over Colorado left it
at 3,557 with "The view has moved since: Run asks within it"; Run sent one query (and its count) with the view's envelope as its
geometry and gave 52 (Denver, Colorado Springs, Aurora…), the note gone, no model asked. Before the fix the panel opened already saying
the view had moved: it was asked before the docks took their room, which narrowed the view's extent, center and height kept. The
selection at Run is the same path, covered by the unit test only.

(12-04, GPT-6 Sol (inferred), on `6374876`, uncommitted, one run) A drawn point's distance. Asked to add a surface where the user draws a point and sees the
cities within 50 km of it, largest first, the builder first asked whether to go without each city's distance (none is held), then made
it: `spatial: { drawn: true, distance: 50, units: "kilometers" }`, a Draw (point), Run and a table. In Live the Draw read "Within [50]
kilometers of it". A point near Oswego, NY, with Run sent `distance=50`, `esriSRUnit_Kilometer`: Oswego and Fulton, "Drawn: point,
within 50 kilometers"; set to 10, Run sent `distance=10` and gave none; emptied, Run went back to the query's 50 and the same two. No
press reached the model. The model wrote 50 into the title and Run's label, which a user's distance leaves wrong; the inputs rule now
asks for labels without the number, not yet tried live.

(12-04, GPT-6 Sol (inferred), on `38a47ad`, uncommitted, one run) TextBox suggestions. The saved app's name search (`typed: { field: "areaname" }`,
contains), opened with no model: typing "spr" key by key sent one query as typing paused, `UPPER(areaname) LIKE '%SPR%'` grouped by
`areaname`, `count DESC,areaname ASC`, 8 rows, and offered Springfield, Springdale, Spring Valley, Palm Springs, West Springfield,
Altamonte Springs, Balch Springs, Big Spring under the box, the panel not asked again. Enter then asked "spr": 54
cities. Chrome draws the list outside the page, so Playwright neither shows nor picks from it; a value picked asking as Enter does is
covered by the journey's simulated pick only.

(12-04, GPT-6 Sol (inferred), on `7f4b5bb`, uncommitted, one run) Design says nothing of Run. The builder added a panel of the cities in the view, asked
again at its Run. In Design two zooms left it with no note, its button greyed out; in Live the same two zooms gave "The view has moved
since: Run asks within it". Before, Design said so too, of a button it does not let be pressed.

(12-06, GPT-6 Sol (inferred), on `5915ea3`, uncommitted, one run) What "these" refers to, by that name. The map state's line now reads `What "these" and
"of them" refer to (a query's base): …` rather than `Focus (…)`. After TX cities over 500,000 (r5, 6), "which of these are over a
million" was told r5 and asked `base: "r5"` with `POP2000 > 1000000`: Houston, Dallas, San Antonio. After the five states with the most
cities, a click on FL's row button (269 selected), "of them, which had over 300,000" was told `r7/2` and asked `base: "r7/2"`, sent as
`(st = 'FL') AND (POP2000 > 300000)`: Jacksonville, Miami, Tampa. Both as a REST query gives; each drawn with what it kept.

(12-06, GPT-6 Sol (inferred), on `9f1f939`, one run) What the open panels cost a turn. With 7 panels in a dock, a change to one ("only the top three") was
one request of 17,312 input tokens (13,221 cached), the turn message 11.2k characters of them. "Panels you can change" took 6,550
(656–1,197 a panel): ui 3,790, data 2,210, keys 260. The change kept the panel and drew Houston, Dallas, San Antonio. Not bounded by
a budget yet: at ~930 characters a panel the section reaches the schema's 16k at ~17 panels, and a cut panel would save ~650
characters a turn while each change to it costs a round (~10 s here). Worth it once the builder opens more than ~12 or conversations
keep that many; the gate then also covers placing on a cut panel's key, as `send_ui` can redraw there without its ui.

(12-07, GPT-6 Sol (inferred), Chicago Crime, one run each, `c49cafb` before, the surface brief after) What the author agent is given of the builder's
conversation. Two preferences, each on both code: before the plan, "only the 5 most common, as a horizontal bar chart"; on a
written app, "fewest first, as a table, not a chart, and name its tab 'Quiet districts'". The builder carried both every time:
into the plan's `shows` ("Horizontal bar chart ranking only the five most common…") and its instructions, though these are told
"not how to draw it", and every surface kept them (five bars, horizontal; a table, fewest first, titled Quiet districts). So the
brief is a net, not a fix of something seen lost; no earlier turn's words need quoting yet. Its cost: the first request of a
surface went from 11.2k input tokens to 11.4–11.6k (a read of 30 values and one of 23 in it). Requests per surface fell, plan
path 3.0 to 1.7 (69k to 58k input tokens for 2 surfaces, then 3), the table 5 to 1 (61k to 11k), the before runs reading
values or querying first; with one run each that is a hint, not a measure.

(12-07, GPT-6 Sol (inferred), Chicago Crime, one run each) An answer referenced from Live as a surface's start (`surfaceStart`). "For each crime type,
how many incidents led to an arrest? Top 8 as a chart", referenced with "Add this to the app as a panel it opens with": the
builder was told the surface gets its queries and ui, and the surface agent was given both (one query, `Arrest = 'TRUE'`, top 8;
a bar chart). The panel made was that answer's: the same eight types, chart and title. It took 3 requests, 34k input tokens: a
`getFieldValues` on Arrest the start had answered, then a refusal of "2020" in its purpose, words from the builder's
instructions. "In the first of those districts, which crime types were most common?", asked within `r6/1`, a row of the top-5
districts: its queries were not given; the builder and the surface agent were told why (within one row, by position) and what
each asked. The surface agent asked `District = 11` and a district × type breakdown, made none (a saved surface cannot carry
"the top district" from one query into another), and the builder asked the author: a district officers choose, or a fixed one.

(12-07, GPT-6 Sol (inferred), Chicago Crime, one run each, `refactor/surface-data-ids`) A surface's own data named d1, d2…, apart from the session's
r1, r2…, in what the surface agent writes and is told. A plan of two (a top-10 bar chart, an arrests table) built with one request
a surface (10.9k and 11.0k input tokens), where #146's after run took 1.7; both stored as `d1`. The top-5 theft districts
referenced from Live came to the surface agent as `d1` with its query and chart, and was made in 2 requests (22.7k), a
`getFieldValues` first, where #148's took 3 (34k). "Top 15, not 10" changed the chart in one request, given as it is made, in `d1`.
Asked for a second query within the first's row 1, the builder wrote it as a type officers choose instead, stored as
`base: "d1/chosen"`. A refusal, from a first send scripted to read a column its query lacks (a model avoids it when asked): the
agent was told `reads "District" from each row of /results/d1/rows`, its own id, and the real model sent it right the next
round. The five surfaces saved opened in the app with no model.

(12-08, GPT-6 Sol (inferred), Chicago Crime, one conversation, `feat/surface-list`) Each key told once, as its slot stands, with the app's saved
surface on it. In the app above, opened with its five saved surfaces as panels: "Which crime types are most common?" opened
the saved chart by key, in one request; "In the crimes by type chart, show only the top 5 types" changed that panel in one
request, its key then told as the conversation's own panel on the saved surface's key. With "Thefts by police district"
closed (through dockview's `removePanel`, as no panel has a close button yet), "How many crimes were recorded in total?" was
answered with one query and nothing reopened, the closed key told with its purpose. Asked for it again, and for "the app's
original crimes by type chart", each opened by key in one request, replacing nothing else. The turn message, formatted
both ways from the same turn's state: 10,107 → 9,618, 10,357 → 9,868, 9,789 → 9,399, 9,919 → 9,529 and 11,063 → 10,637
characters on the wide page (−390 to −489).

(12-08, GPT-6 Sol (inferred), Chicago Crime, one conversation, `fix/row-columns`) Every answer read under the names its query asked by
(`rowsAsAsked`), nothing refused: the five saved surfaces opened with their values; a chart of crimes by location
description (`Location_D`, `incidents`); the 8 latest robberies with their dates; a calculated column per feature,
`Year - 2000 AS yrs`, answered by the service as `yrs`; crimes per month, the service's `EXPR_1` named `Date_month` by the
port; the 2 latest of three types by `top` (a groups query, then one per group, 6 features); a TextBox's 8 suggestions for "MADISON" from one grouped query, and its
Run (349 matching), with no model; and a panel watching the selection, empty at first, then the 5 homicides the model
selected. Each in 2 or 3 requests. The service answered every other column by its exact name, so a match by case alone was
not seen live.

(12-09, GPT-6 Sol (inferred), Chicago Crime, `fix/panel-checks`) What a panel asked again would get wrong, refused live
(`panelProblems`). Accepted at the first send: a chart of thefts by district following the view (2 requests), the 5 commonest
types in view under a line of how many crimes are in view and which type leads, its numbers bound (3), and a panel where a
district is picked and Run shows its types and arrests (3). In a list of burglaries by district following the view, a fixed
sentence with the leading district's count was refused, and the model said the count in the chat, the panel unchanged. A
caption "Records cover January–February 2020" was refused too: once the model said the span in the chat, the panel unchanged;
once it bound the year from a `min` of Year added to the panel's own query, with no condition added (4 requests): the
leading district's earliest record, not the layer's, right here only because the layer holds one year. A change
cannot add a query, which it tried first each time, and a panel following the view holds only results asked within it. A
placed panel watching nothing is not checked.

(12-09, GPT-6 Sol (inferred), Chicago Crime, `fix/narrow-workspace`) A narrow page has the workspace. At 900 px and at 420 px the app opened its
five saved surfaces as panels, the chat a drawer over them (440 px, then the whole width). A list of thefts, then burglaries,
by district in view was placed in 2 and 4 requests, each turn told the panels and their arrangement. The chat's note closed
the drawer and brought the panel forward, as the shown tab of its group at 420 px, where the panels are squeezed to 185 px
wide. The thefts panel followed a pan. Narrowed from 1280 to 900 px as the first request went out, a list of robberies by
district in view was placed (3 requests), and the next turn changed it to burglaries with `change` (2). In the builder at a
1280 px window, Design's 900 px preview drew no chat or drawer, its notes in the app card; Live drew the chat as a column.

(12-09, GPT-6 Sol (inferred), Chicago Crime, `fix/history-shows`) Each answer that drew is carried in history by a `[Host: …]` line, and every result
a turn names is listed with its columns. "Show the same numbers as a table here in the chat" bound the earlier r7, named in the
history, and a card of a burglary total answered in words the turn before bound its r8, shown nowhere, each in one request
with no refusal. A list placed as a panel with no sentence was in the next turn's history by the Host's line alone, and "which
district leads in that list?" was answered by a query on r7, the result the line named (2 requests). The model never wrote the Host's words. The turn message carried
137–326 characters of Host lines and 236–293 of columns, of 9.9–11.3k. One first send of the list was refused, its reason not
captured; asked again in a fresh conversation, it went through at the first send.

(12-09, GPT-6 Sol (inferred), Chicago Crime, `feat/close-reopen`) A panel closed by hand opens again as it was made. The model opened the app's
saved chart for "cases per type" (`saved`); closed by its tab, "bring that chart back, please" was `reopen` on its key,
made from the app's definition (1 request, 9.3 s). A line chart of arrests per year the model drew and placed, closed by
its tab, came back the same way on "bring the arrests chart back" (`reopen`, 1 request, 11.1 s), its query asked again
(r9 then r10). Closed again, the chat's note opened it with no model in 0.8 s. The next turn's history carried a Host line
for each, and the model did not echo them.

(12-10, GPT-6 Sol (inferred), Chicago Public Schools, `feat/tidy-panels`) The builder made "Find schools" (a level, a community area and a
bilingual-services requirement, then matching schools) from the same message three times on `develop` and three on the branch,
each from the app without it:

| Run | Title repeated as a heading | Help captions | Count line | Badge in every row | Requests |
|---|---|---|---|---|---|
| develop 1 | yes | 2, and codes explained in a label | "Showing up to 10 of N": the `limit` stated | the level | 6 |
| develop 2 | yes | 3 | `shown` of `total`, bound | none | 9 |
| develop 3 | yes | 4, one saying "the first 20" (the `limit`) | `shown` of `total`, bound | none | 7 |
| branch 1 | none written | 3 | `shown` of `total`, bound | none | 8 |
| branch 2 | none written | 2, and codes explained in labels | `shown` of `total`, bound | none | 6 |
| branch 3 | none written | 2, and codes explained in a label | `shown` of `total`, bound | bilingual status, differing per row | 10 |

The title heading went with the preference, so the Host's drop was not needed in these runs; it shows on the app's own
saved "Find schools", which opens on the branch without its heading. No run's words stated the `limit` on the branch, so the
new refusal was not met; every making in all six got only the single-value advice. Help shrank but stayed (2–3 captions,
with code meanings moved into labels). A first branch run stopped when a model request went unanswered for nine minutes,
before requests had an idle timeout, and it was run again.

(12-10, GPT-6 Sol (inferred), Chicago Public Schools, `feat/section-macro`) The builder made "Around a school" from the same message three times on
`develop` (with the tidy-up above) and three on the branch, each from the app without it, then a school (PALMER)
was selected on the map. The app's own brief, which adds the parks and stations in view before a school is selected, was not
made on `develop`: a panel watching the selection holds only results asked on it, and its three sends were refused for that.
Every run below was asked for the selection part alone:

| Run | Parts | Count beside each | Its own count words | Refused sends | Seconds |
|---|---|---|---|---|---|
| develop 1 | a heading and a List each | — | "12 mapped parks within one mile": `total`, bound | 0 | 29 |
| develop 2 | a heading and a List each | — | "Parks · 12" in the heading: `total`, bound | 0 | 29 |
| develop 3 | a heading and a List each | — | "Showing 12 of 12 mapped parks within one mile": `shown` of `total`, bound | 0 | 26 |
| branch 1 | 3 Sections | 1 / 1, 12 / 12, 1 / 1 | none | 1: the parks asked within a mile of a result that was empty | 38 |
| branch 2 | 3 Sections | 1 / 1, 12 / 12, 1 / 1 | none | 1: row 0 of the selection, which was empty | 29 |
| branch 3 | 3 Sections | 1 / 1, 12 / 12, 1 / 1 | none | 0 | 26 |

On the branch every run gave each result a Section, the selected school too, and none wrote a count of its own beside the
Section's. Two put what each row shows into a Section's title ("CPD parks · acreage"). Each Section had its rule, the first
too, as a caption stood above it. No send on either side stated the `limit`, so the refusal was not met; the refused sends
were about the selection, empty while the builder makes a surface. The prompt grew by 1,137 characters, 34,177 to 35,314
for the app agent and 31,433 to 32,570 for the surface agent: `Section`'s schema and the shape that shows it. Since these
runs, `rows` says a result of one row needs no Section, and a rule has 8px more room above it than below.

(12-14, GPT-6 Sol (inferred), Chicago Public Schools, `develop` at `0822dac`) The surface agent is told nothing is selected while it makes a
surface, and the two refusals of an empty selection name the fix. The same message as above, once:
no send was refused, and the surface agent made it in one request, 29 seconds in all. It asked the school with `selection`
and the parks and stations with `spatial: { selection }` within one mile, and bound each through a Section; with PALMER
selected it showed 1 school, 12 parks and 1 station, as the branch runs above did. Neither refusal was met, so this run
shows the rule at work, not the refusals' advice.

### Hydrants Map — 84 hydrants, 7 with a photo attached, `access: public`

Link and Picture (12-26, `feat/next-slice` on `d392715`, uncommitted, the dev server's default model (not recorded), one
turn read by a scratch script): "Show the Eddy hydrants with their photos" filtered the layer to Eddy, queried its three
hydrants and placed a panel of them, each with `Picture(attachment=true)`: 3 requests, 28 s, 15k tokens in each. The one
with a photo (2851) drew it large from an object URL, the other two nothing; one `queryAttachments` asked for all three,
and one image was fetched. In an earlier run of the same turn the model drew small thumbnails, read 3 s after the turn
ended, before the image (994 px wide) had arrived, so all three still showed a thumbnail's place.

Table sort and a column's tone (12-26, `feat/next-slice` on `fc4bec5`, uncommitted, the dev server's default model (not
recorded), one turn read by a scratch script): "In a table, count the hydrants by manufacturer with their average flow, most
first, and show average flows under 1000 in red" grouped by the coded manufacturer field and placed a Table with bars on the
count and the average flow column's tone by Arcade: 2 requests, 17 s, 15k tokens in each, no refusal. Averages under 1,000
drew red, the blank ones none; the Manufacturer heading sorted the rows A to Z, the group of no value ("—") last.

An Arcade column on a date (same branch and day, one turn): "In a table, for each manufacturer, show the earliest and latest
install year and how many years apart they are" asked the service the `min` and `max` of `INSTALLDATE` per manufacturer
(read from the request) and drew whole years and their difference (American Darling 2021, 2026, 5): worked out by Arcade on
the dates, as the table shows no date text (inferred; the expressions were not recorded). 2 requests, 22 s, 15–16k tokens
in each, no refusal.

## Dependencies

The agent harness is LangChain's `createAgent` (`langchain`), which bundles for a browser with no
Vite defines or aliases.

Pages load when first shown and the agent harness with the first question: the sign-in loads
~270 kB (~87 kB gzipped); the harness and transport (~2.3 MB, ~600 kB gzipped, two chunks) load
apart, like the ArcGIS SDK and vega.

`tests/lockfile.test.ts` fails on a second lockfile, or when `@preact/signals-core`,
`@langchain/core` or `langchain` resolves more than one way — two instances of any of them
cannot see each other's state.
