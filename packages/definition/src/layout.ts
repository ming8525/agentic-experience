/**
 * Layouts (`LayoutNode`) worked with no screen: the surfaces one opens, one
 * added beside the map or taken out, and any arrangement — read off a screen,
 * where shares are sizes, or left with a part gone — brought to the form an
 * app keeps (`normalLayout`), which `checkLayout` accepts. An app's surfaces
 * and its layout are written together (`SurfacesAndLayout`): a layout names only
 * surfaces the app has.
 */

import {
  AppDefinitionError, EDGE_SIDES, MAP_CORNERS, NEW_PANE, type EdgeSide, type LayoutController, type LayoutEdgePane, type LayoutMap, type LayoutNode, type LayoutSplit, type LayoutTabs,
  type MapCorner, type SavedSurface,
} from "./app-definition.js";

/** An app's surfaces and where the ones it opens with go. */
export interface SurfacesAndLayout {
  readonly surfaces: readonly SavedSurface[];
  readonly layout: LayoutNode | undefined;
}

/** Where a new surface goes: where `at` says, else as a new panel goes (`withNewPanel`), something wide (`wide`) below the map. */
export interface SurfacePlacing {
  readonly at?: PanelAt;
  readonly wide?: (surface: SavedSurface) => boolean;
}

/** With a new surface, under a key of its own (`-2`, `-3`… after one taken), opening with the app where `placing` puts it. */
export function surfaceAdded({ surfaces, layout }: SurfacesAndLayout, surface: SavedSurface, placing: SurfacePlacing = {}): SurfacesAndLayout & { readonly surface: SavedSurface } {
  let added = surface;
  for (let n = 2; surfaces.some((each) => each.key === added.key); n++) added = { ...surface, key: `${surface.key}-${n}` };
  return { surfaces: [...surfaces, added], layout: placedSurface(surfaces, layout, added, placing), surface: added };
}

/** The layout with the app's surface `key`, on demand, opening with the app again where `placing` puts it. */
export function surfacePutBack({ surfaces, layout }: SurfacesAndLayout, key: string, placing: SurfacePlacing = {}): LayoutNode | undefined {
  const surface = surfaces.find((each) => each.key === key);
  return surface ? placedSurface(surfaces, layout, surface, placing) : layout;
}

function placedSurface(surfaces: readonly SavedSurface[], layout: LayoutNode | undefined, surface: SavedSurface, placing: SurfacePlacing): LayoutNode | undefined {
  const edge = (each: SavedSurface) => (placing.wide?.(each) ? "bottom" as const : undefined);
  const onEdge = surfaces.filter((each) => edge(each) === edge(surface)).map((each) => each.key);
  return (placing.at && withPanel(layout, surface.key, placing.at)) ?? withNewPanel(layout, surface.key, edge(surface), onEdge);
}

/** With the surface of the same key replaced, where it was. */
export function surfaceReplaced({ surfaces, layout }: SurfacesAndLayout, surface: SavedSurface): SurfacesAndLayout {
  return { surfaces: surfaces.map((each) => (each.key === surface.key ? surface : each)), layout };
}

/** Only the surfaces `keep` keeps, the layout without the others, in the form an app keeps. */
export function surfacesKept({ surfaces, layout }: SurfacesAndLayout, keep: (key: string) => boolean): SurfacesAndLayout {
  return { surfaces: surfaces.filter((surface) => keep(surface.key)), layout: normalLayout(layout, keep) };
}

/** The keys a layout opens, in its order: in its parts, in the controllers on its map and in its edge panes. */
export function layoutKeys(layout: LayoutNode | undefined): string[] {
  if (!layout) return [];
  if ("map" in layout) return [...(layout.controllers ?? []).flatMap((controller) => controller.keys), ...(layout.edges ?? []).flatMap((pane) => pane.keys)];
  return "tabs" in layout ? [...layout.tabs] : layout.parts.flatMap(layoutKeys);
}

/** The keys a layout sets out in its parts around the map: what a panel can go beside or with. */
export function gridKeys(layout: LayoutNode | undefined): string[] {
  const held = offGridKeys(layout);
  return layoutKeys(layout).filter((key) => !held.includes(key));
}

/** The keys in controllers and edge panes, which the parts around the map do not draw. */
export function offGridKeys(layout: LayoutNode | undefined): string[] {
  return [...controllerKeys(layout), ...edgesOf(layout).flatMap((pane) => pane.keys)];
}

/** The map's node in a layout. */
function mapOf(layout: LayoutNode | undefined): LayoutMap | undefined {
  if (!layout || "tabs" in layout) return undefined;
  return "map" in layout ? layout : layout.parts.map(mapOf).find(Boolean);
}

/** The edge panes of a layout, left first. */
export function edgesOf(layout: LayoutNode | undefined): readonly LayoutEdgePane[] {
  const edges = mapOf(layout)?.edges ?? [];
  return EDGE_SIDES.flatMap((side) => edges.filter((pane) => pane.side === side));
}

/** The edge pane holding `key`, if one does. */
export function edgeOf(layout: LayoutNode | undefined, key: string): LayoutEdgePane | undefined {
  return edgesOf(layout).find((pane) => pane.keys.includes(key));
}

/**
 * With the edge pane on `side` showing `shown`, or opening collapsed or expanded, as `change` asks: a turn's at, or a
 * user's hand on its rail. As it was when there is no pane there or it does not hold `shown`.
 */
