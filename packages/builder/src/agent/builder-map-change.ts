/**
 * The map changed under an app: is it still the app for this map?
 *
 * An app stores no fields, and its assistant reads the schema fresh, so an app
 * runs on any map that opens. What may no longer fit is what its words assume:
 * the intent's data, the values its starters name. Whether they still fit is
 * the author's to say, so the Host draws a card — keep it for this map, or
 * rewrite it — and the definition is not saved for a map until one is chosen
 * (the draft is written for the map before until then).
 *
 * What code can tell, it tells: the layers and fields of the map the app was
 * written for against this one's (`mapDifferences`). Every layer it had, with
 * its geometry and its fields by name and type, found here — extra ones are
 * no matter — and the app is kept at once; the card says so and still offers
 * a rewrite. Otherwise the card lists what is not here. Values the starters
 * name are not checked: that would be a query per value, for a guess.
 *
 * Widgets name the layers of the map they were made on, by id, so they do not
 * move with the app: kept or rewritten, it is written without them, and the
 * card says so.
 *
 * A rewrite is a new conversation, as a changed app is in the preview: the one
 * before is folded away and not carried, since its words are about the other
 * map, and the builder is asked to write the app again for this one, as a
 * proposal the author applies.
 */

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { LayerInfo } from "@agentic-workspace/map/port.js";

/** The card's buttons; the builder answers them, not the model. */
export const KEEP_FOR_MAP_ACTION = "keepForMap";
export const REWRITE_FOR_MAP_ACTION = "rewriteForMap";

/** What the author asks, in the new conversation a rewrite starts. */
export const REWRITE_REQUEST = "Write this app again for this map.";

const lower = (text: string) => text.toLowerCase();

/**
 * What of `before`'s layers `after` lacks, one line each; none when every layer
 * has one here of its geometry with each of its fields, by name (any case) and
 * type. The object id is the map's, whatever it is named.
 */
export function mapDifferences(before: readonly LayerInfo[], after: readonly LayerInfo[]): string[] {
  return before.flatMap((layer) => {
    const fields = layer.fields.filter((field) => field.type !== "oid");
    const lacks = (other: LayerInfo) => {
      const types = new Map(other.fields.map((field) => [lower(field.name), field.type]));
      return {
        missing: fields.filter((field) => !types.has(lower(field.name))).map((field) => field.name),
        retyped: fields.flatMap((field) => {
          const type = types.get(lower(field.name));
          return type !== undefined && type !== field.type ? [`${field.name} is ${type} here, not ${field.type}`] : [];
        }),
      };
    };
    const alike = after.filter((other) => other.geometryType === layer.geometryType);
    if (alike.some((other) => { const { missing, retyped } = lacks(other); return missing.length + retyped.length === 0; })) return [];
    const named = after.find((other) => lower(other.title) === lower(layer.title));
    if (named && named.geometryType !== layer.geometryType) return [`“${layer.title}” is ${named.geometryType} here, not ${layer.geometryType}.`];
    const closest = named ?? alike
      .map((other) => ({ other, lacking: lacks(other) }))
      .sort((a, b) => a.lacking.missing.length + a.lacking.retyped.length - b.lacking.missing.length - b.lacking.retyped.length)[0]?.other;
    if (!closest) return [`“${layer.title}” (${layer.geometryType}): nothing like it here.`];
    const { missing, retyped } = lacks(closest);
    const which = closest === named ? `“${layer.title}”` : `“${layer.title}” (closest here: “${closest.title}”)`;
    return [`${which}: ${[...(missing.length > 0 ? [`no ${missing.join(", ")}`] : []), ...retyped].join("; ")}.`];
  });
}

/** A map change's card, against the draft as it is. */
export interface MapChangeState {
  readonly surfaceId: string;
  /** Its map is the one open. */
  readonly here: boolean;
  /** The app is still written for the map before. */
  readonly pending: boolean;
  /** Kept for this map, by the author or because nothing differed. */
  readonly kept: boolean;
}

export interface MapChange {
  readonly id: string;
  /** The map the app was written for, and the one it moved to, by item id. */
  readonly from: string;
  readonly to: string;
  readonly surfaceId: string;
  kept: boolean;
}

