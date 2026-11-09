/**
 * The scale to show features at, decided from the map rather than chosen.
 *
 * Several features: the scale that fits them. One point has no size to fit,
 * so the view keeps the scale the user is at and only moves. Either way the
 * result is kept inside the scale range the map's author gave the layer, so
 * the features zoomed to are drawn; outside it the view would arrive at an
 * empty map.
 *
 * Pure, so it is tested without a view; the port measures and moves.
 */

/** A layer's visible scale range, as the SDK and the web map hold it: 0 is no limit. */
export interface ScaleRange {
  /** The smallest scale (most zoomed out, largest number) the layer is drawn at. */
  readonly minScale: number;
  /** The largest scale (most zoomed in, smallest number) the layer is drawn at. */
  readonly maxScale: number;
}

/**
 * How far inside a range limit to land: one zoom level, the factor between
 * a tiled basemap's levels. At the limit itself, the view snapping to the
 * nearest level can land just outside it.
 */
const LEVEL = 2;

/**
 * @param fit the scale that fits the features, or null for a single point.
 * @param current the view's scale now.
 */
export function zoomScale(fit: number | null, current: number, range: ScaleRange): number {
  const wanted = fit ?? current;
  const { minScale, maxScale } = range;
  if (minScale > 0 && maxScale > 0 && minScale / maxScale < LEVEL * LEVEL) {
    // Narrower than two levels: the middle of it, in the geometric sense scales use.
    return wanted > minScale || wanted < maxScale ? Math.sqrt(minScale * maxScale) : wanted;
  }
  if (minScale > 0 && wanted > minScale) return minScale / LEVEL;
  if (maxScale > 0 && wanted < maxScale) return maxScale * LEVEL;
  return wanted;
}
