/**
 * A picture: one at a web address, written or a row's, or a feature's own, the first image attached to it. The basic
 * catalog's Image takes an address alone, with variants and fits a model would pick among; here a picture is small, a
 * thumbnail beside an item, or large, as wide as where it stands.
 *
 * A feature's picture is the app's to fetch (`PictureSource`), as its row is drawn: the model says only where it
 * stands, and the app puts in whose it is, the row's layer and feature (`withPictures`). Neither the data model nor
 * the rows a model sees hold an attachment's address. A click opens a picture whole in a new tab. Where there is none,
 * nothing is drawn but a thumbnail's place in a list. Schema here, React half in `PictureView.tsx`.
 */

import type { CatalogPart, SurfaceCheck } from "./catalog.js";
import { CommonSchemas, z } from "./catalog.js";
import { webAddress } from "./link.js";
import { componentsOf } from "./tree.js";

export const PICTURE_SIZES = ["small", "large"] as const;

export const pictureApi = {
  name: "Picture" as const,
  schema: z.object({
    url: CommonSchemas.DynamicString.describe("The picture's address, http or https: written, or bound to a column that holds one.").optional(),
    attachment: z.literal(true).describe("The row's own picture, the first image attached to its feature, in place of url: in a List"
      + " template over a result of features whose layer holds attachments.").optional(),
    description: CommonSchemas.DynamicString.describe("What it shows, for a reader who cannot see it; left out where the words beside it say it.").optional(),
    size: z.enum(PICTURE_SIZES).describe("small, a thumbnail beside an item; large, as wide as where it stands. Defaults to large.").optional(),
    layer: z.string().describe("Set by the app; leave it out.").optional(),
    feature: CommonSchemas.DynamicNumber.describe("Set by the app; leave it out.").optional(),
  }).strict().describe("A picture, at a web address or attached to the row's feature."),
};

/** What fetches a feature's picture: an address the page may draw (an object URL), or none where it has no image attached. */
export type PictureSource = (layerId: string, objectId: number) => Promise<string | undefined>;

/** A picture is drawn from one source: a url written as an address or bound, or the row's attachment; never both, never neither. */
const oneSource: SurfaceCheck = (messages) => {
  const wrong = componentsOf(messages).filter((component) => component.component === pictureApi.name).flatMap((component) => {
    const set = ["layer", "feature"].filter((name) => component[name] !== undefined);
    if (set.length > 0) return [`Picture "${component.id}" sets ${set.join(" and ")}, which the app sets`];
    const url = component["url"];
    const both = url !== undefined && component["attachment"] !== undefined;
    if (both || (url === undefined && component["attachment"] === undefined)) {
      return [`Picture "${component.id}" has ${both ? "both url and attachment" : "neither url nor attachment"}`];
    }
    return typeof url === "string" && !webAddress(url) ? [`Picture "${component.id}" shows ${JSON.stringify(url)}, which is no web address`] : [];
  });
  return wrong.length > 0
    ? {
      reason: wrong.join("; "),
      advice: "A Picture shows one: url, an http or https address written or bound to a column that holds one; or attachment=true,"
        + " the row's feature's. Leave layer and feature out.",
    }
    : undefined;
};

/** Pictures, as a part any app's catalog may add (`composeCatalog`). */
export const PICTURE: CatalogPart = {
  components: [pictureApi],
  checks: [oneSource],
  instructions: "Picture(url) shows a picture at a web address; Picture(attachment=true), in a List template over features whose layer"
    + " holds attachments, its row's own. size=\"small\" is a thumbnail beside an item; a picture is otherwise as wide as where it"
    + " stands. A click opens it whole, so a row's picture is shown once. A row may have none, which is not known as the surface is"
    + " written, so no words promise one.",
};
