# AGENTS.md

An app is a web map, an intent (its system prompt) and the saved surfaces the intent calls for. The model
answers a user through map tools, the app's saved surfaces and A2UI; an author writes the app in a second
conversation, the builder.

This file holds only what a change must not break. How it works: `ARCHITECTURE.md`; running it and
live results: `README.md`; the plan: `HANDOFF.md`.

```sh
pnpm test && pnpm typecheck   # unit tests, types
pnpm e2e                      # Playwright, everything stubbed
pnpm dev                      # :5175, needs a human sign-in
```

## Principles

- **A rule the model can skip is not a rule.** What must hold is enforced in code (a refusal, a
  `send_ui` check, a validation); prompts carry only preferences.
- **General, not one map.** Nothing in `packages/map`, and no text a model reads, names a particular
  map's layer, field or value, even as an example (`tests/no-map-names.test.ts`; add each new map's
  names).
- **Use the service's own query language** where the layer advertises it, rather than computing in
  the session.
- **An app stores** its map (`portal` + `itemId`), intent, the author's other text, and its surfaces
  as how each is made (data and Express, never what it showed), with the opening layout. Layers,
  fields and values are read at runtime. A map change drops the surfaces.
- **For a new map tool**, borrow mechanisms, not structure, from Experience Builder's data-source
  agent (`ExperienceBuilder/client/jimu-ai`).

## Invariants

Each names its check; `(no check yet)` marks one without.

### Boundaries (`tests/boundaries.test.ts`)

- Only `packages/map/src/arcgis/` imports `@arcgis/core`; decisions live in `map/src/session.ts` and its modules
  (`map/src/session/`), tested against `tests/support/fake-map.ts`.
- Only `packages/a2ui` imports `@a2ui/*`.
- `packages/app-agent` holds the app agent (`app-agent.ts`, which answers), the surface agent that builds on
  the same code (`surface-agent.ts`, which makes saved surfaces), their prompts, the surface kernel, checks and
  catalog, and no page. The runtime never imports the builder; the builder takes only the app's page from the
  runtime.
- Only the surface kernel (`app-agent/src/surface-kernel.ts`) re-asks a kept query, reads how a result was
  asked, renumbers data or makes a `SavedSurface`.

### Sign-in

- One credential a tab, in its `sessionStorage`, never in a URL, `localStorage`, a message, a log or a commit
  (`map/src/arcgis/portal-request.ts`; `tests/pkce-session.test.ts`,
  `e2e/tests/portal-request.spec.ts`). Only Open app, our own page on our own origin, opens a tab with `rel="opener"`, which the
  browser gives a copy; each tab then refreshes and signs out by itself. Every other link out stays `noopener noreferrer`
  (`e2e/tests/sign-in.spec.ts`, `e2e/tests/conversation.spec.ts`).
- A sign-in that runs out under a page is made again over it, the page and its conversation kept, for the same account; another
  account is given a page of its own. What was made with the sign-in before, a conversation's agent, is made again
  (`e2e/tests/sign-in.spec.ts`).
- Portal JSON reads get it through our own redirect-refusing fetch, never as an SDK option
  (`e2e/tests/portal-request.spec.ts`).
- A service gets it only as an `X-Esri-Authorization` header, and only on a server whose `rest/info`
  names this Portal as owner; others are asked anonymously (`e2e/tests/sign-in.spec.ts`). Those
  requests are POSTed, as hosted servers refuse the header's preflight on `f=pbf` URLs (no check
  yet).
- Development's REST query for the task evaluation (`window.restQuery`) asks only a layer of the open map, by id or
  title, never an address, through the map's own requests, so the credential goes only as above
  (`map/src/arcgis/rest-query.ts`; `e2e/tests/sign-in.spec.ts`).
- A map card's thumbnail is fetched with the token as that header and drawn through an object URL;
  no `<img>` is given a portal address (`tests/web-maps.test.ts`, `e2e/tests/conversation.spec.ts`).

### Stored apps

- Read back only through `parseDefinition`, which refuses rather than guesses
  (`tests/app-store.test.ts`). It reads one format, with no versions in development: `surfaces`, each
  `{key, title, purpose, mode: "live", data: [{id, query}], ui, watch?, icon?}`, data empty only where the ui binds the
  map's layers, its ids its own, d1, d2… in order, never the session's r1, r2…; an app saved as `widgets`, with sidebars (`edges`),
  or with data numbered r1, r2…, is refused.
- An app goes to another browser as a file of its definition alone (`appFile`), nothing of the browser that saved it, and
  is imported only through `parseDefinition`, saved under a new id, never replacing an app (`tests/app-store.test.ts`,
  `e2e/tests/conversation.spec.ts`).

### Saved workspaces

Checked by `tests/workspace.test.ts` and `e2e/tests/conversation.spec.ts`.

- A workspace saves itself once something was asked in it, a turn stopped or failed too: as each turn ends, and shortly after its
  user's hand changed something, never while something is being asked. Nothing changed, nothing is written, so it stays where it is
  listed. One write at a time, of one record, whatever changes or fails as it is first made. What failed is tried again only as its user asks
  or with the next change, and what was not saved is never said to be (`runtime/src/agent/autosave.ts`).
- Leaving its page waits for what is being written, and asks only where something is in no record.
- It holds how it is made: the map's state, marks, sets shown apart and places found among it, each panel's surface, an open one's with
  what its queries were last asked with, the layout, how the user's hand left the panels (put, folded, shown, a launcher's open), and the
  conversation. Never the credential. It is not held to what a saved surface is (fixed dates, ids and places stay) nor to an app's limits.
