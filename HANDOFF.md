# HANDOFF — 2026-11-23

`develop` holds everything through PR #38. Rules and conventions are in `AGENTS.md`,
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

1. Whether a search by words finds the field: watch outlined layers for a wrong field picked.
   Embeddings (Experience Builder's way) behind the same search only if it does not.
2. The map's own tools (legend, layer list, later others) by chat: the user asks to show, hide or
   open them, and layers' visibility, through map tools the model calls. Today every map has the
   legend and the layer list, and only the user's hand changes visibility.
3. Later candidates: apps as Portal items; streaming.

## Live runs

`E2E_LIVE=1 pnpm e2e` (:5175, a human sign-in) is the smoke test; `E2E_LIVE=builder` runs the
preview-feedback journey on US Major Cities. Conventions are in `AGENTS.md`.
