/**
 * The browser half of `filter.ts`: an option for every group, then one per
 * group, as toggle buttons; the one the map draws is pressed. Given no state,
 * as in the chat, which never changes, they are plain buttons: none claims to
 * be pressed or not.
 */

import { createComponentImplementation } from "@a2ui/react";

import { clickAll, filterApi } from "./filter.js";
import { columnFormat } from "./field-text.js";
import { cellText, clickRow, selectedRows } from "./table.js";

export const filter = createComponentImplementation(filterApi, ({ props, context }) => {
  const options = Array.isArray(props.options) ? props.options as Record<string, unknown>[] : [];
  const selected = selectedRows(props.selected);
  // The Host gives the map's state only where it follows it, a panel.
  const marked = props.selected !== undefined || props.unfiltered !== undefined;
  const locale = typeof navigator === "undefined" ? undefined : navigator.language;
  return (
    <div className="a2ui-filter" role="group">
      <button type="button" className="a2ui-filter-option" aria-pressed={marked ? props.unfiltered === true : undefined} onClick={() => void clickAll(context)}>
        <span>{props.all}</span>
      </button>
      {options.map((option, index) => (
        <button key={index} type="button" className="a2ui-filter-option" aria-pressed={marked ? selected.has(index) : undefined}
          onClick={() => void clickRow(context, index, "options", "choose")}>
          <span>{cellText(option[props.key], {}, locale, columnFormat(props.formats, props.key))}</span>
          {props.detail !== undefined ? <span className="a2ui-filter-detail">{cellText(option[props.detail], {}, locale, columnFormat(props.formats, props.detail))}</span> : null}
        </button>
      ))}
    </div>
  );
});
