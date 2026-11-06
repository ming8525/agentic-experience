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

## Current status

Steps 1–2 of the map direction are done; the builder is not back yet.

- **The main map** loads a web map by item id (`@arcgis/core` 5.2.0). No sign-in is needed
  to see a public map.
- **The chat** beside it talks to a model with five map tools — `queryFeatures`,
  `getFieldValues`, `setLayerFilter`, `clearLayerFilter`, `zoomTo` — and every answer that
  draws gets its own A2UI surface in the transcript.
- **Buttons in an answer** zoom to a feature or set/clear a filter directly on the map, with
  no model call, or send a follow-up question (`ask`).
- **An app is bound by the address** for now: `?webmap=<item id>&intent=<what it is for>`.
  Step 3 brings back a builder that binds the map and writes the intent.

The previous capability/provider/scope design, its food and places samples, and the
scope-designing builder were removed; they are on a remote backup branch.

```
packages/core       the scoped A2UI catalog and its checks, the model transport. No DOM.
packages/web        sign-in, the preview's connection bridge (for the builder), page chrome
packages/map        what a conversation can do to a map. Only src/arcgis/ touches the SDK.
packages/runtime    the app: map + chat, the turn runner, the map agent and its prompt
apps/app            the deployable
tests               node:test, no browser; a fake map port and a scripted model
```

## Run

Node `^20.19.0 || >=22.12.0`, pnpm only.

```sh
pnpm install
pnpm dev          # http://127.0.0.1:5175/?webmap=6ff29945e7264bb8a07bf2f6668a0588
pnpm test
pnpm typecheck
pnpm build
pnpm preview      # http://127.0.0.1:4175
```

The sample web map is **ChicagoCr** on `devext.arcgis.com`: one point layer of 134 crimes
(2010–2015), 21 fields with truncated, un-aliased names (`Primary_Ty`, `Location_D`) and a
string `Arrest` field (`'TRUE'`/`'FALSE'`). `&portal=` selects another Portal;
`&intent=` says what the app is for.

Servers bind to `127.0.0.1` and fail on an occupied port. No `.env` is required.
`@vaadin/vaadin-usage-statistics` (a usage-telemetry postinstall under `@arcgis/core`) is
denied in `pnpm-workspace.yaml`.

## Model connection

Sign in from the chat panel. The default is **GPT-6 Astra** on `devext.arcgis.com`;
profiles are in [`packages/web/src/model/connection-config.ts`](packages/web/src/model/connection-config.ts).

The Portal must have the exact callback registered — `http://127.0.0.1:5175/oauth-callback.html`
(dev) and `:4175` (preview) — and support PKCE S256 with browser token exchange and CORS.
The access token lives only in page memory: never in storage, logs, source or env files,
and it is not refreshed. Reloading the page signs you out — including a Vite full reload, which
is why non-component exports are kept out of `AppPage.tsx`.

Requests are `POST {baseURL}/responses` with `store:false`, no streaming, no `include`, and
reasoning items stripped from replayed history; [`AGENTS.md`](AGENTS.md) explains why the
transport replays no reasoning.

## Verification

**Automated:** 167/167 tests pass (`pnpm test`), `pnpm typecheck` is clean, `pnpm build`
succeeds. The map session is tested against a fake port; turns against a scripted model and
a headless A2UI surface. Three rules were checked by mutation — folding the layer filter into
queries, refusing bindings to another turn's result, ingesting data before components — and
each mutation fails a test.

**Live** (2026-11-06, GPT-6 Astra, ChicagoCr, driven through the real UI with Playwright
after a human sign-in; one run each, so observations rather than rates):

| Request | What the model did | Result | Model requests / time |
| --- | --- | --- | --- |
| 哪种犯罪最多？按年份呢？ | two grouped statistics queries | ranking and per-year breakdown drawn in the chat; numbers match the data (ROBBERY 59, BATTERY 53, ASSAULT 22) | 4 / 27 s |
| 2015 年的抢劫案在哪？ | `getFieldValues` for the exact value, then a feature query | 3 features highlighted and zoomed to; a list with a locate button per row | 4–5 / 26–27 s |
| click a row's locate button | — | zoomed to and highlighted that one feature; no model call | 0 |
| 只显示没有逮捕的 | `getFieldValues`, `setLayerFilter` | filter applied, a clear-filter button drawn; clicking it cleared the filter with no model call | 4 / 33 s |
| 在所有案件里，只显示没有逮捕的 | `getFieldValues`, `setLayerFilter` | `Arrest = 'FALSE'`, 105 of 134 drawn | 4 / 24 s |

Every surface was accepted on its first submission. Two things worth knowing:

- **Context carried into an ambiguous request.** Right after the 2015-robberies answer,
  "只显示没有逮捕的" was filtered as `Year = 2015 AND Primary_Ty = 'ROBBERY' AND Arrest = 'FALSE'`
  (3 features), not all unarrested crimes. Defensible, but not what was meant; saying "在所有案件里"
  gave the expected 105. Not addressed.
- **A button click did nothing** until clicks were taken from the runtime's `onAction` rather
  than from `UIAgentSurface`'s prop. Fixed; the cause in the prop path is not understood.

## Dependencies

`deepagents/browser` is the agent harness; its browser entry needs the `process.platform`
define and the bare-`path` alias in [`vite-preset.ts`](packages/web/src/vite-preset.ts), and
`@arcgis/core` then needs `process.env.ESRI_INTERNAL` defined (otherwise a blank page in dev).

The main chunk is ~2.95 MB (~838 kB gzipped); the ArcGIS SDK loads in its own lazy chunks.
Code splitting the agent harness is the obvious later fix.

`tests/lockfile.test.ts` fails on a second lockfile, or when `@preact/signals-core`,
`@langchain/core` or `deepagents` resolves more than one way — two instances of any of them
cannot see each other's state.
