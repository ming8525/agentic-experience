# AGENTS.md

## Core idea

```
builder  → conversation → a scoped service contract  =  an app
end-user → conversation with that app → the app answers with generated UI
```

An app is **not a user interface**. An app is a **scope**. The concrete interface is
generated per turn at runtime and constrained by that scope.

This is the thesis the repository exists to validate. Everything below follows from it.

## Capabilities and the scope artifact

Two artifacts, with a line between them that matters:

```jsonc
// packages/providers/src/food/food-capabilities.json — what exists. Declared with the implementation.
{
  "provider": "food-ordering-host",
  "capabilities": [ { "name": "...", "input": [...], "effect": "...", "confirm": true,
                      "idempotent": true, "output": {...}, "seed": {...},
                      "requires": [ /* preconditions, e.g. a mounted view */ ],
                      "provides": [ /* preconditions running this one establishes */ ] } ]
}

// What an app chose. Written by the builder, kept in localStorage, never hand-written.
{
  "id": "...", "version": "...",
  "catalogId": "...",            // distinct from the basic catalog, so a surface opts in
  "componentNames": [ /* a subset of the 18 basics */ ],
  "functionNames":  [ /* a subset of the catalog functions */ ],
  "methods": [ { "capability": "getMenu", "description": "optional re-wording" } ],
  "intent": "..."                // generation prior, NOT enforceable
}
```

**A scope chooses; it does not declare.** Everything enforceable about a method —
parameters, effect, confirmation, the paths written, the seeded draft — comes from the
capability, where it sits beside the code that implements it. A scope may re-word a
capability, because wording is a prior that only the prompt reads; it cannot reshape one.
So the class of mistake a generated scope can make shrinks to three: naming a capability
nothing provides, naming a component or function the catalog does not have, and claiming
another app's catalog. A scope therefore does not read as self-describing —
`{ "capability": "getMenu" }` means nothing without the registry, which is correct,
because only the registry knows what `getMenu` does.

**A capability is not a service endpoint, and need not be remote.** A client-side map that
answers queries and operates layers is a provider in exactly the same sense as an HTTP
backend. What makes something a capability is who implements it at runtime and who
revalidates and recomputes — rule 1 is about that, not about which machine the code runs
on. Two consequences:

- Client-side capabilities are **conditional** in a way a service directory is not. There
  is no `zoomToPlace` until a view is mounted. `requires` is declared, the registry
  reports it, and the provider refuses at invoke; a scope naming such a capability is
  still legitimate in a session where the precondition is unmet. `provides` is the other
  half of that sentence and exists so the answer to "which capability establishes this?"
  is derivable rather than hard-coded in a prompt builder that should know nothing about
  maps. It is **not** a gate: a precondition may be established from outside the registry
  entirely — a selection is, by a pin click — so a scope over `describeSelection` alone is
  legitimate, while a scope choosing `focusPlace` without `findPlaces` is refused.
- When a client-side Host holds real privileges, note what the client boundary does and
  does not do. It enforces user-action gating and recomputation; it cannot be the
  authority on permissions. What stops a generated surface from reaching the map directly
  is rule 2 — the surface is not code, so it can only emit an action name and a context
  the Host validates.

**A map is a capability, not a component that carries data.** Thousands of features cannot
reach the model's context and should not: the map answers questions and accepts operations
through declared methods, and the generated surface binds only to the bounded projection
the provider wrote into the data model. If a map component ever exists in a catalog, its
job is **rendering** — it takes a handle and draws — never carrying a feature array through
an A2UI message. This is the one place the argument is not about token cost: a feature set
cannot reach a context at any price, so for a map it is the only way the app can work.

For a capability whose real product is a change to something stateful, `output` is the
*summary* of what happened (layer id, hit count, extent), not the thing itself. A
capability with nothing to say in the data model would leave the generated surface unable
to report its own effect.

`createCapabilityRegistry` (`packages/core/src/capability/registry.ts`) reads provider declarations and
enforces the invariants nothing downstream re-checks: a write must declare `confirm`
(the Host gates on `confirm`, not on `effect`), `output` lands in `/result`, `seed` in
`/draft`, and two providers may not claim one name — a method name is also an action name,
so resolving a collision would decide at load time what the user thinks they are clicking.
`parseAppScope` (`packages/core/src/scope/load-scope.ts`) is then the only way a scope enters the
program. The shared readers are in `packages/core/src/capability/read-contract.ts`; every refusal names
the value at fault, because the reader of that message will eventually be a model
repairing its own scope.

**The component subset must narrow the renderer and the prompt from one list.** Doing only
the first lets a model emit components the surface then rejects; doing only the second
makes the subset a suggestion. `createScopedCatalog` derives both.

