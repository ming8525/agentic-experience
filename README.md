# Agentic Workspace

An experiment in agent-driven task workspaces: understand tasks, fill in context, execute operations, and dynamically organize the interface around user goals, data, and available capabilities in one environment.

Building rules and using them have separate pages, but share the same in-memory workspace. Users can work with the current definition directly, without first building or publishing an application.

## Core concepts

| Concept | Responsibility |
| --- | --- |
| Task context | The current goal, user requirements, business rules, and constraints, clarified through interaction |
| Available capabilities | Business tools and UI components actually provided by the platform, selected and composed as needed |
| Business state | Authoritative data, operation progress, and confirmed results, maintained by the Host |
| Interaction view | Lists, forms, summaries, and other interfaces needed for the current task, adapted as interaction progresses |

The basic interaction loop:

```text
Describe a task → Understand the context → Present a useful view
                            ↑                       ↓
                  Update task and view ← User actions and business execution
```

Task clarification and configuration are part of this loop, not a mandatory application-building phase. Reusable ways of working may eventually be saved as workspaces or templates; publishing a standalone application is not a prerequisite.

## Project boundaries

This is an independent experimental repository, not an application workspace in the `agentic-ui-experience` monorepo.

- Integrate the UI layer through the public APIs of `@agentic-ui-experience/ui-core`, `ui-runtime`, and `ui-react`.
- Consume published packages or packaged artifacts, not source-path aliases, deep internal imports, or cross-repository source references.
- Do not depend on the other repository's `apps/*` implementations, scenario registry, chat state, or authentication flow.
- Maintain model access in this repository. Generic parts of `openai-agent` may be copied when needed, after checking licenses, recording provenance, and removing workspace coupling; none have been copied so far.
- The UI packages own UI contracts, state handling, and rendering. They do not replace this project's business data, permissions, or tool execution logic.
- Do not redefine the UI protocol or generate executable component code for an individual task.

The application currently consumes the three ui-* packages from the npm registry, all pinned to `0.0.1-beta.8`; the old `vendor/` tarballs are no longer used. This repository is for demos and staged validation only, not for maintaining artifact-provenance or vulnerability-remediation assessment documents.

## Operating principles

- Supporting multiple scenarios requires explicit component and business-capability boundaries; it does not mean arbitrary operations are allowed.
- Reuse existing data contracts. Introduce fields or rules only when the business task requires them, rather than generating a complete application schema for every response.
- Presentation changes, business-rule changes, and data writes are separate actions, each requiring appropriate validation and confirmation.
- The Host is the authoritative source of business state and operation results. Generating a button or receiving a UI Action does not prove that a business operation succeeded.
- Missing data, unavailable capabilities, and execution failures must be explicit. Do not present simulated feedback as a real result.
- Credentials must not enter frontend build artifacts, generated configuration, or version control.

## Current status

### Current stage-two slice: Build Schema / Use Schema

The user has reported successful local validation of definition generation, record dialogue, the Schema panel, Portal login, and built-in model connections. This slice separates the two existing interactions into two routes rather than adding another agent or save path. The root demo continues to use the real `deepagents/browser` SDK and ArcGIS Responses adapter; it does not select templates by scenario name.

| Page | Route | Actions |
| --- | --- | --- |
| Build Schema | `/builder` | Describe requirements, review and confirm a candidate definition, inspect current/candidate schemas, load manual examples, and edit JSON |
| Use Schema | `/app` | Prepare records through dialogue under the current rules, confirm insertion into the original form, edit manually, and use the original save button and Host records/receipts |

The root path `/` and unknown application paths are replaced with `/builder`. The use page can work directly with the default example without generating a definition first. Enabling a new definition leaves the user on the builder page; use the Use Schema navigation link to open the use page.

**Use the top navigation to switch pages within the application.** Both pages share the current tab's authorization, definition, dialogues, and business state. Navigation preserves unsent text, pending candidates, JSON edits, Schema disclosure state, manual drafts, and records. In-flight generation may finish on the other page, but never automatically enables a definition, fills a form, or saves a record. Existing operations such as connection changes, definition replacement, and manual editing invalidate candidates according to their respective rules.

**Refreshing or opening a new tab is different from in-app navigation:** each creates a fresh in-memory workspace with the default example and no login. Custom definitions, candidates, and records are not restored. A route URL is not a share link for a published definition; this slice adds no storage, publishing, or cross-tab synchronization.