export function withEdgeState(layout: LayoutNode | undefined, side: EdgeSide, change: { readonly shown?: string; readonly collapsed?: boolean }): LayoutNode | undefined {
  const edit = (node: LayoutNode): LayoutNode => {
    if ("split" in node) return { ...node, parts: node.parts.map(edit) };
    if (!("map" in node) || !node.edges) return node;
    return { ...node, edges: node.edges.map((pane) => {
      if (pane.side !== side || (change.shown !== undefined && !pane.keys.includes(change.shown))) return pane;
      const { collapsed: _, ...rest } = pane;
      const collapsed = change.collapsed ?? pane.collapsed === true;
      return { ...rest, shown: change.shown ?? pane.shown, ...(collapsed ? { collapsed: true as const } : {}) };
    }) };
  };
  return layout && edit(layout);
}

/** The controllers on a layout's map. */
export function controllersOf(layout: LayoutNode | undefined): readonly LayoutController[] {
  if (!layout) return [];
  if ("map" in layout) return layout.controllers ?? [];
  return "split" in layout ? layout.parts.flatMap(controllersOf) : [];
}

/** The keys in the controllers on a layout's map, which take no room. */
export function controllerKeys(layout: LayoutNode | undefined): string[] {
  return controllersOf(layout).flatMap((controller) => controller.keys);
}

/**
 * `layout`, read off a screen that draws only its parts, with the controllers and edge panes `from` has, less any key
 * `layout` sets out itself; the map alone with them when `layout` is none.
 */
export function withOffGrid(layout: LayoutNode | undefined, from: LayoutNode | undefined): LayoutNode | undefined {
  const inParts = layoutKeys(layout);
  const controllers = controllersOf(from)
    .map((controller) => ({ ...controller, keys: controller.keys.filter((key) => !inParts.includes(key)) }))
    .filter((controller) => controller.keys.length > 0);
  const edges = edgesOf(from).map((pane) => ({ ...pane, keys: pane.keys.filter((key) => !inParts.includes(key)) })).filter((pane) => pane.keys.length > 0)
    .map((pane) => (pane.keys.includes(pane.shown) ? pane : { ...pane, shown: pane.keys[0]! }));
  if (controllers.length === 0 && edges.length === 0) return layout;
  const held = { ...(controllers.length ? { controllers } : {}), ...(edges.length ? { edges } : {}) };
  const put = (node: LayoutNode): LayoutNode => {
    if ("map" in node) { const { controllers: _, edges: __, ...map } = node; return { ...map, ...held }; }
    return "split" in node ? { ...node, parts: node.parts.map(put) } : node;
  };
  return layout ? put(layout) : { map: true, ...held };
}

/** The share of its part a first panel takes beside the map, or below it. */
const FIRST_PANEL_SHARE = 40;
const FIRST_BOTTOM_SHARE = 35;
/** The least part of the workspace's height a panel beside the map is split down to, or of its width one below it; past it, a tab. */
const MIN_STACKED = 0.25;

/**
 * With `key` where a new panel goes when no one said where: the first on its edge of the map (right, or below for
 * something wide) splits off the map; the next splits the largest panel on that edge (`onEdge`), beside ones stacked
 * down the side and below ones set side by side, while both halves keep `MIN_STACKED`; past that it is a tab beside
 * `focus`, when on that edge, or the last of them.
 */
export function withNewPanel(layout: LayoutNode | undefined, key: string, edge: "bottom" | undefined, onEdge: readonly string[], focus?: string): LayoutNode | undefined {
  const shown = onEdge.filter((each) => each !== key && gridKeys(layout).includes(each));
  if (shown.length === 0) {
    return withPanel(layout, key, edge === "bottom" ? { side: "bottom", of: "map", share: FIRST_BOTTOM_SHARE } : { side: "right", of: "map", share: FIRST_PANEL_SHARE });
  }
  const along = (each: string) => { const extent = extentOf(layout, each)!; return edge === "bottom" ? extent.width : extent.height; };
  const largest = shown.reduce((best, each) => (along(each) > along(best) ? each : best));
  if (along(largest) / 2 >= MIN_STACKED) return withPanel(layout, key, { side: edge === "bottom" ? "right" : "bottom", of: largest, share: 50 });
  return withPanel(layout, key, { tabWith: focus && shown.includes(focus) ? focus : shown.at(-1)! });
}

/** Without the keys `keep` refuses, in the form an app keeps; none when only the map is left, with no controller. */
export function normalLayout(layout: LayoutNode | undefined, keep: (key: string) => boolean = () => true): LayoutNode | undefined {
  const rest = layout && pruned(layout, keep);
  if (!rest || !("split" in rest || ("map" in rest && (rest.controllers || rest.edges)))) return undefined;
  const { share: _, ...root } = inPercents(rest);
  return root;
}

/**
 * Parts left empty go, a split left with one part is that part, and one split as its parent joins it; so do empty
 * controllers, and a pane whose shown key went shows its first. Shares stay weights.
 */
function pruned(node: LayoutNode, keep: (key: string) => boolean): LayoutNode | undefined {
  if ("map" in node) {
    const { controllers: was, edges: wasEdges, ...map } = node;
    const controllers = (was ?? []).map((controller) => ({ ...controller, keys: controller.keys.filter(keep) })).filter((controller) => controller.keys.length > 0);
    // An edge pane may hold one panel; left with none, it goes. One whose shown key went shows its first.
    const edges = (wasEdges ?? []).map((pane) => ({ ...pane, keys: pane.keys.filter(keep) })).filter((pane) => pane.keys.length > 0)
      .map((pane) => (pane.keys.includes(pane.shown) ? pane : { ...pane, shown: pane.keys[0]! }));
    return { ...map, ...(controllers.length > 0 ? { controllers } : {}), ...(edges.length > 0 ? { edges } : {}) };
  }
  if ("tabs" in node) {
    const tabs = node.tabs.filter(keep);
    if (tabs.length === 0) return undefined;
    if (!node.pane) return { ...node, tabs };
    // A pane left with one panel by a close is that panel; one made with one stays a pane, for the rest to join.
    if (tabs.length === 1 && node.tabs.length > 1) { const { pane: _, ...plain } = node; return { ...plain, tabs }; }
    return { ...node, tabs, pane: { shown: tabs.includes(node.pane.shown) ? node.pane.shown : tabs[0]! } };
  }
  const parts = node.parts.flatMap((part): LayoutNode[] => {
    const left = pruned(part, keep);
    if (!left) return [];
    if (!("split" in left) || left.split !== node.split) return [left];
    const total = weightOf(left.parts);
    return left.parts.map((inner) => ({ ...inner, share: (left.share ?? 1) * (inner.share ?? 1) / total }));
  });
  if (parts.length === 0) return undefined;
  const shared = node.share === undefined ? {} : { share: node.share };
  if (parts.length === 1) {
    const { share: _, ...only } = parts[0]!;
    return { ...only, ...shared };
  }
  return { split: node.split, parts, ...shared };
}

