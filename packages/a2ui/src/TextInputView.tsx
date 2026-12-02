import { useId } from "react";
import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";
import { textInputApi } from "./text-input.js";

export const textInput = createComponentImplementation(textInputApi, ({ props }) => {
  const id = useId();
  return <div className="a2ui-text-input">
    <label htmlFor={id}>{props.label}</label>
    <input id={id} type="text" value={props.value ?? ""} onChange={(event) => props.setValue?.(event.target.value)} />
  </div>;
}) as ReactCatalogComponent;
