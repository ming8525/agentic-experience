# HANDOFF — 2026-12-01

`develop` holds everything through PR #106. Rules and conventions are in `AGENTS.md`,
structure in `ARCHITECTURE.md`, live results in `README.md`. This file keeps the plan and the decisions
not written elsewhere.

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
  Widget parameters (a widget-local Choice, built and reverted 11-27): a choice local to one widget looked
  like a Filter yet reached only its panel. Revived 12-04 as a surface's inputs, for surfaces used by hand
  without the chat, as a form is: a staged condition the user sets, then Run, the panel saying what was
  chosen, so it no longer passes for the map's filter. Inputs stay local to their panel; named views
  shared by several, as Experience Builder's data source views, only if a case appears.
- The builder's loop stays on LangChain's `createAgent` with our middleware, not deepagents (12-01). deepagents was
  removed on 11-30 (`74a2a96`): it adds tools and prompt text even with `tools: []`, and its browser build needed Vite
  fixes. What it adds is against this plan: `write_todos` is a list the model writes, where the checklist must be the
  Host's; `task` makes delegation the model's choice, where `draftWidget` starts widget agents in code, side by side.
  Approval falls between turns (Host events), so no interrupt or checkpointer is needed. Revisit if the builder takes
  long, open-ended work the model should break down itself (several maps, long sessions that need summarizing).

## Widgets (agreed 2026-11-26)

Renamed 2026-12-03, with no change of behaviour: answers, panels and widgets are one `Surface`
(`{data: [{id, query}], ui, watch?, mode}`; `docs/concepts/decided-design.zh.md`). A widget is now a saved surface
(`SavedSurface`, saved under `surfaces`) and a source a surface (`queries`/`args` are `data`/`query`, `follows` and
`place.refreshOn` are `watch`, `"filter"` is `"layerFilter"`). The source kernel is now the surface kernel
(`app-agent/surface-kernel.ts`), the widget agent the author agent (`author-agent.ts`), and `draftWidget`/`arrangeWidgets`/
`removeWidget` are `draftSurface`/`arrangeSurfaces`/`removeSurface`; `send_ui`'s `widget` is `saved`. Renamed again
2026-12-07, with no change of behaviour: the map agent (the answer agent, `map-agent.ts`, `map-prompt.ts`) is the app agent
(`app-agent.ts`, `app-prompt.ts`), the author agent (`author-agent.ts`, `author-prompt.ts`) the surface agent
(`surface-agent.ts`, `surface-prompt.ts`), and the harness both share `createSurfaceTurn` (`surface-turn.ts`); model usage
is labelled `agent: "app"` and `"surface"`, was `"answer"` and `"author"`. The record below keeps the names of its time.

An app is a map, what it is for, and what it can show without being asked. The middle between a
predefined dashboard and a blank chat: the author's widgets take part in the conversation, and the
conversation can still make anything else. Decided:

- **A surface is drawn from a source** (its Express and the queries behind its bindings). Every answer
  has one. **A widget is a source that needs nothing outside itself**, named (key, title, purpose) and
  stored. Not an A2UI concept: the renderer draws both alike; A2UI macros are reuse of shape, not this.
