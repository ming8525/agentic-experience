# Agentic Workspace

An experiment in **scoped service apps with generated UI**:

```
builder  → conversation → a scoped service contract  =  an app
end-user → conversation with that app → the app answers with generated UI
```

An app is a scope, not an interface. The concrete interface is generated per turn at
runtime, constrained by the scope the builder produced. See [`AGENTS.md`](AGENTS.md) for the
architecture decisions and the hard rules that follow from this.

## Current status: the end-user half works, generated

The previous slice froze a component tree at build time and let the end-user side only fill
values into it. It has been removed; the full prior implementation remains on the `develop`
branch (`git show develop:src/ui-bridge.ts`, etc.).

In its place are two example apps, each running in two modes over one provider and one
scope. **Hand-written** turns are the reference — they define what a correct surface looks
like at each step. **Generated** turns ask a model for the same surface from the same
scope, and everything downstream is identical, so a difference in outcome is a difference
in the prompt.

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
| Builder — the conversation that produces a scope | **Not started** |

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

- **A node built before its data stays blank forever.** The write does reach the data
  model, and a resolver created afterwards renders it, but the node that already exists
  never does. So each turn ingests the Host's writes before the agent's components as a
  correctness requirement. This reverses what the same test measured on 2026-10-28, with no
  version behind the reversal — see `AGENTS.md` rule 3.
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

## Next step

The builder: the conversation that produces a scope.

The builder designs against a **capability registry**, and that input now exists.
Capabilities are declared beside their implementation
(`src/service/food-capabilities.json`) and validated when the registry is built; a scope
(`src/scope/food-ordering.scope.json`) only chooses which of them an app uses, which
components and functions its surfaces may draw with, and what it is for. A scope may
re-word a capability for the model but cannot reshape one, so a generated scope can get
only three things wrong: an unprovided capability, a component or function the catalog does
not have, and another app's catalog id. The end-user half runs from those two files
unchanged.

A provider need not be remote. A client-side map that answers queries and operates layers
registers the same way — see `AGENTS.md`, including why a map is a capability rather than a
component that carries data, and what a client-side Host's boundary does and does not
cover. The next slice is a small stateful client-side provider, to settle what a
side-effect-shaped `output` looks like and who owns a selection the user makes outside the
generated surface.

## Run

Node `^20.19.0 || >=22.12.0`.

```sh
npm ci
npm run dev        # http://127.0.0.1:5174 — the walkthrough, then the connection panel
npm test
npm run typecheck
npm run build
npm run preview    # http://127.0.0.1:4174
```

Servers bind to `127.0.0.1` only and fail on an occupied port rather than choosing another.
No `.env` is required. The walkthrough runs hand-written turns with no model at all; the
**Generate the interface with the model** toggle is disabled until you sign in, and a
generation that fails for any reason falls back to the hand-written turn and says why.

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

`npm test` — **218/218 passing**: the provider conformance suite over three providers,
both apps' own provider tests and the shared capability gate, the capability registry, the
scope loader and what each refuses, the turn conventions, both apps' turns rendered
headlessly, the scoped catalog and the prompt it produces, the generation pipeline with a
scripted model in place of a live one, the renderer constraints the design depends on, plus
the Responses protocol, the ArcGIS model adapter, PKCE session lifecycle and Portal
normalisation. Typecheck and build pass.

**The conformance suite is where the abstraction is checked.**
`tests/support/capability-conformance.ts` states what is true of any provider — without
naming a restaurant, a pin or a badge — and `tests/capability-conformance.test.ts` runs it
over three: an in-memory backend, a stateful client-side map, and a device fixture that is
unavailable until the user connects it. Two of its rules are not the shared gate and so are
aimed at a deliberately wrong provider as well: a provider writes only where its
declaration said it would, and what reaches the model is smaller than what reached the
screen.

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

The bundle is ~2.74 MB (~776 kB gzipped) and the build reports `node:path` and `util` as
externalised through `langsmith` and `fill-range`. That cost is accepted for now on the
grounds that the builder will need the harness and the two halves should not diverge;
code splitting is the obvious later fix, since the builder is a separate route.

The dependency audit still reports findings from the `braces`/`micromatch` chain under
`deepagents`; narrowing the filesystem toolset is not a fix for them.