Each outcome has its own confirmation boundary:

| Outcome | Evidence | What it does not mean |
| --- | --- | --- |
| Valid definition candidate | Full local validation passes; fields, rules, components, and read-only JSON are displayed | The definition is not enabled, and no record has been written |
| Definition enabled | The user confirms enabling it, then confirms clearing existing records and drafts | No business data is saved automatically |
| Valid record candidate | Field values satisfy the current rules and map completely to data the original form can submit | The form has not been filled; model text is not user confirmation |
| Form filled | The user confirms insertion into the form, atomically replacing the entire unsubmitted draft | **Not yet saved**; no merge with the manual draft, and no change to records or the submission nonce |
| Record saved | The user clicks the original save button; the Host validates, actually appends the record, and returns a receipt | A model's success statement cannot substitute for this result |

**How dynamic schemas work:**

```text
Requirements dialogue → Generate/revise a complete definition → Local validation → Pending candidate
                                                                                       ↓ Confirm enabling
                                                                        Current definition → Form and validation rules
                                                                                       ↓
Record dialogue → Candidate field values → Confirm insertion into the original form → Original save button → Host record/receipt
```

- **The data rules in `dataSchema` can change**: for example, add a handoff note, adjust required fields, or change the storage-condition enum, within the supported field types and constraints. `required` requires a property to exist; a non-empty string also needs `minLength`.
- **The component subset in `componentRefs` and UI declarations in `uiMessages` can change**: the model selects existing components and declares instances, layout, and data bindings. It does **not generate or modify the component-type schemas** for TextField, ChoicePicker, or other underlying components, and does not generate executable component code.
- Requirements dialogue uses the most recent fully validated generated definition as a reference. A manually loaded current definition does not automatically become model input; starting a new requirement clears the reference. Initial fixtures are examples, not fixed templates selected by scenario name.
- **Record dialogue, form filling, and saving do not change the schema.** Passing candidate validation does not activate a definition; explicit confirmation is required to replace the current rules and form.

The **live Schema inspector** below the requirements dialogue on the builder page can be expanded or collapsed. Its left column shows the enabled definition; its right column shows the candidate that has not yet been enabled. Both expose data-rule JSON, the component subset, and a collapsible UI component structure. Generating a new candidate leaves the left column unchanged; only confirming the candidate switches it. Stopping, failing, or resetting removes an invalidated candidate.

“Live” means the panel follows valid local state, not unvalidated generation fragments. Expanding or collapsing it does not call the model. The panel is read-only and excludes initial drafts and live business values. JSON in the editor below takes effect only after validation and confirmed loading; unloaded edits are not the current schema.

**Run the root demo** (Node `^20.19.0 || >=22.12.0`):

```sh
npm ci
npm run dev
# http://127.0.0.1:5174/builder — Build Schema
# http://127.0.0.1:5174/app     — Use Schema

npm test
npm run typecheck
npm run build
npm run preview
# Production build: http://127.0.0.1:4174/builder or /app
```

The server binds only to `127.0.0.1` and fails if the port is occupied rather than choosing another port. Stop it with Ctrl+C. No `.env` is required. Loading the page, navigating routes, switching models, inspecting schemas, loading manual definitions, confirming form insertion, and saving records do not call the model. Only explicitly sending requirements or a record description loads and invokes the corresponding agent. Login starts only when the login button is clicked.

Vite's development and preview servers support direct navigation and refresh on both routes. A future static host must fall back to `index.html` for application paths while serving static assets and the independent `/oauth-callback.html` normally. The OAuth callback must not be replaced with the main application.

**Model connection:**

1. In the shared model-connection panel, select **GPT-6 Astra** (default) or **GPT-6 Sol**. There are no baseURL, model ID, or token fields to fill in.
2. Confirm the **Portal URL**, which defaults to `https://devext.arcgis.com`. Enter an HTTPS Portal root URL or its `/sharing/rest` URL. Changing the Portal does not automatically change the model-service address, nor guarantee that the Portal supports the current public client ID or model permissions.
3. Click the **ArcGIS login** button and complete application authorization in the popup. The main page does not navigate away, and current drafts and records are preserved. An existing ArcGIS Online website login does not mean this devext application is authorized. Do not send passwords, verification codes, or tokens to chat.
4. Both dialogues require a valid login. Switching models clears both dialogues and candidates, but preserves valid authorization for the same Portal, the current definition, manual drafts, and records. Changing the Portal, disconnecting, or credential expiry clears this application's authorization and dialogue candidates. Refreshing does not restore login.