- An answer in the chat is saved with its results as they were then; a panel, open or closed, only with its queries, asked again as it
  opens, a closed one only once its user opens it. A panel's result takes its number again, so what the conversation names is still named,
  with the data of now, unless a chat answer draws that result: the answer keeps it and the panel has a new number. One not asked, its panel
  closed, replaced or failing, is told the model as holding nothing now, with how it was asked (`map/src/session/recall.ts`).
- An answer opened again is drawn as it was compiled, from its own data, never asked again nor checked against the map's layers of now;
  reading a record refuses one with what the catalog does not draw, no click answers, no address may be, or the record does not hold
  (`runtime/src/agent/kept-answers.ts`). An attachment's picture is fetched again as it is shown, never saved.
- A conversation saved is shown before its map, from the record alone, and is only read until all of the workspace is put back: nothing pressed or
  asked meanwhile is done, then or later. The conversation goes on in it, drawn once and staying where it is read (`takeBack`).
- Its divider, and what an opening could not put back, are said once, made anew each opening and never saved.
- What it is opened with is never a change, nor is the layout fitted to its room, the view, a dock folded, a tab shown or a panel asked again, each kept with it as it is saved.
- How it was left since, the view and what its user's hand did to a dock, a tab or a launcher, is kept beside the record, never in it, and is no change: the record, its
  `savedAt` and its place in the list stay, nothing is said or asked, and no other tab finds it changed. The record is what counts: a look is only an addition, opened with
  only while its `savedAt` is the record's, what it says of a panel gone left out, and ignored where it cannot be read or written. It is written soon after it changes
  and as the page goes, only where its user left it otherwise than it opened, never as the page drew it for its room; not where nothing was asked, it was
  not opened whole, another tab changed it, or something here is in no record, and again for the new `savedAt` where it changed while the record was written. The map opens on it, nowhere
  else first (`definition/src/workspace-looks.ts`).
- It is stored apart from the apps, read back only through `parseWorkspaceRecord`, which refuses anything missing, malformed or
  unknown, and listed and opened only for the portal and username it was saved under. That name comes with the token and is kept
  with the credential (`tests/pkce-session.test.ts`). One saved or deleted in another tab since is never
  overwritten or made again: saving stops, said on the page, which goes on, until its user opens the latest, or keeps what is here as a record of its own. One only renamed there keeps that name.
- It opens with no model, its queries asked again by the surface kernel alone. A place keeps its id, name and point as found, and is never
  looked up again (`map/src/saved-state.ts`).
- A panel or filter that cannot be put back is said to the user and each turn with why, and kept as it was when saved again until it is
  opened, replaced or its user removes it. A panel asked inside such a filter never opens without it until the filter is removed.
- One whose opening itself failed part way is never saved over what it was opened from: it says why, and is only opened again.

### A workspace saved as an app

Checked by `tests/workspace.test.ts` and `e2e/tests/conversation.spec.ts`.

- Its open panels alone, each through the persistence gate (`captureSavedSurface`), saved through `parseDefinition` as a new app each
  time, with no builder. Never a result, the conversation, the credential, or what a user set for an input. Nothing of the workspace
  changes.
- Its title is what its author wrote in the dialog, an emptied box too; else the workspace's where its user named it, never the conversation's
  first question; else one the model writes; else the map's, as it is until that comes or if it does not. One written that says a value a
  panel's conditions compare with, or a number no layer's title holds, is not used, as its author may change them (`titleWritten`).
- The gate lets one thing through for an author, never for a model: a fixed date, in a panel they kept it in, for the days they were
  shown (`SaveOptions.days`). A panel refused for anything else is changed or left out, by them; nothing is saved while one waits.
- One rule for a fixed day, compared by the Host by layer, field and day however it is written (`daysHeld`): one the surface being changed holds,
  here or in the builder, may stay; another is refused (`tests/surface-change.test.ts`).
- A panel is changed for the app alone, only as its author asks, by the surface agent on a still session outside the map's filters: a condition made an input
  starting at what it was, or taken out, and what keeps it from being saved put right. The Host writes the queries (`planChange`): an input
  only where it asks exactly the same, from and to on one field one condition, a found place a shape drawn as far from it, a point among its tools (`drawProblems`). The model may change only what is left
  open, features by id or a day in a condition that cannot be told apart, and nothing else of any query; one sent otherwise is refused, never taken at
  its word (`queryProblems`, `buttonProblems`; `tests/surface-change.test.ts`).
- What comes back is shown first, on a session of its own (its inputs ask, its map actions, Draw and `ask` do nothing), and is the app's only once its author uses it;
  failed, discarded or undone, the panel is as it was, its purpose what it was before the change was first asked for and the change's title gone. Words still saying what is no longer fixed are told the model once, then the author, never refused. A comparison the
  model wrote that has other readings asks the author before it is used; one the panel already had does not.
- While a panel is being changed, and once it is, its conditions and filter choice stay, whatever other panels do. What comes back after it was
  cancelled, left out or started over is let go.
- Closed, a draft is kept while its page is open and goes on: opened again on the same panels, asked the same way, it is as it was left. On
  others, what its author wrote of the app is kept, what they set of the panels is not, and that is said. Only starting over asks first.
- While its texts are written each box waiting for one says so and is empty, never holding what stands in for it; made, the app is said and
  opened from the dialog itself.
- To its user this is **Share as app**; the code and these docs say saved as an app.
- An app keeps no layer filter. A panel's results are saved with the filter each ran inside, not the map's now, written into its
  queries only where a query says it exactly (`insideWritten`), and checked with it by the gate; else without it, once the author
  confirms. Asked again with it (`showsTheSame`), what differs is said, never refused. Where a panel to be saved sets that layer's filter, it is
  without it unless the author says otherwise, judged again as panels are left out, put back or changed; what the author chose stays.