export interface MapChanges {
  /** The card for a move from one map to another, if one was drawn. */
  find(from: string, to: string): MapChange | undefined;
  /** Keeps a move from one map to another, to be drawn on its own surface (`builder-map-<n>`). */
  add(from: string, to: string): MapChange;
  get(context: Readonly<Record<string, unknown>>): MapChange | undefined;
  states(open: string | undefined, writtenFor: string | null): readonly MapChangeState[];
}

export function createMapChanges(): MapChanges {
  const kept = new Map<string, MapChange>();
  return {
    find: (from, to) => [...kept.values()].find((change) => change.from === from && change.to === to),
    add(from, to) {
      const count = kept.size + 1;
      const change = { id: `m${count}`, from, to, surfaceId: `builder-map-${count}`, kept: false };
      kept.set(change.id, change);
      return change;
    },
    get: (context) => (typeof context["id"] === "string" ? kept.get(context["id"]) : undefined),
    states: (open, writtenFor) => [...kept.values()].map(({ surfaceId, from, to, kept: done }) => ({
      surfaceId, here: open === to, pending: writtenFor === from, kept: done && writtenFor === to,
    })),
  };
}

const CARD = `label = Text("The map changed", "caption")
said = Text($/change/said)
difference = Text($text, "caption")
differences = Column(_template($/change/differences, difference))
hint = Text($/change/hint, "caption")
keep = Button(Text($/keep/label), checks=[{condition: $/keep/pending, message: "The app is written for this map now."}, {condition: $/keep/here, message: "This map is not open."}, {condition: $/keep/idle, message: "Wait for the builder to finish."}], action=Event("${KEEP_FOR_MAP_ACTION}", {id: $/change/id}))
rewrite = Button(Text("Rewrite for this map"), "primary", checks=[{condition: $/keep/here, message: "This map is not open."}, {condition: $/keep/idle, message: "Wait for the builder to finish."}], action=Event("${REWRITE_FOR_MAP_ACTION}", {id: $/change/id}))
actions = Row([keep, rewrite], justify="end")
root = Column([label, said, differences, hint, actions])`;

const keepState = ({ here, pending, kept }: Omit<MapChangeState, "surfaceId">, idle: boolean) => ({
  here,
  pending,
  idle,
  label: kept ? "Kept" : "Keep it for this map",
});

/**
 * The card for map change `id`: what differs, or that nothing does, or that
 * nothing could be compared (`differences` null: the map before was not open
 * here, such as an app whose map no longer opens).
 */
export function mapChangeCard(catalog: ComposedCatalog<ComponentApi>, id: string, differences: readonly string[] | null, surfaceId: string, widgets = 0): AgentToRendererMessage[] {
  const said = differences === null
    ? "The map the app was written for is not open here, so the two could not be compared."
    : differences.length === 0
      ? "This map has the layers and fields the app was written for, so the app is kept for it."
      : "This map differs from the one the app was written for:";
  const hint = [
    differences?.length === 0
      ? "Values the opening questions name are not checked; try them in the preview."
      : "Keep it if it still fits this map; otherwise rewrite it. It is saved for this map once you choose.",
    ...(widgets > 0 ? [`Its ${widgets === 1 ? "widget was" : `${widgets} widgets were`} made from the other map's layers, so ${differences?.length === 0 ? "it is" : "kept or rewritten, it is"} written without ${widgets === 1 ? "it" : "them"}: ask for ${widgets === 1 ? "it" : "them"} again here.`] : []),
  ].join(" ");
  const dataModel = {
    change: { id, said, hint, differences: (differences ?? []).map((text) => ({ text })) },
    keep: keepState({ here: true, pending: differences?.length !== 0, kept: differences?.length === 0 }, true),
  };
  return createSendUi(catalog.catalog, { macros: catalog.macros }).parse(CARD, surfaceId)
    .map((message) => ("createSurface" in message ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message));
}

/** What a card's buttons show, once the map, the draft or the turn moved. */
export function mapChangeState({ surfaceId, ...state }: MapChangeState, idle: boolean): AgentToRendererMessage[] {
  return [{ version: "1.0", updateDataModel: { surfaceId, path: "/keep", value: keepState(state, idle) } }];
}
