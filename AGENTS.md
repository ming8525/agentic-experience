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

- `MapAppDefinition { title?, map: { portal, itemId }, intent }`, stored as
  `StoredApp { id, version: 1, savedAt, definition }` (`packages/definition`: the contract the builder writes and the runtime reads).
  Everything read back goes through `parseDefinition`, which refuses rather than guesses.
- An app stores only the item id, not the fields it uses. View state (extent, filters,
  highlight) belongs to the session.
- The builder (`packages/builder`) previews the app itself (`MapApp`) and writes the
  definition through a conversation whose tools share the save-time checks. It takes only
  the app's page from the runtime, so the preview is the app; **the runtime never imports
  the builder** (`tests/boundaries.test.ts`). Both conversations share `packages/chat`
  (the transcript and `ChatView`).
- One document, one sign-in: every page is in-page navigation; the credential is kept in
  the tab's `sessionStorage` (one key, validated on read) so a reload stays signed in, and
  refreshed before expiry and once on a refusal; never in a URL or log. Maps are bound on
  the signed-in portal; an app on another portal is refused (`portalMismatch`).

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
- Tools: `queryFeatures` (with statistics, `spatial`, `top`, `groupByArea`, `ignoreFilter`,
  `base`; a feature query highlights and zooms unless `highlight: false` / `zoom: false`), `getFieldValues`,
  `setLayerFilter` / `clearLayerFilter`, `zoomTo` (both take `ref` or `result` too), and
  `findPlace` where the portal names a geocoder.

What the tools hold to, because a model is the reader:

- A refusal names what exists (the layers, the fields, the columns), so the model can repair.
- Values are checked before they are compared (`getFieldValues`); field names match
  case-insensitively.
- What a model would do by hand, the session does (`top`, `groupByArea`): no paging,
  no retyping values.
- Place is named, never drawn: `spatial` takes a source and a relation said from the queried
  features' side; the port translates to the service's words. The view is kept as it was
  when named, so a stored condition does not move with the map.
- A place no layer holds is found by the portal's geocoder: one name per request, unstored
  (`forStorage: false`), never a batch — the paid operations. It becomes `p1`… in memory
  only, each with how far it spans; it is a point, so near it takes a distance and "in" it is
  refused. `zoomTo { place }`
  moves there and marks it; features found near a place are zoomed to with it.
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
user says something → agent: 0..N map tools, then optionally send_ui_to_client → a sentence
user clicks a map action (zoomTo, setLayerFilter, clearLayerFilter) → runs on the map, no model
user clicks `ask` → its text is the next message
```

- Every answer has its own surface (`turn-<n>`) and runtime, kept in the transcript; its
  buttons carry everything they need.
- Data first: surface, this turn's results, then components, in one ingestion.
- The conversation remembers sentences, not tool results; each turn carries the map's state
  (`MapSession.describeState`).
- Clicks come from the runtime's `onAction`; `UIAgentSurface`'s prop never fired (cause unknown).

**Enforced:** the map changes only through tools and the three click actions; no HTML, JSX,
CSS or JS — A2UI only, strictly validated; the model never writes the data model; a surface
binds only this turn's results; a button names only an action something answers.
**Preferences** (`packages/runtime/src/agent/map-prompt.ts`): draw when there is something to
look at or act on, a single number in words, bind rather than transcribe, reply in the
user's language.

## A2UI: use the packages, know their limits

Use `@agentic-ui-experience/ui-*` through public APIs and published versions:
`buildUIInstructions`, `createScopedCatalog`, `createUISendNormalizer`, `useUIAgent` /
`UIAgentSurface` / `createUIRuntime`. Where upstream falls short, copy the code here and
extend it (`IconButton`, added via `customComponents`). Surfaces are drawn light.

Limits, pinned in `tests/a2ui-renderer-contract.test.ts`:

- Binding paths are JSON Pointer only; they cannot filter. Inside a template, paths resolve
  against the current item.
- `formatString` interpolates `${path}` and nested calls.
- A v0.9.1 Button action is `{ event: { name, context } }`.
- Upstream accepts things that render blank — an unknown function name, a component id that
  resolves to nothing. Validate through the descriptor path and
  `assertReferencedComponentsExist`; prefer refusing to trusting.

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
`README.md`. Not done, deliberately: an opening turn, streaming, writes and edits (no
confirmation card yet), A2UI outside the chat, code splitting the bundle.