- Its texts (the title, each purpose, the intent, the starters) are one model request, given how the panels are made and what the fields they
  name mean, never what they show. It never replaces what the author wrote, and saving waits for none of it. A model writes three starters at
  most (`MAX_WRITTEN_STARTERS`), an author has up to five (`MAX_STARTERS`), or none.

### An app's own page

For someone given it who never saw it made; a workspace's page and the builder have none of it but the last. Checked by
`e2e/tests/conversation.spec.ts`.

- With a panel in its layout, a launcher's or a folded dock's too, it opens on them at any width, its chat folded to a row under the masthead,
  over nothing: the ask button and the starters. A starter opens the chat and asks. Once something was asked, the folded chat is its tab. With
  none, or with every one failing as it opens, it opens on its chat.
- Once its user opened or folded the chat, only a starter or an `ask` button opens it.
- What the chat alone would say, a panel that did not open, a click or a turn that failed, is said there too while the chat is folded, in its
  user's words (`runtime/src/agent/failure-words.ts`), until the chat is opened. What is the page's own fault, a render error, is not.
- The intent is told to the model alone: neither this page nor the list of apps shows it.
- Wherever an app or a workspace runs, Live too, an `ask` button opens the chat it is answered in; a map action, Draw or Run never does.

### Surfaces

Checked by `tests/map-turns.test.ts` unless named.

- No HTML, JSX, CSS or JS from a model: every surface is Express, checked by `createSendUi`
  (`a2ui/src/express.ts`) before rendering (also `tests/app-agent.test.ts`).
- The Host owns the data model, which holds only the session's results, the map's layers (`/layers`, a row each with
  its legend, asked by no query) and a panel's inputs, each under its name (`/inputs/<name>/value`, written only by its user's
  hand, `/inputs/<name>/drawn`, the Host's words for what its user drew, `/inputs/<name>/distance`, how far from it its user asks,
  and the Host's `/inputs/<name>/options` and `/inputs/<name>/suggested`, the values to pick or suggested for a text); a surface that writes it, binds a result the conversation lacks or reads what the
  layers or a legend lack is refused (also `tests/app-agent.test.ts`).
- A surface's input is its queries': a query follows an input by name (`inputs: { <name>: ... }`, `queryFeatures` alone), the
  surface places one control for each name, and in its panel each asks the queries following it again as it is set, with no
  model, or, where it has a Run, all at its press, its note saying in the Host's words what that is; until then, and as a saved
  surface opens, they are asked without it, or with its `initial`, a value the model names that, asked by a model, must be held
  where its user picks, refused otherwise naming those held. An input is a value of the query's field (`{ field, operator }`, operators named as Experience Builder's SQL clauses are: a
  string field's `is`, `isAnyOf`, `contains` or `startsWith`, a coded field's `is` or `isAnyOf`, a number field's `is`,
  `isAtLeast`, `isAtMost` or `isBetween`, a date field's `isBefore`, `isAfter`, `isBetween` or `isInTheLast` with a unit), with
  an AttributeInput: picked from the values the Host offers, its field's inside the query's own where and the filter it ran in,
  each with its count, read with no model; or typed, the Host offering as typing pauses the field's values matching it, there
  too, one picked or Enter sending what Run does, and with no Run, leaving it; or a number, a day, from and to, or how many of
  the unit, in an editor of its kind. The Host writes its condition, the value only ever quoted or checked as a number or a
  day, a text matched case aside, a day by the moments bounding it, a span back from when it is asked. Or a value the user picks of another layer's field, those
  features its place (`{ spatial: { layer, field } }`), with an AttributeInput; or the shape a user draws on the map
  (`{ spatial: { drawn: true } }`), with a Draw: the Host keeps the shape per panel and input and draws it on the map, and
  `/inputs/<name>/drawn` holds only its words; a drawing selects nothing, and a view drawn afresh starts with none. A query
  has one place: such an input or its `spatial`. Where queries following a shape name a distance, one distance in one unit,
  the Draw starts at it and its user may set another, in that unit; it is asked with theirs and saved with its own. Run alone asks again, as they are at the press, the queries within the view or on the selection, once either has changed,
  the panel saying so until then, except in Design, where no button answers. Run is drawn as its label, or as an icon the model
  names from the Host's set (`RUN_ICONS`), refused otherwise, the label then its tooltip. A control for a name no query it
  shows follows, a name followed with no control or the wrong one, or two ways, or any in the chat, is refused; the model
  writes none of what is set or drawn but an initial, nor what Run sends
  (`a2ui/inputs.ts`, `app-agent/surface-inputs.ts`; also `tests/map-session.test.ts`, `e2e/tests/conversation.spec.ts`).
- Where a result's rows would be while it has none, the Host says why, never a model: each List, Table or chart drawing one
  result's rows, and each part showing a row of one by its place, draws instead "Select features of “<layer>”." while it was asked on a selection holding nothing, else "No
  results.", and a Section's count shows only where it shows fewer than matched. Both read the data model, so a panel asked
  again says what holds then; neither is told to a model, nor may one bind the line (`app-agent/src/no-rows.ts`,
  `a2ui/src/row-state.ts`; also `e2e/tests/conversation.spec.ts`).
- A value is drawn as the map shows its field, never as a model words it: a code by what it means, a number in its pop-up's
  format, at most its places, else grouped from five digits, a count grouped; put in by the Host once a surface is accepted
  (`fieldText`, `fieldRows`, a Table's or Filter's `formats`), none told to a model and each refused from one, the
  rows keeping the value itself (`app-agent/src/field-formats.ts`; also `e2e/tests/conversation.spec.ts`).