const weightOf = (parts: readonly LayoutNode[]) => parts.reduce((sum, part) => sum + (part.share ?? 1), 0);

/** Each split's shares as whole percents adding up to 100, none below 1: the largest remainders round up. */
function inPercents(node: LayoutNode): LayoutNode {
  if (!("split" in node)) return node;
  const total = weightOf(node.parts);
  const exact = node.parts.map((part) => Math.max(1, (100 * (part.share ?? 1)) / total));
  const shares = exact.map(Math.floor);
  const order = exact.map((value, index) => ({ index, rest: value - Math.floor(value) })).sort((a, b) => b.rest - a.rest);
  for (let left = 100 - shares.reduce((sum, share) => sum + share, 0), at = 0; left !== 0; left += left > 0 ? -1 : 1, at++) {
    // Short: the largest remainders round up. Over (a part held at 1): the largest parts give it back.
    const index = left > 0 ? order[at % order.length]!.index : shares.indexOf(Math.max(...shares));
    shares[index]! += left > 0 ? 1 : -1;
  }
  return { ...node, parts: node.parts.map((part, index) => ({ ...inPercents(part), share: shares[index]! })) };
}

/**
 * Where a panel goes: off a side of the map or of the group holding a key (a new pane there with `pane`), as a tab
 * beside a key (in its pane, when it is in one; its group made a pane with `pane`), in the edge pane on a side of the
 * app (made there if there is none, showing it, collapsed or expanded as `collapsed` says, else as the pane was), or in
 * the controller on a corner of the map, made there if there is none.
 */
export type PanelAt =
  | { readonly side: "left" | "right" | "top" | "bottom"; readonly of: "map" | string; readonly share: number; readonly pane?: true }
  | { readonly tabWith: string; readonly pane?: true }
  | { readonly edge: EdgeSide; readonly collapsed?: boolean }
  | { readonly controller: MapCorner };

/** `at` as it stands in `layout` now, for `key`: undefined when the part it names went meanwhile, or is `key` itself. */
export function usableAt(layout: LayoutNode | undefined, at: PanelAt | undefined, key: string): PanelAt | undefined {
  if (!at || "controller" in at || "edge" in at) return at;
  const named = "tabWith" in at ? at.tabWith : at.of;
  return named !== key && (named === "map" || gridKeys(layout).includes(named)) ? at : undefined;
}

/**
 * With `key` set out where `at` says, in the form an app keeps; as it was when `key` is already in it or `at` names
 * a key it does not hold. A side splits the part it is beside, which keeps the rest of its room: `share` percent of
 * that part goes to the new one.
 */
export function withPanel(layout: LayoutNode | undefined, key: string, at: PanelAt): LayoutNode | undefined {
  if (layoutKeys(layout).includes(key)) return layout;
  const root: LayoutNode = layout ?? { split: "row", parts: [{ map: true }] };
  const target = (node: LayoutNode) => "controller" in at || "edge" in at ? "map" in node : "tabWith" in at
    ? "tabs" in node && node.tabs.includes(at.tabWith)
    : at.of === "map" ? "map" in node : "tabs" in node && node.tabs.includes(at.of);
  let placed = false;
  const place = (node: LayoutNode): LayoutNode => {
    if (placed) return node;
    if ("split" in node) return { ...node, parts: node.parts.map(place) };
    if (!target(node)) return node;
    placed = true;
    if ("edge" in at) {
      const edges = (node as { edges?: readonly LayoutEdgePane[] }).edges ?? [];
      const was = edges.find((each) => each.side === at.edge);
      const collapsed = at.collapsed ?? was?.collapsed === true;
      const pane: LayoutEdgePane = { side: at.edge, keys: [...was?.keys ?? [], key], shown: key, ...(collapsed ? { collapsed: true as const } : {}) };
      return { ...node, edges: was ? edges.map((each) => (each === was ? pane : each)) : [...edges, pane] } as LayoutNode;
    }
    if ("controller" in at) {
      const controllers = (node as { controllers?: readonly LayoutController[] }).controllers ?? [];
      const held = controllers.some((each) => each.corner === at.controller);
      return { ...node, controllers: held
        ? controllers.map((each) => (each.corner === at.controller ? { ...each, keys: [...each.keys, key] } : each))
        : [...controllers, { corner: at.controller, keys: [key] }] } as LayoutNode;
    }
    if ("tabWith" in at) {
      const group = node as LayoutTabs;
      return { ...group, tabs: [...group.tabs, key], ...(at.pane && !group.pane ? { pane: { shown: group.tabs[0]! } } : {}) };
    }
    const before = at.side === "left" || at.side === "top";
    const { share, ...beside } = node;
    const added: LayoutNode = { tabs: [key], ...(at.pane ? { pane: { shown: key } } : {}), share: at.share };
    const kept = { ...beside, share: 100 - at.share };
    return { split: at.side === "left" || at.side === "right" ? "row" : "column", parts: before ? [added, kept] : [kept, added], ...(share === undefined ? {} : { share }) };
  };
  const next = place(root);
  return placed ? normalLayout(next) : layout;
}

