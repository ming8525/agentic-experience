# Agentic Workspace

An experiment in **scoped service apps with generated UI**:

```
builder  → conversation → a scoped service contract  =  an app
end-user → conversation with that app → the app answers with generated UI
```

An app is a scope, not an interface. The concrete interface is generated per turn at
runtime, constrained by the scope the builder produced. See [`AGENTS.md`](AGENTS.md) for the
architecture decisions and the hard rules that follow from this.

## Current status: both halves exist; only the end-user half has run live

The previous slice froze a component tree at build time and let the end-user side only fill
values into it. It has been removed; the full prior implementation remains on the `develop`
branch (`git show develop:src/ui-bridge.ts`, etc.).

In its place are two example apps, each running in two modes over one provider and one
scope, plus the builder that produces a third app by conversation. **Hand-written** turns
are the reference — they define what a correct surface looks like at each step.
**Generated** turns ask a model for the same surface from the same scope, and everything
downstream is identical, so a difference in outcome is a difference in the prompt. All
three run through one `useAppRunner`; a third near-copy for the generated app would be
exactly the business-specific branching `AGENTS.md` warns about, in the one file that must
not know what app it is running.

The second app, **place finder**, exists to show that a capability provider need not be
remote: it is a small stateful map in the browser. The map is not a component and is never
generated — it renders from the provider's own state and answers through capabilities,
because thousands of features cannot reach a model's context. It also settles two things
the food app could not: a capability whose product is a side effect (`focusPlace` moves the
camera, and `/result/view` is the declared summary of the move), and who owns a selection
the user makes outside the generated surface (the map does — a pin click is not an A2UI
action, and nothing in the registry can set it, so the agent may move the camera but cannot
choose for the user).

| Area | State |
| --- | --- |
| Food-ordering provider — `searchRestaurants`, `getMenu`, `createOrder` | In memory, tested |
| Place-finder provider — a stateful client-side map, four capabilities | In the browser, tested |
| The capability gate — scope narrowing, confirmation, nonce replay, preconditions | One shared copy, tested |
| Capability declarations — what a provider really implements | JSON beside the code, validated on load |
| Scope artifact — chosen capabilities, component subset, function subset, intent | Hand-written JSON, resolved against the registry |
| Scoped catalog — narrows the renderer *and* the prompt from one list | Enforced, tested |
| Generated turns — `deepagents/browser` over the ArcGIS adapter | Working in the browser |
| Host boundary — user-action gate, nonce replay, result recomputation | Enforced, tested |
| Turn conventions — Host regions, WYSIWYS, no agent data writes | Checked before ingest |
| Builder — the conversation that produces a scope | Implemented; **never run against a live model** |
| Can-it-be-drawn check — the component subset against the declared shapes | Enforced at load and on submission |
| Composite Host — one app over several providers, routed by action name | Enforced, tested |
| Provider-shipped guidance as a skill — name and description in the prompt, body on demand | Wired, tested |

**The thesis holds.** From a scope of nine components, six catalog functions, three method
declarations and one sentence of intent, the model produced all three turns: a `List`
template over the Host's array, per-row actions carrying that row's id, checkboxes bound
into the Host-seeded draft, `formatCurrency(divide(priceCents, 100))` for money, and an
order confirmation read back from what the Host wrote. Its layout differed from the
hand-written reference — which is the point.

The screen showed prices that were never in the model's context, so they can only have
come from bindings.

**What the live runs found.** Both failures were in this repository, not in the model:

- **Identity paths cannot be hand-maintained.** The first generated surface was rejected
  for submitting `/result/restaurants/*/id` — correct output, failed by a list that only
  covered one turn. Identity is now declared per field and derived with `identityPathsOf`.
- **An action name must come from the contract.** The app routed on a hard-coded
  `viewMenu`; the model picked its own name and the click silently did nothing. An action
  name is now the method name, routing is a lookup, and `onAction` holds no business
  branches.

**Renderer constraints** the design rests on, pinned by `tests/a2ui-renderer-contract.test.ts`:

- **A live node does track a later data write.** Each turn still ingests the Host's writes
  before the agent's components, in the one place that ordering lives (`useAppRunner`), but
  for presentation rather than correctness. On 2026-10-29 the same test measured the
  opposite and `AGENTS.md` rule 3 was wrongly promoted to "enforced" on that basis; the
  cause was a `node_modules` both npm and pnpm had written, loading two copies of
  `@preact/signals-core` — see rule 3 for the full diagnosis. `@a2ui/web_core` was an
  undeclared dependency and is now pinned to the version `ui-runtime` pins.
- **A v0.9.1 Button action is `{ event: { name, context } }`** — not the bare
  `{ name, context }` that `@a2ui-sdk/types` 0.4.0 still publishes.
- **`formatString` interpolates**, despite a Zod signature that reads like a plain
  coercion. It takes JSON Pointer paths and nested calls.
- **Function names are not validated by the catalog.** `FunctionCallSchema.call` is a
  plain string, so an invented function passes validation and renders blank;
  `createScopedCatalog` checks names itself.