- A symbol is the map's: a Swatch only binds a symbol of a layer's legend, drawn by the SDK from the layer's renderer as an
  inline image when the map opens; one it writes, or binds from anything else, is refused, and a value not held inline draws
  nothing (`a2ui/src/swatch.ts`, `app-agent/src/result-bindings.ts`; also `e2e/tests/conversation.spec.ts`).
- A link and a picture go only to an http or https address, written or bound from a column holding one, refused otherwise;
  a link opens in a new tab, telling nothing of the page. A feature's picture is its first image attached, named by the model
  only as `attachment` in a template over a result's feature rows of a layer holding attachments: the Host puts in the
  layer and the feature, the map fetches it through its own requests (so the credential goes only as above), and it is drawn
  from an object URL; no attachment's address reaches a model or the data model (`a2ui/src/link.ts`, `a2ui/src/picture.ts`,
  `app-agent/src/addresses.ts`; also `e2e/tests/conversation.spec.ts`).
- The Host owns selection marks and Filter clicks: a model-written Filter click, choice or
  `unfiltered`, `Table.selected`, or a Check's `selected`, `select` or `unselect`, is refused (`a2ui/src/filter.ts`,
  `a2ui/src/table.ts`, `a2ui/src/check.ts`). Only a panel shows the choice; in the chat, which never changes, a Filter's
  options claim none (`e2e/tests/conversation.spec.ts`).
- A row's Check is the map's, by the rows its template is over, and nowhere else: over a result's feature rows it is the
  selection, checked while its row's feature is selected, whoever selected it, a click adding the feature or taking it out
  (`selectFeatures`); over the map's layers it is what the map draws, checked while the layer is shown, whoever showed it, a
  click showing or hiding it (`setLayerVisibility`); either with no model. It stands only in a workspace panel, as a chat
  answer never changes, and one the chat draws anyway (a saved surface opened with no workspace, as headless) has no
  box. It is not A2UI's CheckBox, which would write the data model (`app-agent/src/row-check.ts`; also
  `e2e/tests/conversation.spec.ts`).
- Host-drawn surfaces (opening, what an answer counted, which reading, idea choices, question, plan, map, build or change, and app cards) are fixed
  Express with data put in, never spliced; the builder's model writes no surface (idea choices, question, build and app cards:
  `tests/builder-agent.test.ts`; which reading: `tests/map-turns.test.ts`; others no check yet).
- Map actions are events, not catalog functions, whose results never reach `onAction` or the
  transcript. A button carries only an event a map action or `ask` answers (`knownActions`,
  `app-agent/src/actions.ts`); a `showPopup` one names a feature, by its row's `objectId`, of a layer whose pop-up the map's
  author set (`LayerInfo.popup`), refused otherwise naming those with one (`popupActions`). An `ask` click is the user's next message, a reply to the answer it was clicked in, so
  "these" are that answer's: a panel by its title with what it shows now, an answer in the chat by its quote or, having
  none, its title (`tests/map-turns.test.ts`, `e2e/tests/conversation.spec.ts`). A choice on the Host's question which reading
  is the Host's event (`READING_ACTION`), never `ask`: the Host's words for it are the user's next message, a reply to what
  the asking turn replied to, or to nothing, so no scope narrows it (`tests/map-turns.test.ts`).
- One owner each: actions and icons `MAP_ACTIONS`, `ask` `ASK_ACTION`, Run `RUN_ACTION`, Draw `DRAW_ACTION`, a reading chosen `READING_ACTION`, `/results/<id>` and
  `/inputs/<name>` `map/src/data-model.ts`, handles `map/src/handles.ts` (actions checked by the compiler; the paths and handles no
  check yet).
- A value set per row is an Arcade expression (`arcade`), never code: it stands only as a tone inside a template over a
  result's rows, or as a Table column's tone over them, and `send_ui` runs it on those rows, refusing one that gives anything but a tone name (`TONES`; a colour
  is the theme's), reads a column they lack, fails or reaches for data. Where no engine is given it is refused
  (`app-agent/src/arcade-check.ts`; also `e2e/tests/conversation.spec.ts`).

### Answers and results

- Answers, panels and saved surfaces are one `Surface`, `{data: [{id, query}], ui, watch?, mode}`
  (`definition/app-definition.ts`): a chat answer is a `slice`, one placed or opened from a saved surface `live`
  (`ConversationSurface` is the `HeldSurface` it draws, and its `Panel` holds that `Surface`, copying none of it); every panel is live
  and asked again, and a slice is only ever in the chat. A saved surface is a live one with `key`, `title`, `purpose` and `icon`, made only through the persistence gate
  (`captureSavedSurface`).
  `watch` takes `"layerFilter"`, `"view"` and `"selection"`, in a turn's `place.watch` as in a saved surface
  (`tests/surface-kernel.test.ts`, `tests/app-store.test.ts`, `tests/map-turns.test.ts`).
- A chat answer never changes and keeps its own surface and data model. An answer placed is in the workspace alone and
  never back in the chat, replaced or closed: the chat keeps its words and says once that it was placed, a note that shows its panel. Nothing sets a chat
  answer out. A panel draws its own surface, less a top Heading that only repeats its title, which its header shows (never the
  root, only one its parent alone refers to: `withoutTitle`), and a rule that leaves first; a change to it is a new answer on its key. Its buttons act on what it shows now: asked again, a whole result's
  as a row's acts on the newer result (`tests/map-turns.test.ts`;
  `e2e/tests/conversation.spec.ts`).
- A live surface, a panel placed or changed or a saved one drafted or opened, with a result asked on the selection or in the
  view is refused unless its `watch` or a Run asks it again as that changes, or it would stay as it was made; the layer's filter
  needs none, nor does a chat answer, which never changes (`watchProblem`; `tests/surface-kernel.test.ts`, `tests/map-turns.test.ts`).
