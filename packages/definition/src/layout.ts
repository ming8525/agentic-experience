/**
 * Layouts (`LayoutNode`) worked with no screen: the widgets one opens, one
 * added beside the map or taken out, and any arrangement — read off a screen,
 * where shares are sizes, or left with a part gone — brought to the form an
 * app keeps (`normalLayout`), which `checkLayout` accepts. An app's widgets
 * and its layout are written together (`WidgetsAndLayout`): a layout names only
 * widgets the app has.
 */

import { AppDefinitionError, type LayoutController, type LayoutNode, type LayoutTabs, type Widget } from "./app-definition.js";

/** An app's widgets and where the ones it opens with go. */
export interface WidgetsAndLayout {
  readonly widgets: readonly Widget[];
  readonly layout: LayoutNode | undefined;
}

/** Where a new widget goes: where `at` says, else as a new panel goes (`withNewPanel`), something wide (`wide`) below the map. */
export interface WidgetPlacing {
  readonly at?: PanelAt;
  readonly wide?: (widget: Widget) => boolean;
}

/** With a new widget, under a key of its own (`-2`, `-3`… after one taken), opening with the app where `placing` puts it. */
export function widgetAdded({ widgets, layout }: WidgetsAndLayout, widget: Widget, placing: WidgetPlacing = {}): WidgetsAndLayout & { readonly widget: Widget } {
  let added = widget;
  for (let n = 2; widgets.some((each) => each.key === added.key); n++) added = { ...widget, key: `${widget.key}-${n}` };
  return { widgets: [...widgets, added], layout: placedWidget(widgets, layout, added, placing), widget: added };
}

/** The layout with the app's widget `key`, on demand, opening with the app again where `placing` puts it. */
export function widgetPutBack({ widgets, layout }: WidgetsAndLayout, key: string, placing: WidgetPlacing = {}): LayoutNode | undefined {
  const widget = widgets.find((each) => each.key === key);
  return widget ? placedWidget(widgets, layout, widget, placing) : layout;
}

function placedWidget(widgets: readonly Widget[], layout: LayoutNode | undefined, widget: Widget, placing: WidgetPlacing): LayoutNode | undefined {
  const edge = (each: Widget) => (placing.wide?.(each) ? "bottom" as const : undefined);
  const onEdge = widgets.filter((each) => edge(each) === edge(widget)).map((each) => each.key);
  return (placing.at && withPanel(layout, widget.key, placing.at)) ?? withNewPanel(layout, widget.key, edge(widget), onEdge);
}

/** With the widget of the same key replaced, where it was. */
export function widgetReplaced({ widgets, layout }: WidgetsAndLayout, widget: Widget): WidgetsAndLayout {
  return { widgets: widgets.map((each) => (each.key === widget.key ? widget : each)), layout };
}

/** Only the widgets `keep` keeps, the layout without the others, in the form an app keeps. */
export function widgetsKept({ widgets, layout }: WidgetsAndLayout, keep: (key: string) => boolean): WidgetsAndLayout {
  return { widgets: widgets.filter((widget) => keep(widget.key)), layout: normalLayout(layout, keep) };
}

/** The keys a layout opens, in its order: in its parts and in the controllers on its map. */
export function layoutKeys(layout: LayoutNode | undefined): string[] {
  if (!layout) return [];
  if ("map" in layout) return (layout.controllers ?? []).flatMap((controller) => controller.keys);
  return "tabs" in layout ? [...layout.tabs] : layout.parts.flatMap(layoutKeys);
}

