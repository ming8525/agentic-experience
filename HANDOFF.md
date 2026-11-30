# HANDOFF — 2026-11-28

`develop` holds everything through PR #66. Rules and conventions are in `AGENTS.md`,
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
  Widget parameters (a widget-local Choice, built and reverted 11-27): for a group of the same layer
  `Filter` with `follows` already serves, and seen on the map; a choice local to one widget looked
  like a Filter yet reached only its panel. If a case for one appears, revisit as named views shared by
  widgets, as Experience Builder's data source views: each a layer within the map's filter plus a
  choice, each panel saying its view, choosing one asking again every widget that uses it.

## Widgets (agreed 2026-11-26)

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
  beside the map; one closed there is on demand, opened when a turn opens it by key, and the app's summary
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
The map's own tools by chat: `setLayerVisibility` (a click action too; `only` for "show only"; a hidden
group shown names what shows with it) and `openMapTool` (legend, layer list); a draw on a hidden layer
says it shows nothing. Not covered: basemaps, tile or imagery layers, measuring, adding layers. An open
tool never takes the keyboard from the chat. A query may run within the features a statistics row
counted (`spatial.ref`), for an area of another layer.

Hosted services take a date relative to now (`CURRENT_TIMESTAMP - INTERVAL '30' DAY`, seen live
11-26), so the date refusal's advice stands. The model service answers 429 under load; the transport now
waits and asks again (`Retry-After`, else 2/4/8 s), not yet seen live.

## Open, in the order proposed

1. Run a panel change live: whether the model prefers a change for a variation, and writes it in
   the panel's handles. Open: a closed panel cannot be changed, and saving a changed panel as a widget.
2. Whether a search by words finds the field: watch outlined layers for a wrong field picked.
   Embeddings (Experience Builder's way) behind the same search only if it does not.
3. Panes and controllers, step 2: placing into them (`place.at`, `arrangePanels`, `arrangeWidgets`), the narrow-screen
   fallback, and arranging them by hand in Design. Step 1 (the nodes, icons, drawing) is done.
4. Later candidates: apps as Portal items; streaming.

## Live runs

`E2E_LIVE=1 pnpm e2e` (:5175, a human sign-in) is the smoke test; `E2E_LIVE=builder` runs the
preview-feedback journey on US Major Cities; `E2E_LIVE=eval`, the builder's evaluation set (`README.md`).
Conventions are in `AGENTS.md`.
