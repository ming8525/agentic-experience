/** The browser half of `row-state.ts`. */

import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";

import { countApi, countShown, noRowsApi } from "./row-state.js";

export const noRows = createComponentImplementation(noRowsApi, ({ props, buildChild }) => (
  typeof props.line === "string" && props.line !== ""
    ? <p className="a2ui-no-rows">{props.line}</p>
    : <>{buildChild(props.child)}</>
)) as ReactCatalogComponent;

export const count = createComponentImplementation(countApi, ({ props }) => {
  if (!countShown(props.shown, props.total)) return null;
  const locale = typeof navigator === "undefined" ? undefined : navigator.language;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  return <span className="a2ui-count">{number.format(props.shown as number)} / {number.format(props.total as number)}</span>;
}) as ReactCatalogComponent;

export const ROW_STATE_COMPONENTS = [noRows, count];
