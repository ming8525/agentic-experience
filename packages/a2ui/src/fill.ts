/**
 * Filling a region's height: inside an element that asks for it
 * (`data-fill-height`, a workspace panel), the one chart or table there takes
 * the height the region has left beside what else it holds. With two of them,
 * or outside such a region, neither does.
 */

/** What may fill a region. */
const FILLERS = ".a2ui-vega-chart, .a2ui-table-scroll";

/**
 * The height `element`, now `current` tall, takes in the region it fills: what the region has left beside what else it
 * holds, at least `least`. Undefined outside such a region, or when another chart or table shares it.
 */
export function filledHeight(element: HTMLElement, current: number, least: number): number | undefined {
  const region = element.closest<HTMLElement>("[data-fill-height]");
  if (!region || region.querySelectorAll(FILLERS).length !== 1 || !region.firstElementChild) return undefined;
  const style = getComputedStyle(region);
  const room = region.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const held = region.lastElementChild!.getBoundingClientRect().bottom - region.firstElementChild.getBoundingClientRect().top;
  return Math.max(least, Math.floor(current + room - held));
}

/** Calls `fit` now, and once a frame at most whenever `element` or the region it may fill changes size; returns a stop. */
export function watchFill(element: HTMLElement, fit: () => void): () => void {
  let queued = false;
  const observer = new ResizeObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; fit(); });
  });
  observer.observe(element);
  const region = element.closest("[data-fill-height]");
  if (region) observer.observe(region);
  fit();
  return () => observer.disconnect();
}
