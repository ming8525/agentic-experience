import { createRoot } from "react-dom/client";
import { BuilderPage } from "./BuilderPage.js";
import "../shared/styles.css";

createRoot(document.getElementById("root")!).render(<BuilderPage />);
