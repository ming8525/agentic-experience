import { useId } from "react";
import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";
import { choiceRowApi } from "./choice-row.js";

export const choiceRow = createComponentImplementation(choiceRowApi, ({ props }) => {
  const descriptionId = useId();
  return <button type="button" className="a2ui-choice-row" disabled={!props.enabled}
    aria-label={props.title} aria-describedby={descriptionId} onClick={() => void props.action()}>
    <span className="a2ui-choice-title">{props.title}</span>
    <span className="a2ui-choice-description" id={descriptionId}>{props.description}</span>
  </button>;
}) as ReactCatalogComponent;