/** Without `key`, its room given to its neighbours, in the form an app keeps. */
export function withoutPanel(layout: LayoutNode | undefined, key: string): LayoutNode | undefined {
  return normalLayout(layout, (each) => each !== key);
}

/**
 * With the panel `key` holds moved where `at` says; `at` names a part the layout holds, never `key` itself. Asked into
 * the edge pane it is in, it stays in its place there, shown, and the pane opens as `at` says.
 */
export function movedPanel(layout: LayoutNode | undefined, key: string, at: PanelAt): LayoutNode | undefined {
  if ("edge" in at && edgeOf(layout, key)?.side === at.edge) {
    return withEdgeState(layout, at.edge, { shown: key, ...(at.collapsed === undefined ? {} : { collapsed: at.collapsed }) });
  }
  return withPanel(withoutPanel(layout, key), key, at);
}

/** How a part is resized: its width within the nearest row holding it, or its height within the nearest column, in percent. */
export type PanelSize = { readonly width: number } | { readonly height: number };

/**
 * With the part holding `key` given the width or height `size` asks, as a share of the nearest split running that way
 * that holds it with something else; its neighbours there keep their proportions. Throws when no such split holds it.
 */
export function resizedPanel(layout: LayoutNode | undefined, key: string, size: PanelSize): LayoutNode | undefined {
  const [split, share] = "width" in size ? ["row", size.width] as const : ["column", size.height] as const;
  // The splits from the root down to the tab group holding `key`, with the index of the part each passes through.
  const path = (node: LayoutNode): { node: LayoutNode; index: number }[] | undefined => {
    if ("tabs" in node) return node.tabs.includes(key) ? [] : undefined;
    if (!("split" in node)) return undefined;
    for (const [index, part] of node.parts.entries()) {
      const below = path(part);
      if (below) return [{ node, index }, ...below];
    }
    return undefined;
  };
  if (controllerKeys(layout).includes(key)) throw new AppDefinitionError(`"${key}" is in a launcher on the map, which takes no room: it has no width or height to give.`);
  const edge = edgeOf(layout, key);
  if (edge) throw new AppDefinitionError(`"${key}" is in the ${edge.side} sidebar, which is full height at a width of the app's own: it has no width or height to give.`);
  const found = layout && path(layout);
  if (!found) return layout;
  let at = found.length - 1;
  while (at >= 0 && !("split" in found[at]!.node && (found[at]!.node as { split: string }).split === split)) at--;
  if (at < 0) throw new AppDefinitionError(`"${key}" already takes the workspace's whole ${"width" in size ? "width" : "height"}: no ${split} sets it beside another part.`);
  const resize = (node: LayoutNode, depth: number): LayoutNode => {
    if (!("split" in node)) return node;
    const { index } = found[depth]!;
    if (depth < at) return { ...node, parts: node.parts.map((part, each) => (each === index ? resize(part, depth + 1) : part)) };
    const rest = weightOf(node.parts) - (node.parts[index]!.share ?? 1);
    return { ...node, parts: node.parts.map((part, each) => ({ ...part, share: each === index ? share : ((100 - share) * (part.share ?? 1)) / rest })) };
  };
  return normalLayout(resize(layout, 0));
}

/** A resize a model asks, `{width}` or `{height}` in whole percents from `MIN_SHARE` to `MAX_SHARE`; throws what to fix. */
export function checkPanelSize(width: unknown, height: unknown, at: string): PanelSize {
  if ((width === undefined) === (height === undefined)) throw new AppDefinitionError(`${at}: give width or height, not both.`);
  const [name, value] = width !== undefined ? ["width", width] as const : ["height", height] as const;
  if (!(Number.isInteger(value) && (value as number) >= MIN_SHARE && (value as number) <= MAX_SHARE)) {
    throw new AppDefinitionError(`${at}.${name} must be a whole percent from ${MIN_SHARE} to ${MAX_SHARE}.`);
  }
  return name === "width" ? { width: value as number } : { height: value as number };
}

/** The share of the workspace's width and height the part holding `key` (or the map) takes, from 0 to 1. */
export function extentOf(layout: LayoutNode | undefined, key: string | "map"): { readonly width: number; readonly height: number } | undefined {
  const find = (node: LayoutNode, width: number, height: number): { width: number; height: number } | undefined => {
    if ("map" in node) return key === "map" ? { width, height } : undefined;
    if ("tabs" in node) return node.tabs.includes(key) ? { width, height } : undefined;
    const total = weightOf(node.parts);
    for (const part of node.parts) {
      const share = (part.share ?? 1) / total;
      const found = find(part, node.split === "row" ? width * share : width, node.split === "column" ? height * share : height);
      if (found) return found;
    }
    return undefined;
  };
  return layout ? find(layout, 1, 1) : key === "map" ? { width: 1, height: 1 } : undefined;
}

/** The least a panel, and the map, is drawn at, in pixels: a share that would draw one smaller draws it at this. */
export const LEAST_PANEL = { width: 220, height: 140 };
export const LEAST_MAP = { width: 280, height: 200 };
/** The width of a pane's icon rail, beside its panel. */
export const PANE_RAIL = 44;

/** The least a part is drawn at, in pixels: a split adds its parts' least along it and takes the largest across. */
export function leastExtent(node: LayoutNode): { readonly width: number; readonly height: number } {
  if ("map" in node) return LEAST_MAP;
  if ("tabs" in node) return node.pane ? { ...LEAST_PANEL, width: LEAST_PANEL.width + PANE_RAIL } : LEAST_PANEL;
  const parts = node.parts.map(leastExtent);
  const sum = (of: "width" | "height") => parts.reduce((total, part) => total + part[of], 0);
  const most = (of: "width" | "height") => Math.max(...parts.map((part) => part[of]));
  return node.split === "row" ? { width: sum("width"), height: most("height") } : { width: most("width"), height: sum("height") };
}

