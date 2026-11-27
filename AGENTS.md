# AGENTS.md

An app is a web map plus what it is for. A user talks to it; the model works the map through
tools and answers with A2UI drawn in the chat. A builder conversation writes the app.
Structure: `ARCHITECTURE.md`. Run and live results: `README.md`. Plan: `HANDOFF.md`.

```sh
pnpm test && pnpm typecheck   # unit tests, types
pnpm e2e                      # Playwright, everything stubbed
pnpm dev                      # :5175, needs a human sign-in
```

## Principles

- **A rule the model can skip is not a rule.** What must hold is enforced in code (a tool
  refusal, a `send_ui` check, a validation); the prompt carries only preferences.
- **General, not one map.** A fix that holds for one service, layer or scale is a bug. Nothing
  in `packages/map` or any text a model reads names a map's layer, field or value, examples
  included (`tests/no-map-names.test.ts`; add each new map's names there).
- Prefer the service's own query language, gated by the layer's advertised capabilities, over
  computing in the session or letting the model work around a missing operation.
- An app stores only `portal` + `itemId`, intent, the author's text and its widgets: how each is
  made (queries and Express, never what they showed) and where the ones it opens with go; layers, fields and values
  are read at runtime, view state belongs to the session. Stored apps are read back
  through `parseDefinition`, which refuses rather than guesses.
- For a new map tool, check how Experience Builder's data-source agent
  (`ExperienceBuilder/client/jimu-ai`) did it; take mechanisms, not structure.

## Boundaries (`tests/boundaries.test.ts`)

- Only `packages/map/src/arcgis/` imports `@arcgis/core`; decisions live in
  `packages/map/src/session.ts`, tested against `tests/support/fake-map.ts`.
- Only `packages/a2ui` imports the `@a2ui/*` packages.
- The app's agent, its prompt, its checks and its catalog live in `packages/app-agent`, with no page:
  the runtime runs its turns, the builder drafts widgets with it. The runtime never imports the
  builder; the builder takes only the app's page from the runtime.

## Invariants a change must keep

Map tools (the reader is a model):

- A refusal names what exists (layers, fields, columns) so the model can repair.
- A query or filter that matches nothing names the string values it compared that the layer
  does not hold, and the values it does.
- Results are handles (`r1`, a statistics row `r1/3`); clicks, `base` and filters use
  handles, never retyped values or where clauses.
- What a model would do by hand, the session does (`top`, `groupByArea`): no paging.
- A schema past its budget gives its largest layers up form by form — types, then field lists —
  never what a field means while its name is kept, and never cut. A query or filter on a layer not
  given whole is refused until that turn describes it (`describeLayer`: by name or by a search of
  what fields mean, within one tool reply). A field means its alias, the map's pop-up label and
  its description; the pop-up's visibility does not decide what the model may use.
- A layer's web-map definition expression is its scope, in every query and never cleared.
- Places are named, never drawn; geocoding is one unstored request per name, never batched.
- View and paging rules come from the map, not constants.
- A tool's reply, not a generated message, is evidence the map changed.
- Visibility is said, never assumed: showing a layer in a hidden group names every other layer that
  shows with it, and what a reply draws on a hidden layer says none of it is drawn; no tool shows a
  layer it was not asked to.
- An answer never keeps an earlier question's condition silently: what a query or a filter it sets keeps by
  handle, place or a retyped part of its where clause is told to the model and drawn under the answer
  by the Host (`MapResult.kept`).

Turns and surfaces:

- The map changes only through tools and the four click actions (`zoomTo`, `setLayerFilter`,
  `clearLayerFilter`, `setLayerVisibility`), which run with no model, and the user's own hand on it: a
  pan, a feature clicked, which is highlighted as a row's zoom would be, and a layer shown or hidden in
  the map's layer list (`map-tools.ts`). A turn is told the layers hidden, whoever hid them, and which of
  the map's own tools is open; a tool opens one (`openMapTool`); an open one never takes the
  keyboard from the chat. `ask` sends its text.
- No HTML, JSX, CSS or JS from a model: every surface is compiled and checked by
  `createSendUi` before any renderer sees it. The data model is the Host's and holds only
  results the session has.
- An answer in the chat never changes. A workspace panel is a place: it holds its own surface under a
  key, and that key shows what was put there last. The map is always in the workspace and cannot be
  closed; panels belong to one conversation. A widget (`app-agent/widgets.ts`) is a surface's source
  that needs nothing outside itself: the layout's widgets are made again as the app opens, with no model
  and nothing moved on the map, through the session's and `send_ui`'s checks; one that fails is left out,
  said, and told to the turn. Any other opens from the Widgets menu the same way. A turn is told the
  widgets; the model opens one by key (`send_ui`'s `widget`), made the same way, with no ui written. What a
  turn sets out on a widget's key is what that widget shows for the rest of the conversation, the menu
  included, until the model opens the widget by key again; it is never kept with the app. The layout is ours
  (`definition/layout.ts`), not the layout library's; set out, it never mounts the map again. A widget refuses what is true only the day it was made: a number its
  queries do not ask, a fixed date, features or a row by id, a found place. A widget may ask which one: a
  later query names `<id>/chosen` (base, or spatial ref for another layer's area), the row of its breakdown
  its one `Choice` chose, a base as the row's group in its where (inside the layer's filter, chosen or not);
  asked over all until then, made again with no model on a click, the map left alone,
  and the choice is the conversation's, never kept. A `Choice` outside a widget is refused. An answer shows in one
  place: in a panel, the chat keeps its words; closed or replaced, its surface is back. The model asks for a
  panel (`send_ui`'s `place`) or the user moves an answer there; either way only while the page has room
  and the surface binds a result. A turn is told the panels and the ones the user closed, never where they are.
- Results never change. A panel placed with `refreshOn` asks its results again, as new results, moving
  nothing: `"filter"` whenever their layer's filter changes (`MapPort.onFilterChange`, whoever changed it),
  saying the filter they are under; `"view"` whenever the view comes to rest somewhere new
  (`MapPort.onViewChange`). It binds only results the change can change (queried inside the filter; with
  `spatial.view`), and asks one refresh at a time per panel, the latest pending. A zoom clicked in a panel
  that follows the view selects and leaves the view, or the panel would be asked again on its own click.
- A panel's tables and filter controls mark the rows the map has chosen (`MapSession.chosenRows`): features
  selected — by a row, a button, a tool's zoom or a click on the map; a query's highlight shows an answer
  and selects nothing — and the statistics row a layer's filter is set to, whoever set it. The Host binds
  the mark (`Table.selected`, `Filter.selected`); the model never writes it, and the chat's answers never
  move. A panel that sets a filter is not asked again on it, or its own click would leave one option.
- A `Filter` control's options are a breakdown's rows; what its clicks do — the filter to a row's ref, or
  cleared — is the Host's (`filter-control.ts`), and a model that writes it is refused.
- An accepted surface ends the turn (`endWhen`). Openings, idea choices, map cards and change cards
  are drawn by the Host from fixed Express with data put in, never spliced.
- Map actions are events, not catalog functions: a function's result never reaches
  `onAction`, so it would miss the transcript.
- One owner each: actions and icons `MAP_ACTIONS`, `ask` `ASK_ACTION`, a widget's choice `CHOOSE_ACTION`, `/results/<id>`
  `results.ts`.

Builder:

- Its write tools share the save-time checks, and keep each catalog a widget draws with
  (`catalogsDrawn`). An app is first written whole (`writeApp`): its parts at once, so the preview
  opens it, then the widgets it opens with as they are made; part tools refuse until the draft is
  written for the open map. Every turn's writes are one change with an Undo, which
  runs with no model; nothing stands between a write and the draft, and Save is the one confirmation.
- Widgets are made by the app's own agent in author mode (`draftWidget`), given the definition and
  the instructions only, on a session that moves nothing; it is offered no tool that changes the map.
  Its `send_ui` carries the widget's queries, asked through the run's own `queryFeatures`, so what that
  tool refuses or says (a layer to describe, a value the layer lacks) still reaches the model.
  Widgets name layers by id, so an app moved to another map, kept or rewritten, loses them, and says so.
- What the author's hand arranges in the preview — a drag, a resize, a close — is the app's layout,
  written with no model and no card; a Host placement, an answer's panel or a pixel's rounding is not.
- Choosing a map or opening an app makes no model request.
- A previous preview conversation is never carried to the model.

Sign-in: one credential in the tab's `sessionStorage`, never in a URL, log or commit
(`map/arcgis/portal-request.ts`). It reaches Portal JSON reads (our fetch, redirects refused,
never an SDK option) and, as an `X-Esri-Authorization` header, only services on a server whose
`rest/info` names this Portal as its owner; every other server stays anonymous. Those requests
are posted: hosted servers refuse the header's preflight when the URL carries `f=pbf`.

## Gotchas

- A2UI v1.0 (pinned in `tests/a2ui-renderer-contract.test.ts`): a binding is
  `{ "@path": p }` — a v0.9 `{ path }` silently stops binding; `${path}` works only inside
  `formatString`; in Express write `action=Event(...)`, Button's second positional argument is
  `variant`; the renderer draws unknown functions and dangling children blank.
- The ArcGIS Responses transport must not replay reasoning (no affinity, so encrypted items
  fail intermittently): no `include`, `stripReasoningFromReplay`. Tool results must carry what
  the next round needs.
- `createDeepAgent({ tools: [] })` is not tool-free; both conversations build turns through
  `createTurnAgent` (`packages/core/src/model/turn-agent.ts`), which narrows the filesystem.
- macOS paths are case-insensitive: a schema file and its React half need different names
  (`table.ts`, `TableView.tsx`), or the import resolves to the wrong one.
- pnpm only: two lockfiles load two signals copies and the renderer silently stops reacting.
- `@arcgis/core` in dev needs the defines in `packages/web/src/vite-preset.ts`.
- Theme answers only through `--a2ui-*` variables; look at answers on `/dev/gallery`.

## Tests

Few, for what must hold: an enforced rule, pure decision logic in the session, an upstream
contract. Not one per incident or per edge case; prefer extending an existing test. Browser
behaviour: one Playwright journey per rule, sign-in, model and services stubbed.

## Working

- Small vertical slices. Keep docs proportional; live results go in `README.md`, and once a
  problem is fixed its story leaves the docs.
- Never claim it runs or tests pass without running them; keep live results apart from
  automated ones.
- Talk to the author in Chinese; chrome and Host-drawn text are English.
- Commit or open a PR only when asked: target `develop`, end messages and PR bodies with
  `Generated with AI`, use the `merrickhan` GitHub account. After a merge, sync `develop`,
  delete the branch, start the next one.
- Never commit `e2e/zz-live-*` scratch scripts or credentials; never change sharing to pass
  a run.
