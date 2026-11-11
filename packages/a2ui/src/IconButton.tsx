/** The browser half of `icon-button.ts`: draws the icon it is given, labelled. */

import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";

import { iconButtonApi, type IconSet } from "./icon-button.js";

export function iconButton(icons: IconSet): ReactCatalogComponent {
  return createComponentImplementation(iconButtonApi(icons), ({ props }) => (
    <button type="button" className="a2ui-icon-button" title={props.label} aria-label={props.label} onClick={() => void props.action()}>
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={icons[props.icon]?.path} /></svg>
    </button>
  )) as ReactCatalogComponent;
}