/**
 * `layout` as it can be drawn in `size` pixels with every part at least its least size (`leastExtent`): while it
 * would not fit, the two neighbouring parts without the map that share least in the split along the way it overflows
 * that is most crowded become one tab group. What still cannot fit — a workspace narrower than the map and one panel —
 * is left as it is; the least sizes give way to it (`leastWithin`). In the form an app keeps.
 */
export function fittedLayout(layout: LayoutNode | undefined, size: { readonly width: number; readonly height: number }): LayoutNode | undefined {
  let fitted = layout && normalLayout(layout);
  while (fitted) {
    const least = leastExtent(fitted);
    const split = least.width > size.width ? "row" : least.height > size.height ? "column" : undefined;
    if (!split) break;
    const folded = foldedOnce(fitted, split);
    if (!folded) break;
    fitted = normalLayout(folded);
  }
  return fitted;
}

/**
 * With the one pair of map-free neighbours, in a split running `split`, made one tab group that most shrinks the
 * layout's least extent that way (of those as good, the pair sharing least, so larger parts stay apart); none when no
 * fold shrinks it.
 */
function foldedOnce(layout: LayoutNode, split: "row" | "column"): LayoutNode | undefined {
  const along = split === "row" ? "width" : "height";
  const free = (node: LayoutNode) => layoutKeys(node).length > 0 && !hasMap(node);
  const folds: { layout: LayoutNode; least: number; share: number }[] = [];
  // Each pair, by the path of its split and its place in it.
  const visit = (node: LayoutNode, path: readonly number[]) => {
    if (!("split" in node)) return;
    node.parts.forEach((part, at) => visit(part, [...path, at]));
    if (node.split !== split) return;
    node.parts.forEach((part, at) => {
      const next = node.parts[at + 1];
      if (!next || !free(part) || !free(next)) return;
      const share = (part.share ?? 1) + (next.share ?? 1);
      // Folded with a pane, they are one pane, still showing what it showed.
      const pane = [part, next].find((each): each is LayoutTabs => "tabs" in each && each.pane !== undefined)?.pane;
      const tabs: LayoutNode = { tabs: [...layoutKeys(part), ...layoutKeys(next)], ...(pane ? { pane } : {}), share };
      const folded = replacedAt(layout, path, { ...node, parts: [...node.parts.slice(0, at), tabs, ...node.parts.slice(at + 2)] });
      folds.push({ layout: folded, least: leastExtent(folded)[along], share });
    });
  };
  visit(layout, []);
  const [best] = folds.sort((one, other) => one.least - other.least || one.share - other.share);
  return best && best.least < leastExtent(layout)[along] ? best.layout : undefined;
}

/** `layout` with the part at `path` (indexes of parts, from the root) replaced by `part`. */
function replacedAt(layout: LayoutNode, path: readonly number[], part: LayoutNode): LayoutNode {
  if (path.length === 0 || !("split" in layout)) return part;
  const [at, ...rest] = path;
  return { ...layout, parts: layout.parts.map((each, index) => (index === at ? replacedAt(each, rest, part) : each)) };
}

/** The keys `drawn` shows in one tab group that `layout` sets apart: what a fitted drawing folded, in its order. */
export function foldedKeys(layout: LayoutNode | undefined, drawn: LayoutNode | undefined): string[] {
  const groups = (node: LayoutNode | undefined): string[][] => !node || "map" in node ? [] : "tabs" in node ? [[...node.tabs]] : node.parts.flatMap(groups);
  const kept = groups(layout).map((group) => group.slice().sort().join("\n"));
  return groups(drawn).filter((group) => group.length > 1 && !kept.includes(group.slice().sort().join("\n"))).flat();
}

const hasMap = (node: LayoutNode): boolean => "map" in node || ("split" in node && node.parts.some(hasMap));

/**
 * The least sizes `layout` is drawn with in `size`: `LEAST_PANEL` (and a pane's panel, its rail too) and `LEAST_MAP`, or, where even the fitted layout
 * needs more than the workspace has, those scaled down until it does not, so no part is pushed out of it.
 */
export function leastWithin(layout: LayoutNode | undefined, size: { readonly width: number; readonly height: number }) {
  const least = layout ? leastExtent(layout) : LEAST_MAP;
  const scale = { width: Math.min(1, size.width / least.width), height: Math.min(1, size.height / least.height) };
  const scaled = (of: { readonly width: number; readonly height: number }) => ({ width: Math.floor(of.width * scale.width), height: Math.floor(of.height * scale.height) });
  return { panel: scaled(LEAST_PANEL), pane: scaled({ ...LEAST_PANEL, width: LEAST_PANEL.width + PANE_RAIL }), map: scaled(LEAST_MAP) };
}

/** The least and most share of its split a model may give a part. */
export const MIN_SHARE = 10;
export const MAX_SHARE = 90;
/** What a side takes when the model gives no share: from the map, a panel's share beside it or below it; from a panel, half. */
const SIDE_SHARE = { map: { across: 40, along: 35 }, panel: 50 };