**Live-environment prerequisites:** the public OAuth client ID is `HpuiPucqx1hl0T0P`. The target Portal must already have the actual callback URL registered: `http://127.0.0.1:5174/oauth-callback.html` for development or `http://127.0.0.1:4174/oauth-callback.html` for preview. This repository does not automatically create or modify registrations. The Portal must also support PKCE S256 and browser token exchange/CORS. Missing registrations, blocked popups, or incompatible services fail explicitly, without falling back to manual token entry, a proxy, or persistent login.

Built-in profiles live in `src/connection-config.ts`: `gpt-6-astra` / `gpt-6-sol`, with direct endpoints `https://aimodelsdev.arcgis.com/gpt-6-astra/openai/v1` / `https://aimodelsdev.arcgis.com/gpt-6-sol/openai/v1`. **The user reported successful validation of the current connection changes; the development session did not independently revalidate the live service, and this does not establish compatibility for both models, other Portals, or other Origins.** The reference application's `localhost:4141` service was not ported. After changing environments, verify the actual deployment, permissions, and OAuth registration; do not probe guessed addresses with a real token.

**Business acceptance steps after connecting:**

1. On **Build Schema**, use the confirmed sample-handoff definition. If refreshing has discarded it, load previously saved definition JSON or describe it again in the requirements dialogue: “Record sample handoffs. Sample ID and recipient must be present and non-empty. Storage conditions are room temperature, refrigerated, or frozen. Handoff notes may be empty.” Expand the Schema panel to review the definition, then confirm enabling it. **Enabling clears previous records and drafts; it does not migrate them.**
2. Use the top **Use Schema** navigation link and confirm the current definition is active. In the record dialogue, send: “Sample S-042, recipient Lin, handoff notes empty.” Answer follow-up questions about missing fields, such as “Storage condition is refrigerated.” Review each candidate field and its read-only JSON. The original form and saved records must remain unchanged when the candidate appears.
3. In the same record dialogue, send “Change refrigerated to room temperature” and review the updated complete candidate. Confirm insertion into the form: the original controls display those values, the record count remains unchanged, and the feedback states that the record is **not yet saved**.
4. Review or edit the original form, then click its original save button. Only now should the record count increase, with the Host reading back actual string values and displaying a real receipt. The record dialogue and old candidate eligibility are cleared.
5. Generate another candidate, manually change a value in the original form, and confirm the candidate is invalidated. Changing the value back must not revive it. Also try stopping and immediately retrying, switching models, or disconnecting. The latter two clear both kinds of candidates but preserve manual drafts and saved records. Starting a new record clears only the record dialogue/candidate, not the form or records.

**Data sent and connection behavior:**

- Definition dialogue sends requirements, completed definition dialogue, and the most recent validated definition.
- Record dialogue sends only the current data rules, field labels and actual control types, option label/value pairs, component subset, definition id/version, and the record text/completed record dialogue/latest fully validated candidate values. A reference candidate is validated data, not user approval. Labels and options are also sent; do not put content in them that should not be uploaded.
- The two contexts and tool permissions are separate. Current manual form values, initial drafts, static Text, saved records, receipts, the Host/runtime, and local identity/submission-control information are not uploaded automatically.
- The access token exists only in private runtime memory and per-turn closures. It does not enter chat, source code, env files, logs, or browser persistent storage. Refresh tokens are not saved, and tokens are not renewed automatically. Disconnecting does not sign the user out of the entire Portal SSO session. Stopping discards the unfinished turn but cannot guarantee that the remote service has not executed or charged for it.

Model requests are fixed to `POST {baseURL}/responses` with `x-Esri-Authorization: Bearer <token>`, native fetch, `stream:false`, `store:false`, `parallel_tool_calls:false`, and encrypted reasoning replay. There is no Chat Completions, proxy, or automatic HTTP retry. The service must allow the root page's actual Origin (`http://127.0.0.1:5174` for development, `http://127.0.0.1:4174` for preview), POST/OPTIONS, Content-Type, and x-Esri-Authorization. Invalid credentials and insufficient permissions are handled separately: explicit credential rejection such as 401/498/499 requires login again, while 403 does not automatically log the user out. The user reported successful local validation of the current Portal/model connection; route development used only synthetic HTTP regression tests and did not call a live model.

