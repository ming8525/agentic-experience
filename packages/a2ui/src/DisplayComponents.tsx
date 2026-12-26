/**
 * The browser half of `display.ts`. Values are shown as they are bound: a
 * number is formatted only where the model asks (`formatNumber`), since an id
 * or a code must not become "2,222".
 */

import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";

import { Bar } from "./Bar.js";
import { LinkedText } from "./LinkView.js";
import { TONES, badgeApi, changeText, changeTone, detailsApi, fieldApi, headingApi, meterApi, meterShare, statApi, statChange } from "./display.js";

const shown = (value: unknown): string => (value == null ? "" : String(value));

/** One of the theme's tones; anything else, or none, is neutral. */
const toneOf = (value: unknown): string => ((TONES as readonly string[]).includes(String(value)) ? String(value) : "neutral");

export const heading = createComponentImplementation(headingApi, ({ props }) => {
  const level = props.level ?? 1;
  const Tag = (["h3", "h4", "h5"] as const)[level - 1] ?? "h3";
  return <Tag className={`a2ui-heading a2ui-heading-${level} a2ui-tone-${toneOf(props.tone)}`}>{shown(props.text)}</Tag>;
}) as ReactCatalogComponent;

export const field = createComponentImplementation(fieldApi, ({ props }) => (
  <div className="a2ui-field">
    <span className="a2ui-field-label">{shown(props.label)}</span>
    <span className={`a2ui-field-value a2ui-tone-${toneOf(props.tone)}`}><LinkedText text={shown(props.value)} /></span>
  </div>
)) as ReactCatalogComponent;

const locale = () => (typeof navigator === "undefined" ? undefined : navigator.language);

const CHANGE_ARROWS = { up: "▲", down: "▼", same: "–" } as const;

/**
 * A figure, what it is under it, and under that its change from before: an arrow, by how much where `amount` asks, its
 * share as a signed percent, and since when, in the tone of a rise or fall as `rising` says (`changeText`).
 */
export const stat = createComponentImplementation(statApi, ({ props }) => {
  const change = props.before === undefined ? undefined : statChange(props.now, props.before);
  return (
    <div className="a2ui-stat">
      <span className={`a2ui-stat-value a2ui-tone-${toneOf(props.tone)}`}>{shown(props.value)}</span>
      <span className="a2ui-stat-label">{shown(props.label)}</span>
      {change && (
        <span className={`a2ui-stat-change a2ui-tone-${changeTone(change.direction, props.rising)}`}>
          <span aria-hidden="true">{CHANGE_ARROWS[change.direction]}</span> {changeText(props.now, props.before, props, locale())}
        </span>
      )}
    </div>
  );
}) as ReactCatalogComponent;

/** The part's share of its whole as a bar, the share beside its label; a part over its whole fills the bar, and says so. */
export const meter = createComponentImplementation(meterApi, ({ props }) => {
  const share = meterShare(props.value, props.max);
  const text = share === undefined ? "" : new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 1 }).format(share);
  const label = shown(props.label);
  return (
    <div
      className={`a2ui-meter a2ui-tone-${toneOf(props.tone)}`}
      {...share === undefined ? {} : { role: "meter", "aria-label": label, "aria-valuemin": 0, "aria-valuemax": 1, "aria-valuenow": Math.min(share, 1), "aria-valuetext": text }}
    >
      <div className="a2ui-meter-head">
        <span className="a2ui-meter-label">{label}</span>
        <span className="a2ui-meter-text">{text}</span>
      </div>
      <Bar share={share ?? 0} />
    </div>
  );
}) as ReactCatalogComponent;

export const badge = createComponentImplementation(badgeApi, ({ props }) => {
  return <span className={`a2ui-badge a2ui-badge-${toneOf(props.tone)}`}>{shown(props.text)}</span>;
}) as ReactCatalogComponent;

/** Its Fields as rows of a list, each label beside its value (`.a2ui-details`). */
export const details = createComponentImplementation(detailsApi, ({ props, buildChild }) => {
  const children = Array.isArray(props.children) ? props.children as unknown[] : [];
  return (
    <div className="a2ui-details">
      {children.map((child, index) => {
        const ref = typeof child === "string" ? { id: child } : child as { id: string; basePath?: string };
        return <div className="a2ui-details-row" key={`${ref.id}-${index}`}>{buildChild(ref.id, ref.basePath)}</div>;
      })}
    </div>
  );
}) as ReactCatalogComponent;

export const DISPLAY_COMPONENTS = [heading, field, stat, badge, meter, details];
