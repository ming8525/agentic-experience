/**
 * The runtime's page, served beside the builder.
 *
 * The preview frame borrows the builder's sign-in by `postMessage`, which only
 * a same-origin parent can answer, so the page it frames has to live here.
 * It is the same `AppPage` over the same provider set the standalone app
 * mounts — what differs is only where it is deployed, not the path a scope
 * takes to load.
 */
import { createRoot } from "react-dom/client";
import { SAMPLE_PROVIDERS } from "@agentic-workspace/providers/registry.js";
import { AppPage } from "@agentic-workspace/runtime/AppPage.js";
import { createAppStore } from "@agentic-workspace/web/apps/store.js";
import "@agentic-workspace/web/styles.css";

const store = createAppStore(SAMPLE_PROVIDERS.capabilities, localStorage);

createRoot(document.getElementById("root")!).render(<AppPage providers={SAMPLE_PROVIDERS} store={store} />);
