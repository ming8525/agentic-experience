// Test-only Vite entry. Nothing from this harness is imported by the application.
import { createElement, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { UIAgentSurface } from "@agentic-ui-experience/ui-react";
import { specimenDefinition } from "./fixtures/definition-fixtures.js";
import { createDemoSession, type DraftStamp } from "../src/ui-bridge.js";

const session = createDemoSession(specimenDefinition());
let stamp: DraftStamp | null = null;
const values = { specimenCode: "S-042", custodian: "林工", storageMode: "chilled" };
const gate = {
  session,
  capture() { stamp = session.captureDraft(); return stamp; },
  current() { return stamp !== null && session.isDraftCurrent(stamp); },
  apply() { if (!stamp) throw new Error("Capture a baseline first."); return session.applyRecordDraft(stamp, { values }); },
};
(window as unknown as { runtimeGate: typeof gate }).runtimeGate = gate;

function RuntimeGate() {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const draft = useSyncExternalStore(session.subscribeDraft, session.getDraftSnapshot);
  return createElement("main", null,
    createElement("h1", null, "Public runtime draft gate"),
    createElement("output", { "aria-label": "Saved records" }, String(state.host.records.length)),
    createElement("output", { "aria-label": "Draft revision" }, String(draft.revision)),
    createElement(UIAgentSurface, { runtime: session.runtime }),
  );
}
createRoot(document.getElementById("root")!).render(createElement(RuntimeGate));