- **The author's, one for every user.** What differs per user is data, never structure; a user's
  changes in a session (an answer placed under a widget's key) are not kept.
- **No model-written conclusions, no map state, nothing true only when it was made** — refused when a
  widget is taken (`captureWidget`, in the source kernel `app-agent/source.ts`): a number its queries do not ask; a date compared to a literal day;
  a `base` of a feature result or one row; a button naming features by id, a row by position or a found
  place; a query near a found place. A base of a whole breakdown is its condition, and is kept.
- **Made in the builder's conversation.** `draftWidget(widgets: [{instructions, key?}])` runs the app's
  widget-authoring agent (`app-agent/widget-agent.ts`) once per widget, side by side, each on a session that moves nothing,
  given the definition and the instructions only. It writes each as soon as it is made, the turn's writes
  one change with an Undo, like any part; Design opens each as it lands. All written, the builder's turn ends on the change's card and the
  app's assistant's sentences; one not made leaves the builder to say why.
- **The author lays them out in Design by hand**; the arrangement is the layout. A new widget goes
  beside the map; one taken out of the layout is on demand, opened when a turn opens it by key, and the app's summary
  in the builder lists it, shows whether it still opens and puts it back by hand. Preview runs the app afresh
  each time it is entered and writes nothing to the draft.
- **Widgets name layers by id**: a map change drops them (said on the card).
- No versioning while in development: an app saved with the earlier `start` loses those panels.

Done: widgets, their authoring agent, `draftWidget` and `removeWidget`, opening with no model (slice 1); the
layout as a tree we own (splits with shares, tab groups, the map once), written by the author's hand in
the preview and set out as the app opens (slice 2). An app saved with the earlier list layout is refused. A turn is told the widgets; `send_ui`
takes `widget: key` to open one with no ui written (slice 3); an answer placed on a widget's key is
that panel's latest, as on any key. A faster `draftWidget`: widgets asked together are made
side by side, and the builder no longer replies after them (one model request fewer, and none between
widgets); two live took 23 s and 8 requests. Design makes only what a write added or changed. A widget is one authoring request: `send_ui` carries its queries (live, one
widget 7–8 s and 2 requests, was 9–11 s and 3). Authoring input is ~96% cached, so a shorter prompt
saves little; its rules about tools it lacks are left out, and a turn is offered only its own tools.
One source kernel (`app-agent/source.ts`) captures, opens, checks and derives sources; widget
authoring is an agent of its own beside the answer agent, on the same harness and shared rules, its
prompt unchanged in substance (no live drafting run since). A turn can change an open panel
(`send_ui`'s `change`): new query arguments, new Express, or both, in the handles it sees; a new
answer on the key, in place when only the data changed (not yet run live).
The design flow is whole and has no Apply: each idea names the widgets it would open with; `writeApp`
writes the app at once — parts, then two or three widgets made side by side into the preview, those it
keeps by key where the author put them — as one change with an Undo, and Save is the one confirmation
(live, the preview open 5 s after the pick, its widgets by 12–17 s). Guidance stays the author's own.
A purpose changed is the app written again, keeping the widgets that still serve. A catalog a widget
draws with (`catalogsDrawn`, a function in a formatString template included) is refused away, by
`setCatalogs` or a `writeApp` that keeps the widget; `send_ui` refuses a template's function its catalog lacks.
Layers by chat: `setLayerVisibility` (a click action too; `only` for "show only"; a hidden
group shown names what shows with it); a draw on a hidden layer says it shows nothing. The map draws only
its zoom and Home. A layer list is composed by the model over `/layers/rows` with a Check, and a legend over each row's `legend`
with `Swatch($symbol)`, alone or under each layer; ramps (visual variables) are not drawn yet.
Not covered: basemaps, tile or imagery layers, measuring, adding layers. A query may run within the features a statistics row
counted (`spatial.ref`), for an area of another layer.

Inputs (agreed 2026-12-04): a surface may hold what its user chooses before its queries are asked, and Run asks them with it, with
no model. The data model has three roots, each with one writer: `/results` and `/layers` the Host's, `/inputs/<id>` the user's pick
alone, given by the Host only to a panel; the model writes none, and an input is never saved, so a saved surface opens with none
chosen. An empty input adds no condition. Done: the group of a breakdown, by a dropdown (`Choice`), as a base or a spatial ref; a
shape the user draws on the map (`Draw`: rectangle, polygon, circle, point, the query's own relation applying), held by
the Host per panel as a spatial source, its words at `/inputs/drawn`, and, where the query names a distance from it, the user's own at
`/inputs/distance`, in the query's units, as the Query widget's buffer; a text the user types (`TextBox`, Enter or Run), matched in a
string field the query names (`typed`), case aside, as a quoted value, at `/inputs/typed`, the field's values for it suggested as
typing pauses (`MapSession.suggest`, `/inputs/suggested`); the view and the selection taken at Run rather
than followed, as Experience Builder's Query widget has them: Run, alone or beside the others, asks again what took either once it has
changed, the panel saying so until then.

Hosted services take a date relative to now (`CURRENT_TIMESTAMP - INTERVAL '30' DAY`, seen live
11-26), so the date refusal's advice stands. The model service answers 429 under load; the transport now
waits and asks again (`Retry-After`, else 2/4/8 s), not yet seen live.

## Plan: a guided build (agreed 2026-12-01)

Building an app should feel guided: the builder does the detailed work, checks its own results, and asks the author
only what changes what the app is for. What it shows and asks goes through Host-drawn A2UI cards, not prose; its own
words are a sentence or two. The model of the interaction is Claude Code's, made for the browser: plan then approve, a
live checklist, a question with a recommended choice, tool activity in one line, a short summary at the end.

Agreed:

- **The author's explicit requests are followed.** A code limit still refuses (`MAX_OPEN_WIDGETS`, `checkLayout`),
  and the refusal is said, never worked around in silence.
- **One build card per build turn.** It is the live checklist while widgets are made, one row per widget, and becomes
  the change card, with Undo, when the turn ends. Its rows are the loop's state, kept by the Host from code: the model
  cannot mark one done. A click on a row shows that widget in Design (on demand or folded included).
- **One app card, kept current**, in place of the React summary block (`BuilderPage.tsx`): intent, starters, widgets
  with their state and place, on demand ones put back, the ones that did not open. Not posted again after each change.
- **A question is a tool** (`askAuthor`, Host-drawn like the plan card): one to three questions, each with choices,
  the recommended one first, enforced in code; "Other" focuses the composer. Asking stays a preference: only what
  changes what the app is for.
- **A widget is measured in code** as it is made (`app-agent/source.ts`, on the results `openSource` opened): rows,
  distinct values, share of nulls, a single value, empty. A flag is **advice, never a refusal**: empty or one value may
  be true only today (records in view, the last 30 days).
- **The loop, decided by code** (`endWhen` grown into a turn policy in `core/src/model/`):
  - inner: the widget agent is given a flag once as advice and may send again, within `MAX_ATTEMPTS`;
  - measured: each row is clear, fixed (and what was fixed), or flagged;
  - all clear or fixed: the turn ends with no model round;
  - flagged: the builder gets one more round, the measures and what was tried in the tool reply (no reasoning is
    replayed). It may ask that widget again with new instructions, held to the plan's `shows` for it, or ask the author
    when it judges the fix a trade-off or a substitute;
  - that round spent, what is still flagged ends as buttons on its row.
- **Builder cards show what was read** only as Host-drawn cards with the data put in. The builder's model still never
  states a value: the plan's basis names reads, and the Host draws their numbers.

Slices, in order:

0. Measures in the evaluation: the measure function in the source kernel, reported in development like `notMade`
   (`core/src/model/refusals.ts`), recorded per widget by `E2E_LIVE=eval`; a baseline run on `develop`. No behaviour
   changes.
1. `askAuthor` and its card; the app card in place of the summary block.
2. The build card and the loop: the checklist, the inner advice, the one outer round, Undo at the end.
3. The plan card edited by hand: a widget left out or put back, the starters rewritten, written by the Host with no model
   and `checkPlan`'s checks, as a new plan id the next turn is told. Places are not edited on the card: they are arranged
   in Design once built, or asked for in words. Build this, and any change of purpose, go to the
   builder as structured input.
4. The plan's basis: the reads behind it, drawn briefly on the plan card. Each widget of `proposePlan` names the fields this
   conversation read with `getFieldValues` that it rests on (refused otherwise, naming those read); the Host draws them
   under the widget from its own read: how many values, the three most common with their counts.

Measured with `E2E_LIVE=eval` against slice 0's baseline. Its scripted author takes a question's recommended choice,
so runs stay comparable. Per app: questions to the author (keep low), problems fixed by the builder and decisions put
to the author, widgets opened, weak widgets left (empty, a single value), plans matched, builder rounds.

Not in this plan: renaming the `@agentic-workspace/*` packages.

Parked (the plan before 12-01):

- Run a panel change live: whether the model prefers a change for a variation, and writes it in the panel's handles.
  Open: a closed panel cannot be changed, and saving a changed panel as a widget.
- Whether a search by words finds the field: watch outlined layers for a wrong field picked. Embeddings (Experience
  Builder's way) behind the same search only if it does not.
- Docks and launchers: arranging them by hand in Design. A phone layout (map and panels stacked rather than squeezed side by side).
- Later candidates: apps as Portal items; streaming.

## Live runs

`E2E_LIVE=1 pnpm e2e` (:5175, a human sign-in) is the smoke test; `E2E_LIVE=builder` runs the
preview-feedback journey on US Major Cities; `E2E_LIVE=eval`, the builder's evaluation set (`README.md`).
Conventions are in `AGENTS.md`.
