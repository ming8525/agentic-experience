import { createRoot } from "react-dom/client";
import { BuilderPage } from "@agentic-workspace/builder/BuilderPage.js";
import { ALL_SKILLS } from "@agentic-workspace/providers/guidance.js";
import { SAMPLE_PROVIDERS } from "@agentic-workspace/providers/registry.js";
import { createAppStore } from "@agentic-workspace/web/apps/store.js";
import "@agentic-workspace/web/styles.css";

const store = createAppStore(SAMPLE_PROVIDERS.capabilities, localStorage);

createRoot(document.getElementById("root")!).render(
  <BuilderPage capabilities={SAMPLE_PROVIDERS.capabilities} skills={ALL_SKILLS} store={store} />,
);
