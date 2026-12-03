/**
 * The browser half of `check.ts`: a checkbox whose state is the app's. A click
 * asks the app to select its item or let it go, and the box shows what the app
 * then has, never a state of its own; where the app says nothing, there is no box.
 */

import { createComponentImplementation } from "@a2ui/react";

import { checkApi, clickCheck, followsSelection, isChecked } from "./check.js";

export const check = createComponentImplementation(checkApi, ({ props, context }) => {
  if (!followsSelection(props.selected)) return null;
  const checked = isChecked(context, props.selected);
  const clickable = props.select !== undefined && props.unselect !== undefined;
  return (
    <label className="a2ui-check">
      <input type="checkbox" checked={checked} disabled={!clickable} onChange={() => void clickCheck(context, checked)} />
      {props.label != null && props.label !== "" ? <span>{String(props.label)}</span> : null}
    </label>
  );
});
