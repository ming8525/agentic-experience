/**
 * The browser half of `picture.ts`: an image, a link to itself whole. A url is drawn as it is; a feature's attachment
 * is asked of the app (`PictureSource`) as its row is drawn, and asked again once another feature stands in the row.
 * A thumbnail keeps its place, a muted tile, while it is asked and where there is none, so a list's items line up;
 * a large picture draws nothing then. A page with no source draws no attachment.
 */

import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";
import { useEffect, useState } from "react";

import { webAddress } from "./link.js";
import { WebLink } from "./LinkView.js";
import { pictureApi, type PictureSource } from "./picture.js";

export function pictureView(source?: PictureSource): ReactCatalogComponent {
  return createComponentImplementation(pictureApi, ({ props }) => {
    const small = props.size === "small";
    const feature = typeof props.feature === "number" ? props.feature : undefined;
    const attached = props.attachment === true && typeof props.layer === "string" && feature !== undefined ? { layer: props.layer, feature } : undefined;
    const [fetched, setFetched] = useState<{ readonly of: string; readonly src?: string }>();
    const [failed, setFailed] = useState<string>();
    const of = attached ? `${attached.layer}/${attached.feature}` : "";
    useEffect(() => {
      if (!attached || !source) return;
      let live = true;
      source(attached.layer, attached.feature).then((src) => live && setFetched({ of, ...src ? { src } : {} }), () => live && setFetched({ of }));
      return () => { live = false; };
    }, [of]);
    const src = attached ? (fetched?.of === of ? fetched.src : undefined) : webAddress(props.url);
    const description = props.description == null ? "" : String(props.description);
    const className = `a2ui-picture a2ui-picture-${small ? "small" : "large"}`;
    if (!src || failed === src) return small ? <span className={`${className} a2ui-picture-none`} aria-hidden="true" /> : null;
    return (
      <WebLink href={src} className={className} label={description || undefined}>
        <img src={src} alt={description} referrerPolicy="no-referrer" onError={() => setFailed(src)} />
      </WebLink>
    );
  }) as ReactCatalogComponent;
}
