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
// src/service/food-capabilities.json — what exists. Declared with the implementation.
{
  "provider": "food-ordering-host",
  "capabilities": [ { "name": "...", "input": [...], "effect": "...", "confirm": true,
                      "idempotent": true, "output": {...}, "seed": {...},
                      "requires": [ /* preconditions, e.g. a mounted view */ ],
                      "provides": [ /* preconditions running this one establishes */ ] } ]
}

// src/scope/food-ordering.scope.json — what this app chose. Soon generated.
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
an A2UI message. The same reasoning produced `agentSummary`; a map is where it stops being
a token-cost argument and becomes the only way the app can work at all.

For a capability whose real product is a change to something stateful, `output` is the
*summary* of what happened (layer id, hit count, extent), not the thing itself. A
capability with nothing to say in the data model would leave the generated surface unable
to report its own effect.

`createCapabilityRegistry` (`src/capability/registry.ts`) reads provider declarations and
enforces the invariants nothing downstream re-checks: a write must declare `confirm`
(the Host gates on `confirm`, not on `effect`), `output` lands in `/result`, `seed` in
`/draft`, and two providers may not claim one name — a method name is also an action name,
so resolving a collision would decide at load time what the user thinks they are clicking.
`parseAppScope` (`src/scope/load-scope.ts`) is then the only way a scope enters the
program. The shared readers are in `src/capability/read-contract.ts`; every refusal names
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
| `agentSummary` | which fields reach the agent's context; the rest go to the data model only |

`agentSummary` is the single point where display integrity, token cost and privacy meet.
Full data goes to the screen; a bounded summary goes to the model.

**A method name is also an action name.** A button's `action.event.name` is the method the
app runs next, and routing is a lookup rather than a branch. Anything else means the model
has to guess a name the app happens to handle, and a wrong guess is a click that silently
does nothing.

Methods may be **task-shaped**, not only CRUD-shaped. `reorderLastOrder()` is better than
making the agent compose three CRUD calls: fewer chances to err, and it gives `intent`
somewhere to land. The method set is what the builder is really designing.

## The builder, and where a rule lives

The builder designs against the combined registry (`src/providers.ts`), submits through one
tool, and the app it produces runs in the same runner the hand-written examples use — which
is the only way "a scope is an app" stops being an argument.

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

- `assertScopeCanRender` (`src/scope/can-render.ts`) — can the chosen component subset draw
  the shapes the chosen capabilities declare? An array output with no repeater, a boolean
  draft field with no `CheckBox`, a write with no `Button`: each passes every other check
  and then cannot be drawn, which surfaces as the model failing to generate and reads as a
  prompt problem. It is a floor, not an opinion, and one rule knowingly over-reaches (a
  display-only string in a `/draft` is indistinguishable from one meant to be typed).
- `createCompositeHost` (`src/capability/host.ts`) — one Host over several providers,
  routing by action name. A router rather than a merged table, because each provider owns
  state the others cannot see: its own `available`, its own replay map.

What a generated app cannot have: an opening turn. A scope says what an app can do, not how
its conversation starts, so the prototype offers a button per read capability whose
parameters are all strings. Writes are excluded — a console button is a user action, so it
would satisfy the confirmation gate while bypassing WYSIWYS entirely.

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
   `useAppRunner` is the single place it lives. **This rule was wrongly promoted to
   "enforced" on 2026-10-29** on the strength of a test that measured the opposite; the
   cause was a `node_modules` that both npm and pnpm had written, in which an undeclared
   `@a2ui/web_core` resolved to npm's flat copy while `ui-runtime` resolved the pnpm store
   copy, each loading its own `@preact/signals-core`. Two signals instances cannot see each
   other's writes. `@a2ui/web_core` is now a declared dependency pinned to the version
   `ui-runtime` itself pins, and the test fails with that diagnosis in the message. A
   measurement taken against a tree two package managers both wrote is not a measurement.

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
