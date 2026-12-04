/**
 * The browser half of `inputs.ts`: a Choice as a dropdown, the option choosing
 * none first, writing the chosen row's ref where the app keeps it; Run as a
 * button. Each draws nothing where the app has not given it what it does.
 */

import { useId } from "react";
import { createComponentImplementation } from "@a2ui/react";

import { choiceApi, pressRun, runApi } from "./inputs.js";
import { cellText } from "./table.js";

export const choice = createComponentImplementation(choiceApi, ({ props }) => {
  const id = useId();
  // Kept nowhere until the app says where, with none chosen: an answer drawn once has nothing to keep it in.
  if (typeof props.value !== "string") return null;
  const options = Array.isArray(props.options) ? props.options as Record<string, unknown>[] : [];
  const locale = typeof navigator === "undefined" ? undefined : navigator.language;
  return (
    <div className="a2ui-choice">
      {props.label ? <label htmlFor={id}>{props.label}</label> : null}
      <select id={id} value={props.value} onChange={(event) => props.setValue?.(event.target.value)}>
        <option value="">{props.none}</option>
        {options.map((option, index) => (
          <option key={index} value={String(option["ref"] ?? "")}>
            {cellText(option[props.key], {}, locale)}
            {props.detail !== undefined ? ` (${cellText(option[props.detail], {}, locale)})` : ""}
          </option>
        ))}
      </select>
    </div>
  );
});

export const run = createComponentImplementation(runApi, ({ props, context }) => (
  props.run ? <button type="button" className="a2ui-run" onClick={() => void pressRun(context)}>{props.label}</button> : null
));
