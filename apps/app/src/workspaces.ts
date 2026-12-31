/** The workspaces saved in this browser, each held to what its pages draw. Apart from `main.tsx`, so signing in loads no catalog. */

import { checkKeptAnswers } from "@agentic-workspace/runtime/agent/kept-answers.js";
import { createWorkspaceLooks } from "@agentic-workspace/definition/workspace-looks.js";
import { browserRecords, createWorkspaceStore } from "@agentic-workspace/definition/workspace-store.js";

export const workspaces = createWorkspaceStore(browserRecords(indexedDB), { check: checkKeptAnswers, looks: createWorkspaceLooks(localStorage) });
