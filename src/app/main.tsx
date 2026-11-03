import { createRoot } from "react-dom/client";
import { AppPage } from "./AppPage.js";
import "../shared/styles.css";

createRoot(document.getElementById("root")!).render(<AppPage />);