- Any panel, placed or changed, refuses what it would get wrong asked again with no model, as it is on what it watches, at its Run or, watching nothing, closed and opened again: words stating
  a number its queries do not ask, or a query's `num` as if it were how many it shows (bind `shown` or `total`), and a button naming a row or features by handle or id, which keeps the filter and place
  its result was asked under, or a whole result the panel does not show, refused naming those it does. A chat answer, which never changes, is not held to it. A fixed date, a found place and
  object ids in a where clause hold for the conversation and are refused only when saved (`panelProblems`; `tests/map-turns.test.ts`, `tests/surface-kernel.test.ts`).
- Under every chat answer the Host draws what its queries counted, in its own words and never a model's: each
  result's where clause by field labels (alias, then pop-up label, else the name) and values, its place, the map's filter it ran
  inside, and what it keeps of an earlier question (`MapResult.counted`, `map/src/conditions.ts`). "Counted" is what a surface
  binds; under a text answer, "Asked this turn", its turn's every query; a result that counted every feature is the sign a
  condition was not asked. A panel draws none, whether the builder made it or the chat placed it: its title and labels say
  what it shows, and the chat's answer that placed one keeps its block. Folded under its heading until its user opens it;
  its lines fixed Express (`runtime/src/ui/conditions.ts`),
  outside what an answer copies or quotes, and no model is told it (`tests/map-turns.test.ts`, `tests/map-session.test.ts`,
  `e2e/tests/conversation.spec.ts`).
- A model's query or filter comparing a string value that has other readings in its scope (below) is not answered on one: no
  result is made, nothing selected, moved or filtered, its reply carries no count, and the turn ends (`endWhen`) with the
  Host's card alone, asking which the user means: a button per reading, the values compared alone first and all of them
  last, no count; several comparisons, one card. The turn draws nothing else and none of its words; what its earlier rounds
  moved on the map stays, the filter row saying any filter. The next turns' history says in the Host's words what was asked,
  and a choice reaches the model marked as the Host's words for it, so the answer keeps the user's language
  (`readingCard`, `askedWords`, `chosenWords`; `tests/map-turns.test.ts`, `tests/map-session.test.ts`, `e2e/tests/conversation.spec.ts`).
- A result never changes; asking again under a new filter or view makes a new one
  (`tests/map-session.test.ts`).

### The workspace

- Every page has one, whatever its width: each turn is told it and what the model places is placed. Narrower than 1024px
  (the app's own width), the chat is a drawer over it, open as a workspace starts, that a placed answer's note closes as it
  shows the panel; never in Design (`tests/map-turns.test.ts`, `e2e/tests/conversation.spec.ts`).
- Where panels sit is the workspace's layout, the one truth: dockview only draws it, and the user's hand is read back into
  it. Each turn is told it, and which panels the user's hand put where they are, until the model moves them
  (`tests/layout.test.ts`; `e2e/tests/conversation.spec.ts`).
- The containers have one name each, the author's and every model's: a dock (a pane in the grid) and a launcher (a
  controller). The code's names and the saved format keep `pane` and `controllers` (`tests/layout.test.ts`).
- The model moves panels only through `place.at` and `arrangePanels`, into and out of docks and launchers too,
  checked against what is open, all or none; a refusal names the open panels, the docks and the launchers (`tests/layout.test.ts`, `tests/map-turns.test.ts`). What it moves lasts for the
  conversation. The builder arranges the app's surfaces through `draftSurface`'s `at` and `arrangeSurfaces`, held to
  `checkLayout`, and that is saved with the app (`tests/builder-agent.test.ts`).
- Every panel closes by the user's hand, wherever it sits: by its tab in a tab group, by its header in a dock or a launcher; the map
  never does. Closed, its key's slot keeps the answer it showed, never its data, until something is placed on the key; a panel
  replaced is not kept. It opens again as it was made, asked again on the map as it is then, where a new panel goes unless `at`
  says: by the model with `send_ui`'s `reopen` (`saved` opens the app's saved surface, and each refusal names the other), or with no
  model by the chat's note of the answer placed on its key, at once as Run is, a turn running or not. One that drew a saved surface
  opens from the app's definition, another from its answer's surface (`capturePanel`). In Design, a surface closed is on demand (`tests/map-turns.test.ts`,
  `e2e/tests/conversation.spec.ts`). A dock holds one panel or more, is part of the grid, sized and
  dragged like any part, and its rail is on its side away from the map. One at a side of the whole grid is at the app's edge,
  full height: the left at the app's far left, the right between the map with its panels and the chat, never right of it;
  `{edge}` places into it, made there if there is none. How a dock opens, the panel it shows and whether it is collapsed to its
  rail, is set by `at`, `arrangeSurfaces` and `writeApp` and saved, and a layout read back from the screen keeps it; what the
  user's hand shows or folds after, and which launcher panel is open, is the user's: never saved with an app, only with a workspace. A folded dock gives its
  room to the map. A launcher, on a corner of the map or its bottom center, takes no room, so nothing goes beside it and it has
  no size (`tests/layout.test.ts`; `e2e/tests/conversation.spec.ts`).
- A saved surface's icon is a name from the Host's set (`SURFACE_ICONS`), refused otherwise with the set; the Host draws it,
  picks one when none is given, and draws no two of one dock or launcher alike (`distinctIcons`; `tests/layout.test.ts`,
  `e2e/tests/conversation.spec.ts`).

### The map

