/**
 * One web map, as the portal and its feature service describe it, cut down
 * from a capture of the sample map on devext (2026-11-09): the item, its data
 * with one operational layer and no basemap, the layer's `?f=json` (six of its
 * fields, a plain symbol) and six of its features.
 */

import { createRequire } from "node:module";

const layer = createRequire(import.meta.url)("./layer.json") as typeof import("./layer.json");

export const PORTAL = "https://devext.arcgis.com";
export const ITEM_ID = "6ff29945e7264bb8a07bf2f6668a0588";
export const LAYER_URL = "https://servicesdev.arcgis.com/f126c8da131543019b05e4bfab6fc6ac/arcgis/rest/services/ChicagoCr/FeatureServer/0";
/** The operational layer's id in the web map, which is the id the tools take. */
export const LAYER_ID = "ChicagoCr_6172";

export type LayerJSON = typeof layer;
export const LAYER: LayerJSON = layer;

/** The portal's geocoder, as its helper services name it. */
export const GEOCODER_URL = "https://geocodedev.arcgis.com/arcgis/rest/services/World/GeocodeServer";

/** What the geocoder answers for any name: one landmark near the sample's features, in Web Mercator, with a z a saved place does not keep. */
export const GEOCODED = {
  spatialReference: { wkid: 102100, latestWkid: 3857 },
  candidates: [{
    address: "Union Station",
    location: { x: -9755900, y: 5142800, z: 180 },
    score: 100,
    attributes: { Addr_type: "POI", Match_addr: "Union Station" },
    extent: { xmin: -9756400, ymin: 5142300, xmax: -9755400, ymax: 5143300 },
  }],
};

export const PORTAL_SELF = {
  id: "e2e-portal",
  name: "e2e",
  isPortal: false,
  urlKey: "devext",
  customBaseUrl: "arcgis.com",
  supportsOAuth: true,
  helperServices: { geocode: [{ name: "ArcGIS World Geocoding Service", url: GEOCODER_URL }] },
};

export const ITEM = {
  id: ITEM_ID,
  owner: "e2e",
  title: "ChicagoCr",
  snippet: "Explore reported incidents by type and year.",
  type: "Web Map",
  typeKeywords: ["ArcGIS API for JavaScript", "Map", "Online Map", "Web Map"],
  extent: [[-87.83177744307342, 41.79773634424173], [-87.56673227705814, 41.96031243724586]],
  access: "public",
  url: "",
};

export const ITEM_DATA = {
  operationalLayers: [{ id: LAYER_ID, title: "ChicagoCr", url: LAYER_URL, layerType: "ArcGISFeatureLayer", visibility: true, opacity: 1 }],
  baseMap: { baseMapLayers: [], title: "None" },
  spatialReference: { wkid: 102100, latestWkid: 3857 },
  version: "2.31",
  authoringApp: "e2e",
  authoringAppVersion: "1",
};

/**
 * A second web map: the same features in another layer of the service, whose
 * description lacks a field the first has (Arrest), so an app moved to it is
 * asked about.
 */
export const OTHER_ITEM_ID = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
export const OTHER_LAYER_URL = LAYER_URL.replace(/0$/, "1");
export const OTHER_LAYER: LayerJSON = { ...layer, fields: layer.fields.filter((field) => field.name !== "Arrest") };
export const OTHER_ITEM = { ...ITEM, id: OTHER_ITEM_ID, title: "ChicagoCr without arrests" };
export const OTHER_ITEM_DATA = { ...ITEM_DATA, operationalLayers: [{ ...ITEM_DATA.operationalLayers[0]!, id: "ChicagoCr_other", url: OTHER_LAYER_URL }] };

export interface Feature {
  readonly attributes: Record<string, string | number>;
  readonly geometry: { readonly x: number; readonly y: number };
}

export const FEATURES: readonly Feature[] = [
  { attributes: { FID: 1, Case_Numbe: "HY290547", Date: 1433548800000, Primary_Ty: "ASSAULT", Arrest: "FALSE", Year: 2015 }, geometry: { x: -9757785.26198818, y: 5120250.370122365 } },
  { attributes: { FID: 2, Case_Numbe: "HY288269", Date: 1433376000000, Primary_Ty: "ROBBERY", Arrest: "FALSE", Year: 2015 }, geometry: { x: -9759030.666602544, y: 5143985.332144178 } },
  { attributes: { FID: 3, Case_Numbe: "HY262239", Date: 1431734400000, Primary_Ty: "BATTERY", Arrest: "FALSE", Year: 2015 }, geometry: { x: -9761322.681484625, y: 5148048.118605103 } },
  { attributes: { FID: 4, Case_Numbe: "HY253087", Date: 1431129600000, Primary_Ty: "ROBBERY", Arrest: "FALSE", Year: 2015 }, geometry: { x: -9757539.825888071, y: 5148735.967014827 } },
  { attributes: { FID: 5, Case_Numbe: "HY252897", Date: 1431129600000, Primary_Ty: "BATTERY", Arrest: "TRUE", Year: 2015 }, geometry: { x: -9774600.206882281, y: 5163409.515038471 } },
  { attributes: { FID: 6, Case_Numbe: "HY229982", Date: 1429574400000, Primary_Ty: "ROBBERY", Arrest: "FALSE", Year: 2015 }, geometry: { x: -9760635.047631653, y: 5114787.654285114 } },
];