- **The normalizer's refusals are now written for the model** (`0.0.1-beta.11`): an
  unknown component is answered with the list of available ones, and a wrong function
  argument with the accepted properties and their types. The repair loop used to add a
  line of its own because beta.10 answered the first with "Register it in the catalog
  descriptor"; it no longer needs to.
- **`createDeepAgent({ tools: [] })` is not tool-free.** It registers ls, read_file,
  write_file, edit_file, delete, glob, grep and task. The narrowest the harness allows is
  `read_file` plus `task`, over an empty in-memory backend.

## The builder

The third page is the other half: say what an app is for, and what comes back is a scope
over the seven capabilities this build provides. It can ask before it builds — the tool is
deliberately **not** forced, because "what should the app help you do?" is often the right
turn — and a "Build it now" button is the user's own escape hatch, forcing submission for
that one call without making a bad app acceptable.

Then **Run this app**, which is the point of the page. The produced scope is mounted in the
same `useAppRunner` the two hand-written examples use, with a Host composed from whichever
providers it chose. No build step, no code generation, nothing hand-written in between — a
scope *is* an app. It has no reference turns, so a generation failure is shown as an error
rather than quietly replaced.

What the builder can get wrong is small by construction, and each refusal names the fix:

- a capability nothing provides, answered with the list that exists;
- a component or function the catalog does not have;
- a capability whose precondition no chosen capability establishes (`focusPlace` without
  `findPlaces`), which would otherwise ship a button that could only ever be refused;
- a component subset that cannot draw the chosen shapes (`assertScopeCanRender`).

Two fields are not the model's to choose: the app stamps `version` and derives `catalogId`
from the app id, because inviting a model to invent a catalog URL makes "a surface claiming
the wrong catalog" a thing that can happen at design time.

The place provider also ships its own **guidance** as a skill — that `focusPlace` is a
camera move and so a poor last turn, that the screen should not restate the map. Only its
name and description are in the prompt; the body is read on demand. Which is the same line
already drawn for declarations, extended to advice: whoever implements a capability is who
knows how to use it, and the builder's prompt should know nothing about maps.

**Next.** Sign in and run it, which is the first time the two halves meet and the only way
to learn what the prompt still gets wrong. After that, the dispatcher: the step that reads
an end-user sentence and picks the capability and the arguments. Until it exists, a
generated app's conversation has to be started from a button, because a scope says what an
app can do and not how its conversation begins. Subagents — an interviewer, a critic —
stay unbuilt until a live run shows which of them would have caught something.

## Run

Node `^20.19.0 || >=22.12.0`.

```sh
npm ci
npm run dev        # http://127.0.0.1:5174 — three pages, then the connection panel
npm test
npm run typecheck
npm run build
npm run preview    # http://127.0.0.1:4174
```

Servers bind to `127.0.0.1` only and fail on an occupied port rather than choosing another.
No `.env` is required. The two walkthroughs run hand-written turns with no model at all;
the **Generate the interface with the model** toggle is disabled until you sign in, and a
generation that fails for any reason falls back to the hand-written turn and says why. The
**Builder** page needs a signed-in model for anything at all, since it is a conversation.

## Model connection

Select **GPT-6 Astra** (default) or **GPT-6 Sol**, confirm the Portal URL (defaults to
`https://devext.arcgis.com`), then log in through the popup. Profiles live in
[`src/connection-config.ts`](src/connection-config.ts).

The target Portal must already have the exact callback registered
(`http://127.0.0.1:5174/oauth-callback.html` for dev, `:4174` for preview) and must support
PKCE S256 plus browser token exchange and CORS. This repository does not create or modify
registrations, and there is no fallback to manual token entry, a proxy, or persistent login.

The access token lives only in private runtime memory. It never enters chat, source, env
files, logs, or browser storage; refresh tokens are not kept and tokens are not renewed.
Disconnecting does not end the Portal SSO session.

Requests are fixed to `POST {baseURL}/responses` with `x-Esri-Authorization: Bearer <token>`,
native fetch, `stream:false`, `store:false`, `parallel_tool_calls:false`, and **no `include`**
— encrypted reasoning is neither requested nor replayed. No Chat Completions, proxy, or
automatic retry.

**Why reasoning is not replayed.** A turn makes at least two model calls — the model submits
the surface through the send tool, then writes its sentence on a second call. Against the
live endpoint that second call failed intermittently with
`invalid_encrypted_content: the encrypted content for item rs_… could not be verified`.
Captured response headers show why: `aimodelsdev.arcgis.com` load-balances across at least
two backends with no session affinity — successes carry `server: Microsoft-IIS/10.0` and no
region header, failures carry `server: istio-envoy` and `x-ms-region: South Central US`. A
ZDR encrypted-reasoning blob is bound to the instance that minted it, so replaying it is a
coin flip. That is a service-side defect, raised separately.