/** The keys a layout sets out in its parts, taking room: what a panel can go beside or with. */
export function gridKeys(layout: LayoutNode | undefined): string[] {
  const held = controllerKeys(layout);
  return layoutKeys(layout).filter((key) => !held.includes(key));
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
 * `layout`, read off a screen that draws only its parts, with the controllers `from` has on its map, less any key
 * `layout` sets out itself; the map alone with them when `layout` is none.
 */
export function withControllers(layout: LayoutNode | undefined, from: LayoutNode | undefined): LayoutNode | undefined {
  const inParts = layoutKeys(layout);
  const controllers = controllersOf(from)
    .map((controller) => ({ ...controller, keys: controller.keys.filter((key) => !inParts.includes(key)) }))
    .filter((controller) => controller.keys.length > 0);
  if (controllers.length === 0) return layout;
  const put = (node: LayoutNode): LayoutNode => "map" in node ? { ...node, controllers } : "split" in node ? { ...node, parts: node.parts.map(put) } : node;
  return layout ? put(layout) : { map: true, controllers };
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
  if (!rest || !("split" in rest || ("map" in rest && rest.controllers))) return undefined;
  const { share: _, ...root } = inPercents(rest);
  return root;
}

/**
 * Parts left empty go, a split left with one part is that part, and one split as its parent joins it; so do empty
 * controllers, and a pane whose shown key went shows its first. Shares stay weights.
 */
function pruned(node: LayoutNode, keep: (key: string) => boolean): LayoutNode | undefined {
  if ("map" in node) {
    const { controllers: was, ...map } = node;
    const controllers = (was ?? []).map((controller) => ({ ...controller, keys: controller.keys.filter(keep) })).filter((controller) => controller.keys.length > 0);
    return controllers.length > 0 ? { ...map, controllers } : map;
  }
  if ("tabs" in node) {
    const tabs = node.tabs.filter(keep);
    if (tabs.length === 0) return undefined;
    return node.pane ? { ...node, tabs, pane: { shown: tabs.includes(node.pane.shown) ? node.pane.shown : tabs[0]! } } : { ...node, tabs };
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

/** Where a panel goes: off a side of the map or of the tab group holding a key, or as a tab beside a key. */
export type PanelAt =
  | { readonly side: "left" | "right" | "top" | "bottom"; readonly of: "map" | string; readonly share: number }
  | { readonly tabWith: string };

/**
 * With `key` set out where `at` says, in the form an app keeps; as it was when `key` is already in it or `at` names
 * a key it does not hold. A side splits the part it is beside, which keeps the rest of its room: `share` percent of
 * that part goes to the new one.
 */
export function withPanel(layout: LayoutNode | undefined, key: string, at: PanelAt): LayoutNode | undefined {
  if (layoutKeys(layout).includes(key)) return layout;
  const root: LayoutNode = layout ?? { split: "row", parts: [{ map: true }] };
  const target = (node: LayoutNode) => "tabWith" in at
    ? "tabs" in node && node.tabs.includes(at.tabWith)
    : at.of === "map" ? "map" in node : "tabs" in node && node.tabs.includes(at.of);
  let placed = false;
  const place = (node: LayoutNode): LayoutNode => {
    if (placed) return node;
    if ("split" in node) return { ...node, parts: node.parts.map(place) };
    if (!target(node)) return node;
    placed = true;
    if ("tabWith" in at) return { ...node, tabs: [...(node as LayoutTabs).tabs, key] };
    const before = at.side === "left" || at.side === "top";
    const { share, ...beside } = node;
    const added: LayoutNode = { tabs: [key], share: at.share };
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

/** With the panel `key` holds moved where `at` says; `at` names a part the layout holds, never `key` itself. */
export function movedPanel(layout: LayoutNode | undefined, key: string, at: PanelAt): LayoutNode | undefined {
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
  if (controllerKeys(layout).includes(key)) throw new AppDefinitionError(`"${key}" is in a controller on the map, which takes no room: it has no width or height to give.`);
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
 * The least sizes `layout` is drawn with in `size`: `LEAST_PANEL` and `LEAST_MAP`, or, where even the fitted layout
 * needs more than the workspace has, those scaled down until it does not, so no part is pushed out of it.
 */
export function leastWithin(layout: LayoutNode | undefined, size: { readonly width: number; readonly height: number }) {
  const least = layout ? leastExtent(layout) : LEAST_MAP;
  const scale = { width: Math.min(1, size.width / least.width), height: Math.min(1, size.height / least.height) };
  const scaled = (of: { readonly width: number; readonly height: number }) => ({ width: Math.floor(of.width * scale.width), height: Math.floor(of.height * scale.height) });
  return { panel: scaled(LEAST_PANEL), map: scaled(LEAST_MAP) };
}

/** The least and most share of its split a model may give a part. */
export const MIN_SHARE = 10;
export const MAX_SHARE = 90;
/** What a side takes when the model gives no share: from the map, a panel's share beside it or below it; from a panel, half. */
const SIDE_SHARE = { map: { across: 40, along: 35 }, panel: 50 };

/**
 * Where a model asks a panel to go, checked against the panels open (`open`, by key) and with its share filled in;
 * throws what to fix, naming what is open. `key` is the panel being placed, which cannot go beside itself; those in
 * `inControllers` take no room, so nothing goes beside or with them.
 */
export function checkPanelAt(value: unknown, opened: readonly string[], key: string | undefined, at: string, inControllers: readonly string[] = []): PanelAt {
  const open = opened.filter((each) => !inControllers.includes(each));
  const named = () => `the map${open.length ? ` or an open panel: ${open.map((each) => `"${each}"`).join(", ")}` : " (no panel is open)"}`;
  const held = (value as { of?: unknown; tabWith?: unknown } | null)?.[value && typeof value === "object" && "tabWith" in value ? "tabWith" : "of"];
  if (typeof held === "string" && inControllers.includes(held) && held !== key) {
    throw new AppDefinitionError(`${at} names "${held}", which is in a controller on the map and takes no room: give ${named()}.`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppDefinitionError(`${at} is not {side, of, share?} or {tabWith}.`);
  }
  const { side, of, share, tabWith, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0) throw new AppDefinitionError(`${at} has ${Object.keys(rest).map((name) => `"${name}"`).join(", ")}: give {side, of, share?} or {tabWith}.`);
  if (tabWith !== undefined) {
    if (side !== undefined || of !== undefined || share !== undefined) throw new AppDefinitionError(`${at}: give either tabWith or side and of, not both.`);
    if (typeof tabWith !== "string" || !open.includes(tabWith) || tabWith === key) {
      throw new AppDefinitionError(`${at}.tabWith ${JSON.stringify(tabWith)} is not an open panel${open.filter((each) => each !== key).length ? `: ${open.filter((each) => each !== key).map((each) => `"${each}"`).join(", ")}` : "; none is open"}.`);
    }
    return { tabWith };
  }
  if (side !== "left" && side !== "right" && side !== "top" && side !== "bottom") throw new AppDefinitionError(`${at}.side must be left, right, top or bottom.`);
  if (of !== "map" && (typeof of !== "string" || !open.includes(of) || of === key)) {
    throw new AppDefinitionError(`${at}.of ${JSON.stringify(of)} is ${of === key && key !== undefined ? "the panel being placed" : "not open"}: give ${named()}.`);
  }
  if (share !== undefined && !(Number.isInteger(share) && (share as number) >= MIN_SHARE && (share as number) <= MAX_SHARE)) {
    throw new AppDefinitionError(`${at}.share must be a whole percent from ${MIN_SHARE} to ${MAX_SHARE}.`);
  }
  const fallback = of === "map" ? (side === "left" || side === "right" ? SIDE_SHARE.map.across : SIDE_SHARE.map.along) : SIDE_SHARE.panel;
  return { side, of: of as string, share: (share as number | undefined) ?? fallback };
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
  const controllers = (node: LayoutNode) => "map" in node ? JSON.stringify(node.controllers ?? []) : "";
  if ("map" in one || "map" in other) return "map" in one && "map" in other && controllers(one) === controllers(other);
  if ("tabs" in one || "tabs" in other) return "tabs" in one && "tabs" in other && one.tabs.join() === other.tabs.join() && !one.pane === !other.pane;
  return one.split === other.split && one.parts.length === other.parts.length && one.parts.every((part, index) => sameLayout(part, other.parts[index]));
}

/**
 * A layout as a model reads it: `row` sets parts side by side, left to right; `column`, top to bottom; each part's
 * share of its split in percent; a tab group lists its keys, each as `name` says; a pane, its keys and the one it
 * shows; the map, the controllers on it by corner (`describeContainers` says what both are).
 */
export function describeLayout(layout: LayoutNode | undefined, name: (key: string) => string = (key) => `"${key}"`): string {
  const part = (node: LayoutNode): string => {
    const share = node.share === undefined ? "" : ` ${node.share}%`;
    if ("map" in node) {
      const controllers = (node.controllers ?? []).map((controller) => `controller ${controller.corner}(${controller.keys.map(name).join(", ")})`);
      return `map${share}${controllers.length ? ` with ${controllers.join(" and ")}` : ""}`;
    }
    if ("tabs" in node && node.pane) return `pane(${node.tabs.map(name).join(", ")}; showing ${name(node.pane.shown)})${share}`;
    if ("tabs" in node) return `${node.tabs.length > 1 ? `tabs(${node.tabs.map(name).join(", ")})` : name(node.tabs[0]!)}${share}`;
    return `${node.split}(${node.parts.map(part).join(", ")})${share}`;
  };
  return layout ? part(layout) : "map";
}

/** What a pane and a controller are, said beside a layout that has one; empty when it has neither. */
export function describeContainers(layout: LayoutNode | undefined): string {
  const panes = layout !== undefined && JSON.stringify(layout).includes('"pane":');
  const controllers = controllersOf(layout).length > 0;
  return [
    ...(panes ? ["pane(...) is one area showing one of its panels at a time, the user choosing which by an icon rail beside it."] : []),
    ...(controllers ? ["A controller is a row of icons on a corner of the map, taking no room: each opens its panel over the map, one at a time, and the user folds it back to its icon."] : []),
  ].join(" ");
}
