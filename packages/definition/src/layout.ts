/**
 * Layouts (`LayoutNode`) worked with no screen: the widgets one opens, one
 * added beside the map or taken out, and any arrangement — read off a screen,
 * where shares are sizes, or left with a part gone — brought to the form an
 * app keeps (`normalLayout`), which `checkLayout` accepts. An app's widgets
 * and its layout are written together (`WidgetsAndLayout`): a layout names only
 * widgets the app has.
 */

import type { LayoutNode, Widget } from "./app-definition.js";

/** An app's widgets and where the ones it opens with go. */
export interface WidgetsAndLayout {
  readonly widgets: readonly Widget[];
  readonly layout: LayoutNode | undefined;
}

/** With a new widget, under a key of its own (`-2`, `-3`… after one taken), opening with the app as `withWidget` puts it. */
export function widgetAdded({ widgets, layout }: WidgetsAndLayout, widget: Widget): WidgetsAndLayout & { readonly widget: Widget } {
  let added = widget;
  for (let n = 2; widgets.some((each) => each.key === added.key); n++) added = { ...widget, key: `${widget.key}-${n}` };
  return { widgets: [...widgets, added], layout: withWidget(layout, added.key), widget: added };
}

/** With the widget of the same key replaced, where it was. */
export function widgetReplaced({ widgets, layout }: WidgetsAndLayout, widget: Widget): WidgetsAndLayout {
  return { widgets: widgets.map((each) => (each.key === widget.key ? widget : each)), layout };
}

/** Only the widgets `keep` keeps, the layout without the others, in the form an app keeps. */
export function widgetsKept({ widgets, layout }: WidgetsAndLayout, keep: (key: string) => boolean): WidgetsAndLayout {
  return { widgets: widgets.filter((widget) => keep(widget.key)), layout: normalLayout(layout, keep) };
}

/** The share a first widget takes from the map. */
const FIRST_WIDGET_SHARE = 40;

/** The keys a layout opens, in its order. */
export function layoutKeys(layout: LayoutNode | undefined): string[] {
  if (!layout || "map" in layout) return [];
  return "tabs" in layout ? [...layout.tabs] : layout.parts.flatMap(layoutKeys);
}

/** With `key` as the last tab of its first tab group, or beside the map when it has none. */
export function withWidget(layout: LayoutNode | undefined, key: string): LayoutNode {
  if (layoutKeys(layout).includes(key)) return layout!;
  let added = false;
  const add = (node: LayoutNode): LayoutNode => {
    if (added || "map" in node) return node;
    if ("tabs" in node) {
      added = true;
      return { ...node, tabs: [...node.tabs, key] };
    }
    return { ...node, parts: node.parts.map(add) };
  };
  const next = layout && add(layout);
  return next && added ? next : {
    split: "row",
    parts: [{ map: true, share: 100 - FIRST_WIDGET_SHARE }, { tabs: [key], share: FIRST_WIDGET_SHARE }],
  };
}

/** Without the keys `keep` refuses, in the form an app keeps; none when only the map is left. */
export function normalLayout(layout: LayoutNode | undefined, keep: (key: string) => boolean = () => true): LayoutNode | undefined {
  const rest = layout && pruned(layout, keep);
  if (!rest || !("split" in rest)) return undefined;
  const { share: _, ...root } = inPercents(rest);
  return root;
}

/** Parts left empty go, a split left with one part is that part, and one split as its parent joins it. Shares stay weights. */
function pruned(node: LayoutNode, keep: (key: string) => boolean): LayoutNode | undefined {
  if ("map" in node) return node;
  if ("tabs" in node) {
    const tabs = node.tabs.filter(keep);
    return tabs.length > 0 ? { ...node, tabs } : undefined;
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
