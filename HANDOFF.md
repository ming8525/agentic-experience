# HANDOFF — 2026-12-09

`develop` holds everything through PR #162 (panels closed by hand and opened again). Rules and conventions are in
`AGENTS.md`, structure in `ARCHITECTURE.md`, live results in `README.md`, the design and what is still open in
`docs/concepts/` (`decided-design.zh.md`, `open-issues.zh.md`). This file keeps the plan and the decisions not written
elsewhere.

## Decisions, and why

- Express `send_ui`, not JSON messages: half the prompt, a fifth of the surface.
- Limits (attempts, budgets) are not locked; adjust them from live runs.
- Per-turn loading of component signatures: not yet. The base contract is ~11k characters;
  `chart` adds ~0.6k, `format` ~2k. Revisit when an app's contract outgrows its base.
- Dates and plurals follow the page's language, not a locale the model names.
- `session.ts` stays one file: one closure owns the session's state.
- Openings are drawn by the Host, not the model, as the official samples do.
- Shelved by the author: abilities (until writes and edits; local stash
  `app abilities (shelved until edits)`, not in any clone — if revived, per-ability defaults,
  not “absent means all”), persisted versions/rollback, author-configured layer scope, an
  audience/scenario field and a locked view. Named conditions (terms): what a word means in an app is
  guidance, read every turn; revisit only if live runs show one meaning applied differently.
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

## Parked

- Docks and launchers arranged by hand in Design.
- A phone layout: map and panels stacked rather than squeezed side by side.
- Apps as Portal items.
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
