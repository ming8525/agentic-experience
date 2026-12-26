/**
 * The browser half of `display.ts`. Values are shown as they are bound: a
 * number is formatted only where the model asks (`formatNumber`), since an id
 * or a code must not become "2,222".
 */

import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";

import { TONES, badgeApi, detailsApi, fieldApi, headingApi, statApi } from "./display.js";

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
    <span className={`a2ui-field-value a2ui-tone-${toneOf(props.tone)}`}>{shown(props.value)}</span>
  </div>
)) as ReactCatalogComponent;

export const stat = createComponentImplementation(statApi, ({ props }) => (
  <div className="a2ui-stat">
    <span className={`a2ui-stat-value a2ui-tone-${toneOf(props.tone)}`}>{shown(props.value)}</span>
    <span className="a2ui-stat-label">{shown(props.label)}</span>
  </div>
)) as ReactCatalogComponent;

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

export const DISPLAY_COMPONENTS = [heading, field, stat, badge, details];