- In a conversation the map changes only through tools, the click actions (`MAP_ACTIONS`: `zoomTo`, `panTo`, `showPopup`,
  `selectFeatures`, `markFeatures`, `showOnMap`, `setLayerFilter`, `clearLayerFilter`, `setLayerVisibility`, run with no model) and the user's
  hand; the model learns of changes only from tool replies and each turn's map state. `panTo` and `showPopup` are clicks
  alone, never a model's tools, and a pop-up opened is told to no model. The Host
  resets it between conversations (`runtime/src/app-stage.ts`); an ended turn changes nothing more
  (`tests/map-turns.test.ts`, `tests/map-session.test.ts`; that nothing else moves it: no check
  yet).
- A layer's web-map definition expression scopes every query and is never cleared
  (`e2e/tests/conversation.spec.ts`).
- A subtype group's sublayers are layers, each its group's features of one subtype, which scopes every query of it; its
  filter is a where clause alone, as its group's layer view would keep every sublayer by a place (`LayerInfo.placeFilters`;
  `tests/map-session.test.ts`; that the group draws each sublayer's filter: no check yet).
- The filters a conversation set are said once, in a small box at the map's bottom right, out of the way of what the map
  shows, never on each panel: a layer each, in the Host's words (`MapSession.filters`), never the web map's own expression,
  each with a clear that runs `clearLayerFilter` with no model; plain chrome, a launcher on that corner above it (`tests/map-session.test.ts`, `tests/map-turns.test.ts`, `e2e/tests/conversation.spec.ts`).
- The map has one selection, whoever makes it: the user's click, a button, a row's Check, a model's tool all change it through the
  session's `select`, as asked (replace, add, remove, clear), and the reply says what it held before. The SDK's
  `selectionManager` draws it; a table and a row's Check mark it. Asking a result again, opening a saved surface or a query on
  the selection never changes it (`tests/map-session.test.ts`, `tests/map-turns.test.ts`).
- Marks and sets shown apart are the map's, apart from its layers and the selection, whoever makes them: a button, a model's
  tool (`markFeatures`, `showOnMap`) or a clear over the map change them through the session, as asked (add, remove, clear),
  and the reply says what they held before; each turn is told them. A mark is one feature's, named by the Host (its pop-up's
  title as its author wrote it, where it names fields, else the field the service names it by, else its layer and id), never
  by a model; a set is a statistics row's or a result's features
  as found when shown, never asked again. Past `MAX_MARKS`, `MAX_SHOWN_SETS` or `MAX_SELECTED` a set, or a mark of what a row
  counts, is refused, leaving them as they were. Asking a result again or opening a saved surface never changes them. They are
  said once in that box, under the filters, in the Host's words, each with a clear that runs its action with no model
  (`session/marks.ts`; `tests/map-session.test.ts`, `e2e/tests/conversation.spec.ts`).
- The selection is a source, never ids: a query asks for a layer's selected features (`selection`) or what is near them
  (`spatial.selection`), holding nothing when nothing is, and a panel watching `"selection"` is asked again whenever it changes. Such a
  panel holds only results asked on the selection; what selects in it narrows it to what is selected, and its zoom leaves the
  selection as it was (`answer-checks.ts`; `tests/map-session.test.ts`, `tests/map-turns.test.ts`, `e2e/tests/conversation.spec.ts`).

### Saved surfaces

- A saved surface opens with no model, through the session's and `send_ui`'s checks; one that fails is left
  out and the user and next turn are told (`tests/map-turns.test.ts`;
  `e2e/tests/conversation.spec.ts`).
- A saved surface refuses what is true only the day it was made: a number its queries do not ask, its `num` stated as
  how many it shows (its purpose, which describes it as made, may state it), a fixed date (in a query's or a
  button's condition, or an input's `initial`; an author saving their own workspace may keep one, and one a changed surface held stays, above), features or rows by id (a button's, or a where clause on its layer's object id
  field; an id in another field is the author's to catch), a button's whole result it does not show, a found place (`tests/map-turns.test.ts`,
  `tests/surface-kernel.test.ts`).
- A turn is told each key once, read once from the app and the conversation (`AppState`): its slot as it stands now, open
  or closed, never an earlier instance, and the app's saved surface on it. A saved surface is always told, with its purpose,
  its state read from the slots alone; closed panels of the conversation's own are told to a bound, the rest counted
  (`tests/map-turns.test.ts`).

### Builder

Checked by `tests/builder-agent.test.ts` and `e2e/tests/conversation.spec.ts`.

- Write tools share the save-time checks, so the draft never holds what Save would refuse.
- An app opens with at most `MAX_OPEN_SURFACES` surfaces (`checkLayout`), refused naming the limit before any is made;
  how many it needs is the builder's preference, from the intent.
- Each turn's writes are one change with a model-free Undo; Save is the one confirmation. A turn that makes surfaces
  draws its build card as they start, one row each, set by the Host from what each making returned, never a model's
  word; when the turn ends it is the change's card.
- A surface's measure is advice, never a refusal: what its results hold, and its words bound to no data past about one
  sentence (`wordy`, `PROSE_WORDS`). The surface agent is told its flags once and may send again or keep it
  (`tests/map-turns.test.ts`); words two of the app's surfaces both say flag the later once a call's surfaces are written
  (`repeated`), which no surface agent is told; one still flagged gives the builder one more round, once a turn, and what is still flagged
  when the turn ends is the author's, with Try again (a turn in the Host's words) and Remove (a change with no model).
- A surface whose comparisons have other readings, as the chat would ask (`MapResult.unasked`), is held out of the draft:
  the surface agent's still session asks no one and no model is told; its row asks the author with the Host's options, the
  chat's, and Remove, and Save waits while one is held. Its comparison as made writes it with no model, a change of its own;
  another choice makes it again, a turn in the Host's words with the choice in its brief; Undo takes what its turn held. A
  question answered is asked no more in the conversation, nor one an answer referenced from Live rests on, with its user's
  reply (`SurfaceStart.readings`). A turn that holds one gives no round on what the app lets its users do.
