# AGENTS.md

## What this is

An app is a web map, what it is for (the intent, which acts as the app's system prompt), and the
widgets that purpose calls for, designed together. A user talks to it; the model works the map and
the widgets through tools, opens a widget when one answers, and draws with A2UI whatever else the
conversation needs. An author writes the app in a second conversation, the builder.

This file holds only what a change must not break. How things work today: `ARCHITECTURE.md`.
Running it and live results: `README.md`. The plan: `HANDOFF.md`.

```sh
pnpm test && pnpm typecheck   # unit tests, types
pnpm e2e                      # Playwright, everything stubbed
pnpm dev                      # :5175, needs a human sign-in
```

## Principles

- **A rule the model can skip is not a rule.** Anything that must hold is enforced in code: a tool
  refusal, a `send_ui` check, a validation. The prompt carries only preferences.
- **General, not one map.** A fix that works for one service, layer or scale is a bug. Nothing in
  `packages/map`, and no text a model reads, names a particular map's layer, field or value, not even
  in an example. `tests/no-map-names.test.ts` checks this; add each new map's names to it.
- **Use the service's own query language**, where the layer advertises the capability, rather than
  computing in the session or leaving the model to work around a missing operation.
- **What an app stores**: its map (`portal` + `itemId`), intent, the author's other text, and its
  widgets as how each is made (queries and Express, never what it showed), with the layout of the
  ones it opens with. Layers, fields and values are read at runtime; the view is the session's.
  Widget queries name layer ids and fields, so an app does depend on its map: this is not checked on
  load, a widget that no longer opens is left out and said, and a map change drops the widgets.
- **For a new map tool**, see how Experience Builder's data-source agent
  (`ExperienceBuilder/client/jimu-ai`) did it; take mechanisms, not structure.

## Invariants

Each names what enforces it; `(no check yet)` marks one nothing checks.

### Boundaries

Checked by `tests/boundaries.test.ts`.

- Only `packages/map/src/arcgis/` imports `@arcgis/core`. Decisions live in
  `packages/map/src/session.ts` and are tested against `tests/support/fake-map.ts`.
- Only `packages/a2ui` imports the `@a2ui/*` packages.
- The app's two agents (answering, `map-agent.ts`; widget authoring, `widget-agent.ts`), their
  prompts, the source kernel, checks and catalog live in `packages/app-agent`, with no page: the
  runtime runs the answer agent's turns, the builder drafts widgets with the authoring agent. The
  runtime never imports the builder; the builder takes only the app's page from the runtime.
- Only the source kernel (`app-agent/src/source.ts`) opens or captures a source: it alone asks a
  kept query again, reads how a result was asked, renumbers queries or makes a `Widget`.

### Sign-in

A leaked credential opens the author's private content.

- One credential, in the tab's `sessionStorage`, never in a URL, a log or a commit
  (`map/arcgis/portal-request.ts`; `tests/pkce-session.test.ts`, `e2e/tests/portal-request.spec.ts`).
- Portal JSON reads get it through our own fetch, which refuses redirects; never as an SDK option
  (`e2e/tests/portal-request.spec.ts`).
- A service gets it only as an `X-Esri-Authorization` header, and only on a server whose `rest/info`
  names this Portal as its owner; every other server is asked anonymously
  (`e2e/tests/sign-in.spec.ts`). Those requests are posted, since hosted servers refuse the header's
  preflight when the URL carries `f=pbf` (no check yet).

### Stored apps

- Read back only through `parseDefinition`, which refuses rather than guesses
  (`tests/app-store.test.ts`).

### Surfaces

- No HTML, JSX, CSS or JS from a model: every surface is Express, compiled and checked by
  `createSendUi` (`a2ui/src/express.ts`) before any renderer sees it (`tests/map-turns.test.ts`,
  `tests/map-agent.test.ts`).
- The Host owns the data model, which holds only results the session has. A surface that writes it,
  or binds a result the conversation does not hold, is refused (`tests/map-agent.test.ts`,
  `tests/map-turns.test.ts`).
- The Host owns the selection marks and what a Filter control's clicks do. A Filter whose clicks,
  choice or `unfiltered` the model wrote is refused (`a2ui/src/filter.ts`; `tests/map-turns.test.ts`).
  A `Table` whose `selected` the model wrote is refused too (`a2ui/src/table.ts`; `tests/map-turns.test.ts`).
- Host-drawn surfaces (the opening, idea choices, map and change cards) are fixed Express with data
  put in, never spliced, so data cannot add a component or an action. Checked for idea choices
  (`tests/builder-agent.test.ts`); the others have no check yet.
- Map actions are events, not catalog functions: a function's result never reaches `onAction`, so
  the click would miss the transcript. A button carries only an event a map action or `ask` answers
  (`knownActions`, `app-agent/src/actions.ts`; `tests/map-turns.test.ts`).
- One owner each: actions and icons `MAP_ACTIONS`, `ask` `ASK_ACTION`, `/results/<id>` and handles
  `map/src/results.ts`. The compiler checks the actions (`BUTTON_CONTEXTS` and the icons are records
  keyed by them); `results.ts` has no check yet.

### Answers and results

- An answer in the chat never changes, so the conversation reads back as it happened; each keeps its
  own surface and data model (`tests/map-turns.test.ts`). A panel draws a surface of its own, never a
  chat answer's; a change to a panel is a new answer on its key, whether the panel is updated in place
  or drawn again (`tests/map-turns.test.ts`; `e2e/tests/conversation.spec.ts`).
- A result never changes; asking again under a new filter or view makes a new one
  (`tests/map-session.test.ts`).

### The map

- In a conversation, the map changes only through tools, the four click actions (`zoomTo`,
  `setLayerFilter`, `clearLayerFilter`, `setLayerVisibility`, run with no model) and the user's own
  hand. The model learns of changes only from tool replies and the map state each turn is told.
  Between conversations the Host resets it (`runtime/src/app-stage.ts`), and a turn the conversation
  ended mid-way changes nothing more (`tests/map-turns.test.ts`, `tests/map-session.test.ts`). Clicks
  running with no model are checked (`tests/map-turns.test.ts`); that nothing else moves the map has no
  check yet.
- A layer's web-map definition expression is its scope, in every query and never cleared: the map's
  author chose what the layer holds, and ignoring it would show data they left out
  (`e2e/tests/conversation.spec.ts`).

### Widgets

- A widget opens with no model, through the session's and `send_ui`'s checks; one that fails is left
  out, and the user and the next turn are told (`tests/map-turns.test.ts`;
  `e2e/tests/conversation.spec.ts`).
- A widget refuses what is true only the day it was made (a number its queries do not ask, a fixed
  date, features or a row by id, a found place), or it would be wrong the next time the app opens
  (`tests/map-turns.test.ts`).

### Builder

- The write tools share the save-time checks, so the draft never holds what Save would refuse
  (`tests/builder-agent.test.ts`).
- Every turn's writes are one change with an Undo, which runs with no model; Save is the one
  confirmation (`tests/builder-agent.test.ts`; `e2e/tests/conversation.spec.ts`).
- Widgets are drafted by the app's widget-authoring agent on a still session, given only the
  definition and the author's instructions (`tests/builder-agent.test.ts`, `tests/map-session.test.ts`;
  `e2e/tests/conversation.spec.ts`).