**Retained manual entry points:** equipment checks (ChoicePicker) and interview notes (Divider) share the original Host, subset Catalog, and public renderer. JSON can also be edited, validated, and loaded. Manual saving requires no model configuration. Invalid definitions or a canceled switch preserve the current instance. Every manual load attempt, including invalid JSON, ends both generation flows and revokes candidate eligibility.

Minimal contracts and boundaries:

- A definition remains `id / version / dataSchema / componentRefs / uiMessages`; see [`fixtures/scenarios.ts`](fixtures/scenarios.ts) for manual examples. Data is limited to 1–12 flat string fields, string enums, minLength, required, and additionalProperties:false. No executable code is generated.
- Available components are Column, Row, Text, TextField, ChoicePicker, Button, and Divider. Each instance creates a true subset and strict runtime, with no UI functions and at most 48 components. Generated static Text is restricted to explicit h1–h5/caption plain-text variants. Dialogue and record candidates are displayed as plain text, without executing HTML/Markdown. Package rich-text policies are unchanged.
- `/draft` is the unsubmitted draft; `/view` is the Host projection. Inputs cannot bind to `/view`. This is consumer-side validation, not a package-provided path ACL. The sole business operation remains `record.create`, using the original renderer → onAction → Host save path, with no second submission path. Idempotency, real receipts, and separate view rebuilding after projection failure are preserved.
- Record candidates accept only `propose_record_draft({ values: { ... } })`. Every text control requires an explicit string, even for optional properties. Values are not automatically filled with empty strings, trimmed, coerced, or merged with manual data. Omitting an optional single-choice field is different from selecting an explicit empty-string option. Partial candidates are not retained before full validation. Each value is limited to 8,000 code units, and each record to 32 KiB.
- Before insertion, the current instance, submission nonce, and draft revision/baseline are checked again. Real manual edits, including changing a value and changing it back, saving, rebuilding the view, switching definitions, or disposal invalidate old turns/candidates. Late-result checks supplement cancellation. An explicitly rejected transaction may preserve a still-valid candidate; an exception after adoption must not be presented as a rollback or trigger duplicate insertion.
- Agents can propose, but cannot confirm, fill forms, or write records. Model binding and tool dispatch in each real SDK graph allow only `propose_definition` or `propose_record_draft`, respectively; default file/task/execute/todo capabilities are unavailable. Offload is disabled, and the pinned version replaces SummarizationMiddleware by name. SDK upgrades require rerunning isolation tests; `tools:[]` must not be treated as disabling every default capability.
- Each turn has its own graph/AbortController and SDK in-memory backend, without persistence. Each dialogue allows at most 6 turns and 24 KiB of text history; each turn allows at most 4 model calls, 3 proposals, and 1 successful candidate. Canceled, failed, unauthorized, over-limit, or incomplete turns publish no candidate. There is no automatic truncation/summarization, and raw Responses replay is not retained across user turns.
- If the current token appears in request content or response text, metadata, or parsed tool arguments, the entire turn is rejected rather than redacted and then accepted. Tokens with leading or trailing whitespace are rejected before sending. This does not claim to detect arbitrarily encoded or fragmented secrets.

**Actual dual-route validation on 2026-10-19:**

The following automated results were produced in the route-development session. User acceptance of the live service is listed separately; synthetic HTTP tests do not substitute for live-model revalidation.

