/**
 * The browser half of `filter.ts`: an option for every group, then one per
 * group, as toggle buttons; the one the map draws, or the widget is asked
 * within, is pressed.
 */

import { createComponentImplementation } from "@a2ui/react";

import { choiceApi, clickAll, filterApi } from "./filter.js";
import { cellText, clickRow, selectedRows } from "./table.js";

/** Filter and Choice look alike; what their clicks do is the app's. */
const optionsView = (api: typeof filterApi | typeof choiceApi) => createComponentImplementation(api as typeof filterApi, ({ props, context }) => {
  const options = Array.isArray(props.options) ? props.options as Record<string, unknown>[] : [];
  const selected = selectedRows(props.selected);
  const locale = typeof navigator === "undefined" ? undefined : navigator.language;
  return (
    <div className="a2ui-filter" role="group">
      <button type="button" className="a2ui-filter-option" aria-pressed={props.unfiltered === true} onClick={() => void clickAll(context)}>
        <span>{props.all}</span>
      </button>
      {options.map((option, index) => (
        <button key={index} type="button" className="a2ui-filter-option" aria-pressed={selected.has(index)}
          onClick={() => void clickRow(context, index, "options", "choose")}>
          <span>{cellText(option[props.key], {}, locale)}</span>
          {props.detail !== undefined ? <span className="a2ui-filter-detail">{cellText(option[props.detail], {}, locale)}</span> : null}
        </button>
      ))}
    </div>
  );
});

export const filter = optionsView(filterApi);
export const choice = optionsView(choiceApi);