The deliberate trade: stop requesting `reasoning.encrypted_content` **and** strip reasoning
items out of the replayed history. Dropping the request alone is not enough —
`@langchain/openai`'s converter replays an assistant message's `response_metadata.output`
array verbatim and never reaches its reasoning-aware branch, so a reasoning item would still
go back out carrying a server-assigned `id` under `store: false`, which is a different
failure rather than a fix. `stripReasoningFromReplay` in
[`src/agent/arcgis-responses-model.ts`](src/agent/arcgis-responses-model.ts) does this where
the next request's history is shaped, not in the hardened fetch, which stays a faithful
report of what the service returned. The model therefore loses its chain of thought between
tool rounds; the tool result text carries what the next round needs, and the tool loop works.
`include` is now forbidden by `assertConformingRequest`, so an SDK change that starts sending
it again fails closed.

## Verification

`npm test` — **261/261 passing**: the provider conformance suite over three providers and
over both at once, both apps' own provider tests and the shared capability gate, the
capability registry, the scope loader and what each refuses, the can-it-be-drawn check with
a scope built to break each rule, the builder's submission tool, the builder conversation
with a scripted model, progressive disclosure of a skill, the turn conventions, both apps'
turns rendered headlessly, the scoped catalog and the prompt it produces, the surface
generation pipeline with a scripted model in place of a live one, the renderer constraints
the design depends on, plus the Responses protocol, the ArcGIS model adapter, PKCE session
lifecycle and Portal normalisation. Typecheck and build pass.

**The conformance suite is where the abstraction is checked.**
`tests/support/capability-conformance.ts` states what is true of any provider — without
naming a restaurant, a pin or a badge — and `tests/capability-conformance.test.ts` runs it
over three: an in-memory backend, a stateful client-side map, and a device fixture that is
unavailable until the user connects it. A fourth case runs the same rules over **both
providers at once** through the composite Host, since nothing else proves they survive
composition — in particular that one provider's preconditions are not consulted for the
other's calls. Two of its rules are not the shared gate and so are aimed at a deliberately
wrong provider as well: a provider writes only where its declaration said it would, and what
reaches the model is smaller than what reached the screen.

The turn tests render through `NodeResolver` with no DOM, which is the same resolution the
React renderer draws. The generation tests replace the model with a scripted one, so they
cover envelope splitting, catalog validation and the turn conventions, but say nothing
about whether a real model writes a good surface.

The browser path was checked by hand on 2026-10-26, in both modes: all three turns, a
checkbox edit, a note and a submit, with no console errors. The generated run was repeated
after the fixtures were translated to English.

It was re-run on 2026-10-28, once the scope became data, driven through Playwright against
the live service with a user-supplied login. Both modes, all three turns each: the
hand-written mode priced a two-dish order at CN¥50.00, and the generated mode produced
three surfaces from six requests, all 200, with no console errors and no repair attempt
spent — CN¥76.00 for the two dishes ticked, recomputed by the Host. The generated turn 1
showed each restaurant's cuisine and ETA, neither of which was in the model's context.

The place finder was checked the same day, hand-written mode only: a category switch, a pin
click, a centre, two ticks, a name and a save — `rt-1`, 20 minutes on foot, recomputed by
the provider, no console errors. Its generated mode has not been run against a live model
yet.

Both walkthroughs were re-run by hand on 2026-10-29, after the two spikes were collapsed
into one shared runner, hand-written mode only, driven through Playwright with no console
errors or warnings: the three food turns through to `o-1` at CN¥76.00, and the place
finder's pin click, a centre, two ticks, a name and a save — `rt-1`, 21 minutes on foot,
recomputed by the provider. The builder page renders and refuses to be used without a
login; **its live run has not happened**, so nothing here says a real model writes a good
scope.

That check found one defect, since fixed: `describeSelection` drew its neighbours from every
place the provider knows, so `/result/selection` carried ids that matched no pin, and the
Centre button beside them called `focusPlace` with one — a surface offering an action that
could only be refused. Neighbours are now the nearest among the pins, and every id a
projection carries is a pin.

Browser CI is not configured, so none of these results is reproduced automatically, and a
live run depends on a model and Portal this repository does not control.

Transport and auth coverage is unchanged. The user previously reported successful local
validation of Portal login and both model profiles against the live service; that result was
never independently revalidated in a development session, and does not extend to other
models, Portals, or Origins.

## Dependencies

`deepagents/browser` is the agent harness for both halves of the app. The browser entry
needs the `process.platform` define and the bare-`path` alias in
[`vite.config.ts`](vite.config.ts); both were already there from an earlier SDK spike.

The bundle is ~3.05 MB (~858 kB gzipped) and the build reports `node:path` and `util` as
externalised through `langsmith` and `fill-range`. That cost is accepted for now on the
grounds that the builder needs the harness and the two halves should not diverge; code
splitting is the obvious later fix, since the builder is a separate page.

Skill text is bundled through Vite's `?raw`, so a provider's guidance stays an editable
`.md` file beside its declarations. Node cannot import that, so the tests read the same
files from disk — what the bundler-only path proves is that the imports resolve, which is
`npm run build`'s job.

The dependency audit still reports findings from the `braces`/`micromatch` chain under
`deepagents`; narrowing the filesystem toolset is not a fix for them.