| Check | Result |
| --- | --- |
| Root `npm test` | **555/555 passed**; 15 route tests added, retaining Portal normalization, PKCE lifecycle, connection invalidation, and expiry-during-confirmation regressions |
| Root typecheck / build | **Passed**; includes the independent OAuth callback build entry, with existing build warnings retained |
| Public runtime browser gate | **6 groups passed**; real-control ABA edits, atomic insertion, subscriptions after transaction replacement, preservation on rejection, original saving, and invalidation |
| Production-browser manual-workflow regression | **14 groups passed**; cross-page Schema review, form editing, and saving, with no model/business fetches, external requests, or console errors/warnings |
| Production-browser definition dialogue + HTTP fixtures | **19 groups passed, 36 intercepted model requests**; native confirmation held open until authorization expired, with both accept and cancel paths revoking candidates and preserving business state; manual loading still works while logged out |
| Production-browser record dialogue + HTTP fixtures | **11 groups passed, 42 intercepted model requests**; real fetch → adapter → SDK → candidate → explicit form insertion → original save → Host readback; cross-page Schema inspection does not revoke a valid candidate |
| Portal / model-connection browser regression | **8 groups passed, 31 intercepted model requests**; 12 synthetic authorization attempts, 8 token exchanges, and 9 real local callback navigations; covers model switching, cancellation, timeout, expiry, late authorization/401, the latest record controller, no logout on 403, narrow-screen keyboard use, and invalidation on refresh |
| Dual-route browser regression | **8 groups passed, 36 intercepted model requests**; deep links and path normalization, History back/forward, real DOM separation, preservation of input/disclosures/authorization/candidates/drafts/receipts, off-page completion, cancellation/retry and old-instance isolation, form insertion and single saving after renderer remount, cross-page OAuth, refresh, and native new-tab behavior |
| Development-server route entry points | **Direct navigation and refresh passed for both routes**; production-preview deep links and refresh are also covered by the route suite |
| Live Schema inspector | **Covered by manual-workflow, definition, record, and route regressions**: complete candidates remain separate from the current definition, switching occurs only after confirmation, invalidated candidates are removed, record operations do not change schemas, keyboard disclosure and cross-page expansion state work, and refresh does not persist state; initial/live business values are excluded |
| Previous root-page slice with real ArcGIS / an actual LLM | **User reported local acceptance passed**; the development session did not independently revalidate the live service |
| Live record dialogue and Schema panel | **User reported local acceptance passed** |
| Portal login and built-in model connection | **User reported successful local validation**; the development session did not independently revalidate the live service, and the result does not extend to all models, Portals, or Origins |

The six browser suites passed **66 groups** in total. Record-browser checks use an unfamiliar definition and non-fixed surface/submitter, covering clarification, continued revision of candidates not yet inserted, correction of invalid proposals, exact replay/call_id handling, concurrent manual editing/saving, cancellation with immediate retry, connection/manual-switch isolation, exclusion of private drafts and records from uploads, and plain-text resource boundaries. Route regressions unmount/remount pages through real navigation. Inputs remain read-only during generation; background completion produces only a candidate, and completion from an old turn after stopping or replacing an instance cannot clear new text. Desktop and 390px screenshots of both pages were inspected, along with keyboard behavior, heading focus, and reduced-motion support. There were no pageerrors or unexpected external requests. The definition and record HTTP suites each produced **1 expected HTTP console error** from a 401 negative case; the connection suite produced **2 expected HTTP console errors** from 401/403 negative cases. These are not counted as unexpected errors.

Browser scripts are **not included in `npm test`**:

- After starting production preview, run the dual-route suite with Playwright MCP `browser_run_code_unsafe({ filename: "tests/routes-browser-check.mjs" })`, followed by [`tests/browser-check.mjs`](tests/browser-check.mjs), [`tests/stage2-browser-check.mjs`](tests/stage2-browser-check.mjs), [`tests/record-browser-check.mjs`](tests/record-browser-check.mjs), and [`tests/connection-browser-check.mjs`](tests/connection-browser-check.mjs). `filename` also accepts an absolute script path. Screenshots are written to `.playwright-mcp/`.
- Run [`tests/runtime-browser-check.mjs`](tests/runtime-browser-check.mjs) for the public runtime gate; it requires the development server at `127.0.0.1:5174`. `tests/runtime-gate.html` is an independent test entry, not imported by the production App.
- Model, connection, and route scripts use isolated browser contexts, synthetic OAuth codes/tokens, the real local callback HTML, and precisely intercepted authorize, token-exchange, and Responses requests. They do not reuse user SSO, read storageState, call real models, or add a production mock mode. Browser CI is not configured yet.

Remaining warnings: the main application and shared agent-graph chunks exceed 500 kB; the SDK's node:crypto, node:fs/promises, node:path, and util imports are externalized. Compatibility handling is limited to replacing the process.platform constant and aliasing bare path; no additional Node shims were added. The SDK installation audit reported 3 low, 1 moderate, and **4 high** findings. Route development did not rerun the audit or apply forced fixes, and disabling the corresponding tools is not claimed as a vulnerability fix.

**This is not the complete second stage.** Record candidates constrained by the current definition and user-confirmed form insertion are implemented. Agents cannot autonomously modify the current UI/schema, directly write records, or call business tools. New composite Component Schemas, a business backend, persistence, update/delete operations, and migration are not implemented. The independent SDK spike was left unchanged and was not rerun during route development.