- Once the surface agent's call ends, the Host tries the saved surface's inputs once (`trySurface`), on a still session of
  its own with samples it picks from the map (a value its AttributeInput offers, the most common one typed, or its field's least and greatest compared, a rectangle
  for its Draw, a feature for a query on the selection), never in the brief, the draft or what is saved; a still session's
  starting selection never reaches `port.select` (`tests/map-session.test.ts`). It refuses nothing and adds no round,
  and no model is told what it found: what failed, or matched nothing where its sample should, is a line on the surface's
  row of the card alone, never in what the turns read of it; the rest is development's record.
- What the app's surfaces let its users do (find, narrow, inspect, orient) is read by the Host from them compiled, their
  queries and `watch` (`coverageOf`), never a model's word. A kind none offers is advice, never a refusal: told the builder
  in the same once-a-turn round, each kind once a builder conversation, kept in the runner's state, not the builder's
  history; it may ask the author, recommending a surface, or say why not (`declineInteractions`). The author has not asked
  for a surface for it, so after that advice the turn's `draftSurface` is refused unless on keys still flagged, the refusal
  naming both answers (`unaskedSurfaces`); once the author answers, the next turn writes it. Every card of a change to the
  surfaces carries the Host's line of what they let their users do and not, with the builder's why.
- A new app (no intent, no surfaces) is written only from the latest plan the author built with its card's Build this, a
  Host event; `writeApp`'s surfaces are the plan's by name, and a refusal names the difference. A plan writes nothing, and is
  refused until the conversation has read the map's data; each planned surface's basis names fields the conversation
  read, refused otherwise, and the card draws their values under it from the Host's read, never a model's word. Until it builds, the author edits the latest plan on its card with
  no model (a surface left out, the starters rewritten): each edit is a new plan id held to `checkPlan`, and the next
  turn is told what changed. A planned surface not made holds back the intent and starters
  written for it, so the app has no intent until they are given again; the Host tells the author which and why, and
  that Save waits while either is held back.
- The surface agent drafts saved surfaces on a still session, given the definition and a brief the Host
  builds: the builder's instructions, labelled as the builder's; the author's own words that turn, when typed; a
  planned surface's entry in the plan built; the others asked in the same call, each by name with its plan entry or else
  the builder's instructions; the values read of the fields it rests on, without counts, cut and said;
  an answer the author referenced from Live, by its question and as the surface kernel makes it again (`surfaceStart`:
  its data and Express, or, where they held what only its conversation had, why and what it asked, in words; and what it
  watches), never its
  sentence; a changed one's surface. Never the builder's transcript, its replies or tool output (also
  `tests/map-session.test.ts`).
- Choosing a map or opening an app makes no model request. Nothing done in Live reaches the draft
  or a model, except an answer the author explicitly references.

## Map tool conventions

A reply must let the model repair a mistake and never let it believe something false (mostly
`tests/map-session.test.ts`).

- A refusal names what exists (layers, fields, columns).
- A model's query or filter whose own where clause compares a string field (`=`, `IN`, `<>`, `!=`, `NOT IN`, never `''`)
  with a value no feature of the layer holds, as the web map scopes it, is refused before it is asked, naming those it
  holds, the same but for case first, and that excluding one excludes nothing (`refuseUnheld`). Asked with no model
  (`still`: a saved surface opened, Run, a refresh), or where reading the values fails or the layer holds no feature, it
  runs; matching nothing, it names the compared string values the layer lacks, and those it holds.
- A model's query or filter whose comparison of a string field (`=`, `IN`) has other readings asks the user first (above):
  the field's other values holding a compared one as a whole word ("Y X" beside "X", never "X" beside "X+", another
  category), counted in the answer's own scope (its filter and place, less the comparison) by one grouped query asked
  alongside it. Readings it counts none of there ask no one, nor does a field it groups by, a where that names the other
  reading itself (`= X AND <> Y`, `IN (X, Y)`), or a comparison under an OR or whose count fails. Asked once a
  conversation: a comparison whose readings an earlier question found asks no one, whatever was chosen
  (`MapResult.answered`). Asked again with no model (a refresh, Run, a choice, a saved surface opened), none is; a still
  session asks no one and records it (`unasked`). A field search (`describeLayer`) finding several fields tied says so,
  naming each (`neighboursOf`, `bestFields`; `tests/map-session.test.ts`).
- Results are handles (`r1`, row `r1/3`); bindings, clicks and the actions use handles, never retyped values or where
  clauses. A query names none: it is its layer and its own conditions, so it holds wherever it is asked again. "These"
  refers to what the last answer drew, else to the last query's result or action's target (`MapSession.drew`), and is
  asked by a value the model writes in its where, by the selection, for features a count kept or the user picked, or by
  an earlier result's definition, copied with a condition added: each listed result is told as copyable
  `queryFeatures` arguments, its inputs as they were set. A result its own count or top per group cut (`MapResult.cut: "query"`) says so, and that
  its definition is not its rows, to the model and under the answer (`counted.cut`, the kept line's "not its 10
  features"); one cut only to the rows a result keeps (`"cap"`) is everything it matched, and an action on it too. So no
  saved surface asks "X among the top 10": it asks on the user's selection, watching it (`tests/map-session.test.ts`).
- What a model would do by hand, the session does (`topFilter`): no paging. `topFilter` is the service's one query where it
  answers it (`LayerInfo.topFeatures`).
- A value between a statistics row's statistics, which no statistic is (one sum's share of another), is an Arcade column
  (`arcade`), worked out by the session on the rows the service answered and kept with the query, so asked again it is
  worked out again; ordered by one, every group is asked and the session orders and cuts them. Its row is typed by the
  fields its columns hold, a group's field and a date field's least or greatest, so a date is a date and a code has its
  name, never silently nothing. A feature query has none,
  as a value per feature is the service's. One that does not compile, reaches for data, reads a column the rows lack or
  fails on a row is refused while the model asked; asked again with no model, that row's value is blank
  (`map/src/arcade-columns.ts`; `tests/map-session.test.ts`).
