import { createRoot } from "react-dom/client";
import { BuilderPage } from "@agentic-workspace/builder/BuilderPage.js";
import "@agentic-workspace/core/styles.css";

createRoot(document.getElementById("root")!).render(<BuilderPage />);
