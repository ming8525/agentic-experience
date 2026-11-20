# AGENTS.md

## Core idea

```
an app   = a web map + what the app is for          (bound in the builder)
end-user → conversation with the app → map operations on the main map
                                     + answers drawn as generated UI (A2UI) in the chat
```

A user gets map work done by talking: ask about the data, find and locate features, filter
what the map shows. **A rule the model can skip is not a rule** — what must hold is enforced
in code; the prompt carries only preferences.

## Generality

We are validating a pattern, not finishing a case.

- The app interface and the map interface are abstract. An app knows a map only through
  its binding; the map package knows layers and fields, never a particular map.
- Fix problems for every map, not the one in front of you. A rule that only holds on one
  service, layer or scale is a bug.
- Nothing in `packages/map` or any text a model reads names a map's layer, field or value —
  examples included. `tests/no-map-names.test.ts` enforces it; add each new map's names.
- Prefer the service's own query language, gated by the capabilities the layer advertises,
  over computing in the session or letting the model work around a missing operation.
- When designing a map tool, check how Experience Builder's data-source agent
  (`ExperienceBuilder/client/jimu-ai`) solved it. Take mechanisms, not structure: its AI
  features are coupled to widgets.

## Three layers

| Layer | What it is | Lives in |
| --- | --- | --- |
| **Capability** | What a conversation can do to *a* map: describe, query, summarize, read values, filter, highlight, zoom | `packages/map` |
| **Binding** | Which web map (`portal` + `itemId`) and what the app is for | the app definition |
| **Derived knowledge** | The map's layers, fields, types, values | read at runtime, never stored |

- `MapAppDefinition { title?, map: { portal, itemId }, intent, guidance?, catalogs?, starters? }`, stored as
  `StoredApp { id, version: 1, savedAt, definition }` (`packages/definition`: the contract the
  builder writes and the runtime reads).
  Everything read back goes through `parseDefinition`, which refuses rather than guesses.
- Optional `guidance` records a lasting answer preference. A selected preview example travels only with
  the author's feedback turn (question, sentence, tool summaries, component and action names). That turn
  can propose but cannot write directly. Apply is scoped to the source map and draft; the updated preview opens with its ordinary composer. Neither the example nor its result rows are saved.
- An app stores only the item id, not the fields it uses. View state (extent, filters,
  highlight) belongs to the session.
- The builder (`packages/builder`) previews the app itself (`MapApp`) and writes the
  definition through a conversation whose tools share the save-time checks. It takes only
  the app's page from the runtime, so the preview is the app; **the runtime never imports
  the builder** (`tests/boundaries.test.ts`). Both conversations share `packages/chat`
  (the transcript and `ChatView`). It chooses an app's catalogs from its intent, each told by
  what it lets an answer do (`APP_CATALOG_USES`), and writes the starters with the intent; a value a starter names is one it read with the map's own `getFieldValues` (a session of its own over the open map, which only queries).
  The Host draws both openings. A new Builder shows an anonymous basemap beside a single
  invitation to choose a map. Selecting a web map opens it for browsing; its view supplies
  the metadata. Selecting or switching maps makes no model request. The only opening action then is
  **Explore app ideas**: one structured model response supplies up to two titles and descriptions
  grounded in the map's title, optional summary and layer schema, plus a question. The Host draws
  each direction as a single A2UI `ask` row; a clarification with no ideas stays text. A row is
  available only on its source map; selecting it is the author's answer to the one builder conversation, which drafts or asks one question that changes a part of the app, its choices drawn as the same rows (`ChoiceRow`, which only `ask`).
  Titles and descriptions stay in order in the dialogue, never in the app's saved starters. The author can instead type
  their own idea or request a draft directly. The opening leaves on the author's
  first message. Applying or keeping a draft opens the app chat beside the same map without
  reloading it. Undoing the first Apply closes the chat and clears its map effects, leaving
  the map browsable. An existing app opens with its preview and no discovery request.
  A changed app is a new conversation in the preview: the one before is folded above a divider,
  `inert` and never carried to the model, and what it left on the map goes (`MapPort.reset`:
  no filter, highlight or place mark, the web map's own view).
- An app is first written whole (`builder-proposal.ts`): `proposeApp` is checked like a save,
  kept as a handle (`p1`…) for the map that was open and drawn by the Host as a card; its
  Apply carries the handle and writes the draft with no model, disabled while a turn runs and
  on another map. Until the draft has an intent written for the open map (none yet, or one
  for the map before) the one-part tools refuse; after, a part changes directly.
  A map opened that the app was not written for is drawn by the Host as a card
  (`builder-map-change.ts`): Keep it for this map, or Rewrite. Code compares the layers and fields of
  the map it was written for (remembered while it was open, never stored) with this one's: each layer
  found here with its geometry and its fields by name, any case, and type keeps it at once, the card
  saying so; otherwise the card lists what is not here, and Keep is the author's call. Values the
  starters name are not checked. Save is refused until the app is written for the open map. A rewrite
  is a new builder conversation, the one before folded and not carried, asking for a proposal. Whatever
  moved the draft — a turn's writes, an Apply — is drawn after it as a change card
  (`builder-changes.ts`): each part, what it was, and an Undo (`c1`…) that writes the before
  back with no model, enabled only while the app is still as that change left it. The builder's own `send_ui` (the builder catalog, no data
  model, buttons that only `ask`) is for asking with choices; asking before proposing is
  the prompt's preference. Either surface ends the turn.
