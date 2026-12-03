/**
 * The browser half of `swatch.ts`: the symbol as an image, only when it is held inline; nothing otherwise.
 */

import { createComponentImplementation } from "@a2ui/react";

import { isSwatchImage, swatchApi } from "./swatch.js";

export const swatch = createComponentImplementation(swatchApi, ({ props }) => (
  isSwatchImage(props.symbol) ? <img className="a2ui-swatch" src={props.symbol} alt="" /> : null
));
