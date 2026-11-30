/**
 * The browser half of `chart.ts`: draws a Vega-Lite spec with vega-embed,
 * loaded when a chart is first drawn rather than with the page.
 *
 * A spec comes from a model, so the chart loads nothing — no data URL, no
 * image, no link — and evaluates expressions with Vega's interpreter rather
 * than generated code. Its data is what the surface bound.
 *
 * A single view fits where it is drawn, as that changes: its width is its
 * container's, and inside a region that asks for it (`data-fill-height`, a
 * workspace panel) the one chart or table there takes the height its region
 * has left (`fill.ts`), unless the component or its spec gave a height.
 * Elsewhere, and for a composed spec, the height is fixed.
 */

import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";
import { useEffect, useRef, useState } from "react";

import { vegaChartApi } from "./chart.js";
import { filledHeight, watchFill } from "./fill.js";

const DEFAULT_HEIGHT = 290;
/** The least a chart filling its region is drawn at; past that, the region scrolls. */
const MIN_FILL_HEIGHT = 160;

// Light surface: a fixed categorical order, recessive axes and grid, ink for text.
const CONFIG = {
  background: "transparent",
  font: "inherit",
  range: { category: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"] },
  axis: { domainColor: "#c3c2b7", gridColor: "#e1e0d9", tickColor: "#c3c2b7", labelColor: "#52514e", titleColor: "#52514e", labelFontSize: 11, titleFontSize: 11, titleFontWeight: 500 },
  // Labels kept apart: where they would touch, every other one is dropped rather than run together.
  axisX: { labelAngle: 0, labelOverlap: true, labelSeparation: 6 },
  legend: { labelColor: "#52514e", titleColor: "#52514e", labelFontSize: 11, titleFontSize: 11 },
  title: { color: "#0b0b0b", fontSize: 13, fontWeight: 600, anchor: "start" },
  view: { stroke: "transparent" },
  bar: { color: "#2a78d6", cornerRadiusEnd: 4, continuousBandSize: 16 },
  line: { color: "#2a78d6", strokeWidth: 2, point: { size: 64, filled: true } },
  point: { color: "#2a78d6", size: 64, filled: true },
  area: { color: "#2a78d6", opacity: 0.85 },
};

/**
 * The page's theme, where it sets one: text, captions and rules from the
 * surface's `--a2ui-*` variables, so a chart reads as part of its answer.
 * The series colours stay the chart's own.
 */
function themed(element: Element): typeof CONFIG {
  const style = getComputedStyle(element);
  const read = (name: string) => style.getPropertyValue(name).trim();
  const text = read("--a2ui-color-on-surface") || CONFIG.title.color;
  const muted = read("--a2ui-text-caption-color") || CONFIG.axis.labelColor;
  const rule = read("--a2ui-color-border") || CONFIG.axis.gridColor;
  return {
    ...CONFIG,
    axis: { ...CONFIG.axis, domainColor: rule, tickColor: rule, gridColor: rule, labelColor: muted, titleColor: muted },
    legend: { ...CONFIG.legend, labelColor: muted, titleColor: muted },
    title: { ...CONFIG.title, color: text },
  };
}

/** A spec of several views, which sizes itself. */
const composed = (spec: Record<string, unknown>) => ["facet", "repeat", "concat", "hconcat", "vconcat"].some((key) => key in spec);

/**
 * A single view's quantitative axes whose values are all whole numbers of four digits — years, most often — labelled
 * whole ("2010"), as a table's cells are; Vega would group them ("2,010"). An axis format the spec gives stays.
 */
function wholeYears(spec: Record<string, unknown>): Record<string, unknown> {
  const encoding = spec["encoding"] as Record<string, Record<string, unknown> | undefined> | undefined;
  const values = (spec["data"] as { values?: unknown } | undefined)?.values;
  if (!encoding || !Array.isArray(values) || values.length === 0) return spec;
  const fourDigits = (field: unknown) => typeof field === "string"
    && values.every((row) => { const value = (row as Record<string, unknown> | null)?.[field]; return Number.isInteger(value) && Math.abs(value as number) >= 1000 && Math.abs(value as number) < 10000; });
  const axes = Object.fromEntries(Object.entries(encoding).map(([channel, encoded]) => {
    if ((channel !== "x" && channel !== "y") || !encoded || encoded["type"] !== "quantitative" || !fourDigits(encoded["field"])) return [channel, encoded];
    const axis = encoded["axis"];
    if (axis === null || (axis && typeof axis === "object" && "format" in axis)) return [channel, encoded];
    return [channel, { ...encoded, axis: { ...(axis as object | undefined), format: "d" } }];
  }));
  return { ...spec, encoding: axes };
}

/** A single view at `width` and `height`, padding included; a composed one sizes itself. */
function sized(spec: Record<string, unknown>, width: number, height: number): Record<string, unknown> {
  if (composed(spec)) return spec;
  return { width, height, autosize: { type: "fit", contains: "padding" }, ...wholeYears(spec) };
}

export const vegaChart = createComponentImplementation(vegaChartApi, ({ props }) => {
  const container = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const spec = props.spec as Record<string, unknown> | undefined;
  const given = typeof props.height === "number" ? props.height : typeof spec?.["height"] === "number" ? spec["height"] as number : undefined;
  const height = given ?? DEFAULT_HEIGHT;
  const key = JSON.stringify(spec ?? null);

  useEffect(() => {
    const element = container.current;
    if (!element || !spec || typeof spec !== "object") return;
    let finalize: (() => void) | undefined;
    let cancelled = false;
    let stop: (() => void) | undefined;
    void (async () => {
      const [{ default: embed }, vega] = await Promise.all([import("vega-embed"), import("vega")]);
      const loader = vega.loader();
      const refuse = () => Promise.reject(new Error("a chart loads nothing"));
      loader.load = refuse;
      loader.sanitize = refuse;
      const result = await embed(element, sized(spec, element.clientWidth || 300, height) as never, { actions: false, renderer: "svg", ast: true, config: themed(element) as never, loader });
      if (cancelled) {
        result.finalize();
        return;
      }
      finalize = () => result.finalize();
      if (composed(spec)) return;
      // Drawn again at the size it now has room for, once per frame at most: a sash drag is not a window resize. Sizes
      // are read off what is drawn: a view gives back the plot's size, without the axes and title its size includes.
      const { view } = result;
      const fit = () => {
        const drawn = element.querySelector("svg")?.getBoundingClientRect();
        if (cancelled || !drawn) return;
        const width = element.clientWidth;
        const next = given ?? filledHeight(element, drawn.height, MIN_FILL_HEIGHT) ?? height;
        if (width > 0 && (Math.abs(width - drawn.width) > 1 || Math.abs(next - drawn.height) > 1)) void view.width(width).height(next).runAsync();
      };
      stop = watchFill(element, fit);
    })().catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      cancelled = true;
      stop?.();
      finalize?.();
    };
    // The spec is compared by value: a re-render with the same bound rows draws nothing new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, height]);

  return (
    <div className="a2ui-vega-chart">
      <div ref={container} style={{ width: "100%" }} />
      {error ? <p className="a2ui-vega-chart-error">The chart could not be drawn: {error}</p> : null}
    </div>
  );
}) as ReactCatalogComponent;