- One document, one sign-in: every page is in-page navigation; the credential is kept in
  the tab's `sessionStorage` (one key, validated on read) so a reload stays signed in, and
  refreshed before expiry and once on a refusal; never in a URL or log. Maps are bound on
  the signed-in portal; an app on another portal is refused (`portalMismatch`).
  WebMap JSON reads use that sign-in via a Portal-only SDK interceptor
  (`map/arcgis/portal-request.ts`): fetch sends the header with redirects refused, so even
  a same-origin redirect cannot carry it outside the REST root. Credentials never enter
  SDK options; errors are sanitized, and 498 reuses PKCE refresh for at most one retry.
  SDK-owned sign-in prompts are disabled. Layer services and non-JSON resources remain
  anonymous: private layer authorization is a later slice. A map load has a deadline, is cancelled on map
  changes/unmount, and cleans up failed views; failure offers Retry and cannot enable Save.

## The map package

- `packages/map/src/port.ts` is the map interface. **Only `packages/map/src/arcgis/` touches
  `@arcgis/core`** (`tests/boundaries.test.ts`). Everything that decides anything is in
  `session.ts`, tested against a fake port (`tests/support/fake-map.ts`).
- A map opens only if every feature layer supports query, statistics, orderBy and SQL
  expressions (`baseline.ts`); otherwise it stops, naming what is missing. Calculated
  columns (`outFields` expressions) are refused per call, never worked around.
