/**
 * The browser half of `chart.ts`: draws a Vega-Lite spec with vega-embed,
 * loaded when a chart is first drawn rather than with the page.
 *
 * A spec comes from a model, so the chart loads nothing — no data URL, no
 * image, no link — and evaluates expressions with Vega's interpreter rather
 * than generated code. Its data is what the surface bound.
 */

import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";
import { useEffect, useRef, useState } from "react";

import { vegaChartApi } from "./chart.js";

const DEFAULT_HEIGHT = 290;

// Light surface: a fixed categorical order, recessive axes and grid, ink for text.
const CONFIG = {
  background: "transparent",
  font: "inherit",
  range: { category: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"] },
  axis: { domainColor: "#c3c2b7", gridColor: "#e1e0d9", tickColor: "#c3c2b7", labelColor: "#52514e", titleColor: "#52514e", labelFontSize: 11, titleFontSize: 11, titleFontWeight: 500 },
  axisX: { labelAngle: 0, labelOverlap: true },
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

/** A single view takes the container's width and the chart's height; a composed one sizes itself. */
function sized(spec: Record<string, unknown>, height: number): Record<string, unknown> {
  if (["facet", "repeat", "concat", "hconcat", "vconcat"].some((key) => key in spec)) return spec;
  return { width: "container", height, autosize: { type: "fit", contains: "padding" }, ...spec };
}

export const vegaChart = createComponentImplementation(vegaChartApi, ({ props }) => {
  const container = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const spec = props.spec as Record<string, unknown> | undefined;
  const height = typeof props.height === "number" ? props.height : DEFAULT_HEIGHT;
  const key = JSON.stringify(spec ?? null);

  useEffect(() => {
    const element = container.current;
    if (!element || !spec || typeof spec !== "object") return;
    let finalize: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      const [{ default: embed }, vega] = await Promise.all([import("vega-embed"), import("vega")]);
      const loader = vega.loader();
      const refuse = () => Promise.reject(new Error("a chart loads nothing"));
      loader.load = refuse;
      loader.sanitize = refuse;
      const result = await embed(element, sized(spec, height) as never, { actions: false, renderer: "svg", ast: true, config: themed(element) as never, loader });
      if (cancelled) result.finalize();
      else finalize = () => result.finalize();
    })().catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      cancelled = true;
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
