# AGENTS.md

## Core idea

```
an app   = a web map + what the app is for          (bound in the builder)
end-user → conversation with the app → map operations on the main map
                                     + answers drawn as generated UI (A2UI) in the chat
```

The goal is that a user can get map work done by talking: ask about the data, find and
locate features, filter what the map shows. Everything below serves that, and the line
between what is enforced and what is merely preferred is drawn the same way it always was:
**a rule the model can skip is not a rule.**

The earlier capability/provider/scope design (a scope choosing from a capability registry,
food and places sample providers, a scope-designing builder) was removed on 2026-11-06; it is
on a remote backup branch. Whether a map fits a capability/provider abstraction is an open
question to revisit once the map path works, not a premise.

## Three layers: capability, binding, derived knowledge

| Layer | What it is | Decided by | Lives in |
| --- | --- | --- | --- |
| **Capability** | What a conversation can do to *a* map: describe its layers, query and summarize, read a field's values, filter, highlight, zoom. Knows layers and fields, never ChicagoCr. | code | `packages/map` |
| **Binding** | Which web map this app uses (`portal` + `itemId`), and what the app is for. | the builder | the app definition |
| **Derived knowledge** | The map's layers, fields, types, values. | read from the map at runtime | nowhere — never stored |

An app stores **only the item id**. It does not record the layers or fields it depends on;
if the map changes underneath it, the model sees the new schema. Recording dependencies and
refusing to open on a mismatch was considered and deferred until a map changing under an app
is an observed problem.

View state — extent, filters, highlight — belongs to the session, not to the app. The app
brings only the web map's own initial view.

### The app definition, and the builder

```ts
StoredApp     { id, version: 1, savedAt, definition }
MapAppDefinition { title?, map: { portal, itemId }, intent }
```

`packages/runtime/src/app-definition.ts`. Everything read back — from storage or from the
address — goes through `parseDefinition`, which refuses rather than guesses: an item id is
32 hex characters, a portal is https, an intent is non-empty and at most 2000 characters,
because it goes into a system prompt. `version` lets a later format recognise an earlier
record. The store (`app-store.ts`) is `localStorage`, one key per app, so one damaged record
is reported on its own; sharing an app needs a store others can read (a portal item holding
the same JSON), which is a different store, not a different format.

The builder (`packages/builder`) previews **the app itself** — `MapApp`, the component an
app's own page renders, with its chat behind "Try the app" — so what the author talks to is
what a user will. The definition is written by a conversation (the same `ChatView` the app
uses) whose tools are `setTitle` and `setIntent`. The tools hold the rules: their limits are
`checkIntent`/`checkTitle`, the ones a saved definition is parsed with, so nothing written
can fail at save; with no map open both refuse. The prompt says not to list fields: the
app's model sees the schema every turn, and an intent that repeated it would be the one
place an app recorded what it depends on. What the builder reads from the map is used and
dropped. **The runtime never imports the builder** (`tests/boundaries.test.ts`), so an app
can be deployed without it.

Maps are bound on **the signed-in portal**; there is no portal field. The map picker lists
the user's web maps through portal REST (`packages/web/src/portal/web-maps.ts`), with the
token in the `X-Esri-Authorization` header and never in a URL — which is also why it shows
no thumbnails. The main map still loads without the sign-in, so a non-public map is listed
with a warning that it may not open. An app whose `map.portal` is not the signed-in portal is
refused with both named (`portalMismatch`), rather than loaded under the wrong account.

**One document, one sign-in.** The builder, the apps list and every app are one page with
in-page navigation (`packages/web/src/navigation.ts`); the token lives in page memory, and a
full navigation would drop it. Signing in is its own screen (`/login?next=…`) in front of
every page; `next` accepts only a path on this page.

## The map package

`packages/map/src/port.ts` is the map as a conversation needs it. **Only
`packages/map/src/arcgis/` touches `@arcgis/core`**, and `tests/boundaries.test.ts` fails
if anything else does. Everything that decides anything — `session.ts` — is written against
the port and tested against a fake (`tests/support/fake-map.ts`) with no browser, network
or SDK. The fake does not evaluate SQL; it records what the session asked for.

