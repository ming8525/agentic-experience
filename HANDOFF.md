# HANDOFF — 2026-12-15

`develop` holds everything through PR #173 (the Host's block of what an answer counted). Rules and conventions are in
`AGENTS.md`, structure in `ARCHITECTURE.md`, live results in `README.md`, the design and what is still open in
`docs/concepts/` (`decided-design.zh.md`, `open-issues.zh.md`). This file keeps the plan and the decisions not written
elsewhere.

## Decisions, and why

- Express `send_ui`, not JSON messages: half the prompt, a fifth of the surface.
- Limits (attempts, budgets) are not locked; adjust them from live runs.
- Per-turn loading of component signatures: not yet. The contract with the answer catalog is ~19.8k characters
  (12-14, after Express's rules for writing data and deleting a surface were left out); `chart` adds ~0.6k, `format`
  ~2k. Revisit when an app's contract outgrows its base.
- Dates and plurals follow the page's language, not a locale the model names.
- The session's state is reached only through `createMapSession`, and each piece of it is one module's
  (`map/src/session/`), held in that module's closure: it alone changes it, and the others read it through its functions
  (the selection `selection.ts`, the filters' words `filters.ts`, places found `named.ts`, how each result was asked
  `query.ts`, the questions asked `readings.ts`, what "these" refers to `session.ts`). 12-26, replacing "one file, one
  closure": at 2689 lines a change began with reading all of it; a tool or a query option is now added in its module.
- Openings are drawn by the Host, not the model, as the official samples do.
- Shelved by the author: abilities (until writes and edits; local stash
  `app abilities (shelved until edits)`, not in any clone — if revived, per-ability defaults,
  not “absent means all”), persisted versions/rollback, author-configured layer scope, an
  audience/scenario field and a locked view. Named conditions (terms): what a word means in an app is
  guidance, read every turn; revisit only if live runs show one meaning applied differently. 12-15, they have: "how many
  high schools" is 179 by `Is_High_School` on the bare map and 176 by `Primary_Category` in the app, each answer naming
  only its own (`open-issues.zh.md`). The candidate is in the builder: its reads finding more than one field for a
  concept, it proposes a definition the author approves on the plan card, and the block under an answer shows it. Not
  built yet.
  A surface's own inputs, built and reverted once (11-27) as a choice that looked like a Filter yet reached only its panel,
  came back 12-04 as a panel's inputs with Run: a staged condition the user sets, the panel saying what was chosen, so it
  no longer passes for the map's filter. Inputs stay local to their panel; named views shared by several, as Experience
  Builder's data source views, only if a case appears.
- The builder's loop stays on LangChain's `createAgent` with our middleware, not deepagents (12-01). deepagents was
  removed on 11-30 (`74a2a96`): it adds tools and prompt text even with `tools: []`, and its browser build needed Vite
  fixes. What it adds is against this plan: `write_todos` is a list the model writes, where the checklist must be the
  Host's; `task` makes delegation the model's choice, where `draftSurface` starts surface agents in code, side by side.
  Approval falls between turns (Host events), so no interrupt or checkpointer is needed. Revisit if the builder takes
  long, open-ended work the model should break down itself (several maps, long sessions that need summarizing).
- `@key`, a mention in the composer that opens a closed panel or a saved surface with no model, is parked (12-09): it needs
  completion in the composer, as no user knows a key. A closed panel opens again from the chat's note of its answer, or
  by the model's `reopen`.

## Surfaces (agreed 2026-11-26, named so since 12-03)

Answers, panels and saved surfaces are one `Surface` (`{data: [{id, query}], ui, watch?, mode}`;
`docs/concepts/decided-design.zh.md`); the names before 12-03 (widgets, sources, the map and author agents) survive only
in `README.md`'s older entries.

An app is a map, what it is for, and what it can show without being asked. The middle between a
predefined dashboard and a blank chat: the author's saved surfaces take part in the conversation, and the
conversation can still make anything else. Decided:

- **A surface is its Express and the queries behind its bindings.** Every answer has one. **A saved surface needs
  nothing outside itself**, named (key, title, purpose, icon) and stored. Not an A2UI concept: the renderer draws both
  alike; A2UI macros are reuse of shape, not this.
- **The author's, one for every user.** What differs per user is data, never structure; a user's
  changes in a conversation (an answer placed under a saved surface's key, a panel closed) are not kept.
- **No model-written conclusions, no map state, nothing true only when it was made** — refused when a
  surface is saved (`captureSavedSurface`, in the surface kernel `app-agent/surface-kernel.ts`).
- **Made in the builder's conversation.** `draftSurface` runs the surface agent (`app-agent/surface-agent.ts`) once per
  surface, side by side, each on a session that moves nothing, given the definition and a brief the Host builds. The
  turn's writes are one change with an Undo; Design opens each as it lands.
- **The author lays them out in Design by hand**; the arrangement is the layout. One taken out of the layout, or closed
  there, is on demand: opened when a turn opens it by key, listed on the app card, which shows whether it still opens and
  puts it back by hand.
- **Saved surfaces name layers by id**: a map change drops them (said on the card).
- No versioning while in development: an app saved in an earlier format is refused.

What a conversation does with them: the layout's open as the app opens, with no model; a turn opens another by key
(`send_ui`'s `saved`); an answer placed on a saved surface's key is that panel's latest, as on any key; a turn changes an
open panel (`send_ui`'s `change`); the user closes any panel, and it opens again as it was made, by the model
(`send_ui`'s `reopen`) or from the chat's note, with no model. Layers by chat: `setLayerVisibility`; a layer list and a
legend composed by the model over `/layers/rows`. Not covered: basemaps, tile or imagery layers, measuring, adding
layers; legend ramps (visual variables).

Inputs (agreed 2026-12-04): a surface may hold what its user chooses before its queries are asked, and Run asks them with
it, with no model. The data model has three roots, each with one writer: `/results` and `/layers` the Host's,
`/inputs/<id>` the user's alone, given by the Host only to a panel; the model writes none, and an input is never saved, so
a saved surface opens with none chosen. Done: the group of a breakdown (`Choice`), a shape drawn on the map (`Draw`, with
a distance the user may set), a text typed (`TextBox`, the field's values suggested), and the view and the selection
taken at Run rather than followed.

Hosted services take a date relative to now (`CURRENT_TIMESTAMP - INTERVAL '30' DAY`, seen live
11-26), so the date refusal's advice stands. The model service answers 429 under load; the transport
waits and asks again (`Retry-After`, else 2/4/8 s), not yet seen live. A request with no bytes for `IDLE_TIMEOUT_MS`
(180 s) is given up and asked once more, then the turn says the model stopped answering; seen once live (12-10), a builder
request unanswered for nine minutes. Each request's time is in the development usage record (`window.modelUsage`), for
tuning the limit from Advanced runs.

## Done: a guided build (agreed and built 2026-12-01)

The builder does the detailed work, checks its own results, and asks the author only what changes what the app is for,
through Host-drawn cards: a question with a recommended choice (`askAuthor`), the app card kept current, one build card
per build turn (a live checklist the Host keeps from code, then the change's card with Undo), surfaces measured in code
as advice, never a refusal, with one more builder round for what is still flagged and Try again or Remove after it, a
plan card the author edits with no model, and the plan's basis drawn from the Host's own reads. Rules are in `AGENTS.md`
(Builder); runs against the `E2E_LIVE=eval` baseline are in `README.md`.

## Next phase (agreed 2026-12-14)

Two questions: does the chat alone answer a user's tasks correctly on any map, and can someone who opens a built app do
common tasks without typing, with the chat taking them further? Evidence first; in order:

1. #166's live "Around a school" making (done 12-14, `README.md`).
2. Two small slices: Express's rules for writing data and deleting a surface left out of the contract (done 12-14,
   with one `E2E_LIVE=1` smoke), and each surface's brief naming the others made beside it (12-14,
   `feat/sibling-briefs`, the quick set no worse than `develop`).
3. The eval, on `develop` with both: three routes, chat only on the bare map and the built app with chat, scripted from
   fixed task text and graded in code against REST; the built app with no typing, driven by a person. Chicago Crime,
   Chicago Public Schools and US Major Cities (nothing built on it yet), one build per map. Tasks (approved 12-14):
   five per map in a user's words, naming no field, one of them narrowing (graded on the layer's filter or what the
   panel shows, not the words) and one inspecting a named feature; apart, a trap set of 2–3 ambiguous tasks, graded silent, reading named or
   ambiguity stated (12-15), right only when it says the question has more than one answer. Graded right, wrong or unclear, each answer's text and drawn
   values kept; the author checks the unclear and a sample. Each expected answer asked of REST as a run starts, and a
   task whose answer changed flagged, not graded; a date stored at midnight UTC is a calendar date, and an answer that
   shifts it into Chicago time is wrong, tagged "shifted" (data model #2); any tied top answer is right. A turn or a
   build the service failed during is "service failed": left out of the score, tried once more as the run ends, and
   the baseline says how many were. Two repeats of the scripted routes, one of the
   other. Recorded: the model each response reports (reasoning: the service default, none set in code); a number in the
   chat that is in no result the turn saw nor in the user's message; each app's role coverage and how many surfaces
   have inputs; raters note any chat answer read as current. The map state the grading reads comes from a
   development-only record, with no credential; the eval's app-card reader is brought up to the builder. Built 12-14
   (`E2E_LIVE=tasks`). Baseline 12-14 (`README.md`): core 60 of 60 right on both scripted routes, traps 0 of 8 (6 reading
   named, 2 silent, none stating the ambiguity); the route with no typing is still to be driven (`EVAL_HOLD=1`).
   Traps (12-14): how many high schools (176 by category, 179 by flag, 132 by the GoCPS flag) and how many thefts (8,608, or 9,924
   with motor vehicle theft); the graduation rate's does not bite on this data, and "downtown" has no district reading.
4. Ambiguity, the baseline's one failure, fixed in the Host, not the prompt (approved 12-15), each its own PR with a
   full task run after it: the core stays 60 of 60, and "no worse" is judged on tokens per turn and time outside the
   model (turn time less model time: the Host and the map's services), never on wall-clock turn time, which moves with
   the model service from day to day; model time is recorded and reported, not gated (decided 12-15, after Part 1's
   run was 2.5–3 times slower with its builds as slow, which draw no block):
   - The trap levels and tokens per turn in the record (12-15, #172).
   - Under every answer and panel, the Host draws in plain words, by field labels, what its queries counted: the where
     clause, the map's filter, its place, inputs and what it keeps; "Counted" for what a surface binds, "Asked this
     turn" under a text answer; a panel's filter and kept notes move into it (the AGENTS.md invariant and its check
     change with it). The model reads none of it, so its run sets the token baseline. Done 12-15 (#173; run in
     `README.md`): core 60 of 60, traps on the words 1 stated, 4 named, 3 silent; turns 2.5–3 times slower, builds too,
     with no model time recorded to say why (kept from #174 on), so the gate changed as above; a breakdown's grouping
     added after (#174). Part 2 is judged against a short baseline on `develop` after #174: cities, bare map, one
     repeat, with model time.
   - A compared string value's other values holding it as a whole word, counted in the answer's own scope (#176). Since
     12-20 the Host asks the user which they mean before answering, and a builder's surface is held until its author
     chooses (`AGENTS.md`); runs in `README.md`. Other fields for a concept are not asked about (Parked).
5. From the no-typing results: harder core tasks per map (a follow-up, a question across layers, a rate); the Host
   trying each surface's inputs at build time, as a record (no more builder rounds until it finds failures; a sample
   selection and Draw point only in the Host's trial session, never in the brief, the draft or what is saved); tasks
   in the plan; a line for users on the opening; then the fixed prompt measured per agent, and cuts proposed.

6. From EXB's `ai-surface` widget, a port of the surface agent (compared 2026-12-25 at its `219410d`; a reference, never
   parity), in order (agreed 12-25):
   - The Host says a panel's state, and words answer what was asked: a List, Table or chart of a result's rows with none
     draws one line where its rows would be, "Select features of "<layer>"." while a result asked on the selection waits
     on one, else "No results."; a Section's count only where it shows fewer than matched; the prompts' "say what to do
     while nothing is selected" and "say how many in all and how many it shows" go; a rule that the answer is the whole
     question asked, never another in its place, and says what the map cannot make. Checked live on the crime and
     schools maps against the 12-15 no-typing panels. Done 12-25 (#192).
   - Coded values and the layer's number formats drawn by the renderer from the field (a design page first; the data
     model keeps raw values, and the prompt's "say a code in words" goes). Dates stay as data model #2 left them.
     Decided 12-26: the Host rewrites a bare binding once a surface is accepted, rather than the model writing
     `formatField` as `ai-surface` does; each result's column formats are the Host's, beside its rows and never in the
     data model; a pop-up's places are the most decimals shown, none trailing; a number field the pop-up does not
     format is grouped from five digits, as a Table's cells were. Subtypes, date formats and a pop-up's Arcade wait for a
     case. Done 12-26 (#193).
   - Arcade columns (a value between a statistics row's statistics), only once a task asks what the service's SQL
     cannot. The task: core-2's `cities-rented-states`, the three states whose cities rent the largest share of their
     occupied homes, a sum over a sum per state that no statistic is and nothing could order by. Decided 12-26: a
     statistics query's `arcade` argument, worked out by the session and kept with the query, never on feature rows (the
     service's SQL is theirs) and never in a surface; an order by one asks every group and the session cuts them; refused
     while the model asked, blank when asked again. Dates are a column's text, codes its code: `DomainName` and typed
     dates wait for a case.
   - Display components (a Table's bar, a feature's pop-up details first), each only once a task needs it. The tasks:
     core-2's `cities-largest`, ten cities ranked by population, and `cities-about`, "Tell me about Boise.", nothing
     named of it. Decided 12-26: a Table column's `bar`, beside its numbers; a layer's pop-up told with the schema, its
     title and the fields it shows, in order, with what they are for, and `Details`, Fields listed label beside value,
     only Fields. Done 12-26. Then a Stat's change and Meter, on core-2's `cities-rented` and the new `cities-grew`
     ("How much did Boise's population grow between 2000 and 2007?"). Decided 12-26: both worked out by the renderer
     from numbers bound, refused written; a Stat's change from its value bound alone (`now`, the Host's), as a signed
     percent, and with `amount` by how much too, drawn as the value's field (`format`, the Host's); a Meter's text is
     its share, never the model's. In the chat a single figure stays a sentence (the
     surface rules), so they show in panels. Then Link and Picture, on the Hydrants Map (7 of 84 hydrants with a photo
     attached). Decided 12-26: `Link(text, url)`, http and https only, a new tab, and a value that is a web address whole
     linked where a Field or a Table cell shows it; `Picture(url | attachment, size)`, an attachment only in a template
     over feature rows of a layer holding attachments, its layer and feature the Host's, fetched through the map's
     requests and drawn from an object URL. Not now: a pop-up's media images (each with its own link), a link inside
     text, a picture's place where it is not a row's. Expandable waits for a task. Then, from EXB's ai-surface, a
     Table its user sorts by a heading and a column's `tone`, written, bound or per row by Arcade, and an Arcade column's
     row typed by the fields its columns hold (12-26).
   Then (12-26, #200) a service failing for a moment asked once more, `top` as the service's one query where it answers
   it, a row bound by its place said while it waits, and a layer row's zoom.
   Not taken: what EXB's other widgets do there (the Filter control removed; output data sources, data actions, the map
   view as a source), attribute operators on EXB's SQL runtime. `groupByArea` removed (12-26): one query per area (77 on Chicago, again
   on every refresh), and the layers the evals counted per area have a field naming it (`Community_`, `District`), the
   names read from the area layer. Lost: a count per area where the features have none (a highway per state); it could
   come back as a statistics query grouped by a `spatial` source's features, if a case needs it.
   A subtype group's sublayers are layers (12-26), as EXB's ai-surface asks a `SubtypeSublayer`: asked of the group's
   service within its subtype, filtered through the group's definition expression, a filter on one a where clause alone
   (the group's layer view has one place filter for all). A field holding subtype or type codes is named by them. Not
   taken: a scene layer and oriented imagery (no web scene here), a map image layer's sublayers.
   The last of ai-surface's components not taken (12-26): `Field(to)`, a range from one column to another, as a
   formatString of the two here already draws each as its field (`withFieldFormats`); Expandable, still with no task
   (no eval answer reached for one, and ai-surface's one live use was a row's large photo, open on nothing where it had none).

7. Inputs are names a query follows (agreed 12-26, from EXB's ai-surface Gap 1, reshaped for this product). Today each
   input has its own form (a Choice over a breakdown with `base`/`spatial.ref "<id>/chosen"`, `spatial.drawn` with a Draw,
   `typed` with a TextBox), each with a Run. Instead a query names the inputs it follows, `inputs: {<name>: …}`, and the
   surface places one control per name; queries naming one are narrowed together, and asked without it while nothing is
   set. Compatibility is no cost (`AGENTS.md`'s stored format changes with it).
   - Forms: `{field, operator}`, a value of the queried layer's field; `{spatial: {drawn: true, distance?, units?}}`, a
     shape the user draws; `{spatial: {layer, field, relation?, distance?, units?}}`, a value the user picks of another
     layer's field, those features the place (what a Choice's `spatial.ref` did: a state picked, its cities listed).
   - Controls: `AttributeInput(name, label?)`, its editor the field's type and operator's, never the model's: a
     string's `is` a pick of the values held in the query's scope (its where, filter and place), each with its count, read
     by the Host with one grouped query (what a Choice gave); `isAnyOf` several of them; `contains` and `startsWith` a box
     with the Host's suggestions in scope, as the TextBox had; a coded field `is` and `isAnyOf` alone, by name. `Draw(name,
     tools?, label?)`. The Host writes the SQL from field, operator and value, the value only ever quoted.
   - Run is optional: without one an input asks at once (a pick as picked, a box on Enter, leaving it or a suggestion, a
     Draw as drawn); with one, all at its press, which also asks again what ran in the view or on the selection. A watch
     asks again with the inputs last asked. The query's `initial` starts it, a saved surface opening with it; one picked
     must be held in scope, refused otherwise naming those held.
   - Removed: Choice, TextBox, `chosen`, `typed`, a root `spatial.drawn`, the `/inputs/<id>` and `/inputs/drawn|distance|
     typed|suggested` paths (now `/inputs/<name>/…`). Kept: the Filter control; an input narrows only its surface; the
     panel's note says in the Host's words what is set; `trySurface` tries each input, sampled by its form.
   - Lost: a pick of groups by a date period, two fields or a calculated group; a breakdown row that narrows another
     panel goes through the selection or `ask` (EXB's `setInput` row action waits for a case).
   - Slices: (1) named inputs for the three forms, string and coded operators, Choice and TextBox removed, Run still
     required (12-26, #201); (2) Run optional and `initial` (12-26, #202): `initial` went on the query's input, not the control,
     so the query is asked with it at once, its condition counted as any, and the held check is the session's; with no
     Run each control asks with its own input alone; (3) number and date operators with their editors (12-26),
     named and written as EXB's `jimu-core` SQL clauses (number `is`, `isAtLeast`, `isAtMost`, `isBetween`; date
     `isBefore`, `isAfter`, `isBetween`, `isInTheLast` with a unit), `isInTheLast`'s moment worked out by the session as
     it is asked rather than EXB's hosted/unhosted `CURRENT_TIMESTAMP` forms; days are UTC, as the session reads dates,
     not the layer's `dateFieldsTimeReference` EXB applies. One basic live case after each.

Decided with it: the drawer opens as decided 12-09; no note under a chat answer that it is a snapshot yet, and `kept`
keeps its meaning; the app agent already prefers a live panel for what follows the map. Asked first: keeping or
promoting a chat answer (revisits #152), refusing chat numbers, address search or a time window, the opening line's
wording, a per-app switch to hide the chat, and how many rounds a fix loop runs.

## Workspace first (agreed 2026-12-30)

The product's main line is a workspace, called a chat in the UI (12-31): choose a map, talk, place surfaces; it saves itself. Done: New chat, `/chat`, the
apps list at `/apps`, saving (the workspace and its conversation) and `/chats`. `/build` keeps its function, code and tests, and may be an entry of its own later. Share as
app: the open panels as a new app, one that cannot be saved fixed, a condition given to its users or removed.

- Changing a panel for the app, left out so far: "in the last 30 days" made an input (it stays fixed or is removed), a number more than or
  less than one, a list of numbers, an OR taken apart, and changing a changed panel further (undo it and choose again).
- Each save makes a new app: updating one waits for a workspace to remember the app it was saved as.
- An app saved with no starters (none were written) cannot be saved in `/build` until it has one.
- A panel asked in the view is asked twice as a saved workspace opens, on the whole map and again once the panels beside it narrow it; the
  result is right. Once would need the layout set out before the panels are asked: to do with how a workspace loads, when opening is too slow.
- With the chat folded, a workspace's page and Live say nothing of a click or a turn that failed; only an app's own page does
  (`failure-words.ts`). To be done on its own.
- **Before a release: places.** This is a demo, and a saved workspace keeps what the geocoder answered, name and point, though it was asked
  without `forStorage`, which does not allow keeping it. Either ask with `forStorage: true` (it costs credits) or keep none of it.

## Parked

- Docks and launchers arranged by hand in Design.
- A phone layout: map and panels stacked rather than squeezed side by side.
- In a map about 400 px wide, a top-right launcher's 360 px panel runs past the map's left edge over its zoom (12-16).
- Readings in other fields (the high-schools trap): parked; field flags were noisy on ordinary questions, 12-15. The trap
  is asked and recorded but left out of the trap score (12-20).
- Readings the Host does not ask about (12-20): a `LIKE` comparison; a model-written `setLayerFilter {layer, where}`
  button, a click that asks no one; a comparison under an OR, or whose scoped count fails. A breakdown by the field
  itself asks no one, as its rows show every reading.
- Apps as Portal items (deferred again 12-14): the author gives the constraints, or approves some proposed; a design
  first, and no code before the eval's baseline.
- Streaming. Requests are sent with `stream: false`, so the idle timeout bounds the whole answer, its reasoning
  included; streaming would let it time only the silences between chunks.
- Whether a search by words finds the field: watch outlined layers for a wrong field picked. Embeddings (Experience
  Builder's way) behind the same search only if it does not.
- Tabs in a surface (12-11): with a Section for each of several results, panels read well, and Tabs would add prompt
  length to every turn for a problem not yet seen. Revisit when a panel's Sections run long enough that its user scrolls
  past what they came for.

Lower priority, open in `docs/concepts/open-issues.zh.md`: data model #3 and #4. Deferred there with their reasons: dates
(data model #2) and what each round re-sends (what the agent is told #1).

Not in this plan: renaming the `@agentic-workspace/*` packages.

## Live runs

`E2E_LIVE=1 pnpm e2e` (:5175, a human sign-in) is the smoke test; `E2E_LIVE=builder` runs the
preview-feedback journey on US Major Cities; `E2E_LIVE=eval`, the builder's evaluation set (`README.md`).
Conventions are in `AGENTS.md`.
