# HANDOFF — 2026-11-20

`develop` holds everything through PR #32. Rules and conventions are in `AGENTS.md`,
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
  audience/scenario field and a locked view.

## Open, in the order proposed

1. A string comparison with a value the layer does not hold returns 0 silently in
   `queryFeatures` / `setLayerFilter`; checking values first is only a prompt preference. Proposed: on 0 matches, the reply lists the field's actual values.
2. Live validation on a multi-layer and a larger map (schema budget, `SchemaIndex`).
3. Private layer services, starting from a real service and its identity requirements.
4. Later candidates: apps as Portal items; streaming; code splitting the bundle.

## Live runs

`E2E_LIVE=1 pnpm e2e` (:5175, a human sign-in) is the smoke test; `E2E_LIVE=builder` runs the
preview-feedback journey on US Major Cities. Conventions are in `AGENTS.md`.