### Completed independent SDK spike

`spikes/deepagents-browser/` is an independent Vite + plain TypeScript SDK validation supporting **mock** and **ArcGIS Responses API** modes. Model access is implemented. On 2026-10-13, the user successfully ran a complete tool round locally with the current ArcGIS service configuration and **`gpt-6-astra`**. This result applies only to that configuration, not to other services, models, or Origins.

This is not a complete task workspace or MVP. It has no business backend, model proxy, OAuth login, business implementation, or ui-* integration. Its Host is only an in-browser layer for controlled tool execution and result validation.

### Install and run

Run from the repository root (validated environment: Node 22.23.2, npm 10.9.8; Vite requires Node `^20.19.0 || >=22.12.0`):

```sh
npm --prefix spikes/deepagents-browser ci
npm --prefix spikes/deepagents-browser run dev
# http://127.0.0.1:5173/; loopback only; stop with Ctrl+C

npm --prefix spikes/deepagents-browser test
npm --prefix spikes/deepagents-browser run typecheck
npm --prefix spikes/deepagents-browser run build
npm --prefix spikes/deepagents-browser run preview
# http://127.0.0.1:4173/; actual build output; stop with Ctrl+C
```

Ports use `--strictPort`: an occupied port produces an error instead of silently selecting another. No `.env` is required. Do not put credentials in `VITE_*` build variables.

### Using the page

- **Mock (default):** no configuration or model network requests. After Run is clicked, a deterministic model requests real file-tool writes and readback, then returns text. A simulated model-error toggle remains available.
- **ArcGIS · Responses API:** enter the model API **baseURL**, the actual **model ID** available in the organization, and a **short-lived ArcGIS token** on the local page, then click Run. The baseURL is not a Portal/OAuth URL and does not include `/responses`. Enter the raw token without a `Bearer ` prefix. There is no guessed default service address or model ID.
- Page loading only imports the SDK. Each click creates an independent model, agent, file state, and AbortController. Configuration is locked while running. After cancellation, retry can start immediately; the old round cannot overwrite results or unlock the new round. Cancellation cannot guarantee the server has not executed or charged for the request.
- Any configuration change clears old results. Changing the baseURL clears the token, as does switching back to mock mode. Each round uses an in-memory snapshot of configuration and token; mid-round token replacement, automatic renewal, and checkpoint resumption are not supported.

Enter only a model-service address you trust and are authorized to use: the token is sent to that address, and URL validation is not a trusted-domain allowlist. Normal services require HTTPS; loopback HTTP is for local testing only. URL usernames/passwords, queries, fragments, and accidentally entered full inference endpoints are rejected.

Credentials do not enter model messages, tool schemas, serializable model configuration, logs, env bundles, or localStorage/sessionStorage. A password field only masks the display; it is not a secrecy boundary against local users or browser extensions. The page does not display raw error bodies, graph state, or internal reasoning data, and redacts exact echoes of the current token in successful responses. Do not send real tokens to chat or commit them to the repository.

### Fixed Responses contract

[`arcgis-responses-model.ts`](spikes/deepagents-browser/src/arcgis-responses-model.ts) uses the public `BaseChatModel` and browser-native `fetch`; [`responses-protocol.ts`](spikes/deepagents-browser/src/responses-protocol.ts) handles the JSON protocol. There is no second agent runner or vendor SDK.

```text
POST {baseURL}/responses
Content-Type: application/json
x-Esri-Authorization: Bearer <short-lived runtime token>
```

- Requests use fixed `stream: false`, `store: false`, `parallel_tool_calls: false`, and `include: ["reasoning.encrypted_content"]`. There is no `previous_response_id`, conversation, item_reference, or Chat Completions fallback.
- Requests use `input` and flat Responses function-tool definitions with explicit `strict: false`. Public schema **input** conversion preserves optional `read_file` offset/limit fields. Immutable tool binding does not mutate original tools or shared model configuration.
- IDs map as `function_call.call_id → AIMessage.tool_calls[].id → ToolMessage.tool_call_id → function_call_output.call_id`; neither the output item's `id` nor the response's `id` is substituted.
- Text is extracted from assistant-message `output_text` blocks inside `output`, not from the SDK convenience property `response.output_text`. Complete, ordered output is stored in that round's message as `response_metadata.responsesReplay` and replayed once, field for field, on the next model call. Reasoning is neither decrypted nor displayed, and no model-instance-level accumulated history is used.
- Only text and custom function tools are supported. Invalid arguments, missing/duplicate call_id values, orphaned tool results, missing required encrypted reasoning, multiple parallel calls, unsupported types, model refusal, failed responses, and incomplete responses fail explicitly rather than being presented as completion.
- Each request reads the current round's token closure. It sends neither a standard Authorization header nor cookies, follows no redirects, and retries nothing automatically. Authentication errors such as 401/403/498/499 use safe summaries. When DeepAgents wraps errors in multiple layers, only this project's safe error types are recognized along a bounded cause chain.