The port's queries ignore the layer's filter (they go to the service through `rest/query`,
not `FeatureLayer.queryFeatures`, which folds in `definitionExpression`). The session decides
when a filter applies — for `queryFeatures`, unless `ignoreFilter` — and **says so in the
reply**, so "how many are there" can be answered either way and the model knows which it
got. `ignoreFilter` exists because without it the model cleared a filter the user had set
in order to answer a question about features it hid.

### Tools

| Tool | Effect | Notes |
| --- | --- | --- |
| `queryFeatures` | read; a feature query also highlights and zooms to the features it kept | statistics with `groupBy`; `spatial`; `top`; `groupByArea`; `ignoreFilter`; `showOnMap: false` to leave the map alone |
| `getFieldValues` | read | distinct values with counts, across the whole layer, ignoring filters |
| `setLayerFilter` / `clearLayerFilter` | changes what the map draws | checks the clause with a count first; zooms to the result |
| `zoomTo` | highlight + move the view | |

What the tools hold to, each because a model is the reader:

- **A refusal names what exists.** An unknown layer lists the layers; an unknown field lists
  the fields. Field names are matched case-insensitively, because `primary_ty` meant
  `Primary_Ty`.
- **Values are checked before they are guessed.** The prompt tells the model to call
  `getFieldValues` before comparing a string field to a value it has not seen. In the live
  runs it did, every time — `'ROBBERY'`, `'FALSE'` (a string, not a boolean).
