/**
 * The browser half of `icon-button.ts`. Paths are Material Icons (Apache 2.0):
 * my_location, filter_alt, close, chat_bubble_outline.
 */

import { createComponentImplementation } from "@agentic-workspace/a2ui/react.js";

import { IconButtonApi, type MapIcon } from "./icon-button.js";

const PATHS: Record<MapIcon, string> = {
  locate: "M12 8c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4zm8.94 3A8.994 8.994 0 0 0 13 3.06V1h-2v2.06A8.994 8.994 0 0 0 3.06 11H1v2h2.06A8.994 8.994 0 0 0 11 20.94V23h2v-2.06A8.994 8.994 0 0 0 20.94 13H23v-2h-2.06zM12 19c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7z",
  filter: "M4.25 5.61C6.27 8.2 10 13 10 13v6c0 .55.45 1 1 1h2c.55 0 1-.45 1-1v-6s3.72-4.8 5.74-7.39A.998.998 0 0 0 18.95 4H5.04c-.83 0-1.3.95-.79 1.61z",
  clearFilter: "M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
  ask: "M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H6l-2 2V4h16v12z",
};

export const IconButton = createComponentImplementation(IconButtonApi, ({ props }) => (
  <button type="button" className="map-icon-button" title={props.label} aria-label={props.label} onClick={() => void props.action()}>
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={PATHS[props.icon]} /></svg>
  </button>
));
