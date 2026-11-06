import { createRoot } from "react-dom/client";
import { SAMPLE_PROVIDERS } from "@agentic-workspace/providers/registry.js";
import { AppPage } from "@agentic-workspace/runtime/AppPage.js";
import { createAppStore } from "@agentic-workspace/web/apps/store.js";
import "@agentic-workspace/web/styles.css";

const store = createAppStore(SAMPLE_PROVIDERS.capabilities, localStorage);

createRoot(document.getElementById("root")!).render(<AppPage providers={SAMPLE_PROVIDERS} store={store} />);