- Choosing a map or opening an app makes no model request (`e2e/tests/conversation.spec.ts`).
- Nothing done in Preview is written to the draft or reaches a model, except an answer the author
  explicitly references for the builder (`e2e/tests/conversation.spec.ts`).

## Map tool conventions

A tool's reader is a model: a reply must let it repair a mistake and never let it believe something
false. Mostly covered by `tests/map-session.test.ts`.

- **A refusal names what exists** (layers, fields, columns), so the model can repair.
- **A query or filter that matches nothing** names the string values it compared that the layer does
  not hold, and the values it does hold.
- **Results are handles** (`r1`, a statistics row `r1/3`). Clicks, `base` and filters use handles,
  never retyped values or where clauses, which the model could get wrong.
- **What a model would do by hand, the session does** (`top`, `groupByArea`): no paging.
- **A schema past its budget** gives up its largest layers' field types, then their field lists;
  never a field's meaning while its name is kept, and never a cut. A query or filter on a layer not
  given whole is refused until that turn describes it (`describeLayer`, by name or by a search of what
  fields mean, in one reply). A field means its alias, pop-up label and description; whether the
  pop-up shows it does not decide whether the model may use it.
- **Places are named, never drawn; geocoding is one unstored request per name, never a batch.**
  Batch and stored (`forStorage: true`) geocoding are the paid operations that consume credits; an
  unstored result is kept in memory only (`map/src/port.ts`; `e2e/tests/conversation.spec.ts`).
