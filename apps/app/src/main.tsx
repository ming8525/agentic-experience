import { createRoot } from "react-dom/client";
import "@arcgis/core/assets/esri/themes/light/main.css";
import { AppPage, NoMapPage } from "@agentic-workspace/runtime/AppPage.js";
import { definitionFromAddress } from "@agentic-workspace/runtime/app-definition.js";
import "@agentic-workspace/web/styles.css";

const definition = definitionFromAddress(location.search);

createRoot(document.getElementById("root")!).render(definition ? <AppPage definition={definition} /> : <NoMapPage />);
