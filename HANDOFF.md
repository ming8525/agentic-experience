# HANDOFF — 2026-11-13

`develop` holds everything through PR #27 (map-change flow). Rules are in `AGENTS.md`,
structure in `ARCHITECTURE.md`, live results in `README.md`. This file keeps the core idea,
the remaining plan and the decisions that shaped it, briefly. Tracked at the author's request.

## Core idea

An app is a web map plus what it is for. A user talks to it; the model works the map through
tools and answers with A2UI drawn in the chat. What must hold is checked in code, the prompt
carries only preferences, and every rule is general — no map's names anywhere a model reads.

## The approach

- **Map:** a session of tools over an abstract port; results are handles (`r1`, `r1/3`) bound
  into the answer, never retyped; clicks on map actions run without the model.
- **A2UI:** the official v1.0 packages, only through `packages/a2ui`. The model writes Express
  through one `send_ui` tool; it is compiled and checked before any renderer sees it, and a
  refusal is repaired inside the turn.
- **Catalogs by domain:** every app has layout and the map's buttons; an app adds named
  catalogs (`chart`, `format`). The builder chooses them from the intent; the unit is the
  catalog, not the component.
- **Charts:** the official VegaChart API, drawn with vega-embed; data bound to a result's rows,
  loading nothing.

## Decisions, and why

- Express `send_ui`, not JSON messages: half the prompt, a fifth of the surface.
- Limits (attempts, budgets) are not locked; adjust them from live runs.
- No check that referenced ids exist beyond what the compiler does.
- Per-turn loading of component signatures: not yet. The base contract is ~11k characters and
  every turn needs it; `chart` adds ~0.6k, `format` ~2k. Revisit when an app's contract
  outgrows its base.
- `format`'s long signatures stay: they are the official text, and the date tokens are what
  the model needs.
- Dates and plurals follow the page's language, not a locale the model names; an answer in
  another language than the browser's is not the common case.
- Map actions stay events, not catalog functions (see `AGENTS.md`). Fallback if a live run
  shows a click failing on its arguments: check event contexts at submission against the
  session tools' schemas.
- `session.ts` stays one file: one closure owns the session's state.
- Openings are drawn by the Host, not the model, as official samples do: the app shows its
  layers and the starters the builder wrote (stored, author-editable); the builder shows its
  steps and a draft button. A generated opening waits for a live run that needs it.

## Builder slices and next decisions

- Done: proposal card (#24), change cards and Undo (#25), preview conversation isolation
  (#26), and map-change flow (#27). A matching schema keeps the app automatically; a
  difference leaves Keep to the author. Rewrite starts a new conversation and requires
  an applied proposal before Save. See `AGENTS.md` for the enforced behavior.
- Definition fields (slice 3): abilities were evaluated and shelved as YAGNI until writes
  and edits arrive. `places` already follows geocoder availability; no geocoder means no
  place parameters. The audience/scenario field remains undecided: revisit after evaluating
  the rewrite experience. Do not add a locked-view field; the author deferred it.
- Next planned slice: persisted versions and rollback (slice 4); layer scope is also pending.
- Shelved abilities implementation is in the local git stash named
  `app abilities (shelved until edits)`. It is not part of this branch or available from a
  fresh clone. If revived, use per-ability defaults rather than “absent means all” for future
  write capabilities.
- Other candidates, not current work: storing apps as Portal items; loading private web maps
  without putting credentials in URLs; schema retrieval for large maps; streaming.

## Latest verification

- For #27: unit tests 79/79, stubbed browser journeys 13/13, typecheck and production build
  passed. Build reports a large-chunk warning.
- Real UI, model and services: Hydrants → Hydrants Map automatically kept the app;
  moving to ChicagoCr listed missing fields and blocked Save. Keep enabled Save. Rewrite
  started a new conversation; applying its proposal updated the definition and preview.
  This checked Save availability, not saving to storage or executing the new starters.
- Hydrants Map had to be shared publicly before it opened. Private-map attempts remained
  on Loading without a useful error; private-map loading and failure feedback remain open.

## Working conventions

- Conversation with the author is Chinese; chrome and Host-drawn text are English.
- Commit and open a PR only when asked. Target `develop`; commit messages and PR bodies
  end with `Generated with AI`.
- Use the `merrickhan` GitHub account for PRs. After merge, sync `develop`, clean up the
  merged branch and create the next branch, subject to tool permissions.
- Never commit the scratch `e2e/zz-live-*` scripts or credentials.

## Live runs

Scratch scripts, not committed: `e2e/zz-live-intents.mjs` (`LIVE_SET=format|time|chart`,
`LIVE_LOCALE=zh-CN`) and `e2e/zz-live-builder.mjs` (writes starters, clicks each in the preview). Both need `pnpm dev` on :5175 and a human
sign-in in the window they open; reports go to `/tmp/a2ui-live-*`.