- **View and paging rules come from the map**, not from constants (`tests/map-view-rules.test.ts`).
- **A tool's reply, not a generated message, is the evidence that the map changed.**
- **Visibility is said, never assumed.** Showing a layer in a hidden group names every other layer
  that shows with it; a reply drawing on a hidden layer says none of it is drawn; no tool shows a layer
  it was not asked to.
- **An answer never silently keeps an earlier question's condition.** What a query or filter keeps by
  handle, place or a retyped part of a where clause is told to the model and drawn under the answer by
  the Host (`MapResult.kept`; `tests/map-turns.test.ts`). A query the app ran to open a widget is no
  one's question and a widget's own condition is kept from nothing; named by handle, what the app
  showed is still said, as the app's.

## Decisions that can be revisited

Each was made for a reason that may change; revisit it when the reason no longer holds.

- **No reasoning replayed to the ArcGIS Responses transport.** Encrypted reasoning is bound to the
  backend that made it, and the gateway keeps a client on one backend only by an affinity cookie,
  which our fetch never returns (`credentials: "omit"`). Re-verified 2026-11-29: without it, replay
  fails with `invalid_encrypted_content` in windows that come and go; with `credentials: "include"`
  every run passed, though only one failing window covered both. Kept off: the cookie is third-party
  to the app, so browsers that block those lose affinity, replay would need a fallback that resends
  without reasoning, and `gpt-6-astra` emitted no reasoning to test. Now: no `include`, reasoning
  stripped from replayed history (`stripReasoningFromReplay`, `core/src/model/arcgis-responses-model.ts`),
  so tool results carry what the next round needs. An opt-in replay flag was prototyped and not
  merged; ask the author for it.
- **An accepted surface ends the turn** (`endWhen`), for latency: the sentence came with the
  surface, so another model round would add nothing but time.
- **An app's dependence on its map is not checked on load.** A check waits until maps really change
  under apps and one answers wrong without saying so.

## Gotchas

- A2UI v1.0 (pinned in `tests/a2ui-renderer-contract.test.ts`): a binding is `{ "@path": p }`; a
  v0.9 `{ path }` silently stops binding. `${path}` works only inside `formatString`. In Express write
  `action=Event(...)`; Button's second positional argument is `variant`. The renderer draws unknown
  functions and dangling children blank.
- `createDeepAgent({ tools: [] })` is not tool-free; both conversations build turns through
  `createTurnAgent` (`core/src/model/turn-agent.ts`), which narrows the filesystem.
- macOS paths are case-insensitive: a schema file and its React half need different names
  (`table.ts`, `TableView.tsx`), or an import resolves to the wrong one.
- pnpm only: two lockfiles load two signals copies and the renderer silently stops reacting
  (`tests/lockfile.test.ts`).
- `@arcgis/core` in dev needs the defines in `packages/web/src/vite-preset.ts`.
- Answers are themed only through `--a2ui-*` variables; look at answers on `/dev/gallery`.

## Tests

Few, for what must hold: an enforced rule, pure decision logic in the session, an upstream
contract. Not one per incident or edge case; prefer extending an existing test. Browser behaviour:
one Playwright journey per rule, with sign-in, model and services stubbed.

## Working

- Work in small vertical slices. Keep docs proportional: live results go in `README.md`, and once a
  problem is fixed its story leaves the docs.
- Never claim it runs or tests pass without running them; keep live results apart from automated
  ones.
- Chrome and Host-drawn text are English. The conversation in an app follows the user's language.
- Commit or open a PR only when asked: target `develop`, end messages and PR bodies with
  `Generated with AI`, use the `merrickhan` GitHub account. After a merge, sync `develop`, delete the
  branch, start the next one.
- Never commit `e2e/zz-live-*` scratch scripts or credentials; never change sharing to pass a run.