- **Showing what was found is part of finding it** (Experience Builder's choice): a feature
  query highlights and zooms unless asked not to, so there is no separate step to forget.
- **Dates leave as dates** (`2015-06-06`), not epoch milliseconds.
- **Place is named, never drawn.** `spatial` takes a source — a layer's features chosen by
  `where`, an earlier feature result by id, or the view — and a relation said from the
  queried features' side (`inside` a state, `touches` it). The service says relations from
  the other side (a state *contains* a city), and the port translates; a model given the
  service's words gets them backwards. The source is counted first, so an empty or oversized
  one is refused with what to do instead, and the port combines the source's shapes itself.
- **What a model would do by hand, the session does.** "The largest city in each state" is
  `top`: the session finds the groups and runs one query per group, writing the where
  clause with quoted values. Before it, the model paged statistics ten rows at a time and
  retyped 51 values. `groupByArea` is the same for "per state" when no field holds the
  state: one query per area feature, at most `MAX_GROUPS`.
- **Fields are matched by name, not by shape.** `ss6.gdb.States.area` and `st_area(shape)`
  are field names; an identifier pattern refused the first.
- **A short page that says there were more is asked again.** A MapServer asked for 200
  rows within a buffer answered 96 of 455, flagged `exceededTransferLimit`. A page shorter
  than asked that carries the flag is the service cutting its answer, on any query: it is
  fetched again without the count and cut in the port (`paging.ts`). A service that answers
  properly is asked once.
- **The view's scale comes from the map, not a constant.** Several features are fitted; a
  single point keeps the user's scale and only pans; either is kept one level inside the
  layer's visible scale range, so the view never arrives where the layer is not drawn
  (`zoom.ts`). A fixed 1:36,000 tuned on ChicagoCr was the previous rule.
- **Every row's id is `objectId`**, whatever the layer calls its id field, and the id is
  asked of the service once: a MapServer given `objectid,objectid` returned neither, and
  every locate button in the list zoomed to nothing. A list template binding a column the
  rows lack is refused at submission, with the columns that exist.
- **A statistic over everything carries no record count or order.** A hosted service refuses
  an ungrouped `outStatistics` query with `resultRecordCount` ("Unable to perform query"), and
  the session sent one on every query; found live on "how many in total".

### A result is a handle, not data

Borrowed from Experience Builder's data-source agent, where a query becomes an output data
source with a descriptive name and renderers are handed only its id. Here, `queryFeatures`
stores a result (`r1`, `r2`, … with the description the model gave it), keeps at most
`MAX_RESULT_ROWS` rows, and puts them in **this turn's** surface data model at
`/results/<id>`. The model is told the count, the columns and the first `SAMPLE_ROWS` rows —
enough to decide what to draw — and binds the rest. It never retypes values.

### The schema a turn sees

`SchemaIndex.describe(question)` (`packages/map/src/schema-index.ts`) is the seam. Today it
is the inline index: every layer and field, refusing past `INLINE_SCHEMA_LIMIT` rather than
truncating, because a schema cut at an arbitrary field is a model confidently saying a field
does not exist. Experience Builder ranks layers and fields per question with generated
descriptions and embeddings; that is the intended replacement, and it waits for a web map
large enough to show the difference — ChicagoCr has one layer and 21 fields.

## One turn, one surface

```
user says something ─→ agent loop: 0..N map tools, then (optionally) send_ui_to_client ─→ a sentence
user clicks a map action (zoomTo, setLayerFilter, clearLayerFilter) ─→ runs on the map; no model
user clicks `ask` ─→ its text is the user's next message
```

- **Every answer has its own surface** (`turn-<n>`) with its own data model, kept in the
  transcript. A chat scrolls back; an answer from three turns ago must still show what it
  showed, and its buttons still work — a map action carries everything it needs in its
  context. This replaces the single surface replaced each turn, which suited "an app is one
  screen" and does not suit a chat. Each answer gets its own `createUIRuntime`, because
  `UIAgentSurface` renders every surface a runtime holds.
- **A surface binds only what this turn produced.** A path into an earlier turn's
  `/results/<id>` would render blank; the send tool refuses it and says which paths exist.
- **A button may only name an action something answers** — a map action or `ask`. Anything
  else is refused at submission, because otherwise it is a click that silently does nothing.
- **A turn may end in words.** A count, or a confirmation that the map changed, needs no
  surface. A turn that set a filter should draw a button that clears it (a prompt
  preference, not enforced).
- **Data first.** The surface, this turn's results, then the components that bind them, in
  one ingestion (`packages/runtime/src/agent/chat-runner.ts`), so a surface is never briefly
  an empty shape. Pinned in `tests/map-turns.test.ts`.
- **The conversation remembers sentences, not tool results.** Each turn carries the map's
  state instead — view, filters with their counts, the highlight, and the earlier results
  by id and description (`MapSession.describeState`).
- **Clicks are taken from the runtime's `onAction`,** not from `UIAgentSurface`'s prop. In the
  browser the prop never fired; the runtime option is the path the headless tests drive.
  Why the prop did not fire is not yet understood.

Not done, deliberately: an opening turn (the empty chat says what to ask), streaming or
progressive rendering (an answer is drawn when the agent is done), writes and edits (no
confirmation card exists yet), and A2UI anywhere but the chat.

## Rules for generated UI

**Enforced.**

1. **The map is changed only through the tools and the three click actions,** each of which
   validates its arguments against the real layer. A generated surface is not code; it can
   only name an action and a context.
2. **No executable code generation, ever.** The agent emits A2UI messages, never HTML, JSX,
   CSS or JS. Enforced by strict catalog validation in the send tool.
3. **The model does not write the data model.** Results are put there by the session; a
   surface that sends `updateDataModel` is refused.
4. **A surface binds only this turn's results, and buttons name only answered actions.**

**Preferences, carried by the prompt** (`packages/runtime/src/agent/map-prompt.ts`): draw a
surface when there is something to look at or act on; answer a single number in words; bind
rather than transcribe; use `formatString` to compose text from values; keep the closing
sentence short; reply in the user's language.

## Use the packages' own primitives

`@agentic-ui-experience/ui-*` already ships most of this path. Prefer these over
hand-rolled equivalents, and report defects at the package layer rather than bypassing them:

- `buildUIInstructions({ basicComponentNames })` — scoped-catalog prompt generation, with
  validation of the subset. Also `pickBasicCatalogSchemaComponents`, `pickBasicCatalogFunctions`,
  `describeCatalogForPrompt`.
- `normalizeUIResponse(messages, { mode: "strict", validateComponent })` + `Catalog` +
  `createCatalogComponentValidator` — subset enforcement.
- `splitUIEnvelope` — extracting `<a2ui-json>` from model text.
- `useUIAgent` / `UIAgentSurface` / `createUIRuntime` — rendering.

Known limits worth designing around, measured against the installed versions and pinned
in `tests/a2ui-renderer-contract.test.ts`:

- Binding paths are JSON Pointer only and **cannot filter or query**. To show a selected
  item, store its index or value in the data model and bind by that path.
- `formatString` **does interpolate**, despite a Zod signature that reads like a plain
  coercion: `{ value: "about ${etaMinutes} min" }`. It takes JSON Pointer paths (relative
  or absolute) and nested calls —
  `"${name} · ${formatCurrency(value:${cents}, currency:'CNY')}"` resolves. Read the
  catalog's `description` fields, not just the inferred types.
- A v0.9.1 Button action is `{ event: { name, context } }`. The bare `{ name, context }`
  form in `@a2ui-sdk/types` 0.4.0 is rejected by the renderer; that package's types lag
  the schema the runtime actually validates against.
- Inside a template, binding paths and action-context paths resolve against the current
  array item, so one component definition yields per-item identity for free.
- **The renderer's own catalog does not validate function names.**
  `FunctionCallSchema.call` is a plain `z.string()`, so an invented function passes
  catalog validation and then resolves to `undefined` at render — a blank label with no
  error. Fixed in 0.0.1-beta.9 on the descriptor path only: a `CatalogPromptDescriptor`
  carries `baseFunctionNames`/`customFunctions`, and `createUISendNormalizer` rejects
  unknown and out-of-scope names against it. Validate tool calls through that path, not
  through `normalizeUIResponse` with a renderer catalog alone.
- **A component id that resolves to nothing is not validated either**, and fails the same
  silent way. A `Button`'s `child`, a `Column`'s `children`, a template's `componentId`:
  each names another component in the same array, and an id that matches nothing renders a
  component with nothing inside it — a button with no label, no error anywhere.
  `assertReferencedComponentsExist` (`packages/core/src/a2ui/regions.ts`) refuses it, over the
  property names `createScopedCatalog` reads off the tool schema rather than a list kept
  here: the full catalog has five such properties (`child`, `children`, `content`, `tabs`,
  `trigger`) where a hand-written list would plausibly have had two.
  This is also the one place a beta.11 refusal still needs a line of ours, and the reason
  is worth keeping. A live turn produced `Button { label: "查看菜单" }`. The refusal was
  correct and actionable except for one detail: it flattens the type, so the property it
  asks for reads `"child" (required): string`, dropping the schema's own sentence saying it
  is *the ID of the child component*. The obvious repair from that message is
  `child: "查看菜单"` — refused by nothing, rendered as an empty button. A refusal that
  steers the model into an unvalidated mistake is worse than no refusal, so the dropped
  sentence is added back by `referenceAdvice` in `packages/runtime/src/agent/map-agent.ts`, and only
  for a refusal that names such a property.
- The published catalog JSON declares all 25 functions as of 0.0.1-beta.9, so
  `buildUIInstructions` and the generated send-tool schema can both name `divide` and the
  arithmetic and comparison functions. Nothing needs describing to the model by hand.
- **Since 0.0.1-beta.11 the normalizer's refusals are addressed to the model.** An unknown
  or out-of-scope component is answered with the available components and "Replace this
  component with an available component"; a wrong or missing function argument lists the
  accepted properties with their types. Up to beta.10 the first said "Register it in the
  catalog descriptor" — advice only whoever builds the catalog can act on — so the repair
  loop had to add a line of its own. It no longer does, and
  `tests/map-agent.test.ts` asserts the upstream wording, so a regression there shows
  up as a refusal the model cannot act on rather than as a surface that never converges.

## Dependency boundaries

- `deepagents/browser` is the agent harness for both conversations, the app's and the
  builder's. Two tools would fit a hand-written loop, but the transport's handling is tested
  once, there, and the builder is meant to grow. The bundle cost is recorded in the README; code splitting is the intended fix.
- `createDeepAgent({ tools: [] })` is not a tool-free agent. Narrow the filesystem
  middleware explicitly and tell the model not to reach for what is left. The floor —
  `read_file` plus `task` over a `StateBackend` — turns out to be exactly what skills need:
  `createDeepAgent({ skills: ["/skills/"] })` with the files seeded through
  `invoke({ messages, files })` injects name and description only. Subagents are supported
  the same way (per-subagent `skills`, `responseFormat`, `mode: "isolated" | "fork"`) and
  are deliberately still unused: every one is extra round trips on a transport that replays
  no reasoning, so each has to be justified by something a live run shows going wrong.
- Consume `ui-core`, `ui-runtime`, `ui-react` through public package APIs and published
  versions. No source-path aliases, deep internal imports, or cross-repo source references.
- Do not adopt the sibling `agentic-ui-experience` repo's `apps/*`, scenario registry, chat
  lifecycle, or auth flow as an implicit foundation.
- Where the upstream UI library does not do what the goal needs, copy the useful code into
  this repository and extend it here, rather than working around it. The first case is
  `IconButton` (`packages/runtime/src/ui/`): the basic `Icon` needs a font that is not
  loaded. It goes in through `createScopedCatalog({ customComponents })` — one schema
  describes it to the model, validates it and renders it, and it may not shadow a basic
  component. Surfaces are drawn light, because the app around them is; following the
  system drew pale text on a white chat.
- Experience Builder (`ExperienceBuilder/client/jimu-ai`) is a reference, not a
  foundation: its AI features are coupled to widgets, which are composite UI. Take the
  mechanisms (result handles, typed map actions, schema retrieval), not the structure.
- `@arcgis/core` is pinned to the latest stable (5.2.0). Its dev-mode check of
  `process.env.ESRI_INTERNAL` needs the define in `packages/web/src/vite-preset.ts`.
- Keep model transport separate from task reasoning and business execution.

### The ArcGIS Responses transport replays no reasoning

A turn makes at least two model calls, and against the live endpoint the second one failed
intermittently with `invalid_encrypted_content` for a `rs_…` item. Response headers show
`aimodelsdev.arcgis.com` load-balancing across at least two backends with no session
affinity (`server: Microsoft-IIS/10.0` on successes; `server: istio-envoy` with
`x-ms-region: South Central US` on failures). A ZDR encrypted-reasoning blob is bound to the
instance that minted it, so replaying it is a coin flip. Service-side defect, raised
separately.

**The deliberate trade:** the adapter neither requests `reasoning.encrypted_content` nor
replays reasoning items, and the model loses its chain of thought between tool rounds. The
tool result text carries what the next round needs, and it buys a tool loop that works.

Two things are easy to get wrong here and are pinned by tests:

- Dropping `include` is not sufficient. `@langchain/openai`'s converter replays an assistant
  message's whole `response_metadata.output` array verbatim and never reaches its
  reasoning-aware branch, so a reasoning item still goes out — without ciphertext but with a
  server-assigned `id` under `store: false`, which is a different failure rather than a fix.
  `stripReasoningFromReplay` filters that array where the next request's history is shaped,
  not in the hardened fetch, which must keep reporting faithfully what the service said.
  Assert on what reaches `fetch` across two turns, never on the message object alone.
- `include` is now **forbidden** by `assertConformingRequest`, not pinned, so an SDK change
  that starts sending it again fails closed. A reasoning item with no `encrypted_content` is
  normal output and must be accepted.

## Safety and honesty

- Treat model output and imported data as untrusted. Validate before accepting.
- The map tools own data access and side effects. A generated message saying the map
  changed is not evidence that it did; the tool's own reply is.
- Presentation changes must never silently alter permissions or business rules.
- No long-lived privileged credentials in frontend code, bundled env vars, app
  definitions, or committed files. The sign-in token lives in page memory only.
- Do not claim the app runs or that tests pass before the implementation and the
  verification both exist. Keep user-reported live results separate from automated results.

## Scope of work

Prefer small, task-driven vertical slices over a generic workflow engine or app platform.
Different maps should exercise shared mechanisms, not map-specific branches: nothing in
`packages/map` or the prompt may name a particular layer or field. That includes examples:
a tool description saying `state_name = 'Colorado'` passes a test on the map it came from
and proves nothing about the next one. `tests/no-map-names.test.ts` holds every fixed text a
model reads to that, against the names of each map tried; add a map's names when it is. Keep documentation proportional to code — prefer a runnable demo over a dossier.