**Two conceptual layers, not three.** The service contract is enforceable; the intent is a
prior. Never let the intent carry a safety guarantee — boundaries are held by the service
contract and by UI validation, never by prompt wording.

### Service contract

Domain data has no independent existence here. The app only ever sees what methods return,
so the domain model is the transitive closure of types referenced by method signatures —
derived, not separately authored. Named types exist only so method signatures can refer to
the same entity (`searchX → X[]` feeding `getY(xId)`); they are a `$defs` section, not a layer.

Each method carries more than an OpenAPI/MCP signature needs:

| Field | Why it exists |
| --- | --- |
| `input` | parameter names and types; a button's action context must use these keys |
| `effect` (`read`/`write`) | decides the confirmation gate |
| `confirm` | writes require an explicit user action; an agent can never self-confirm |
| `idempotent` | write methods reuse the Host nonce mechanism |
| `output` | where the Host writes the result and what fields it has, so components can bind it |
| `seed` | the editable draft the result implies, if any — Host-seeded, user-edited |
| `identity` (per field) | an id the user is not asked to check; exempt from the display rule |

There was an `agentSummary` here — a hand-written projection of each result, and the only
thing the agent ever saw of it. It went when the read capabilities became the model's
tools. Three reasons, in order of weight: a model that is choosing what to call next needs
the values, not a précis of them; nothing could derive or check the projection, so every
implementation authored one by hand and the conformance suite could only assert it was
*smaller*; and the size problem it existed for belongs to the harness, which evicts an
oversized tool result to `/large_tool_results/` and leaves the path behind. What survives
is the rule underneath it: **a capability returns what it wrote, and where it wrote it**,
so the surface binds to a path instead of the model retyping values into components.

**A method name is also an action name.** A button's `action.event.name` is the method the
app runs next, and routing is a lookup rather than a branch. Anything else means the model
has to guess a name the app happens to handle, and a wrong guess is a click that silently
does nothing.

Methods may be **task-shaped**, not only CRUD-shaped. `reorderLastOrder()` is better than
making the agent compose three CRUD calls: fewer chances to err, and it gives `intent`
somewhere to land. The method set is what the builder is really designing.

## Four layers, and one rule

```
builder ─┐
         ├─→ web ─→ core
runtime ─┘    ↑
          providers          each deployable builds one provider set and hands it to both
```

**The builder and the app do not know about each other.** They are two programs, deployed
separately (`apps/builder`, `apps/app`) and each signing in for itself, and the only thing that crosses between them is a
**saved scope** — a serialised contract read back through `parseAppScope`, not a function
call. That weaker coupling is deliberate: if the builder could hand the app an in-memory
`AppScope`, the preview would exercise a path no real app takes, and the load path would
have no users at all. `tests/boundaries.test.ts` fails if the edge ever appears.

So the builder's preview is an **iframe over `app.html`** — the runtime's own page, served
by the builder's deployable. It lends the frame its sign-in by `postMessage` rather than
writing a token to storage: moving a credential out of a closure and into something an
injected script can read is a change to the threat model, not a plumbing decision. That is
also why the frame is served beside the builder rather than pointed at the standalone app:
the bridge answers only a same-origin parent, and opening it to another origin would be the
same kind of change. What the preview shares with the standalone app is the package and the
load path, not the URL — and `isPreview()` takes only a same-origin parent for the builder,
so an app embedded anywhere else signs in for itself instead of waiting for an offer that
cannot come.

What goes where: `packages/core` is what the two halves — and, once scopes are stored
somewhere real, a server checking them — must agree on: the capability and scope contracts,
the gate, the scoped catalog, the model transport. It has no DOM library in its `tsconfig`,
so a browser global there is a type error. `packages/web` is the browser half both programs
share: sign-in, the preview's connection bridge, the app store, `createProviderSet`, the page
chrome. `packages/providers` is the business layer an adopter replaces — two samples, food
and places. `packages/runtime` and `packages/builder` are the two programs, and neither
imports a provider: `apps/builder` and `apps/app`, the two deployables, each build the
same provider set and hand it in, because a builder designing against a different registry than the app
runs would save scopes the app then refuses. Each is a pnpm workspace package whose manifest states its
dependencies, and `tests/boundaries.test.ts` checks what pnpm does not: no relative path
into another package, no import the manifest does not declare, no edge pointing the wrong
way.

**There are no hand-written apps.** The build ships capabilities; every scope over them
comes out of a conversation. Two fixture scopes and the hand-written turns live in
`tests/support/`, which is what they always were: a known-good agent output, not a mode of
the product. Two consequences worth stating, because both were paid for knowingly:

- a provider that has something on screen must contribute a `ProviderPanel`
  (`packages/web/src/capability/panel.ts`) — there is no app around it to wire a map by hand, and
  the runner must stay the one file that does not know what app it is running;
- the no-login *browser* walkthrough is gone. The headless turn tests keep the assertions,
  but checking a UI change in a browser now costs a live model call on a transport that
  replays no reasoning and has been seen to fail intermittently.

## The builder, and where a rule lives

The builder designs against the registry it is handed (`packages/providers/src/registry.ts` in this build), submits
through one tool, and the app it produces runs in the runtime's `AppPage` — which is the only way "a
scope is an app" stops being an argument.

Guidance for it will keep growing, so where each piece lives is settled by one question:
**what happens if the model never reads it?**

| Lives in | Holds | Because |
| --- | --- | --- |
| **Code** — the tool schema's enums, `parseAppScope`, `assertScopeCanRender`, the Host | everything enforceable | a rule the model can skip is not a rule |
| **System prompt**, always sent | the job, the submission protocol, the capability catalogue | the catalogue is the *input*; a builder that has not read it cannot design |
| **Skill**, read on demand | reference: how a provider is meant to be used, worked examples | long, situational, and shippable by whoever implements the capability |

A skill is therefore the weakest of the three — `deepagents` puts only its name and
description in the prompt and leaves the body behind `read_file` — so **a constraint
expressed as a skill is a suggestion.** Fine for "prefer the narrower app", wrong for "a
write must declare `confirm`". `tests/skills.test.ts` asserts the body is absent from the
prompt, because a skill whose content has quietly moved back into every call is a file the
prompt inlines, not a skill.

Two checks the builder slice added, both derived rather than opinionated:

- `assertScopeCanRender` (`packages/core/src/scope/can-render.ts`) — can the chosen component subset draw
  the shapes the chosen capabilities declare? An array output with no repeater, a boolean
  draft field with no `CheckBox`, a write with no `Button`: each passes every other check
  and then cannot be drawn, which surfaces as the model failing to generate and reads as a
  prompt problem. It is a floor, not an opinion, and one rule knowingly over-reaches (a
  display-only string in a `/draft` is indistinguishable from one meant to be typed).
- `createCompositeHost` (`packages/core/src/capability/host.ts`) — one Host over several providers,
  routing by action name. A router rather than a merged table, because each provider owns
  state the others cannot see: its own `available`, its own replay map.

**How a generated app's conversation starts — answered.** It used to be the open question
here: a scope says what an app can do, not how its conversation begins, so the prototype
offered one button per read capability with a text field per parameter. That was a console,
not an app, and it was honest only while nothing turned a sentence into a call. Something
does now — the scope's read capabilities are the surface agent's tools (`packages/runtime/src/agent/
capability-tools.ts`) — so the front door is a composer and which capability answers a
sentence is the model's problem, as it is in every other conversation.

And the app draws its own **opening turn**: on open it is asked to introduce itself from its
scope and offer a Button per sensible way to begin. Those buttons are real calls, not hints
to retype, because an action's `context` may carry literal values — pinned in
`tests/a2ui-renderer-contract.test.ts`, since nothing is in the data model yet and the model
may not write it. A composer alone was not enough: a blank page with a text box, where the
first thing typed could legitimately be answered in words, reads as a broken app.

Writes are **not** tools, and the reason is temporary rather than principled. A user is
entitled to order dinner by typing, and the gate already distinguishes the two origins. But
a write may only run from a user action, so a write tool today would be a tool whose every
call is refused — which teaches the model a lesson that stops being true as soon as the
Host-rendered confirmation card exists, and pollutes the first live measurement with
retries that will not happen again.

### One turn

```
user says something ─→ agent loop: 0..N capability calls, then send_ui_to_client ─→ a sentence
user clicks         ─→ the app runs that capability first (it is a user action, already decided)
```

Three consequences, each paid for knowingly:

- **Nothing is forced.** `forceTool` pins the choice on *every* model call, so forcing the
  send tool after the first capability call would make a second one impossible — and the
  second call is the point ("find a noodle place **and show me its menu**"). The rule it
  guaranteed — data changed ⇒ the screen is redrawn — is enforced after the loop instead: a
  turn that called a capability and submitted no surface throws. Weaker in one way, and
  worth naming: a model that simply forgets to draw now costs a failed turn.
- **A turn may end in words.** Asking which restaurant, or answering from what is already
  on screen. Only a turn that moved the data model owes a redraw — with one exception that
  is absolute: **while the screen is empty there is no "as it is" to leave it in**, so every
  turn must draw. "Moved the data model" includes a *click*, which invokes before the model
  is asked anything; leaving that out left a button that fetched new results and drew
  nothing looking like a button that did nothing.