The service must allow the page's actual Origin, such as `http://127.0.0.1:4173`, POST/OPTIONS, Content-Type, and x-Esri-Authorization. See the user's local live-test result below for the current configuration. After changing the organization, service, model, or Origin, separately verify compatibility with these Responses fields, stateless reasoning, and the token audience/permissions. A proxy backend or API fallback will not be used to hide incompatibility.

### Real graph and success criteria

- `createDeepAgent`, `createFilesystemMiddleware`, and `StateBackend` are imported from **`deepagents/browser`**, with execution through `agent.invoke` and a recursion limit of 20. The mock only emits `AIMessage.tool_calls` in a fixed sequence; it never executes tools or changes files directly.
- `StateBackend` is the SDK's **in-memory virtual filesystem**, not an HTTP backend, and does not access the user's disk. There is no store/checkpointer or persistence; each run instance is invoked only once.
- The model sees only `read_file` and `write_file`. Dispatch checks tool names and the fixed path `/browser-proof.txt` again. No `execute`, `task`, shell, eval, or arbitrary JS is exposed. Browser restrictions do not replace external-service permissions.
- Tool requests are correlated with actual `ToolMessage` results by call ID. Success requires a completed write of the correct content, matching readback after the write, an exact match in the final file content, and non-empty final AI text with no pending tool calls. A dispatch attempt, a model's success claim, writing without reading, or incorrect content does not pass.
- Mock mode requires exactly 3 model calls, 2 tool calls, and 6 messages. ArcGIS mode does not fix the call count, but remains bounded by the graph limit. Evidence includes only verified tool results, final text, and the verification file, not a dump of internal state.

The current verification content is `Hello from the real DeepAgents browser graph.` This fixed text is specific to the SDK spike, not a future architecture hardcoded around business scenarios.

### Actual dependencies and public APIs

- Direct dependencies are pinned to `deepagents@1.14.2`, `@langchain/core@1.2.17`, `langchain@1.5.16`, and `path-browserify@1.0.1`; development dependencies are `vite@8.3.4`, `typescript@7.0.2`, and `tsx@4.23.15`.
- The lockfile pins SDK peer runtimes: `@langchain/langgraph@1.5.0`, `@langchain/langgraph-checkpoint@1.2.0`, `@langchain/langgraph-sdk@1.12.4`, and `langsmith@0.9.0`. Installing these packages does not mean network services or tracing are enabled.
- `tsx` is used only with Node's built-in test runner. Protocol tests use real LangChain messages; graph tests use real DeepAgents and file tools. No business-runtime dependencies or additional shims were added.

### Verified and unverified behavior

Validation on 2026-10-13 was separated into the following layers; none substitutes for another:

| Layer | Result |
| --- | --- |
| Node protocol, model-adapter, and graph regressions | **67/67 passed**; includes call_id, schemas, complete replay, four-call model rounds, state isolation, out-of-scope tools, errors, and cancellation |
| TypeScript / production build | **Passed**; build warnings listed below remain |
| Real Chromium production page | **19 check groups passed**; synthetic tokens and intercepted HTTP fixtures |
| Direct browser connection to real ArcGIS / an actual LLM / the current Origin | **User's local live test passed**; `gpt-6-astra` completed the tool round; not independently revalidated by the development session |

Local execution evidence provided by the user on 2026-10-13 showed 3 model calls and 6 messages: `write_file` succeeded before `read_file` ran; two distinct call IDs correctly correlated tool results; readback and final `files["/browser-proof.txt"].content` both exactly matched the verification text. The model ended with non-empty text. This record contains no service address, token, or raw network response, and does not establish compatibility with other models, Origins, streaming, or unexposed capabilities.

Browser checks used Playwright MCP and Chromium **155.0.8059.40**, covering:

