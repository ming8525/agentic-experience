# Architecture overview (for review)

Rules and their reasons are in [`AGENTS.md`](AGENTS.md); running it and live results are in [`README.md`](README.md). This document covers only the structure, and what is not yet settled.

## 1. Goal

Users do map tasks through a conversation: query and summarise data, find and locate features, filter what the map draws.
The agent's answers are drawn with A2UI in the chat, and map operations land on the main map. Proven on small scenarios first, then extended;
run with real models on three maps (ChicagoCr, USA_FeatureLayers, USA Census states).

## 2. Three layers

| Layer | What it holds | Decided by | Where it lives |
| --- | --- | --- | --- |
| Capability | What can be done with "a map"; knows only layers and fields | Code | `packages/map` |
| Binding | Which web map (portal + itemId), what the app is for (intent), which catalogs answers may use | Builder | App definition |
| Data knowledge | Layers, fields, types, values | Read from the map at runtime | Not stored |

Of the map, an app stores only the itemId; its surfaces' queries name layer ids and fields, and that dependency is not checked on load (why: `AGENTS.md`, "Decisions that can be revisited").

```json
{ "id": "…", "version": 1, "savedAt": "…",
  "definition": { "title": "…", "map": { "portal": "https://…", "itemId": "<32 hexadecimal characters>" },
                  "intent": "…", "catalogs": ["chart", "format"], "starters": ["…"],
                  "surfaces": [{ "key": "…", "title": "…", "purpose": "…", "mode": "live",
                                 "data": [{ "id": "d1", "query": { /* queryFeatures' arguments */ } }],
                                 "ui": "<Express>", "watch": ["layerFilter"] }],
                  "layout": { "split": "row", "parts": [{ "map": true, "share": 60 },
                                                        { "tabs": ["…"], "share": 40 }] } } }
```

Apps are stored in the browser's `localStorage`, one key per app. To share one, the same JSON is stored as a Portal item; the format does not change.

## 3. Structure

```
apps/app ─→ builder ─→ runtime ─→ app-agent ─→ definition ─→ map, web ─→ core
            builder ─→ app-agent (drafts surfaces); app-agent ─→ a2ui, chat (depend on no other package)
            dependency direction checked by tests/boundaries.test.ts

apps/app    one deployment, one document: /login, / (home), /chat?webmap=… or ?id=… (a workspace), /chats, /apps, /?app=id, /build (no page links to it), no reload between pages;
            NavShell the navigation beside the first four, with New chat (NewWorkspace, choosing its map), HomePage, WorkspaceCards, WorkspacePage (the app's page on a map, new or saved, keeping it), SaveAsApp (its panels made an app), WorkspacesPage
web         sign-in (PKCE, the credential in the tab's sessionStorage, renewed before it expires), navigation (and asking before a page that would lose something is left), web map search and MapPicker (the user's maps as cards, on a page or in a modal)
definition  checking (parseDefinition) and storing app definitions; a saved workspace's record (workspace-record; its map workspace-map-state, conversation workspace-conversation and results workspace-results) and its store in IndexedDB (workspace-store), how it was last left beside it in localStorage (workspace-looks)
chat        the transcript and ChatView, shared by the app and the builder
a2ui        the only entry to the official A2UI v1.0 packages: catalog composition, send_ui (Express), surfaces, charts, tables (no official Table; shaped as a2ui#2674: columns with key/label, bound rows), the Filter control
map         port.ts the map interface; results.ts a result and the store, beside it result-inputs.ts (what an input is), handles.ts (r1, r1/3, d1), data-model.ts (/results, /inputs, /layers) and columns.ts (how a column is drawn, an answer read as asked); session.ts the session's contract, its tools, click actions and the map state each turn is told, put together from session/ (what a call names, inputs, the query, a layer's values, readings, moves, the selection, marks and sets shown apart, the filters' words; arguments, where clauses, terms and replies as text, asking nothing), each piece of state one module's, which alone changes it; arcgis/ the only place that uses the SDK: arcgis-port.ts the port over a web map, layer-info.ts what each layer is read as, queries.ts what is asked of a service, marks.ts what the session draws apart from the layers, map-tools.ts the map's own Home button beside its zoom
app-agent   the app's model at work, with no page: surface-kernel (capture, open, check, derive), app-agent and app-prompt (the app agent, which answers),
            surface-agent and surface-prompt (the surface agent, which makes saved surfaces), surface-turn (the harness both run on: tools, send_ui and its repair),
            prompt-rules (the rules both prompts share, written once), answer-checks (send_ui's checks), answer-catalog (the app's catalog, as the model is told it), surface-maker (one surface made or changed, for the builder or a panel saved as an app, its inputs tried), surface-change (what a panel changed for its app is to ask, and what is sent held to it), app-texts (one request for the words of an app saved from a workspace)
runtime     MapApp (workspace + chat, or the Design view), app-stage (one stage at a time on the map: its own workspace, the map reset around a Live run), chat-runner (one surface per turn), surface-panels (set out, marked, asked again),
            saved-surfaces (the layout opened, reopened), saved-workspace (a workspace's content to save, opened again, what is unsaved or lost), autosave (when it is written, and what stops it), saved-conversation (its conversation, kept, and taken back before its map), kept-answers (what a kept answer is held to), app-draft (its panels as an app, for its author to look over), surface-preview (a changed one shown before it is used), design-view (the draft's surfaces set out, kept while unchanged), arrangement (layout ⇄ dockview)
builder     BuilderPage: the builder conversation on the left (an app written whole with writeApp, its surfaces made into the draft, then changed part by part, each change undoable;
            surfaces drafted by the surface agent), the app itself on the right, in Design (as saved, arranged by hand) or Live (run afresh, never saved); AppsPage.
            Its agent: builder-agent.ts the turn, its tools builder-tools.ts, the surfaces they make builder-surfaces.ts, the app written
            whole builder-write.ts, what they share over a turn builder-context.ts. Takes only the app's page from runtime
```

The layers the session asks are the map's feature layers and each subtype group's sublayers (`queriedLayers`,
`map/src/arcgis/layer-info.ts`). A sublayer is its group's features of one subtype: asked of the group's service, its scope its
group's definition expression and its subtype (`TYPE = 3`), its codes' names its group's subtypes, selected and shown as a layer.
Its filter goes into its group's definition expression, each filtered sublayer keeping `NOT (<its subtype>) OR (<its where>)`, as
its group's layer view draws them all; that view's one place filter would keep every sublayer by it, so a filter on a sublayer is a
where clause alone (`LayerInfo.placeFilters`), refused otherwise naming a query by place instead.

What a service answers is read under the names the query asked by, at every `port.query` the session makes (`rowsAsAsked`, `map/src/columns.ts`):
its fields, groups, statistics and calculated columns, and a feature query's object id. Each column is found by its own name or the one name
differing from it only in case; the row holds those columns and no other. A column no row holds, or one two names could be, is refused,
naming the columns the service answered with, before any row's condition or label is read from it. The ArcGIS port names only the groups
it calculates (`EXPR_1`…). A service failing for a moment (a 5xx, 408 or 429, a
timeout, no answer) is asked once more after half a second, at the same place (`map/src/transient.ts`); what it refuses is not.

`topFilter` is one query where the layer's service answers the first features of each group (`LayerInfo.topFeatures`,
`supportsQueryTopFeatures`; the port's `queryTopFeatures`), each group's in order of its values; elsewhere the session asks the groups,
then each group's features.