/** Where a panel may go in `layout`, as a refusal names it: the map, the open panels (those in a dock said so), the sidebars, the corners. */
export function placesIn(layout: LayoutNode | undefined, key?: string): string {
  const quoted = (keys: readonly string[]) => keys.map((each) => `"${each}"`).join(", ");
  const open = gridKeys(layout).filter((each) => each !== key);
  const panes = panesOf(layout).map((pane) => pane.tabs.filter((each) => each !== key)).filter((tabs) => tabs.length > 0);
  const controllers = controllersOf(layout);
  const corners = MAP_CORNERS.map((corner) => {
    const held = controllers.find((each) => each.corner === corner)?.keys.filter((each) => each !== key) ?? [];
    return held.length ? `${corner} (holding ${quoted(held)})` : corner;
  });
  const edges = EDGE_SIDES.map((side) => {
    const held = edgesOf(layout).find((each) => each.side === side)?.keys.filter((each) => each !== key) ?? [];
    return held.length ? `${side} (holding ${quoted(held)})` : side;
  });
  return `the map, ${open.length ? `an open panel: ${quoted(open)}${panes.length ? ` (in a dock: ${panes.map((tabs) => `(${quoted(tabs)})`).join(", ")})` : ""}` : "no panel (none is open)"};`
    + ` a sidebar: ${edges.join(", ")}; or a launcher: ${corners.join(", ")}`;
}

export { NEW_PANE };

/**
 * A dock (a pane in the grid) holds two panels or more, and shares no side of the map with a sidebar (`checkSides`).
 * Throws what to fix.
 */
export function checkPanes(layout: LayoutNode | undefined, at = "layout"): void {
  const lone = panesOf(layout).find((pane) => pane.tabs.length < 2);
  if (lone) {
    throw new AppDefinitionError(`${at} has "${lone.tabs[0]}" alone in a dock: ${NEW_PANE} Or put an open one with it`
      + ` ({tabWith: "${lone.tabs[0]}"}), or leave pane out.`);
  }
  checkSides(layout, at);
}

/**
 * One set of icons a side: a dock left or right of the map and the sidebar on that side read as one rail beside
 * another. Throws what to fix, naming both. Not a check of a stored app, which loads as it was saved.
 */
export function checkSides(layout: LayoutNode | undefined, at = "layout"): void {
  const quoted = (keys: readonly string[]) => keys.map((each) => `"${each}"`).join(", ");
  for (const edge of edgesOf(layout)) {
    const dock = panesOf(layout).find((pane) => mapSideOf(layout, pane.tabs[0]!) === edge.side);
    if (!dock) continue;
    const other = edge.side === "left" ? "right" : "left";
    throw new AppDefinitionError(`${at} has a dock (${quoted(dock.tabs)}) ${edge.side} of the map and the ${edge.side} sidebar`
      + ` (${quoted(edge.keys)}): one set of icons a side. Put them in one sidebar ({edge: "${edge.side}"}), or the dock on the`
      + ` ${other} of the map or below it, or the sidebar on the ${other} ({edge: "${other}"}).`);
  }
}

/** `layout` with `key` where `at` says: moved when it is open, else set out. */
export function withPlaced(layout: LayoutNode | undefined, key: string, at: PanelAt): LayoutNode | undefined {
  return layoutKeys(layout).includes(key) ? movedPanel(layout, key, at) : withPanel(layout, key, at);
}

/**
 * Where a move goes, of several asked in one call: ones given the same new pane share it, the first starting it and
 * each after joining it while it is open. `started` is the call's, by the at asked.
 */
export function sharedPaneAt(started: Map<string, string>, at: PanelAt, key: string, layout: LayoutNode | undefined): PanelAt {
  if (!("side" in at) || !at.pane) return at;
  const asked = JSON.stringify(at);
  const first = started.get(asked);
  if (first !== undefined && first !== key && gridKeys(layout).includes(first)) return { tabWith: first };
  started.set(asked, key);
  return at;
}

/** The panes of a layout. */
export function panesOf(layout: LayoutNode | undefined): LayoutTabs[] {
  if (!layout || "map" in layout) return [];
  if ("tabs" in layout) return layout.pane ? [layout] : [];
  return layout.parts.flatMap(panesOf);
}

/**
 * Where a model asks a panel to go, checked against `layout` and with its share filled in; throws what to fix, naming
 * the open panels, the panes and the controllers. `key` is the panel being placed, which cannot go beside itself; a
 * key in a controller takes no room, so nothing goes beside or with it: its corner is named instead.
 */
