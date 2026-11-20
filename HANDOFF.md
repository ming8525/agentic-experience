# HANDOFF — 2026-11-17

`develop` holds everything through PR #28 (tracked handoff). Rules are in `AGENTS.md`,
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
  layers and the starters the builder wrote (stored, author-editable). On a new app the builder
  shows a basemap, then the selected web map alongside a single **Explore app ideas** button.
  Suggested directions appear as clickable rows. A click is the author choosing it: the builder drafts or asks one question that changes the app; a typed follow-up
  can refer to any idea or request a draft directly. Applying the first draft opens the app chat
  on that map. The app opening itself is not model-generated.

## Builder slices and next decisions

- Done: proposal card (#24), change cards and Undo (#25), preview conversation isolation
  (#26), and map-change flow (#27). A matching schema keeps the app automatically; a
  difference leaves Keep to the author. Rewrite starts a new conversation and requires
  an applied proposal before Save. See `AGENTS.md` for the enforced behavior.
- Definition fields (slice 3): abilities were evaluated and shelved as YAGNI until writes
  and edits arrive. `places` already follows geocoder availability; no geocoder means no
  place parameters. The audience/scenario field and locked-view field are deferred.
- Persisted versions/rollback and author-configured layer scope are also shelved, by the
  author's decision on 2026-11-16. Do not treat them as the next tasks.
- Shelved abilities implementation is in the local git stash named
  `app abilities (shelved until edits)`. It is not part of this branch or available from a
  fresh clone. If revived, use per-ability defaults rather than “absent means all” for future
  write capabilities.
- Current work (`feat/private-map`): private WebMap items with public layers,
  using the existing sign-in only for Portal REST requests; failure, timeout, cancellation
  and Retry. Authenticated Portal JSON reads alone use fetch with redirects refused:
  review found that SDK header injection could follow a same-origin redirect outside the
  REST root. A 498 reuses existing PKCE refresh, with one retry. No general SDK transport,
  new auth package or PKCE refactor. Browser contracts and the private-item journey are
  checked with stubs; an org-only WebMap was verified live on 2026-11-17. Owner-only
  private sharing and private layer services have not been verified live.
- Private layer services are a separate next slice, starting with a real service and its
  identity requirements rather than a general federation framework.
- Other candidates, not current work: storing apps as Portal items; schema retrieval for
  large maps; streaming.

## Latest verification

- Private-map slice (2026-11-17): unit tests 79/79, stubbed browser tests 16/16,
  typecheck and build passed. The refusal/Retry UI was inspected in a screenshot with
  synthetic credentials. Build still reports large chunks.
- Live on 2026-11-17: US Major Cities (`504e67e205ca4351989f3806a71a971f`, `access: org`)
  refused anonymous access, loaded with the existing sign-in, and reopened after reload.
  Public layer queries carried no credential: 3,557 cities and the first three by name
  matched independent REST queries; a locate click used OBJECTID 2975 without the model.
  Basemap requests timed out, but feature rendering and operations worked. This was not a
  live test of 498 refresh, redirects, owner-only sharing or private layer authentication.
- For #27: unit tests 79/79, stubbed browser journeys 13/13, typecheck and production build
  passed. Build reports a large-chunk warning.
- Real UI, model and services: Hydrants → Hydrants Map automatically kept the app;
  moving to ChicagoCr listed missing fields and blocked Save. Keep enabled Save. Rewrite
  started a new conversation; applying its proposal updated the definition and preview.
  This checked Save availability, not saving to storage or executing the new starters.
- Before this slice, Hydrants Map had to be shared publicly before it opened; private-map
  attempts remained on Loading. This is the original live observation, not a verification
  of the new implementation.

## Working conventions

- Conversation with the author is Chinese; chrome and Host-drawn text are English.
- Commit and open a PR only when asked. Target `develop`; commit messages and PR bodies
  end with `Generated with AI`.
- Use the `merrickhan` GitHub account for PRs. After merge, sync `develop`, clean up the
  merged branch and create the next branch, subject to tool permissions.
- Never commit the scratch `e2e/zz-live-*` scripts or credentials.

## Live runs

The old `e2e/zz-live-*` scratch scripts were deleted at the author's request. The supported
live smoke entry is `E2E_LIVE=1 pnpm e2e`, using :5175 and a human sign-in. New private-map
validation needs an authorized private WebMap whose layer services are public; public
map results cannot stand in for it. Never change sharing permissions just to pass a run.