- Port queries ignore the layer's filter; the session decides when a filter applies and
  says so in the reply. A filter is a condition — a where clause and optionally a place
  (`definitionExpression` plus the layer view's `FeatureFilter`); a query inside a filter
  that keeps a place cannot add a second place, and is refused.
- A definition expression the web map gives a layer is its author's, not a filter: it is the
  layer's scope (`LayerInfo.scope`), put into every query, count and filter by the port and
  named in the schema, so a conversation neither sees past it nor clears it.
- Tools: `queryFeatures` (with statistics, `spatial`, `top`, `groupByArea`, `ignoreFilter`,
  `base`; a feature query highlights and zooms unless `highlight: false` / `zoom: false`), `getFieldValues`,
  `setLayerFilter` / `clearLayerFilter`, `zoomTo` (both take `ref` or `result` too), and
  `findPlace` where the portal names a geocoder.

What the tools hold to, because a model is the reader:

- A refusal names what exists (the layers, the fields, the columns), so the model can repair.
- Values are checked before they are compared (`getFieldValues`); field names match
  case-insensitively.
- A group with no value is shown as `NO_VALUE` ("—", no words, so no language), the reply says
  what it means for the model to word, and its ref still stands for those features: a template
  has no condition to label it otherwise.
- What a model would do by hand, the session does (`top`, `groupByArea`): no paging,
  no retyping values.
- Place is named, never drawn: `spatial` takes a source and a relation said from the queried
  features' side; the port translates to the service's words. The view is kept as it was
  when named, so a stored condition does not move with the map.
- A place no layer holds is found by the portal's geocoder: one name per request, unstored
  (`forStorage: false`), never a batch — the paid operations. It becomes `p1`… in memory
  only, each with how far it spans; it is a point, so near it takes a distance and "in" it is
  refused. `zoomTo { place }` moves there and marks it; features found near a place are
  zoomed to with it.
- **A result is a handle.** `queryFeatures` stores rows as `r1`, `r2`…, puts them in this
  turn's data model at `/results/<id>`, and tells the model a count, columns and a sample.
  A feature row's id is `objectId`; a statistics row's is `ref` (`r1/3`), standing for the
  features it counted, so a click zooms to or filters by a group without retyping its values.
  A query's `base` (a result id or a ref) runs within those features instead of the layer's
  filter: "of these" narrows by handle, not by a retyped where clause.
- An operation returns what it did (text, and the focus it leaves); the session applies it.
  The focus — the last result, or the last row or result an action aimed at — is what
  "these" means, and each turn's state names it.
- View and paging rules come from the map, not constants (`zoom.ts`, `paging.ts`).
- `SchemaIndex.describe(question)` is the seam for schema retrieval. Today it is inline and
  refuses past its budget rather than truncating; ranking with embeddings waits for a map
  large enough to need it.

## One turn, one surface

```
the app opens → turn-0, drawn by the Host: the map's layers, the starters as `ask` buttons
user says something → agent: 0..N map tools, then a sentence, or send_ui with its sentence (`say`)
user clicks a map action (zoomTo, setLayerFilter, clearLayerFilter) → runs on the map, no model
user clicks `ask` → its text is the next message
```

- The opening (`packages/runtime/src/ui/opening.ts`) is fixed Express, compiled by the same
  `send_ui` compiler, with the layers and starters put in as its data model, so nothing an
  author wrote is spliced into Express. It has no text, so no turn carries it. A generated
  opening waits for a live run that shows the fixed one is not enough.
- Every answer has its own surface (`turn-<n>`) and runtime, kept in the transcript; its
  buttons carry everything they need.
- An accepted surface ends the turn (`endWhen`): its sentence came with it, so no model round
  trip follows for one. Measured live, map queries take well under a second and each model
  round two to seven; a drawn turn is the query round and the surface round.
- One message per answer: the model's `createSurface` with its components, and the results it
  binds (this turn's, or earlier ones the session holds) put in as its data model by the Host.
  The Host names the surface, not the model.
- A tool call is a `step` in the transcript, shown as it lands and folded to one line once the turn
  ends; while a turn runs, the chat names what it is doing — the model or a tool — and for how long
  (`reportActivity`, in both conversations).
- The conversation remembers sentences, not tool results; each turn carries the map's state
  (`MapSession.describeState`).
- Replying to a completed app answer attaches its question, answer and session-local targets.
  Handles come from the answer's surface or the operations behind a text answer, never from
  an unrelated subsequent focus. A referenced turn may use those handles and newly queried
  results. Replying in the preview is separate from attaching an example to Builder.
- Clicks come from the processor's action handler (`createAnswerSurface`), the path the
  headless tests drive too.
- Map actions are events, not catalog functions. A function action's result is discarded
  and never reaches `onAction`, so its outcome would miss the transcript; its generated
  signature still needs prose; the official samples use events for app actions. If a live
  run shows a click failing on its arguments, check each map event's context at submission
  against the same session tool's schema instead.

**Enforced:** the map changes only through tools and the three click actions; no HTML, JSX,
CSS or JS — A2UI only, compiled and checked against the catalog before any renderer sees it;
`Text` has no Markdown renderer, so nothing a model writes becomes HTML.
**Checked today, open to change** — `send_ui` checks, each kept by what it is about and listed
in `packages/runtime/src/agent/map-agent.ts`: the data model is the Host's and holds only
results — the model writes none, a surface binds results the session holds, by a part, row or
column they have (`result-bindings.ts`, over `results.ts`'s paths); a chart's data is rows,
bound (the chart part's own check), its fields their columns; a button names an action
something answers (`actions.ts`). These are where the app stands, not principles — revise
them from live runs.
**Preferences** (`packages/runtime/src/agent/map-prompt.ts`): draw when there is something to
look at or act on, a single number in words, values bound and the words about them the model's,
a summary counts rather than re-lists, reply in the user's language. Shapes that read well are
the catalog's examples (`answer-shapes.ts`): Express to start from, not templates, with
placeholder names; each compiles (`tests/map-turns.test.ts`).
**One owner each:** a button's actions, what each carries and its icon follow `MAP_ACTIONS`
through `actions.ts` and `map-icons.ts`, so an action without them does not compile; `ask` is
the chat's (`ASK_ACTION`), shared by both conversations; `/results/<id>` is `results.ts`'s.

## A2UI: the official packages, through `packages/a2ui`

Protocol v1.0 from `@a2ui/agent`, `@a2ui/web_core` and `@a2ui/react`, used only by
`packages/a2ui` (`tests/boundaries.test.ts`), which pins their versions:

- `catalog.ts` — `composeCatalog(id, parts)`: entries of the basic v1 catalog by name and
  entries of any other catalog as they are, merged into the one catalog a surface names
  (`derive`, which also drops the basic examples). Refuses a missing basic name and an entry
  that shadows a basic one. The agent and the renderer get the same catalog; headless code
  passes schemas, the page React implementations. A part carries what goes with its
  components — macros, checks, what a component reads from rows it binds, examples — and the
  composed catalog gathers them, so nothing that composes parts names a component.
- `parts.ts`, `icon-button.ts` / `IconButton.tsx` — our common catalog: parts any app may use
  (`LAYOUT`, `FORMAT`) and an icon button whose icons, and what each means, the app passes.
- `display.ts` / `DisplayComponents.tsx` — `DISPLAY`: Heading, Field, Stat, Badge, which v1.0's
  two Text variants lack, so a label stays apart from its value and an answer has a hierarchy
  (no Markdown headings: nothing a model writes becomes HTML).
- `macro.ts` — a macro is a catalog component the model writes and `send_ui` expands to
  primitives once compiled, so checks, renderer and transcript never see it (the Python SDK's
  idea; the TS one lacks it). `ListItem` (`list-item.ts`) is one item of a list; `Glyph`
  (`glyph.ts`) is a small icon from the app's set, expanded to the basic `Icon` with the Host's
  path — what a macro `writes` is drawn but not told to the model, so it neither names a font's
  icon nor draws a path. A pattern becomes a macro when live runs show it done badly again and
  again; the primitives stay for the rest.
- `chart.ts` / `VegaChart.tsx` — `CHART`: the official VegaChart's v1.0 API (unpublished, so
  drawn here with vega-embed, loaded on first draw). Its `spec` is a DynamicValue, so its data
  binds rows. A spec is a model's: the chart loads nothing (no URL, image or link) and runs
  expressions in Vega's interpreter. The part refuses data not bound from the data model and
  says which columns a chart reads.
- An app's catalog (`packages/runtime/src/ui/answer-catalog.ts`) is what every map app has —
  `LAYOUT`, `DISPLAY`, and the icon button and glyphs with Calcite icons (`map-icons.ts`, the
  set the map's own interface draws with) — plus the catalogs its
  definition names (`APP_CATALOGS`: `chart`, `format`), with an id that lists them
  (`map-app+chart+format`). The page passes React implementations by name. What an app did
  not name is not in its prompt and does not compile.
- `express.ts` — the send tool. The model writes A2UI Express (`root = Column([...])`) as one
  string argument; `@a2ui/agent` compiles it and refuses with errors addressed to a model,
  returned as the tool result; then the macros expand and the checks it is given run, each
  refusal with what to do (`SurfaceRefusal`). The Express contract and the catalog's signatures go in the
  system prompt, once.
- `tree.ts` — generic walks of a surface (components, bindings, data writes, events,
  template scopes, child properties from the catalog's `componentRefMap`). No rule in it.
- `surface.ts`, `SurfaceView.tsx` — one answer's processor and surface, headless or drawn
  light (`a2ui-light`); dates and plurals in the page's language (`inLocale`).
- Answers are themed only through the official `--a2ui-*` variables
  (`packages/web/src/styles.css`), never by what the model writes. The chat draws one
  frame per answer; a Card is flat inside it. A tall answer is folded to the frame's height
  with "Show all" (`ChatView`); a proposal folds only its body, keeping its action in the footer
  beside "Show details". Answers are never scrolled inside the chat; an answer has no height of
  its own. A chart takes its text and rule colours from the same variables. `/dev/gallery`
  (dev only, not built) draws real answers recorded from live runs
  (`apps/app/src/dev/answers.json`; a page that sets `globalThis.__a2uiRecord` collects
  what each surface ingests) — work on looks there, then confirm live.

Limits, pinned in `tests/a2ui-renderer-contract.test.ts`:

- A binding is `{ "@path": p }`; a v0.9 `{ path }` is a literal object and silently stops
  binding. Paths are JSON Pointer only and cannot filter; inside a template they resolve
  against the current item.
- `formatString` interpolates `${path}` and nested calls; any other string is drawn as written,
  `${path}` included, so `send_ui` refuses a `${` outside a formatString, whatever the catalog.
- A Button action is `{ event: { name, context } }` or a `functionCall`. In Express, Button's
  second positional argument is `variant`: write `action=Event(...)`.
- The renderer still draws an unknown function or a dangling child blank; the compiler
  refuses both. Every surface goes through `createSendUi` first.

## Dependencies and transport

- `deepagents/browser` is the harness for both conversations. `createDeepAgent({ tools: [] })`
  is not tool-free: narrow the filesystem middleware explicitly. Subagents are unused until a
  live run justifies their round trips.
- `@arcgis/core` is pinned to the latest stable; its dev check needs the define in
  `packages/web/src/vite-preset.ts`.
- pnpm only. Two package managers writing one tree load two signals copies and the renderer
  silently stops reacting (`tests/lockfile.test.ts`).
- **The ArcGIS Responses transport replays no reasoning**: the service load-balances without
  affinity, so a replayed encrypted reasoning item fails intermittently. Reasoning is neither
  requested nor replayed (`stripReasoningFromReplay`); `include` is forbidden by
  `assertConformingRequest`. Tool results must carry what the next round needs.

## Tests

Few, and only for what must hold. Write a unit test for an enforced rule (a refusal, a
validation, a boundary), for pure decision logic in the session, or for an upstream contract
we depend on. Not one per incident, not per edge case of a case already covered, not for how
something looks. Behaviour in the browser is checked with Playwright (`e2e/`, `pnpm e2e`:
sign-in, model and services stubbed; a journey per rule, not per case). Prefer extending an
existing test to adding one.

## Safety and honesty

- Model output and imported data are untrusted; validate before accepting. A tool's reply,
  not a generated message, is evidence the map changed.
- No long-lived credentials in frontend code, env, app definitions or commits.
- Do not claim it runs or tests pass without the verification. Keep live results separate
  from automated ones.

## Scope of work

Small vertical slices, not a platform. Keep docs proportional to code; live results go in
`README.md`. Not done, deliberately: a generated end-user app opening, streaming, writes and edits (no
confirmation card yet), A2UI outside the chat, code splitting the bundle.
