# AGENTS.md

## Core idea

```
builder  → conversation → a scoped service contract  =  an app
end-user → conversation with that app → the app answers with generated UI
```

An app is **not a user interface**. An app is a **scope**. The concrete interface is
generated per turn at runtime and constrained by that scope.

This is the thesis the repository exists to validate. Everything below follows from it.

## The scope artifact

```jsonc
{
  "id": "...", "version": "...",
  "service": { "types": { /* named, $ref-able */ }, "methods": [ /* see below */ ] },
  "intent":  { /* generation prior, NOT enforceable */ },
  "componentProfile": { /* derived from service, then manually narrowed */ }
}
```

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
| `input` / `output` | `$ref` the shared types |
| `effect` (`read`/`write`) | decides the confirmation gate |
| `confirm` | writes require an explicit user action; an agent can never self-confirm |
| `idempotent` | write methods reuse the Host nonce mechanism |
| `resultPath` | where the Host writes the result in the data model, so components can bind it |
| `agentSummary` | which fields reach the agent's context; the rest go to the data model only |

`agentSummary` is the single point where display integrity, token cost and privacy meet.
Full data goes to the screen; a bounded summary goes to the model.

Methods may be **task-shaped**, not only CRUD-shaped. `reorderLastOrder()` is better than
making the agent compose three CRUD calls: fewer chances to err, and it gives `intent`
somewhere to land. The method set is what the builder is really designing.

## Hard rules for generated UI

These are not style preferences. Each one closes a concrete failure.

1. **The agent owns `updateComponents`; the Host owns `updateDataModel`.**
   If the agent relays capability results into the data model, every price and name on
   screen becomes model-authored. Structure from the agent, content from the Host.
2. **Two data-model regions.** An interaction region the agent may write, and a
   capability-result region only the Host may write. This generalises the older
   `/draft` writable vs `/view` read-only split, whose instinct was correct.
3. **WYSIWYS — what you see is what you submit.** Every path bound in a submit action's
   `context` must be displayed by some component on the current surface. Otherwise the
   agent can render one total and submit another.
4. **Per-turn full surface replacement is A2UI's own designed model** ("Emit a full surface
   replacement on each turn unless you are only updating bound data"). Do not freeze a
   component tree at build time — that is precisely the mistake this rewrite undoes.
5. **No executable code generation, ever.** The agent emits A2UI messages, never HTML,
   JSX, CSS, JS, or component implementations.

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

Known protocol limits worth designing around: binding paths are JSON Pointer only and
**cannot filter or query**; to show a selected item, store its index or value in the data
model and bind by that path.

## Dependency boundaries

- Consume `ui-core`, `ui-runtime`, `ui-react` through public package APIs and published
  versions. No source-path aliases, deep internal imports, or cross-repo source references.
- Do not adopt the sibling `agentic-ui-experience` repo's `apps/*`, scenario registry, chat
  lifecycle, or auth flow as an implicit foundation.
- Keep model transport separate from task reasoning and business execution.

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