A statistics query may add Arcade columns (`arcade`, `map/src/arcade-columns.ts`): each `{as, expression}` worked out on every row the
service answered, `$feature` the row with the Arcade columns before it, for a value between its statistics that SQL cannot ask. The port
compiles them with the SDK (`MapPort.compileArcade`, `map/src/arcgis/arcade.ts`, also the fake map's); the session checks what they read
against the row's columns before asking, and after, refuses a list, a dictionary or a failure while the model asked, leaving the value
blank when the app asks again. A row is typed by the fields its columns hold (`ArcadeRun.run`'s `fields`): its groups' fields, with
their codes, and a date field's `min` or `max` as a date, of its kind (`FieldInfo.dateKind`: a day alone or a moment with its offset is
a string, which typed as a plain date fails the whole row), the port giving the row a stand-in layer of them, never loaded; a bare row's
date is a number, so `Year` gives NaN, kept as nothing, and `DomainName` null. A statistic's column of a field's name stays untyped.
An order naming one asks the service for every group (up to `MAX_RESULT_ROWS`), then `sortRows` and the
limit. They carry no column format, as a calculated column does not.

When an app opens, the runner first puts up a turn-0 surface (`turn-0`): written by the Host, it lists the map's layers, and the starters are `ask` buttons. No model is called. A workspace has no author to write starters, so its are made from the layers (`runtime/src/ui/example-questions.ts`): the field a layer is drawn by (`LayerInfo.drawnBy`), a coded one, a date, a measure its pop-up shows, else an overview and what is in view.

An app's own page (`MapApp`'s `own`, any `AppPage` with nothing to keep) starts on the panels its layout names, the chat folded to `AskRow`, a row of the page's grid
over the workspace; with none it starts on the chat, and turns to it when the runner says none opened (`noneOpened`) and its user has not opened or folded it yet.
An entry of the chat that says a failure may carry it in the user's words too (`failed`, never saved): `AskRow` says those after the last entry shown
before the chat was folded. A click on an `ask` button is told to the page (`onAsk`), which shows the chat.

One turn:

1. The user writes a sentence.
2. The agent calls zero to N map tools. Query results are kept as handles `r1`…, selected and zoomed to on the map as they arrive, unless the model asks otherwise.
3. If needed, it calls `send_ui` once (A2UI Express); a refused surface is repaired and sent again within the same turn.
4. It answers in a sentence.
5. The runner makes this turn's surface: the model's components, with the results they bind (this turn's or earlier ones) as the data model, written as one message.

Clicking a button in a surface:
- `zoomTo`, `panTo`, `showPopup`, `selectFeatures`, setting or clearing a filter: run on the map directly, with no model. `panTo`
  (`zoomTo` at the view's scale, `goTo`'s `keepScale`) and `showPopup` (the web map's pop-up of one feature, the port's `openPopup`)
  are clicks alone: no model has a tool for them, as what they leave is the user's to look at. A zoom, a pan and a pop-up show only on the map; a filter set from the chat changes later answers, so a note goes into the conversation (not for a click in a panel, which marks the choice itself); a failure always does. A panel's button naming a whole result names it as the panel was drawn; the click acts on the result the panel shows there now, as a row's ref is read from the rows it shows.
  These notes are not in the model's dialogue history; each turn the model learns what the clicks did from the map state (filters, selection, what "these" refers to).
- `ask`: sent as the user's next message, a reply to the answer it was clicked in (`replyIn`), as Quote this answer sends one: the turn is told
  that answer and its handles, and "these" are its. A panel is quoted by its title, with the words of the answer it shows and the results it
  shows now; an answer in the chat by its own quote, or by its title where it has none (a saved surface opened there with no workspace, as headless). A
  surface no answer draws, as the opening's starters, asks with no reply.
- Any other action name is refused when the model submits the surface.

A value set per row (`a2ui/src/arcade.ts`): a tone (Badge, Heading, Field, Stat; ListItem's `titleTone`, `valueTone`, `badgeTone`; a
Table column's `tone`, named `columns[].tone` where it is checked) may be `arcade("<expression>")`, an Arcade expression whose `$feature` is
the row of the List template it is in, or of the Table, which resolves a column's tone against each of its rows, a cell with no value toned none. The SDK runs it
(`map/src/arcgis/arcade.ts`); the page hands that engine to the catalog (`pageCatalog`, and the builder's surface agent), and where none is
given an `arcade` value is refused. `send_ui` compiles each expression first (`SendUi.prepare`, as compiling is async), then runs it on
the rows it will draw (`app-agent/src/arcade-check.ts`): it must give a tone name for every row, never a colour, read only columns the rows
have and reach for no data. Drawn, it runs again when its row changes. The theme colours each tone (`--a2ui-tone-*`).

An answer showing several results may give each a `Section` (`a2ui/src/section.ts`), a macro: a title with the count of its rows beside
it, `shown / total` bound from the result its `rows` are and drawn only where it shows fewer (`Count`, `a2ui/src/row-state.ts`), then a
List of them or a child such as a Table. Rows bound from anything else, the layers included, have no count and are refused. Each leads
with a rule, which `send_ui` drops where nothing is drawn above it (`withoutLeadingRule`), as a panel does once it drops a heading
repeating its title.

Once a surface passes the checks, each List, Table or chart that draws one result's rows stands under a `NoRows` the Host puts in
(`app-agent/src/no-rows.ts`), and so does each part that shows a row of one by its place (the highest binding that result alone, so,
and holding no Heading: a Details of the feature selected, a Stat): while the result has no rows it draws, in their place, the line the
result holds beside them (`/results/<id>/none`, `noRowsLine`): what to select while it was asked on a selection holding nothing, else
"No results.". So a surface may bind the first row of a result waiting on the selection, refused for any other row it lacks. Neither it nor
`Count` is told to a model (`CatalogPart.writes`), and no model may bind that line.

A value is drawn as the map shows its field, also put in once a surface is accepted (`app-agent/src/field-formats.ts`,
`a2ui/src/field-text.ts`). Each result keeps how its columns are drawn beside its rows, never in the data model
(`MapResult.formats`, `columnFormats`): a field's coded values, else its pop-up's number format, else, for a number,
grouped from five digits; a group's as its field's; a count whole and grouped, a sum grouped, an average with up to two
decimals or its field's, a minimum or maximum as its field's. A property showing one column alone, or as a formatString's
`${…}` standing alone, becomes `fieldText`; a Table or Filter over a result's rows is given `formats`; a chart's
rows have their codes by what they mean (`fieldRows`). Each names a format by a key of letters, registered for the page
(`formatKey`), so a format's words and numbers are not the surface's own, which its checks read. A pop-up's places are the
most decimals shown, none trailing. The rows keep the values, which queries, tones and choices compare, and a value the
model formats itself is its own. Neither function is told to a model, which is refused both, and `formats` is the app's.

What a map's user sees of a feature is the layer's pop-up (`LayerInfo.popup`, read by the port from its template as the map's author set
it): its title, where each `{…}` is a field, and the fields it shows, in order, those of its fields elements left visible and those its
text names; never the object id, and nothing where the SDK would make the pop-up, as it lists every field. The schema says it under the
layer, with what it is for: asked about a feature with nothing named of it, a model shows these. `Details` lists Fields one under
another, each label beside its value, as a pop-up does, and holds Fields alone (`a2ui/src/display.ts`). A Table's column of a measure
may draw bars (`bar`), each as long as its value against the column's greatest, a cell of their own before its numbers; none where a
value is below 0 or the column is coded (`barFull`). Its user sorts it by a heading, up, down, then back to the query's order, by number,
a code by what it means, empty cells and a group of no value last (`sortedOrder`); the sort is the view's alone, never in the data model or what is saved, so a
model still orders rows by the query. A Stat with `before` shows its figure's change from it, an arrow and a
signed percent, with `amount` by how much first, drawn as its value's field is, in the tone `rising` gives a rise; a Meter a part against its whole as a bar and a percent. Both are worked out by
the renderer from numbers bound from results, never written: a number typed in is one no query asked, and would stay as typed
when the rest is asked again. A Stat's own number is its value bound alone, which the Host keeps as `now`, with its field's `format` (`field-formats.ts`).

A Link goes to a web page in a new tab; a Button acts. A value that is a web address whole, as a pop-up links a field
holding one, is drawn as a link wherever a Field or a Table cell shows it (`LinkedText`). A Picture shows an address, or,
with `attachment`, its row's feature's first image attached, small (a thumbnail, its place kept where a row has none) or
large. The schema says which layers hold attachments. The model writes only where it stands; the Host puts in the rows'
layer and each row's `objectId` once accepted (`withPictures`, `addresses.ts`), and the page asks the map
(`MapPort.attachedImage`): the attachments of every row drawn together in one `queryAttachments`, each image fetched by
`esriRequest`, so the service interceptor gives a portal-owned server the token as its header, drawn through an object URL
kept while the map is open (`mapPictures`). A url bound to a column whose held values hold no address is refused, and the
words checks read no number in an address.

The user's own hand on the map: a pan, the zoom and Home buttons (`map-tools.ts`; Home fits the extent the web map opens on to the room the map has now), and a feature clicked, which is selected as a row's zoom
would select it. The map draws nothing else, so its corners are the workspace's launchers'. Each turn is told which layers are hidden, whoever hid
them (`setLayerVisibility`, a tool and a click action, or a layer list's box).

A layer list is composed, never a component: the map's layers sit in the data model at `/layers/rows` (`data-model.ts`), a row each with
`layer`, `title`, `group` and `shown`, read from the port and asked by no query, so a saved surface keeps no query for them. The model
writes a List over them with `Check()` in its template; once accepted, the Host gives that Check the layers shown and
`setLayerVisibility` clicks (`row-check.ts`), as it gives one over feature rows the selection. A panel binding them is given them again
whenever a layer or a group is shown or hidden, whoever did it (`MapPort.onVisibilityChange`, `surface-panels.ts`); a surface drawn once,
as in the chat, is given the rows without which are shown, so its checks draw no box. A row's `zoomTo {layer: $layer}` moves to what the
map draws of its layer, the features its filter keeps or all of them, and selects nothing.

A legend is composed the same way: each layer's row holds its `legend`, an entry per class of its renderer with its `label` and its
`symbol`, an image the SDK draws when the map opens (`arcgis/legend.ts`, `MapPort.legend`), never asked again, as no tool changes a
renderer. The model writes a template over `$legend` inside one over the layers, with `Swatch($symbol)` (`a2ui/swatch.ts`), alone or
under each layer of a layer list; a nested template's relative path is read as its owner's array, then `*`, then the path
(`tree.ts`), so the checks know its items are legend entries. Visual variables (colour and size ramps), renderers with no classes
(heatmap, dot density) and pictures the service holds give no swatch. Between conversations (a new Live run, leaving Live) the Host
resets the map to how it opened (`MapPort.reset`, `runtime/app-stage.ts`).

Workspace (`Workspace.tsx`, `ui/workspace.ts`): the map is always there and cannot be closed; answers can be set out as panels around it (dockview).
An answer in the chat never changes; a panel has a key, the key shows what was put there last, and each panel has its own surface. Where the panels sit is the
workspace's layout (`WorkspaceState.layout`, the same `LayoutNode` an app stores), the one truth: dockview only draws it (`fromJSON`, reusing open panels and
keeping each group's tab), and the user's drags, resizes and closes, and any size dockview could not keep, are read back into it. A panel the hand put
where it is carries a mark (`Panel.byHand`, in the order the hand put them) that goes with it, closed or set out anew, until the model moves it. Where a new
panel goes is the Host's, beside the panel last brought forward; bringing one forward is an event the view hears (`Workspace.onFocus`), never state. Panels and their layout belong to the current conversation and are cleared when it resets. A panel and the map have least sizes
(`LEAST_PANEL`, `LEAST_MAP`), so a split never crushes one. A layout is kept in shares and drawn in pixels: where it cannot be drawn with every part at its least
size, as in a narrow window, beside an opened chat or with many panels, it is drawn fitted, neighbouring panels made one tab group along the way it
overflows (`fittedLayout`), again whenever the workspace is resized; what still cannot fit draws its least sizes smaller (`leastWithin`), so no part is pushed
out of the workspace. A fold is only how the layout is drawn (`WorkspaceState.drawn`), never the layout: it unfolds once there is room, a turn is told both,
and in Design the app card names the surfaces shown as tabs only there. A click that only shows another tab of a folded group changes nothing; a drag is the
hand's, and what it leaves, folds included, is the layout. A panel is a size container its surface fits: rows wrap, and the panel's one chart or table takes the
height left beside the rest (`data-fill-height`, `a2ui/fill.ts`), a table scrolling under its header, unless the chart's component or spec gives a
height; every chart refits its width when its container changes size, a sash drag included. Every page has a workspace: narrower than 1024px, by a
container query on the app's own width (the builder's preview narrows it), the chat is a drawer over the workspace's right instead of a column,
and the workspace keeps the whole width; never in Design, which has no chat. The workspace frame is its own stacking context, so dockview's sashes
stay under the drawer and the tab that opens it. A placed answer's note in the chat is a button showing its panel (`workspace.show`: a dock
unfolded, a launcher opened), closing the drawer when it is one.

Two containers only arrange, so a surface stays data and Express. To the author and every model they are a dock and a launcher; the code
and the saved format call them a pane and a controller. A pane (`{tabs, pane: {shown, collapsed?}}`) is a tab group drawn with no tabs: dockview draws its group
headerless, and each of its panels draws the pane's icon rail on its side away from the map (`mapSideOf`), so it always shows one; a click on the icon
shown collapses it to its rail by the user's hand, read back at the size it had, so never in the layout (`Folds`, `Workspace.tsx`); it folds like a tab group, a pane still, and its rail
adds to its least width (`PANE_RAIL`). It may hold one panel. `shown` and `collapsed` are how it opens: set out anew, the page folds the panes that open
collapsed, or that the user's hand left folded (`Workspace.drawing`) until a turn says again how they open, and a layout read back keeps each pane's
`collapsed` (`withDockOpenings`). The map's group takes the room a split gains or loses first (its dockview priority, set in `holdMap`), so a folded pane
gives its room to the map wherever it is. A pane at a side of the root row is at the app's edge, full height (`edgeDockOf`): `{edge, collapsed?}` places
into it, made as the outermost part on that side if there is none (`withPanel`), or, for a panel already there, shows it and opens the pane as asked
(`movedPanel`), as `{tabWith}` of its own pane does. An app saved with sidebars (`edges`), which this replaced, is refused. A controller (`controllers: [{corner, keys}]` on the map node) takes no room: dockview never sees its keys, and the
map's own panel draws its icons on that corner and the one panel open over the map. Its surfaces open with the app, folded; which one is open, like which
panel a pane shows after opening, is the user's and never in the layout (`sameLayout` ignores it), kept only by a saved workspace (`Workspace.hand`). Read back from dockview, a layout gets the controllers from the
workspace (`withOffGrid`). A key in a controller is the workspace's like any other: placed again it stays, and opens; nothing is set beside it, and it
has no size. Every `at` (`place.at`, `arrangePanels`, `draftSurface`, `arrangeSurfaces`) also takes `pane: true` with a side, to
start a pane there (others asked in the same call with the same `at` join it), `{tabWith, pane: true}` to make an open panel's group a
pane with this one, `{tabWith}` of a pane's panel to join it, and `{controller: corner}`, made on that corner if there is none; a move
out is any other `at`; into a pane, `collapsed` says how it opens. `checkPanelAt` names the open panels, the panes, the app's edges and the corners when it
refuses; both agents are told what each place is (`CONTAINER_USES`), with no order among them: which fits is theirs to choose for each app. A panel's icon is its saved surface's, from the Host's set (`SURFACE_ICONS`, drawn from `SURFACE_ICON_PATHS`), or the Host's pick from what it draws.
Surfaces (`definition/app-definition.ts`, `app-agent/surface-kernel.ts`): a chat answer, a workspace panel and a saved surface are one `Surface`, how it
is made rather than what it showed — `data` (`[{id, query}]`, the queries behind its bindings, its own ids d1…dn in order, apart from the session's results r1, r2… that a drawn one stands for through `held`), its Express (`ui`), what it is asked again
on (`watch`: `"layerFilter"`, `"view"`, `"selection"`) and its `mode`: a `slice` is drawn once in the chat, a `live` one in the workspace and made again on what it
watches. A saved surface (`SavedSurface`) is a live one that needs nothing outside itself, with a key, a title, a purpose and an
icon, stored with the app. In a conversation a drawn answer is a `ConversationSurface`: the live surface it draws, captured as it is drawn
(`live` when placed or opened from a saved surface, else `slice`) with the session's result each of its data stands for (a `HeldSurface`), and the
messages it was drawn with, from which the results it binds are read. A panel (`Panel`, `runtime/ui/workspace.ts`), drawn by a `SurfaceRenderer`, holds
that same `Surface` and keeps only its own: its key, title, view, icon, where it first went, the Host's note, the results it shows now and where its
view holds their data. What it is asked again on is read from its surface and those results (`watchingOf`): only a live one is. A panel's surface, as the
turn sees it by handle, is again a `HeldSurface`. The kernel is the one place that captures a
surface from a drawn one (`captureSurface`, `capturePanel`), opens one again with no model (`openSurface`), checks what a saved surface may not hold and
makes it (`captureSavedSurface`, the persistence gate), and derives a new surface from a change to a panel's current one (`deriveSurface`);
`tests/boundaries.test.ts` keeps opening and capturing there. The author asks for surfaces in the builder's conversation; `draftSurface` runs the
surface agent (`surface-agent.ts`) once per surface asked, side by side, each on a session of its own that moves nothing, given the definition and a brief the
Host builds (`SurfaceBrief`): the builder's instructions, the author's own words that turn, a planned surface's plan entry,
the values its fields were read to hold and an answer the author referenced from Live, as the kernel makes it again (`surfaceStart`:
its data and Express, or in words where they held a handle by row or features, object ids, a found place, and what it watches), never the builder's transcript. Its `send_ui` carries the surface's `data`, its `ui` and its `key`, `title` and `purpose`, so a saved surface is one model request: the
queries are asked through the run's own `queryFeatures` (a layer to describe first, a value the layer lacks, refused as a call would be) and the surface
opened as the app will open it (`openSurface`). It is refused unless it makes a saved surface: the results it binds and the queries they depend on,
renumbered d1…dn in order, and the Express the model sent, with nothing that holds only on the day it was made — a number in the words that the queries do
not ask, a comparison with a fixed date or an input starting at one, features (by a button or a where clause) or a row chosen by id, a found place.
Each surface accepted is measured on the results it opened with (`measureSurface`) and on its words bound to no data (`measureProse`): one that matched
nothing, holds a single value, is mostly empty or says more than about one sentence is advised so, once, by handle and column or by its words
(`SurfaceRun.advise`); words a later surface of the app says as an earlier one does flag it once the call's surfaces are all written (`repeated`); the run goes on with it kept, and what the agent sends next, if accepted, is made instead, or
it answers in a sentence and the first stands. Each surface is written to the draft as soon as it is made, the turn's writes one change with an Undo, and Design opens each as it lands (`runtime/agent/design-view.ts`).
The turn's build card (`builder-changes.ts`) is drawn as the first surface starts, a row each, Making… until the Host sets what its making returned: made,
fixed, still flagged or not made; once the turn ends, it takes the change's parts and Undo. A row of a surface that opens shows it in Design (`Workspace.show`).
Once the surface agent's call ends, the Host tries the saved surface's inputs, if it has any (`app-agent/surface-trial.ts`): it opens it again on a still session of its
own, with a feature selected there where a query is on the selection (`MapSessionOptions.selected`, never the map's), and asks again what Run would, with
the first and last values its AttributeInput offers, the most common value of the field it types in (and its first letters for the values suggested), its field's least and greatest
for a number or a day compared (each set to match), and a rectangle
around a feature for its Draw (`MapPort.shapeAround`), within `MAX_TRIAL_QUERIES` and `TRIAL_MS`. Only where the sample is sure to match (on the query's own
where and filter, adding nothing) does matching nothing count as a problem, and failures and those are the row's lines alone, which no turn reads;
everything tried is development's record (`.trials`), which the task evaluation keeps per app.
Surfaces made with one still flagged do not end the turn: the builder gets one round, its reply each one's measure, whether the agent sent again or kept it
and why, and the plan's `shows` for it; the next surfaces written end the turn whatever they hold. What is still flagged then is listed on the card with Try
again, a builder turn in the Host's words, and Remove, a change of its own with no model, while the app holds it as made and no later turn made it again:
a surface open and unchanged stays as it is and only those added or changed are made (one gone is taken away, as no user closed it); a write while in Live
is shown in Design, the Live run thrown away. The same round, shared, tells the builder what the app's surfaces do not let its users do, read by the Host
from how each is made (`app-agent/surface-interactions.ts`): find a particular feature (a box to type in, rows zooming to or selecting their feature), narrow what is
counted (a value picked, a Draw, a Filter), inspect what they pick (a query on the selection, or watching it), orient (watching the view, the map's layers, rows
zooming to what a group counted). Each kind is told once a builder conversation, kept by the runner and never in the builder's history; the builder asks
the author, recommending a surface, or says why the app does without one (`declineInteractions`); a surface the author did not ask for, new or changed, is
refused for the rest of that turn but on keys still flagged (`unaskedSurfaces`), and written in the turn after they answer. Every card of a change to the surfaces says what they
let their users do and what not, with that why (`coverageLines`), or a note when there was no change to show it on. All written, the builder's turn ends there, its words
the app's assistant's (`endWhen`); two new ones that choose one key are kept apart by a suffix. When the app opens, the runner opens the layout's saved surfaces
(`saved-surfaces.ts`): it reruns their queries in order (no selection, no zoom), compiles the Express again through send_ui's checks, and sets them out
together as the layout says; one that fails is skipped, with a note, and the next turn is told. The layout is ours, not dockview's: splits with
whole-percent shares, tab groups of surface keys, the map once (`definition/layout.ts`). A new surface goes where the builder put it (below); the author, or
the builder, then arranges it in Design, and what their hand leaves is read back as the layout, keeping only the app's surfaces, with no model
(`runtime/ui/arrangement.ts`). In Live their hand changes nothing of the app. It is set out with dockview's `fromJSON` reusing the open panels, so the map
is never mounted again. A saved surface not in the layout is on demand: still the app's, opened only when a turn opens it by key. From then on they
belong to the conversation like any other panel; a user's changes are not kept.
A panel closes by the user's hand: its tab in a tab group, its header in a dock or a launcher (`Workspace.tsx`). The workspace keeps the closed key's
slot with the answer it showed (`ClosedPanel.from`), never its data; placing on the key ends it, so a replaced panel is not kept. It opens again as it
was made, on the map as it is then, never as it was: a turn's `send_ui` takes `reopen: key` instead of `ui`, and the agent makes it again, from the app's
definition when the slot drew a saved surface (`Panel.saved`), else from the surface the turn was told for the slot (`capturePanel`, in `closedSlot`),
whose data are asked again in order by the kernel (`openSurface`). With no model, the chat's note of an
answer placed on the key does the same (`ChatRunner.show`, `SavedSurfaces.reopen`), at once, like Run, while a turn runs or not; a turn that then
places on the key replaces it as on any key. Its words were held to its queries as it was placed or changed (`panelProblems`). Under every chat answer the Host
draws what its queries counted (`MapResult.counted`, worded by `conditions.ts`, drawn by `ui/conditions.ts`, folded under its heading), the answer that placed a panel
too. A panel draws none, its title and labels saying what it shows: its queries name no earlier result, so nothing of one is kept by
handle. A model's query or filter comparing a value that has other readings in its scope
(`neighboursOf`) makes no result: the session hands the question to the turn (`onQuestion`), which ends, and the runner draws the Host's
card in its place (`ui/reading-card.ts`); a choice is the user's next message in the Host's words, marked so (`chosenWords`). Asked again
with no model (`requery`, `choose`, `replay`), a query asks no one; on a still session it records the question on its result
(`unasked`), and the builder holds that surface on its build card row until its author chooses.
A turn carries the conversation's last sentences (`transcript.dialogue()`, never a tool reply), and with each answer that drew, a line in
the Host's words, marked `[Host: …]` so it is not read as the model's own: the results its surface bound, by handle and description, and
where it went, a saved surface or a panel (`drewText`, `chat-runner.ts`); an answer that is a surface alone is carried by that line. The
columns are in one place, the map state's list of earlier results (`describeState`): the latest eight and every result the turn names by
handle, in its history or a key's slot, each with its columns; a reply lists only the answer's own.

Each turn reads the app and the conversation once (`AppState`, `runtime/agent/app-state.ts`, a snapshot and not a store) and is told each
key once (`turnSurfaces`, a `TurnSurface` each, which `app-prompt.ts` only formats). A key is a slot: open as a panel or closed by the user, it
shows what was last placed on it, and placing on it replaces that, so no earlier instance is told; an open panel's data and ui follow it, for a
change. A saved surface is the app's definition, always told by key with its title and purpose, and how it stands is read from the slots alone:
a panel, closed by the user, did not open with the app, or not opened; with no workspace, as headless, where it opens only in the chat, in the
chat. Closed panels of the conversation's own are told to a bound, the earlier ones counted; a saved surface's key always is.
Each turn is also told that opening one that answers is preferred to drawing its own, a preference and not a rule;
`send_ui` takes `saved: key` instead of `ui`, and the agent makes it again inside the turn (one that no longer holds is refused to the model, which can
answer otherwise) and puts it under its key. A surface the model draws and places on a saved surface's key is that panel's latest, as on any key: the key's entry in the
turn says "from saved surface" only while it draws that saved surface (`Panel.saved`), and otherwise gives the slot and the saved surface whose key it is. Saved
surfaces name layers by id, so an app moved to another map is written without them.
An answer reaches a panel one way: the model gives `place {key, title, at?}` in `send_ui`. `at` is a side of the map or of an
open panel with the share it takes, or a tab beside one (`PanelAt`, checked by `checkPanelAt` against the layout as the turn runs; a part closed meanwhile
places it as if no `at` was given). An opened saved surface takes `place {at}`; a key already open moves with `at`. `arrangePanels` moves open panels, or gives
one a width or height (a percent of the nearest row or column holding it beside something else, `resizedPanel`), during the turn, all or none, and replies
with the arrangement that follows (`Workspace.arrange`), saying that the shares are as asked and least sizes may draw a part larger. The Host decides: only while the page is wide enough and the surface binds a result;
otherwise it stays in the chat. An answer shows in one place: placed, the chat keeps only its words and a note that it was placed, under
the title it was placed with (`ChatRunner.placedAs`), a note that shows the panel on that key, opening it again once closed, and the surface never
comes back to the chat, closed or replaced. Each turn the model is told which panels there are (key, title, bound results), which the user closed,
the layout as text (`describeLayout`: `row(map 60%, tabs("a", "b") 40%)`), and which panels the user's hand put where they are; that lasts the conversation, until the model moves one.
A turn may change an open panel instead of drawing it again: it is told each panel's data and Express by the handles it shows (`capturePanel`, from what
the panel shows now), and `send_ui`'s `change {panel, data?, title?}` gives new queries by those handles (`data: [{id: handle, query}]`), new `ui` binding
them, or both. The kernel maps the handles to the surface (`deriveSurface` with `held`), refuses in the model's handles (a handle the panel lacks, ui binding
any other result, checked before anything is asked, so it is never taken for a result just made), asks each changed query through the turn's own
`queryFeatures`, keeps the results of the rest, and opens the surface through every check, the panel's `watch`
kept (a change that breaks it is refused). What the new answer's results keep is said under it. The result is a new answer on the panel's key, with its own
surface and data model; the earlier one goes back to the chat as it was. Preferring a change for a variation is a preference in the system prompt, not a rule.
A panel draws a surface of its own id, never a chat answer's, so a click names the panel and nothing put into a panel reaches the chat. It draws it
less a top Heading that only repeats the title its header shows (`withoutTitle`, `a2ui/src/tree.ts`), and a rule that leaves first; the answer, what is captured and saved, keeps it. A change that kept the
Express is put into the open panel in place (its new results where the drawn answer bound the old, `surface-panels.ts`); anything else is drawn afresh.
Every panel is asked again with no model, on what it watches, at its Run or, a plain one, as it is closed and opened again, so `send_ui` refuses, as it is placed or changed, what it would get wrong once it is (`panelProblems`): words
stating a number its queries do not ask, and a button naming a whole result the panel does not show, or a row (`rN/k`) or features by handle or id, whose condition keeps the filter
and place that result was asked under. A chat answer, or one drawn with no workspace, is not held to it, as it never changes. A fixed
date, a found place and object ids in a where clause hold for the conversation, and only the persistence gate refuses them. The refusal of a number says where it goes instead: bound
from a result where the words follow the results, the chat's sentence where they record what was seen, and never made asked by a condition the user did
not ask for. A query's `num` is a cap, not a count: words stating it ("up to 10 of 6") are refused, there and in a
saved surface, unless another of its arguments asks the same number, and the refusal names the result's `shown` and `total` to bind.
A live surface, placed, changed, drafted or opened, whose results are asked on the selection or in the view is refused unless its `watch` or a Run asks them
again (`watchProblem`): it names the watch to give, or, where other results are not asked on it, a Run or separate surfaces. A chat answer is asked once.
Panels that watch the filter: when `send_ui`'s `place` has `watch: ["layerFilter"]`, whenever the layer's filter changes (by the model, a click or any later entry point;
the event comes from the map port), the runner asks the panel's results again with their original arguments under the new filter, as new results (a result never changes), put where the surface bound the old ones.
While the map has a filter, the Host says it once, in the box at the map's bottom right (out of the way of what the map shows), not on each panel: a layer each, in its own words (`MapSession.filters`: the where clause by field labels and values, and its place), never the web map's own expression, each with a clear that runs `clearLayerFilter` with no model (`MapHeld`, `AppPage.tsx`), each a line cut to the box's width with the whole on hover; a launcher on that corner stands above it (`--map-held-height`). A panel may bind `/results/<id>/filter`, which names the filter as the model described it (`setLayerFilter`'s `description`), or the result or row it was set by (`RowCondition.label`), else its where clause (`MapResult.layerFilterWords`), and is empty without a filter; the chat's answer does not change. Only results queried inside the layer's filter
(no ignoreFilter) can refresh this way; otherwise `send_ui` refuses.
Panels that watch the view: `watch: ["view"]`; when the map comes to rest on a new extent (the port's `onViewChange`: a pan, a zoom or zoomTo) the results are asked again for the current view;
only results queried with `spatial.view` are accepted. A panel has one refresh at a time; changes meanwhile keep only the latest.
A zoomTo or panTo clicked in such a panel (a row or a button) only selects and leaves the view (decided by the surface the click came from, without the model); otherwise the panel would refresh on its own click and keep only that row.
Panels that watch the selection: `watch: ["selection"]`; whenever the selection changes, whoever changed it, the results asked on it are asked again.
A query is on the selection with `selection: true` (the queried layer's selected features: its where clause and `<id field> IN (…)` of what is selected then)
or `spatial.selection: "<layer>"` (those features as the source's shape); the result keeps what the selection held (`MapResult.selection`), so `isCurrent`
compares it, and with nothing selected the query is `1=0`, no rows, so the panel stays on the selection rather than failing. A query on the selection never
changes it. Only results queried on it are accepted. What selects in it (a Check, `selectFeatures`) refreshes it as any selection does, so it narrows
to what is selected; a zoomTo or panTo clicked in it moves the view and leaves the selection. This is details of what is picked without a details component: a list with
Checks or select buttons in one panel, the picked features in another, and the user's clicks on the map drive it the same way. A saved surface keeps the query,
never ids, so it means the selection whenever it opens; the author's draft, made on a still session with nothing selected, is not flagged empty for it.
Selection: the map has one, a set of features per layer (`MapSession.selection`), held by the session and drawn by the SDK's
`view.selectionManager` through the port. Whoever changes it goes through the session's `select`: the user's click on a feature replaces it and
a click on empty map clears it; a button's zoomTo replaces it; a row's Check adds its feature or takes it out; the model's `queryFeatures` and `zoomTo` replace it with what they found, or add
to it or leave it (`select`), and `selectFeatures` replaces, adds, removes or clears by object ids, a row or a result. Each reply says what the
selection held before. A query asked again by the Host (a panel's refresh, a saved surface opening) never changes it. When a panel is set out, the Host gives its tables and Filter controls that bind a result's rows a `selected` binding
(`/results/<id>/selected`, never written by the model) and marks the matching rows when the selection or the filter changes (a table also scrolls them into view); the chat's answers do not change.
Marks and sets shown apart (`session/marks.ts`) are the map's too, kept as the selection is: one state in the session, changed by a button, the
model's `markFeatures` and `showOnMap` (add, remove, clear) or a clear over the map, each reply saying what they held before, and listed in each turn's map
state. A mark is a feature pinned with the Host's name for it (its pop-up's title filled from the feature where it names fields, else its `displayField`, else its layer and id); a set is a statistics
row's or a result's features found once when shown (`featuresOf`), by the handle it was shown from, in one of `SHOWN_COLORS`. The port draws both whole
(`setMarks`, `setShown`) on graphics layers of their own under the place found (`arcgis/marks.ts`); a mark's name is on a layer apart from its pin, as a
name needs the map's fonts. The box at the map's bottom right says them under the filters (`MapHeld`), each with its clear.
A row's checkbox (`Check()`, `a2ui/src/check.ts`) is that selection a row at a time: the model places it in a List template over a feature result's rows,
and once the surface is accepted the Host gives it the same `selected` binding and its clicks, `selectFeatures` adding or removing the row's feature
(`app-agent/src/row-check.ts`, through `send_ui`'s `complete`, which also gives a Filter its clicks). It is refused in an answer that stays in the chat,
which never changes and so could not show a click; where the chat draws one anyway (a saved surface opened there with no workspace, as
headless), the selection is not given to it, and it draws no box. A2UI's own CheckBox writes its value into the data model, which is the Host's, so it is not in the catalog.
The Filter control (Experience Builder's Filter widget, but with options from the data): its options must be the rows of a statistics result, plus "All". What a click does is put in by the Host when the surface is accepted
(`setLayerFilter` by the row's ref; "All" is `clearLayerFilter`), never written by the model. The current choice is the option whose row condition the layer's filter equals exactly
(`MapSession.chosenRows`), and "All" when there is no filter, whoever set it, shown only in a panel: in the chat, which never changes, the Host
gives it no choice, and its options are plain buttons with no pressed state. It replaces the layer's filter; conditions are not combined.
A surface with a Filter or `setLayerFilter` cannot use `watch: ["layerFilter"]`, or one click would refresh it down to a single option.
A panel may let its user set what it is asked with, with no model, as a form would (Experience Builder's Query widget asks for values the
same way): a query follows an input by a name of the model's, `inputs: { <name>: ... }`, and the surface places one control for each name
(`a2ui/inputs.ts`). An input is a value of the query's own field, `{ field, operator }`, its operators named as Experience Builder's SQL
clauses are and its conditions written as `jimu-core`'s `sql-utils` writes them (`is`, `isAnyOf`, `contains`, `startsWith` on a string
field; `is`, `isAnyOf` on a coded one; `is`, `isAtLeast`, `isAtMost`, `isBetween` on a number; `isBefore`, `isAfter`, `isBetween`,
`isInTheLast` on a date, a moment with its offset taking none), whose condition the session adds to the query's own where, so it stays
inside the layer's filter: one value or several compared as they are, a text upper-cased and matched in `UPPER(<field>)` with quotes
doubled and a LIKE's wildcards escaped, so it is only ever a value; a number checked as one, from and to in order; a day checked as
`YYYY-MM-DD`, a date-only field's compared as a `DATE`, a moment's by the `TIMESTAMP`s bounding the day in UTC, as the session reads dates.
`isInTheLast` takes its `unit` from the query (days, weeks, months, years) and its count from the user, and the session works out the
moment back from when it is asked, a month by the calendar, rather than EXB's `CURRENT_TIMESTAMP` arithmetic, which a hosted service and
another write differently (`inputCondition`). How a user sets each is the result's (`ResultInput.editor`: `pick`, `picks`, `text`,
`number`, `numbers`, `date`, `dates`, `count`), so the panel draws its editor and the trial samples it. Or a value the user picks of another layer's field, `{ spatial: { layer, field } }`,
those features the query's place, as a spatial source by layer and where would be; or the shape the user draws, `{ spatial: { drawn:
true } }`. A query has one place, its `spatial` or one such input. With nothing set it is asked without it, as the model's own call and a
saved surface opening are, or with the value it starts at (`initial`), which a model's call refuses where no feature holds it there
(`refuseUnheldStarts`, naming those that do) and one asked with no model takes as it is; the result keeps what it ran with (`MapResult.inputs`, `ResultInput`), and `MapSession.askWith` asks it
again with what is set (`UserInputs`, by name). The surface draws an AttributeInput for a value and a Draw for a shape, by name, and a
Run where several are set before asking; a panel gives each where what is set is kept, `/inputs/<name>/value` of its own data model,
starting at what the result ran with, and Run an event whose context binds every input, so a press sends what is set then
(`withInputs`, `app-agent/surface-inputs.ts`). With no Run, each control is given an event binding its own input alone (`atOnce`):
a value picked or ticked sends it, a box left changed, a Draw's distance set, and the panel asks once a shape is drawn or cleared
(`askedDrawn`, at the distance last asked with), so the queries following the others are left as they are. An AttributeInput is
set as its queries compare the field (`kind`, the input's editor): a dropdown of the values to pick, or a list to tick several, which the panel puts at
`/inputs/<name>/options` as it is set out and asked again (`MapSession.inputOptions`: the field's in the query's own where and the
filter it ran inside, at most `MAX_OPTIONS`, each with its count, in order of their words; another layer's inside that layer's
filter); or a box to type in, Enter in it sending what Run does; or a number box, a day, both from and to, or a count with its unit,
Enter sending what Run does, and with no Run a range asking once both bounds or neither are set. The Host runs it as it runs a refresh, the panel's note saying what is
set in the Host's words (`ResultInput.text`), and nothing until something is. With a Run, a pick alone asks nothing: what is drawn is
always what was asked, and the note says with what. The chat's copy is given neither and draws neither. Every name a shown query follows needs
its one control, of its kind, every control a name some query follows, and one name is followed one way, its initial too
(`inputChecks`). A Draw's tool asks the map to let the user draw (`MapPort.draw`, the SDK's sketch on a layer of its own, a click
selecting nothing meanwhile); the panel keeps the shape under its key and the input's name, drawn on the map until it is cleared, drawn
again or the panel is drawn afresh, and puts its words at `/inputs/<name>/drawn`, which the Draw shows. Run sends the Draw's name, and
the panel gives `MapSession.askWith` the shape it holds (a geometry never passes through the data model). Where the queries drawn
within name a distance from it, all one (`inputChecks`), the Draw starts at it and keeps the user's own at `/inputs/<name>/distance`,
in their units; Run sends it, and the session asks with it in the query's place, keeping the query as it named its own. As typing in a
box pauses it sends `suggest` with its name and the text, and the panel puts at `/inputs/<name>/suggested` the field's values matching
it as the query would, most common first, inside the query's own where and the filter it ran in (`MapSession.suggest`), the latest
typing's alone and none on a failure, as they are only advice; the box offers them as a `datalist`, and one picked sends
what Run does. The view and the selection
are taken at Run rather than followed: a query within the view or on the selection already takes them as they are when asked
(`MapResult.view`, `MapResult.selection`), so a panel that does not watch them asks again at a press of Run, alone or beside other
inputs, those of its results that took one which has changed since (`isCurrent`); its event carries nothing for them, as the map is the
user's. Until then its note says the view has moved or the selection changed since, which Run takes (`sinceNote`); not in the builder's
Design, whose buttons answer nothing (`pressable: false`). A view only given more or less room, its center kept and its width, height or
both changed by different factors, as when panels are set out beside the map after it was asked, has not moved; a zoom keeps the center
and the shape but not the size (`movedFrom`): the Host asks those results again at once, as no user moved it.
Where a new panel goes without `at` is decided by the Host from its content, on the layout (`placedNew`, `ui/workspace.ts`): one with a table goes below the map
(shrunk to its content when that is short), others to the right. The next on the same edge splits the largest panel there (stacked down the side, side by
side below) while both halves keep a quarter of the workspace; past that it becomes a tab beside the panel last placed.

Builder questions: the builder asks the author only what it cannot reasonably decide, with `askAuthor` (`builder-ask.ts`): one to three questions, each a
recommended choice and one to three others, drawn by the Host as a card with an Other… row that focuses the composer. One question asks at a click; several
are chosen one each, kept by the runner, and sent together in the Host's words. The builder's model has no `send_ui`: every builder surface is the Host's.

Builder writes: every write tool runs the save-time checks, and keeps each catalog a surface draws with (`catalogsDrawn`). An app is first written whole
(`writeApp`): its parts at once, then the surfaces it opens with as they are made; the part tools (`setIntent`, `setGuidance`, `setTitle`, `setCatalogs`,
`setStarters`) refuse until the draft is written for the open map. A new surface opens where `draftSurface`'s `at` says, else where a new panel goes
(`surfaceAdded`, a table below the map); `arrangeSurfaces` moves, resizes, takes out of the opening layout or puts back the app's surfaces, all or none,
held to `checkLayout`, and replies with the layout. Each builder turn is told the layout (`describeLayout`), and a change's card shows it, by title. The surface agent's still session, and the one each builder turn reads values through, offers only the tools `OFFERED_STILL` names
(`map/session-tools.ts`): nothing that changes the map or finds a place; a click is refused, and the user's clicks on the map select nothing. Each is let go when its work is done.
Design and Live (`BuilderPage.tsx`, `runtime/app-stage.ts`): the app is shown in one of two modes of one pane, switched by the Live toggle in the header (off is
Design), and the map is not mounted again for either. Design is the app as it will be saved: the draft's surfaces set out as the app opens them (`runtime/agent/design-view.ts`), with no
conversation and their buttons answering nothing, drawn muted, in a workspace with the pane's whole width, as near the app's own as the page allows, since a layout is kept in shares. How the surfaces are set out is said on the app card above the builder's conversation (`builder-app-card.ts`, from `MapApp`'s `design.onStatus`), a row per surface: being made, opening with the app, shown as a tab only here, or failing, and why, clear of the map. What the author's hand arranges in Design (a drag, a resize) is the app's layout, written with no model and no card; a Host placement, a pixel's rounding or a
click inside a panel or the map is not. A surface the author's hand closes, or the builder takes out (`arrangeSurfaces`' `onDemand`), is on demand,
never deleted (that is `removeSurface`): the app card lists the on-demand surfaces, each made with no model to show whether it still opens (one that opened is checked again only once the surface,
the map or the catalogs changed since; one that did not, on every entry), and
the author puts one back in the layout by hand, a layout change like a drag. Live runs the app as a user would: a new
conversation from the draft each time it is turned on, on the map as it opened, with the app's chat open in place of the builder's (`MapApp`'s `chatOpen`;
either closes it, keeping its conversation). Leaving it, by turning it off, by referencing an answer (back in
Design, in the builder's composer) or by a builder write (shown in Design, never merged into a running Live run), throws the run away at once, a turn running included, and resets the map. Each mode is a stage with its own workspace; the
next starts once the one before is let go and idle: let go, its turn is abandoned and its session drops whatever a tool still running would do to the map, so
nothing it left can answer into the next.

Saving a workspace (`runtime/agent/autosave.ts`, `saved-workspace.ts`, `definition/workspace-record.ts`, `workspace-store.ts`): `SavedWorkspace.onEdited` tells each change of what is
kept, by comparing it with what was last seen. The autosave writes a second after the last one, or as what is being asked ends, under the signed-in owner; what changes as it writes is
written after it. It belongs to the page, not the run, so the record is one whatever the map does. The store refuses a write over a record saved or deleted since this page read it, by its `savedAt`; a rename leaves that, and
is read as the record is written. An input set and not run is told by the panel's own data model (`onWritten`), and said beside Saved. The map's part is the session's (`MapSession.saved`, `map/src/session/saved.ts`): the view as a center and a scale, so it is
the same whatever room the map has; the layers shown otherwise than the web map opens them; each filter's condition as set, which names no result; the selection;
the features marked, by id and name; the sets shown apart, by their features' ids and words; every place found, as the geocoder gave it, and which one is marked. A filter near a place names it (`GeometrySource`'s `place`). A panel is its answer's surface, stable
however often it was asked again, with each input as its results last ran with it (`setOf`). Opened, the view goes first, then layers, places,
filters, selection and marks, the place marked with the view staying, then each panel through `openSurface`, its inputs given to its queries (`given`), and the layout, left as the hand left it (`Workspace.open`'s `hand`). A panel that fails is a
closed slot with `failed`. An error outside any one panel or filter fails the opening (`WorkspaceStatus.failed`): `content` then throws, so the record is not overwritten. Unsaved is a comparison of the content now with the last kept, less the view and `hand`; a layout the page fitted to its room moves what it is compared with
(`Workspace.onFitted`). How it is left goes apart (`SavedWorkspace.onLeft`, `left`): the view as it rests, and `hand` as of its user's last act on it (`Workspace.onLeft`), not as the page drew it
since. The autosave gives it to the store 0.3 s after, and as the page is left or goes (`LeaveGuard.leaving`), for `localStorage`: a write to IndexedDB begun as a page goes is lost on a reload, and with a large
record on closing (Chromium, 2026-12-31; Safari and Firefox not tried). `WorkspaceStore.get` puts it in the record it reads (`withLook`), so an opening knows of one state, and the map is made looking there (`OpenMapOptions.view`). The conversation is not in that comparison, only how many entries and choices it has.

The conversation (`runtime/agent/saved-conversation.ts`) is kept as its transcript's entries; an answer drawn in the chat by its compiled components, one placed by its key,
title and the ids it was answered with, a question which reading was meant by its place among those asked. The results are the session's to choose (`map/src/session/recall.ts`):
with their rows, those a chat answer draws or its buttons name, what replies, "these", the sets shown apart and what is kept of earlier questions name, and the latest eight, but none a panel
showed unless a chat answer draws it. Such a one is kept as lapsed (`LapsedResult`): what it was, how it was asked, and the id its panel showed since. Row conditions leave out the place
they share. Opened, the transcript goes first, asking nothing (below); then its results; then the map; then each panel, whose queries take back their ids (`MapSession.replay`'s `as`). Ids are never
given twice (`next`). An answer's data model is made again from its results, as it was at first, and its `/layers` from the record. The store holds a record to `checkKeptAnswers` as it reads and writes it.

It is shown before its map. `MapApp` takes it back from the record alone (`takeBack`), with no session, into a transcript that says it is opening (`ChatState.opening`):
`ChatView` offers no composer, `holdButtons` makes its surfaces' buttons inert, and the runner drops what is pressed or asked. The run on the map is handed the same transcript,
surfaces and catalog (`EarlierChat.goOn`): it puts the opening above, as that names the map's layers, answers the surfaces' events, fetches their pictures, and ends the opening once the
panels are set out. A map that failed and is tried again finds it unused. Nothing is drawn twice, as an entry is keyed by itself, and what is read stays in place, whatever is put in or
grows above (`chat/reading-place.ts`). A workspace with nothing said waits for its map as a new one does.

The record made replaces the address, so the page is keyed by its history entry (`useEntry`), not its address, and stays.

Leaving a workspace (`web/navigation.ts`): a link, another map, Back and Forward and Sign out wait for what is being written (`useLeaveGuard`), then ask where leaving
loses something still; a reload or closing the tab, which cannot wait, asks in the browser's words. Back
changes the browser's address before anyone can be asked, so the address the pages read is held by `navigation.ts`, and one refused sends the browser
back to its entry, as one that waits does until it may go: an address replaced meanwhile is that entry's. A sign-in that runs out under a page is made again in a modal over it (`SignInAgain`, `apps/app/src/main.tsx`): the page is not unmounted, and
`readConnection` then gives other settings, by which the runners make their agent again.

Saving a workspace as an app (`runtime/agent/app-draft.ts`, `apps/app/src/ShareAsApp.tsx`): a draft is begun of the open panels, each its answer's surface with the
result each of its data shows now, and the author's choices are kept in it alone. Each is captured by the kernel twice, with the filter its results ran inside
(`MapResult.ranInside`) written into its queries and without it: why it cannot be saved is read apart from its fixed days (`others`, `dates`), and a filter that cannot
be written, or brings what cannot be saved, leaves only without it. A where clause is joined as the session joined it, and a place that is another layer's features becomes the
query's `spatial`; a place looked up, a shape drawn, the view or the selection then, or a second place cannot be said by a query. With it written in, the
panel is asked again on a still session over the same map with every filter hidden, and what it holds compared, ties in any order.
The title, purposes, intent and starters are written once as it begins (`app-agent/app-texts.ts`), with two purposes for a panel inside a filter, of which its choice takes one; a
purpose the gate refuses gives way to the title, and a title written that names what a condition compares with, or a number, to the map's.

A panel changed for its app (`app-agent/surface-change.ts`): `map/session/fixed.ts` takes each query's where clause apart at its top-level ANDs, reads each part, and
joins from and to on one field; each condition is known by what it compares, so the same one in several queries is one choice. It has an input only where that asks exactly
the same: a day range by the days it keeps whole, a number's at least and at most, a text case aside; what is an OR, or is not read, is changed only whole, and a clause with a CASE not at
all. `planChange` writes each query as it is to be, and says which part, if any, is the model's. `surface-maker.ts`, which the builder makes its surfaces by too, runs the
surface agent on the panel as it would be saved, with those queries and what to change, and none of the conversation or of what the panel shows. Queries the Host wrote are asked as a kept one is, so
they raise no question; `accept` compares what is sent, then what is captured, with the plan. The one round of advice is spent on words still saying what is no longer fixed, not on
the surface's measure. The draft opens what comes back in `surface-preview.ts`, a workspace and still session of its own, which also holds the results that saving it
is checked against; its own choices (`Held`) stay apart from the panel's, so undoing is letting the change go.

The dialog closed, the page keeps the draft. Asked for again, `draftApp` gives it back where its panels are the same (`resume`: the same surfaces, given the same and
inside the same filter, whatever they show), taking the layout and the chat's name as they are now; else it begins another with the author's own title, intent and starters (`words`).

Saved, the layout is the workspace's less the panels left out (`surfacesKept`). Open app is an
ordinary link to `/?app=id` with `rel="opener"`: the browser copies the tab's `sessionStorage` to the new one, so it is signed in, and each refreshes for itself.

Choosing a map (`web/portal/MapPicker.tsx`, `web-maps.ts`): a few cards on the home page (`MapCards`), or a modal from New chat, or the map chip in a workspace's or the Builder's
header, the user's web maps newest first as cards, with a search and an item id for any other. A card's thumbnail is fetched like the search, the token in the `X-Esri-Authorization` header and redirects refused, and
asked as of the item's `modified` (`?v=`), as the portal redirects a public item's to that address from any other. It is drawn from the image returned through an object URL; an `<img>` is never given a portal address, which a private item's thumbnail would need the token in.
One without a thumbnail, or whose fetch fails, shows a plain placeholder.

## 4. What we took from Experience Builder

From `ExperienceBuilder/client/jimu-ai`. Its AI features are tied to widgets, so we took mechanisms, not structure:

- **Results as handles.** A query result is kept as data with a description; rendering passes only its id. A query
  names none, as it is asked again; a map action may (`result`, a statistics row's `ref`, as a click's `$ref`), as it
  runs once and the session turns the handle into its condition then, so the filter or selection it leaves holds no handle.
- **Queries act on the map.** A query selects and zooms by default, rather than being a separate step the model plans; the model may keep the selection instead.
- **The shape of query arguments** follows the semantics of an ArcGIS query, named as the SDK's `Query` and `TopFeaturesQuery`
  (`orderByFields`, `num`, `outStatistics`, `groupByFieldsForStatistics`, `topFilter`), as is the port's own query (`PortQuery`). Ours where the SDK has none or reads
  otherwise: `spatial` names its source (a model writes no geometry), `relation` is read from the queried features' side
  (the SDK's `spatialRelationship` from the source's), and a date period groups by `{field, part}`.
- **Retrieving the schema by question.** It generates descriptions for fields first, then retrieves with embeddings. We did not: that needs a service and stored vectors, and may miss a field a query needs. We let the model look it up: when the schema does not fit, the largest layers are reduced step by step to "field names with meanings", then to "a summary only", and such a layer is described with `describeLayer` before use, searching fields by name or by words of their meaning. A field's meaning comes from its alias, the map's pop-up label and the field's description. The retrieval sits behind search and can become embeddings later.

Not taken: the multi-agent planner/evaluator graph (on a transport that does not replay reasoning, every round trip is a cost),
grouping actions by widget, and a manifest-driven renderer.

## 5. Known weak points

- **Carried-over context.** An ambiguous follow-up may keep the previous turn's conditions (e.g. "where needs the most attention" keeping a 30-day range). Code cannot tell whether the user meant to keep them, so it does not refuse; it only ensures nothing is kept silently: kept conditions are written under the answer. Only a question is a source: a query the app ran opening a saved surface, or asking it again, is not (named by an action's handle it is still said, as what the app showed), and a change's query keeps its surface's own conditions, said only when an earlier question gave them. A condition the user asks for again in the same words is said as kept, since the session cannot tell it from one carried over; one written differently (e.g. another date) is not detected.
- **Apps live only in this browser** (`localStorage`); another browser, or sharing, cannot open them. Needs Portal item storage.
- **Private layers only on the Portal's own or federated servers.** Private services elsewhere (needing another sign-in or a subscription) still do not open.
- **The sign-in renews only until the refresh token expires** (an hour on devext); then it returns to the sign-in page, and the conversation on the page is lost.
- **The schema's limit.** With so many layers that even summaries do not fit (dozens of large layers), it still refuses, and the builder tells the author which layers to remove. Searching by words needs fields with readable meanings: a field named by a code, with no alias or pop-up label, can only be found by name.
- **No writes or edits** (they need a confirmation card first); the opening is a fixed surface written by the Host (layers + starters), not generated by the model; no streaming rendering.
- **Tests use fakes.** Unit tests use a fake port and a scripted model, e2e uses stubbed services; only `arcgis/`'s behaviour and zoom scales need a look in a real browser.

## 6. Questions for reviewers

1. Do the three layers, and "store only the itemId", still hold with many layers and many maps?
2. Map action clicks bypass the model. When a click needs explaining someday, which layer should do it?
3. At what scale should embedding retrieval come in? Should field descriptions be generated in the builder or at runtime?
4. The intent is free text that goes straight into the system prompt. Should it be structured (audience, common questions, an opening line)?
