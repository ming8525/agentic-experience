# AGENTS.md

## Project intent

Agentic Workspace is an independent experiment in task-oriented interaction: clarify a goal, use available capabilities, maintain authoritative business state, and adapt the interface within one workspace.

Do not assume a separate Builder-to-App workflow is required. Clarification and configuration are part of the task loop; saved templates and app publishing are optional future capabilities.

## Dependency boundaries

- Consume `@agentic-ui-experience/ui-*` through public package APIs and versioned releases or packaged artifacts.
- Do not import source files or app-local helpers from the sibling `agentic-ui-experience` repository. Do not add aliases or deep imports that bypass package exports.
- Do not copy its examples, scenario registry, chat lifecycle, or authentication flow as an implicit application foundation.
- Generic model-access code from `openai-agent` may be copied deliberately when needed. Review licensing and transitive dependencies first, retain required notices and source provenance, remove workspace coupling, and maintain the copied code here.
- Keep model transport separate from task reasoning and business execution.
- If a shared UI package has a genuine defect or missing public API, report it and fix it at the package layer rather than adding an application-specific bypass.

## Architecture and safety

- Distinguish task context, available capabilities, authoritative business state, and presentation state.
- Reuse UI Spec, Runtime, and Renderer behavior from the UI packages; do not implement another renderer or fork the protocol inside the app.
- Component schemas, business-data schemas, and concrete UI messages are different contracts. A new task does not automatically require a new component catalog.
- Treat model output and imported data as untrusted input. Validate definitions, references, bindings, and actions before accepting them.
- The Host owns data access, permissions, side effects, and execution results. UI actions must be routed to actual allowed operations and validated against current state.
- A generated confirmation message is not evidence of successful execution. Clearly distinguish local simulations from external operations.
- Never let presentation changes silently alter permissions or business rules. Apply suitable confirmation to consequential changes and external writes.
- Do not expose long-lived privileged credentials in frontend code, environment variables bundled by the frontend, generated definitions, or committed files.

## Scope and development

- Prefer small, task-driven vertical slices over a generic workflow engine, application platform, or component-code generator.
- Different task examples should exercise shared capabilities, not trigger business-name-specific implementation branches.
- Keep dependencies minimal and document concrete setup/build/test commands when a runnable scaffold is introduced.
- Do not claim the application is runnable or that tests pass before the relevant implementation and verification exist. Distinguish isolated SDK spikes and mock-model tests from a complete application or real-model integration.