export function checkPanelAt(value: unknown, layout: LayoutNode | undefined, key: string | undefined, at: string): PanelAt {
  const open = gridKeys(layout).filter((each) => each !== key);
  const shapes = "{side, of, share?, pane?}, {tabWith, pane?}, {edge, collapsed?} or {controller}";
  const named = () => placesIn(layout, key);
  const notOpen = (field: string, value: unknown) => {
    const corner = controllersOf(layout).find((each) => typeof value === "string" && each.keys.includes(value))?.corner;
    return new AppDefinitionError(corner && value !== key
      ? `${at}.${field} "${value}" is in the launcher on ${corner}, which takes no room: to join it give {controller: "${corner}"}; else give ${named()}.`
      : `${at}.${field} ${JSON.stringify(value)} is ${value === key && key !== undefined ? "the panel being placed" : "not open"}: give ${named()}.`);
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new AppDefinitionError(`${at} is not ${shapes}.`);
  const { side, of, share, pane, tabWith, controller, edge, collapsed, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0) throw new AppDefinitionError(`${at} has ${Object.keys(rest).map((name) => `"${name}"`).join(", ")}: give ${shapes}.`);
  const given = [side ?? of ?? share ?? (tabWith === undefined ? pane : undefined), tabWith, controller, edge ?? collapsed].filter((each) => each !== undefined).length;
  if (given !== 1) throw new AppDefinitionError(`${at}: give one of ${shapes}.`);
  if (edge !== undefined || collapsed !== undefined) {
    if (typeof edge !== "string" || !(EDGE_SIDES as readonly string[]).includes(edge)) throw new AppDefinitionError(`${at}.edge must be a side of the app: ${EDGE_SIDES.join(", ")}.`);
    if (collapsed !== undefined && typeof collapsed !== "boolean") throw new AppDefinitionError(`${at}.collapsed must be true or false, or left out to keep the sidebar as it is (expanded when new).`);
    return { edge: edge as EdgeSide, ...(collapsed === undefined ? {} : { collapsed: collapsed as boolean }) };
  }
  if (controller !== undefined) {
    if (typeof controller !== "string" || !(MAP_CORNERS as readonly string[]).includes(controller)) {
      throw new AppDefinitionError(`${at}.controller must be a place on the map for a launcher: ${MAP_CORNERS.join(", ")}.`);
    }
    return { controller: controller as MapCorner };
  }
  if (tabWith !== undefined) {
    if (typeof tabWith !== "string" || !open.includes(tabWith)) throw notOpen("tabWith", tabWith);
    if (pane !== undefined && pane !== true) throw new AppDefinitionError(`${at}.pane must be true, to make the group a dock, or left out.`);
    return { tabWith, ...(pane ? { pane: true as const } : {}) };
  }
  if (side !== "left" && side !== "right" && side !== "top" && side !== "bottom") throw new AppDefinitionError(`${at}.side must be left, right, top or bottom.`);
  if (of !== "map" && (typeof of !== "string" || !open.includes(of))) throw notOpen("of", of);
  if (share !== undefined && !(Number.isInteger(share) && (share as number) >= MIN_SHARE && (share as number) <= MAX_SHARE)) {
    throw new AppDefinitionError(`${at}.share must be a whole percent from ${MIN_SHARE} to ${MAX_SHARE}.`);
  }
  if (pane !== undefined && pane !== true) throw new AppDefinitionError(`${at}.pane must be true, to start a dock there, or left out.`);
  const fallback = of === "map" ? (side === "left" || side === "right" ? SIDE_SHARE.map.across : SIDE_SHARE.map.along) : SIDE_SHARE.panel;
  return { side, of: of as string, share: (share as number | undefined) ?? fallback, ...(pane ? { pane: true as const } : {}) };
}

/**
 * The keys whose own part a hand resized from `was` to `now`: its tab group in the same place in both, its share of its
 * split changed by more than a pixel's rounding. A part that moved, or that a neighbour's going reshaped, is not one;
 * nor are the panels of a split that was itself resized, whose own shares stay.
 */
export function resizedKeys(was: LayoutNode | undefined, now: LayoutNode | undefined): string[] {
  const groups = (layout: LayoutNode | undefined) => {
    const found = new Map<string, { readonly path: string; readonly share: number }>();
    const walk = (node: LayoutNode, path: string) => {
      if ("tabs" in node) node.tabs.forEach((key) => found.set(key, { path, share: node.share ?? 100 }));
      else if ("split" in node) node.parts.forEach((part, index) => walk(part, `${path}/${node.split}${index}`));
    };
    if (layout) walk(layout, "");
    return found;
  };
  const before = groups(was);
  return [...groups(now)].filter(([key, { path, share }]) => {
    const then = before.get(key);
    return then !== undefined && then.path === path && Math.abs(then.share - share) > 1;
  }).map(([key]) => key);
}

/**
 * One layout and another, the same but for a share a pixel's rounding moved by a percent, or which panel a pane shows:
 * the user's to choose.
 */
export function sameLayout(one: LayoutNode | undefined, other: LayoutNode | undefined): boolean {
  if (!one || !other) return one === other;
  if (Math.abs((one.share ?? 0) - (other.share ?? 0)) > 1) return false;
  // An edge pane's keys and whether it is collapsed, not which panel it shows: that is the user's to choose.
  const held = (node: LayoutNode) => "map" in node
    ? JSON.stringify([node.controllers ?? [], edgesOf(node).map(({ side, keys, collapsed }) => [side, keys, !!collapsed])]) : "";
  if ("map" in one || "map" in other) return "map" in one && "map" in other && held(one) === held(other);
  if ("tabs" in one || "tabs" in other) return "tabs" in one && "tabs" in other && one.tabs.join() === other.tabs.join() && !one.pane === !other.pane;
  return one.split === other.split && one.parts.length === other.parts.length && one.parts.every((part, index) => sameLayout(part, other.parts[index]));
}

/**
 * A layout as a model reads it: `row` sets parts side by side, left to right; `column`, top to bottom; each part's
 * share of its split in percent; a tab group lists its keys, each as `name` says; a dock, its keys and the one it
 * shows; the map, the launchers on it by corner (`describeContainers` says what both are).
 */
export function describeLayout(layout: LayoutNode | undefined, name: (key: string) => string = (key) => `"${key}"`): string {
  const edge = ({ side, keys, shown, collapsed }: LayoutEdgePane) =>
    `${side} sidebar(${keys.map(name).join(", ")}; showing ${name(shown)}; ${collapsed ? "collapsed" : "expanded"})`;
  const edges = edgesOf(layout);
  const [left, right] = EDGE_SIDES.map((side) => edges.find((pane) => pane.side === side));
  const grid = (text: string) => [...left ? [edge(left)] : [], text, ...right ? [edge(right)] : []].join(" | ");
  const part = (node: LayoutNode): string => {
    const share = node.share === undefined ? "" : ` ${node.share}%`;
    if ("map" in node) {
      const controllers = (node.controllers ?? []).map((controller) => `launcher ${controller.corner}(${controller.keys.map(name).join(", ")})`);
      return `map${share}${controllers.length ? ` with ${controllers.join(" and ")}` : ""}`;
    }
    if ("tabs" in node && node.pane) return `dock(${node.tabs.map(name).join(", ")}; showing ${name(node.pane.shown)})${share}`;
    if ("tabs" in node) return `${node.tabs.length > 1 ? `tabs(${node.tabs.map(name).join(", ")})` : name(node.tabs[0]!)}${share}`;
    return `${node.split}(${node.parts.map(part).join(", ")})${share}`;
  };
  return grid(layout ? part(layout) : "map");
}

/** The group holding `key` in the grid, with the path to it: each split, and which of its parts leads there. */
function pathTo(layout: LayoutNode | undefined, key: string) {
  const path: { readonly split: LayoutSplit; readonly index: number }[] = [];
  const find = (node: LayoutNode): LayoutTabs | undefined => {
    if ("tabs" in node) return node.tabs.includes(key) ? node : undefined;
    if ("map" in node) return undefined;
    for (const [index, part] of node.parts.entries()) {
      path.push({ split: node, index });
      const found = find(part);
      if (found) return found;
      path.pop();
    }
    return undefined;
  };
  const group = layout ? find(layout) : undefined;
  return group ? { group, path, common: [...path].reverse().find(({ split }) => split.parts.some(hasMap)) } : undefined;
}

type MapSide = "left" | "right" | "above" | "below";
const SIDE_WORDS: Record<MapSide, string> = { left: "left of", right: "right of", above: "above", below: "below" };
const sideIn = (split: LayoutSplit, from: number, to: number): MapSide => split.split === "row" ? (to > from ? "right" : "left") : (to > from ? "below" : "above");

/** On which side of the map the group holding `key` sits, in the deepest split holding both; none when it is not in the grid. */
export function mapSideOf(layout: LayoutNode | undefined, key: string): MapSide | undefined {
  const common = pathTo(layout, key)?.common;
  return common && sideIn(common.split, common.split.parts.findIndex(hasMap), common.index);
}

/**
 * Where `key` sits, in the Host's few words for an author: on demand; in a sidebar, with whom, and whether it opens
 * folded; on the map at a corner; or in the grid, on which side of the map, in a dock or as a tab with whom, and next to
 * which panel when its own group is split from another's. `name` says another panel's name.
 */
export function placeOf(layout: LayoutNode | undefined, key: string, name: (key: string) => string = (other) => `“${other}”`): string {
  const others = (keys: readonly string[]) => keys.filter((each) => each !== key).map(name).join(", ");
  const edge = edgeOf(layout, key);
  if (edge) {
    const with_ = others(edge.keys);
    return `${edge.side === "left" ? "Left" : "Right"} sidebar${with_ ? ` with ${with_}` : ""}${edge.collapsed ? ", folded" : ""}`;
  }
  const controller = controllersOf(layout).find((each) => each.keys.includes(key));
  if (controller) {
    const with_ = others(controller.keys);
    return `On the map, ${controller.corner.replace("-", " ")}${with_ ? `, with ${with_}` : ""}`;
  }
  const found = pathTo(layout, key);
  if (!found) return "On demand";
  const { group, path, common } = found;
  const words = [common ? `${SIDE_WORDS[sideIn(common.split, common.split.parts.findIndex(hasMap), common.index)]} the map` : "Beside the map"];
  // Next to which panel, when its group is split from another's below that.
  const own = path.at(-1);
  if (own && own !== common) {
    const neighbour = own.split.parts[own.index === 0 ? 1 : own.index - 1];
    const first = neighbour && "tabs" in neighbour ? neighbour.tabs[0] : undefined;
    const next = sideIn(own.split, own.index === 0 ? 1 : own.index - 1, own.index);
    if (first) words.push(`${SIDE_WORDS[next]} ${name(first)}`);
  }
  if (group.pane) words.push(`in a dock with ${others(group.tabs)}`);
  else if (group.tabs.length > 1) words.push(`a tab with ${others(group.tabs)}`);
  const text = words.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * What each place a panel can go is, told to whoever places panels; which fits is theirs to choose for each app. `at` names how.
 * The three containers have one name each, the author's and the model's alike: a dock, a sidebar and a launcher.
 */
export const CONTAINER_USES = "Where each panel goes is yours to choose for what the app is for and what each panel shows; no place comes first."
  + " A plain panel ({side, of}) sits beside the map or another panel, in sight and taking its share of the room."
  + " A dock ({side, of, pane: true} given to two or more in one call, {tabWith: an open panel, pane: true}, or {tabWith}"
  + " of a dock's panel to join it) sits in the grid beside or below the map and shares one area among two or more panels, one"
  + " shown at a time by an icon rail."
  + " A sidebar ({edge: \"left\"} or {edge: \"right\"}) runs the app's full height, the left at its far left and the right"
  + " between the map with its panels and the chat, one a side; it may hold one panel or more, one shown at a time by an icon rail, and opens"
  + " expanded, or folded to its rail with collapsed: true. A dock and a sidebar never share a side of the map."
  + " A launcher ({controller: a corner, or \"bottom-center\"}) is a row of icons on the map, each opening its panel over"
  + " the map, one at a time, taking no room."
  + " Whichever you choose, keep the map about half the workspace as the app opens.";

/** What a sidebar, a dock and a launcher are, said beside a layout that has one; empty when it has none. */
export function describeContainers(layout: LayoutNode | undefined): string {
  const panes = panesOf(layout).length > 0;
  const controllers = controllersOf(layout).length > 0;
  return [
    ...(edgesOf(layout).length > 0 ? ["A | sets the app's sidebars beside the map and its panels: a sidebar is full height on the app's left or right edge, showing one of its panels at a time by an icon rail; collapsed, it is only its rail, and the user expands it with a click."] : []),
    ...(panes ? ["dock(...) is one area showing one of its panels at a time, the user choosing which by an icon rail on its outer side, away from the map."] : []),
    ...(controllers ? ["A launcher is a row of icons on a corner of the map or at its bottom center, taking no room: each opens its panel over the map, one at a time, and the user folds it back to its icon."] : []),
  ].join(" ");
}