- **The conversation remembers sentences, not results.** Resending tool results would grow
  without bound and would be *wrong* — the user has been editing since. Each turn carries a
  snapshot of the data model instead (`packages/runtime/src/agent/workspace.ts`), which is the only
  thing that can report "the quantity is three now": no capability returns it, and calling
  one again would overwrite it rather than recover it.

**Known limitation: a capability writes to one fixed path.** Calling the same one twice in
a turn makes the second result replace the first, so two menus cannot be on screen at once.
The prompt says so and asks for a comparison in words. Distinguishing output paths by
argument is a later slice; pretending otherwise would be a surface bound to data that is no
longer there.

## Rules for generated UI

Two of these are enforced in code. The rest are preferences, and are marked as such —
a preference that pretends to be a guarantee is worse than no rule.

**Enforced.**

1. **The boundary is at the capability, not at the surface.** The Host revalidates every
   call, refuses a write that no user action triggered, and recomputes results from its
   own records — submitted names and prices are display copies and are discarded. A
   generated surface can be wrong, mis-bound, or hostile; it cannot change what is
   charged. This is the only place safety lives.
2. **No executable code generation, ever.** The agent emits A2UI messages, never HTML,
   JSX, CSS, JS, or component implementations. Enforced by strict catalog validation.
**Preferences, carried by the prompt.**

3. **Within a turn, ingest the Host's writes before the agent's components.** A live node
   *does* track a later `updateDataModel`, so this is not what makes a surface correct —
   keep the ordering so a surface is never briefly visible as an empty shape, and because
   `createTurnRunner` (`packages/runtime/src/agent/turn-runner.ts`) is the single place it
   lives, tested in `tests/turn-runner.test.ts` with no browser. Reactivity depends on one
   `@preact/signals-core` instance — two cannot see each other's writes — which is why
   `@a2ui/web_core` is a declared dependency pinned to the version `ui-runtime` pins.

4. **Prefer binding to transcription — but only where A2UI itself calls for it.**
   The protocol's own guidance is explicit: *"If every value you render is static and
   known now, plain literal props with fixed children arrays are fine — reach for the
   data model when content repeats or changes after render."* So binding is required for
   repetition (a template needs an array path) and for values that change after render
   (a `CheckBox` the user toggles). Everywhere else it is optional, and A2UI's own
   example has the agent writing `updateDataModel` with literal values.
   Our addition: when the Host already holds the data, let the Host write it. The reason
   is cost, not safety — re-emitting twenty restaurants through the model wastes tokens
   and latency, and rule 1 already covers the part that matters.
5. **Two data-model regions, by convention.** `/result` is Host-written and read-only;
   `/draft` is Host-seeded and edited by bound inputs. A template renders one array and
   A2UI has no join, so per-item interaction state (a `checked` flag) has to sit in the
   same array as the item it belongs to — which is why the Host seeds `/draft` rather
   than the agent. This sharpens the older `/draft` vs `/view` instinct.
6. **WYSIWYS — what you see is what you submit.** Every path bound in a submit action's
   `context` should be displayed by some component on the current surface, unless the
   method declares it as identity (an id has nothing meaningful to show).
   `assertWhatYouSeeIsWhatYouSubmit` catches the obvious cases statically; it cannot
   prove every field of a submitted container is on screen. Rule 1 is what closes it.
7. **Per-turn full surface replacement is A2UI's own designed model** ("Emit a full surface
   replacement on each turn unless you are only updating bound data"). Do not freeze a
   component tree at build time — that is precisely the mistake this rewrite undoes.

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
  sentence is added back by `referenceAdvice` in `packages/runtime/src/agent/surface-agent.ts`, and only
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
  `tests/surface-agent.test.ts` asserts the upstream wording, so a regression there shows
  up as a refusal the model cannot act on rather than as a surface that never converges.

## Dependency boundaries

- `deepagents/browser` is the agent harness for both halves — the end-user runtime and,
  when it exists, the builder. The builder is a longer-horizon task that will want
  planning and subagents, and there is no reason for the two halves to diverge. The
  bundle cost of that choice is real and is recorded in the README; code splitting is the
  intended fix, not a different SDK.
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
- The Host owns data access, permissions, side effects, and results. A generated
  confirmation message is not evidence that anything executed.
- Presentation changes must never silently alter permissions or business rules.
- No long-lived privileged credentials in frontend code, bundled env vars, generated
  scopes, or committed files.
- Do not claim the app runs or that tests pass before the implementation and the
  verification both exist. Keep user-reported live results separate from automated results.

## Scope of work

Prefer small, task-driven vertical slices over a generic workflow engine or app platform.
Different example apps should exercise shared mechanisms, not business-name-specific
branches. Keep documentation proportional to code — prefer a runnable demo over a dossier.