1. SDK loading without model requests; repeated mock success, expected errors, and recovery, with zero model HTTP requests or console errors/warnings during mock rounds.
2. Real `fetch → Responses adapter → DeepAgents graph → file tools`, distinct call_id and item id values, reasoning/output replayed field for field in order without duplication, and no stale history between runs.
3. Configuration validation; rejection of 401 responses, authentication errors inside HTTP 200, invalid JSON/arguments, incomplete responses, missing reasoning, unauthorized tools, and false success claims. Error responses containing synthetic tokens did not leak them.
4. Result clearing on configuration changes and token clearing on address changes; immediate retry after cancellation, with old successes/errors unable to overwrite or unlock a new in-flight round; token echoes in successful responses were masked.
5. **31 intercepted fixture requests**, no live-service requests or unexpected external requests, and zero pageerrors or unexpected console errors/warnings. The 401 negative case produced **1 expected browser HTTP console error**, rather than being hidden behind an “all console counts are zero” claim.
6. `process`, `Buffer`, and `require` were all `undefined` on the production page; localStorage/sessionStorage were empty. Desktop and 390px narrow-screen screenshots were inspected, with no horizontal overflow.

Reusable browser-check logic lives in [`tests/browser-check.mjs`](spikes/deepagents-browser/tests/browser-check.mjs) and accepts an external Playwright `Browser`. For that validation, it was assembled with fixtures into a self-contained function for MCP execution, without adding a Playwright dependency to the application. `npm test` **does not include** these browser checks, and browser CI is not configured. HTTP fixtures are a testing mechanism, not a third product mode.

### Remaining compatibility and dependency limitations

**This is not a claim of unmodified native-browser compatibility or production readiness.**

- Unmodified `deepagents/browser` accesses `process.platform` during import through `micromatch → picomatch`, immediately failing with `process is not defined`. `vite.config.ts` only replaces that constant with `"browser"` and maps bare `path` to the MIT-licensed `path-browserify`. It does not map `process.env` or inject machine environment variables or secrets. Vite's development page may create a platform object solely for define replacement; this is not a Node runtime.
- Zero-argument `new StateBackend()` failed in browser `write_file` with `Cannot read properties of undefined (reading 'configurable')`. The spike uses the still-public but **deprecated** `(runtime) => new StateBackend(runtime)` form; SDK upgrades require revalidation.
- Builds still warn about externalized `node:crypto`, `node:fs/promises`, `node:path`, and `util`, and about two chunks of approximately 838 kB / 569 kB exceeding 500 kB. Warnings have not been hidden and shims have not been expanded. Only the restricted text path is validated; unexposed capabilities are not guaranteed to work.
- The post-install audit still reports **4 high** findings from the `braces@3.0.3` stack-exhaustion issue and its `micromatch` / `fast-glob` / `deepagents` dependency chain; see [GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm). Not exposing glob/grep does not fix the vulnerability. The suggested `audit fix --force` downgrade to `deepagents@0.0.2` was not applied.
- There is no OAuth, automatic renewal, streaming, multimodal support, Responses built-in tools, server-side sessions, business persistence, sandbox, ui-* integration, or generic workflow platform.

To reproduce the failure without platform/path compatibility handling, first stop the normal development server; do not run both development modes at once:

```sh
npm --prefix spikes/deepagents-browser run dev -- --mode baseline --force
# http://127.0.0.1:5173/: SDK loading fails and the Run button is disabled
# Stop this server and run normal dev again to restore compatibility mode
npm --prefix spikes/deepagents-browser audit
```

Sources and licensing: ArcGIS protocol and authentication were referenced from the sibling repository's `agentic-ui-experience/packages/openai-agent`. This project implements its own thin layer and **has not copied private wrappers or old apps code**. References reviewed include the [official npm package and browser entry](https://www.npmjs.com/package/deepagents), [official DeepAgents README](https://github.com/langchain-ai/deepagentsjs#runtime-entrypoints), [model configuration documentation](https://docs.langchain.com/oss/javascript/deepagents/customization#model), and [Esri authorization-header documentation](https://developers.arcgis.com/documentation/security-and-authentication/reference/http-authorization-headers/). DeepAgents, the LangChain runtime, and path-browserify are MIT-licensed. Other inspected dependencies include ISC, Apache-2.0, BSD-3-Clause, and build-time Lightning CSS under MPL-2.0. Vite generates `dist/.vite/license.md`; retain third-party licenses when distributing build artifacts.