- A result's rows hold exactly the columns its query asked for, read by name or, failing that, by the one name differing only
  in case; a column the service did not answer, or answered twice in another case, is refused naming those it did, never
  drawn blank (`rowsAsAsked`; `tests/map-session.test.ts`).
- Each answer that drew is carried in the next turns' history by a line in the Host's words, marked as such: the results
  it bound, by handle and description, and where it went. Every result a turn names is in its list of earlier results with
  its columns, so none is bound by guess; a reply's turn lists only the quoted answer's targets, the earlier results
  `replyScope` lets it use (`tests/map-turns.test.ts`, `tests/map-session.test.ts`).
- A reply reaches the model whole, so it is bounded where it is written: fewer sample rows or values,
  and the reply says so; only a sample row's cell is cut, marked with "…". Development warns of a
  reply over 16k characters (`modelUsage.longReplies`).
- A schema over budget drops its largest layers' field types, then field lists; never a kept field's
  meaning, never a cut. A layer not given whole is refused until that turn's `describeLayer` (by
  name or field-meaning search). A field means its alias, pop-up label and description, whether or
  not the pop-up shows it. What the pop-up shows of a feature, as the map's author set it, is said with the layer: its
  title and fields in order, never the object id, and nothing where the SDK would make it (`popupOf`; `tests/map-session.test.ts`,
  `e2e/tests/conversation.spec.ts`).
- Places are named, never drawn by a model; a user may draw one for a panel's Run. Geocoding is one unstored request per name: batch and `forStorage:
  true` cost credits (`map/src/port.ts`; `e2e/tests/conversation.spec.ts`). A saved workspace keeps what it answered all the same,
  a demo's shortcut to settle before a release (`HANDOFF.md`).
- View and paging rules come from the map, not constants (`tests/map-view-rules.test.ts`).
- Only a tool's reply is evidence that the map changed.
- Visibility is said, never assumed: showing a layer in a hidden group names the others it shows; a
  reply on a hidden layer says it is not drawn; no tool shows a layer it was not asked to.
- No answer silently keeps an earlier question's condition: what a query or filter keeps by an action's handle,
  a place or a copied where clause is told to the model and drawn under the answer (`MapResult.kept`;
  `tests/map-turns.test.ts`). A saved surface's opening query is no one's question and its own condition is
  kept from nothing; what the app showed, named by handle, is said as the app's.

## Decisions that can be revisited

- **No reasoning replayed to the ArcGIS Responses transport.** Encrypted reasoning is bound to its
  backend, and gateway affinity is a cookie our fetch omits (`credentials: "omit"`). 2026-11-29:
  without it, replay fails intermittently with `invalid_encrypted_content`; with `include` all runs
  passed (one failing window covered both). Kept off because the cookie is third-party (blocked
  browsers would need a resend-without-reasoning fallback) and `gpt-6-astra` emitted no reasoning to
  test. Replayed history is stripped (`stripReasoningFromReplay`,
  `core/src/model/arcgis-responses-model.ts`), so tool results must carry what the next round needs.
  An unmerged opt-in replay prototype exists; ask the author.
- **An accepted surface ends the turn** (`endWhen`): another round would add only latency.
- **An app's dependence on its map is not checked on load**; a saved surface that no longer opens is left
  out and said. Add a check once maps change under apps and one answers wrong silently.

## Gotchas

- A2UI v1.0 (`tests/a2ui-renderer-contract.test.ts`): bind with `{ "@path": p }` (v0.9 `{ path }`
  silently fails); `${path}` only inside `formatString`; Express uses `action=Event(...)`; Button's
  second positional argument is `variant`; unknown functions and dangling children render blank.
- macOS paths are case-insensitive: a schema file and its React half need different names
  (`table.ts`, `TableView.tsx`).
- pnpm only: a second lockfile loads a second signals copy and the renderer stops reacting
  (`tests/lockfile.test.ts`).
- Theme answers only through `--a2ui-*` variables; check them on `/dev/gallery`. The Builder's chrome has its own
  theme (`--builder-*`, `styles.css`), which never reaches an answer or the app it previews.

## Tests

Few, for what must hold: an enforced rule, pure session logic, an upstream contract; extend an
existing test rather than add one per incident. Browser behaviour: one Playwright journey per rule,
sign-in, model and services stubbed.

## Working

- Small vertical slices. Live results go in `README.md`, apart from automated ones; a fixed
  problem's story leaves the docs.
- Never claim it runs or tests pass without running them.
- Chrome and Host-drawn text are English; the app's conversation follows the user's language.
- A workspace is a chat to its user: "workspace" is the word of the code, the saved format and these docs, in nothing a user or a
  model reads. To a model, the chat is the conversation beside the map, so it is told of panels beside the map and of a conversation
  saved (`e2e/support/test.ts`, `tests/no-map-names.test.ts`).
- Commit or open a PR only when asked: target `develop`, end messages and PR bodies with `Generated
  with AI`, use the `ming8525` GitHub account. After a merge, sync `develop`, delete the branch,
  start the next one.
- Never commit `e2e/zz-live-*` scratch scripts or credentials; never change sharing to pass a run.
